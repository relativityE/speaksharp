import { strict as assert } from 'node:assert';
import { handler } from './index.ts';
import { coachingServingModel, readReadyCoachingModel } from './modelReadinessStore.ts';
import { discoverGeminiReadinessModels, geminiReadinessModel } from './providers/geminiModels.ts';
import contract from './contract.json' with { type: 'json' };
import goldenReadinessWire from './__golden__/readiness-three-signal-wire.json' with { type: 'json' };
import goldenAdminCheckWire from './__golden__/admin-model-check-three-signal-wire.json' with { type: 'json' };
import { defaultServingSelection } from './providers/registry.ts';
import { APPROVED_ORDINARY_SELECTIONS } from './providers/approvedSelections.ts';

/** Turn-key (PO 2026-12-01): readiness probes, chooses and reports a Gemini model ONLY while the incumbent is selected. */
/**
 * Injected ordinary defaults, so state-specific tests run in EVERY adoption state: native execution evidence admits a Deno
 * suite only with zero skipped tests, so nothing here may be `ignore`d by state.
 */
const INCUMBENT_DEFAULT = { selection: () => defaultServingSelection(`google_gemini:${contract.model}`), auto: () => true };
const ADOPTED_MODEL = contract.model === 'gemini-4-hydrogen' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
const ADOPTED_DEFAULT = {
  selection: () => defaultServingSelection(`google_gemini:${ADOPTED_MODEL}`,
    { ...APPROVED_ORDINARY_SELECTIONS, [`google_gemini:${ADOPTED_MODEL}`]: { provider: 'google_gemini', model: ADOPTED_MODEL } }),
  auto: () => false,
};

const user = '0da395d5-2ee3-4c84-9200-5ae232b20c00';
const lease = 'bd63af39-0717-476e-9796-326154d822af';
const body = { operation: 'mic_start_readiness', consentRevision: 3, leaseId: lease };

/** PO 2026-11-29 (Claude PR): the Ops readback first reads the serving pin; these doubles have none (no row). */
const noPin = () => { const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; };

Deno.test('real Edge handler: only authenticated matching opt-in and fresh owned lease can start the synthetic probe', async () => {
  const savedFetch = globalThis.fetch;
  let aiCoaching = true, fresh = true, hasAccess = true, readRevision = 3, answerStatus = 200, valid = true, claims = 0;
  let knownQuota = false;
  let catalogCalls = 0, revokeAfterCatalog = false, newerAvailable = false;
  const attempted: string[] = [];
  const next = 'gemini-4-hydrogen';
  const alternate = 'gemini-3.5-flash-lite';
  const prompts: string[] = [];
  const completions: Array<Record<string, unknown>> = [];
  // Adapter refactor (PO 2026-11-29): the exact wire of every probe and ListModels request (fake key redacted), compared with the
  // new three-signal wire golden; the pre-adapter historical capture is retained separately.
  const wire: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    const redact = (v: string) => v.split('test-key').join('<KEY>');
    const sent = (init ?? {}) as RequestInit;
    wire.push({ method: sent.method ?? 'GET', url: redact(String(url)), redirect: sent.redirect ?? null,
      headers: [...new Headers(sent.headers).entries()].map(([k, v]) => [k, redact(v)]).sort(),
      body: typeof sent.body === 'string' ? redact(sent.body) : null });
    const endpoint = new URL(String(url));
    assert.equal(endpoint.origin, 'https://generativelanguage.googleapis.com');
    if (endpoint.pathname === '/v1beta/models') {
      catalogCalls++;
      if (revokeAfterCatalog) aiCoaching = false;
      assert.equal(new Headers(init && 'headers' in init ? init.headers : undefined).get('x-goog-api-key'), 'test-key');
      assert.equal(endpoint.searchParams.has('key'), false);
      assert.equal(init && 'redirect' in init ? init.redirect : undefined, 'error');
      return Response.json({ models: [alternate, contract.model, next].map((id) =>
        ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] })) });
    }
    const id = endpoint.pathname.match(/^\/v1beta\/models\/([^:]+):generateContent$/)?.[1];
    assert.ok(id && [contract.model, next, alternate].includes(id));
    attempted.push(id);
    const posted = JSON.parse(String(init && 'body' in init ? init.body : undefined));
    prompts.push(posted.contents[0].parts[0].text);
    // The check asks exactly what a real take asks: an Open Mic one also for its three transcript levels.
    const base = contract.generationConfig, level = { type: 'STRING', enum: ['clear', 'partly', 'missing'] };
    assert.deepEqual(posted.generationConfig, /Focus Points session/.test(prompts.at(-1)!) ? base : { ...base, responseSchema: { ...base.responseSchema,
      properties: { ...base.responseSchema.properties, main_idea: level, support: level, ending: level },
      required: [...base.responseSchema.required, 'main_idea', 'support', 'ending'] } });
    const status = id === contract.model ? answerStatus : id === next && !newerAvailable ? 404 : 200;
    if (id === contract.model && status === 429 && knownQuota) {
      return Response.json({ error: { status: 'RESOURCE_EXHAUSTED', details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{
          quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaDimensions: { model: id },
          quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
        }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '86000s' },
      ] } }, { status });
    }
    return status === 200
      ? Response.json({ modelVersion: id, candidates: [{ finishReason: 'STOP', content: { parts: [{
        text: valid ? JSON.stringify({ what_worked: /Focus Points/i.test(prompts.at(-1) ?? '') ? 'You named the phone line problem first.' : 'You opened with the onboarding checklist.',
          what_to_try_next: 'Give one concrete example of the expected improvement.' }) : '{"what_worked":""}',
      }] } }] })
      : Response.json({ error: { status: status === 429 ? 'RESOURCE_EXHAUSTED' : status === 404 ? 'NOT_FOUND' : 'UNAVAILABLE' } }, { status });
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: user } }, error: null }) },
    rpc: async (name: string) => {
      if (name === 'check_app_instance') return Promise.resolve({ data: true, error: null });
      assert.equal(name, 'check_usage_limit'); // No user coaching quota, account admission or persistence RPC.
      return { data: { is_pro: hasAccess }, error: null };
    },
    from: (name: string) => {
      assert.ok(['user_profiles', 'practice_privacy_choices', 'active_recording_lease'].includes(name));
      // As postgrest-js does, the profile read takes an abort signal (its pre-timer bound) before `.single()`.
      const q = { select: () => q, eq: () => q, abortSignal: () => q, single: async () => ({ data: { id: user }, error: null }),
        maybeSingle: async () => ({ data: name === 'practice_privacy_choices'
          ? { transcript_save: true, ai_coaching: aiCoaching, choice_revision: readRevision, consent_version: 1 }
          : { heartbeat_at: new Date(Date.now() - (fresh ? 5 : 20_000)).toISOString() }, error: null }) };
      return q;
    },
  };
  const service = {
    rpc: async (name: string, data: Record<string, unknown>) => {
      if (name === 'claim_coaching_model_probe_v2') {
        assert.deepEqual(data, { p_incumbent: contract.model, p_admin: false });
        claims++;
        return { data: { kind: 'claimed', lease: { state: { model: contract.model, revision: 1 }, token: lease, deadlineMs: Date.now() + 30_000 } }, error: null };
      }
      assert.equal(name, 'finish_coaching_model_probe_v2');
      completions.push(data);
      return { data: true, error: null };
    },
  };
  const invoke = () => handler(new Request('http://localhost/functions/v1/get-ai-suggestions', {
    method: 'POST', headers: { 'x-speaksharp-app-instance': '11111111-1111-4111-8111-111111111111', Authorization: 'Bearer synthetic' }, body: JSON.stringify(body),
  }), (() => client) as unknown as Parameters<typeof handler>[1],
  (() => service) as unknown as NonNullable<Parameters<typeof handler>[2]>, () => true, {
    readbackKey: () => { throw Error('readback path reached'); },
    providerKey: (name) => { assert.equal(name, 'GEMINI_API_KEY'); return 'test-key'; },
  }, INCUMBENT_DEFAULT);
  try {
    aiCoaching = false;
    assert.equal((await invoke()).status, 204);
    aiCoaching = true; readRevision++;
    assert.equal((await invoke()).status, 204);
    readRevision--; fresh = false;
    assert.equal((await invoke()).status, 204);
    fresh = true; hasAccess = false; // consent and lease are good; only access is missing
    assert.equal((await invoke()).status, 204);
    hasAccess = true;
    assert.equal(claims, 0); assert.equal(prompts.length, 0); assert.equal(catalogCalls, 0);
    fresh = true;
    assert.equal((await invoke()).status, 204);
    // One representative coaching test per candidate (PO 11-27): the Open Mic shape only.
    assert.equal(prompts.length, 1);
    assert.ok(!prompts.some((text) => /Focus Points/i.test(text)));
    assert.equal(completions[0].p_verified, true);
    assert.equal(completions[0].p_promote_to, null);
    assert.equal(catalogCalls, 0);
    valid = false;
    assert.equal((await invoke()).status, 204);
    assert.equal(completions[1].p_verified, false);
    assert.equal(catalogCalls, 1); // HTTP 200 with invalid suggestions is not a healthy model.
    answerStatus = 429;
    assert.equal((await invoke()).status, 204);
    assert.equal(catalogCalls, 1); // Unclassified quota failure must not fan out.
    assert.equal(completions.at(-1)?.p_promote_to, null);
    assert.equal(completions.at(-1)?.p_verified, null);
    valid = true; answerStatus = 503;
    assert.equal((await invoke()).status, 204);
    assert.equal(catalogCalls, 2); // A bounded search moves past a 503 without a shared hold.
    assert.equal(completions.at(-1)?.p_promote_to, alternate);
    answerStatus = 429; knownQuota = true;
    const before = attempted.length;
    assert.equal((await invoke()).status, 204);
    assert.equal(catalogCalls, 3);
    assert.deepEqual(attempted.slice(before), [contract.model, next, alternate]); // one coaching test per candidate
    assert.equal(completions.at(-1)?.p_verified, true);
    assert.equal(completions.at(-1)?.p_promote_to, alternate);
    newerAvailable = true;
    const beforeNewer = attempted.length;
    assert.equal((await invoke()).status, 204);
    assert.deepEqual(attempted.slice(beforeNewer), [contract.model, next]);
    assert.equal(completions.at(-1)?.p_promote_to, next);
    revokeAfterCatalog = true;
    const beforeOptOut = attempted.length;
    assert.equal((await invoke()).status, 204);
    assert.deepEqual(attempted.slice(beforeOptOut), [contract.model]);
    assert.equal(completions.at(-1)?.p_verified, null);
    assert.equal(completions.at(-1)?.p_promote_to, null);
    // Adapter refactor golden: every probe/ListModels request byte for byte, and every check outcome the store was told.
    const VOLATILE = /(token|_at$|_ms$|deadline|lease)/i;
    const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !VOLATILE.test(k)).map(([k, x]) => [k, stable(x)])) : v;
    const actual = JSON.parse(JSON.stringify({ wire, attempted, completions: stable(completions), catalogCalls, claims }));
    if (Deno.args.includes('--write-golden')) await Deno.writeTextFile(new URL('./__golden__/readiness-three-signal-wire.json', import.meta.url), `${JSON.stringify(actual, null, 2)}\n`);
    else assert.deepEqual(actual, JSON.parse(JSON.stringify(goldenReadinessWire)));
  } finally {
    globalThis.fetch = savedFetch;
  }
});

Deno.test('a transient first selection read recovers once within the existing serving deadline', async () => {
  let reads = 0;
  const client = { from: () => {
    const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => (
      ++reads === 1
        ? { data: null, error: { code: '' }, status: 0 }
        : { data: { model: contract.model, revision: 2, checked: true, verified: true, probe_deadline: null }, error: null, status: 200 }
    ) };
    return q;
  } };
  assert.deepEqual(await readReadyCoachingModel(client as unknown as Parameters<typeof readReadyCoachingModel>[0], new AbortController().signal),
    { kind: 'ready', model: contract.model, revision: 2 });
  assert.equal(reads, 2);
});

Deno.test('selection transport exhaustion stays unavailable after at most two reads', async () => {
  let reads = 0;
  const client = { from: () => {
    const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => {
      reads++;
      return { data: null, error: { code: '' }, status: 0 };
    } };
    return q;
  } };
  assert.deepEqual(await readReadyCoachingModel(client as unknown as Parameters<typeof readReadyCoachingModel>[0], new AbortController().signal),
    { kind: 'unavailable' });
  assert.equal(reads, 2);
});

Deno.test('an access refusal and malformed selection are not treated as retryable transport failures', async () => {
  for (const first of [
    { data: null, error: { code: '42501' }, status: 403 },
    { data: { model: 'unknown-model', checked: true, verified: true }, error: null, status: 200 },
  ]) {
    let reads = 0;
    const client = { from: () => {
      const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => {
        reads++;
        return first;
      } };
      return q;
    } };
    assert.deepEqual(await readReadyCoachingModel(client as unknown as Parameters<typeof readReadyCoachingModel>[0], new AbortController().signal),
      { kind: 'unavailable' });
    assert.equal(reads, 1);
  }
});

Deno.test('caller cancellation during the first selection read never starts a second read', async () => {
  const controller = new AbortController();
  let reads = 0;
  const client = { from: () => {
    const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => {
      reads++;
      controller.abort();
      return { data: null, error: { code: '' }, status: 0 };
    } };
    return q;
  } };
  assert.deepEqual(await readReadyCoachingModel(client as unknown as Parameters<typeof readReadyCoachingModel>[0], controller.signal),
    { kind: 'unavailable' });
  assert.equal(reads, 1);
});

Deno.test('quick Stop waits for the committed revision; freshness expiry does not strand a long take', async () => {
  let reads = 0;
  const old = new Date(Date.now() - 60_000).toISOString();
  const client = { from: () => {
    const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => ({
      data: ++reads === 1
        ? { model: contract.model, checked: true, verified: true, verified_until: new Date(Date.now() + 60_000).toISOString(), probe_deadline: new Date(Date.now() + 5000).toISOString() }
        : { model: 'gemini-3.5-flash-lite', checked: true, verified: true, verified_until: old, next_probe_at: old, probe_deadline: null },
      error: null,
    }) };
    return q;
  } };
  assert.deepEqual(await readReadyCoachingModel(client as unknown as Parameters<typeof readReadyCoachingModel>[0], new AbortController().signal),
    { kind: 'ready', model: 'gemini-3.5-flash-lite' });
  assert.equal(reads, 2);
});

Deno.test('Ops readback: browser and ordinary bearer denied, service role reads deployed state without a provider request', async () => {
  let reads = 0, backoff = false;
  const old = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();
  const client = { from: (table: string) => {
    if (table === 'coaching_model_pin') return noPin();
    assert.equal(table, 'coaching_model_selection');
    const q = { select: () => q, eq: () => q, abortSignal: () => q,
      maybeSingle: async () => {
        reads++;
        return { data: { model: 'gemini-4-hydrogen', revision: 2, checked: true, verified: true, verified_until: old,
          next_probe_at: backoff ? future : old, probe_deadline: null }, error: null };
      } };
    return q;
  } };
  const invoke = (auth: string, origin?: string) => handler(new Request('http://localhost/functions/v1/get-ai-suggestions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + auth, ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ operation: 'active_model_readback' }),
  }), (() => { throw Error('ordinary-user path reached'); }) as Parameters<typeof handler>[1],
     (() => client) as unknown as NonNullable<Parameters<typeof handler>[2]>, () => true, {
       readbackKey: () => 'mock-service-role',
       providerKey: () => { throw Error('provider path reached'); },
     }, INCUMBENT_DEFAULT);
  assert.equal((await invoke('ordinary-user')).status, 403);
  assert.equal((await invoke('mock-service-role','http://localhost:5173')).status, 403);
  assert.equal(reads, 0);
  const accepted = await invoke('mock-service-role');
  const selection = await accepted.json();
  assert.equal(selection.model, 'gemini-4-hydrogen');
  assert.equal(selection.revision, 2);
  assert.equal(selection.readiness, 'verified');
  assert.equal(selection.serving, 'configured');
  assert.equal(selection.providerVersion, selection.model);
  assert.equal(reads, 1);
  backoff = true;
  const withWait = await (await invoke('mock-service-role')).json();
  assert.equal(withWait.model, selection.model);
  assert.equal(withWait.serving, selection.serving); // A scheduled check does not change the serving model.
});

Deno.test('runtime catalog is bounded and selects only stable Gemini text generation variants newest first', async () => {
  const calls: URL[] = [];
  const item = (id: string, methods = ['generateContent']) => ({ name: 'models/' + id, supportedGenerationMethods: methods });
  const signal = new AbortController().signal;
  const fake: typeof fetch = (url, init) => {
    const requestUrl = new URL(String(url));
    calls.push(requestUrl);
    assert.equal(requestUrl.origin, 'https://generativelanguage.googleapis.com');
    assert.equal(init && 'redirect' in init ? init.redirect : undefined, 'error');
    if (calls.length === 1) return Promise.resolve(Response.json({
      models: [item('gemini-3.7-flash-lite'), item('gemini-flash-latest'), item('gemini-3.9-flash-preview'), item('gemini-3.9-flash', ['embedContent'])],
      nextPageToken: 'second',
    }));
    assert.equal(requestUrl.searchParams.get('pageToken'), 'second');
    return Promise.resolve(Response.json({
      models: [item('gemini-3.8-flash'), item('gemini-4-carbon'), item('gemini-4-hydrogen'), item('gemini-3.5-flash-lite'), item('gemini-4-neon'),
        item('gemini-4-argon'), item('gemini-4-hydrogen-preview'), item('gemini-3.7-flash-lite'), item('gemini-3.4-flash'),
        item('gemini-2.5-flash'), item('../gemini-4.0-flash'), item('other-4.0-pro')],
    }));
  };
  assert.deepEqual((await discoverGeminiReadinessModels('fake', signal, fake))?.map((model) => model.id),
    ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-carbon',
      'gemini-3.8-flash', 'gemini-3.7-flash-lite', 'gemini-3.5-flash-lite']);
  assert.equal(geminiReadinessModel('gemini-3.5-flash-lite')?.id, 'gemini-3.5-flash-lite');
  assert.equal(geminiReadinessModel('gemini-3.4-flash'), null);
  assert.equal(calls.length, 2);
  let repeated = 0;
  assert.deepEqual(await discoverGeminiReadinessModels('fake', signal, () => {
    repeated++;
    return Promise.resolve(Response.json({ models: [item('gemini-3.8-flash')], nextPageToken: 'again' }));
  }), null);
  assert.equal(repeated, 2);
  assert.deepEqual(await discoverGeminiReadinessModels('fake', signal, () => Promise.resolve(Response.json({ models: [] }))), []);
  assert.equal(await discoverGeminiReadinessModels('fake', signal, () => Promise.resolve(new Response(null, { status: 503 }))), null);
});

Deno.test('serving uses the live selection: an unverified, waiting, or abandoned check never refuses coaching', () => {
  const at = Date.now();
  const when = (seconds: number) => new Date(at + seconds * 1000).toISOString();
  const row = { model: 'gemini-3.6-flash', checked: true, verified: false, verified_until: null, next_probe_at: when(19 * 3600), probe_deadline: null };
  // Today's production shape (3.6 Flash selected, unverified, a ~19 h wait): the old decision refused; serving now serves it.
  assert.deepEqual(coachingServingModel(row), { kind: 'ready', model: 'gemini-3.6-flash' });
  assert.deepEqual(coachingServingModel({ ...row, next_probe_at: when(-1) }), { kind: 'ready', model: 'gemini-3.6-flash' });
  assert.deepEqual(coachingServingModel({ ...row, probe_deadline: when(-1) }), { kind: 'ready', model: 'gemini-3.6-flash' });
  assert.deepEqual(coachingServingModel({ ...row, verified: true, verified_until: when(-600) }), { kind: 'ready', model: 'gemini-3.6-flash' });
  // Never-checked reviewed default keeps the established pre-rollout route; no row is the same.
  assert.deepEqual(coachingServingModel({ ...row, model: contract.model, checked: false }), { kind: 'unprobed' });
  assert.deepEqual(coachingServingModel(null), { kind: 'unprobed' });
  // Only an unreadable or invalid selection (an infrastructure fault, not a check result) is unavailable.
  assert.deepEqual(coachingServingModel({ ...row, model: 'gpt-4o' }), { kind: 'unavailable' });
  assert.deepEqual(coachingServingModel({ ...row, verified: 'yes' }), { kind: 'unavailable' });
});

Deno.test('admin Reload authenticates before read or claim and joins the same check even after a successor claims', async () => {
  let claims = 0, reads = 0;
  const acceptedKey = 'x'.repeat(43);
  const joins = ['first', 'successor'];
  const adminService = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, 'claim_coaching_model_probe_v2');
      assert.deepEqual(args, { p_incumbent: contract.model, p_admin: true });
      claims++;
      return { data: { kind: 'busy', checkId: joins[0], state: { model: contract.model, revision: 1 } } };
    },
    from: (table: string) => {
      if (table === 'coaching_model_pin') return noPin();
      assert.equal(table, 'coaching_model_selection');
      let selected = '';
      const q = { select: (fields: string) => { selected = fields; return q; }, eq: () => q, abortSignal: () => q,
        maybeSingle: async () => {
          reads++;
          return { data: selected === 'probe_token,last_check_id,last_check_outcome'
            ? { probe_token: joins[1], last_check_id: joins[0], last_check_outcome: 'healthy' }
            : { model: contract.model, revision: 1, checked: true, verified: true,
              probe_deadline: new Date(Date.now() + 12_000).toISOString() }, error: null };
        } };
      return q;
    },
  };
  const request = (adminKey?: string, origin?: string, operation = 'admin_model_check') => handler(
    new Request('http://localhost/functions/v1/get-ai-suggestions', {
      method: 'POST',
      headers: { ...(adminKey ? { 'x-ops-coaching-check-token': adminKey } : {}), ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify({ operation }),
    }), (() => { throw Error('ordinary path reached'); }) as Parameters<typeof handler>[1],
    (() => adminService) as unknown as NonNullable<Parameters<typeof handler>[2]>, () => true,
    { readbackKey: () => undefined, adminKey: () => acceptedKey, providerKey: () => { throw Error('provider path reached'); } }, INCUMBENT_DEFAULT);
  assert.equal((await request()).status, 403);
  assert.equal((await request('y'.repeat(43))).status, 403);
  assert.equal((await request(acceptedKey, 'http://localhost:5173')).status, 403);
  assert.deepEqual([claims, reads], [0, 0]);
  const passive = await (await request(acceptedKey, undefined, 'admin_model_readback')).json();
  assert.equal(passive.outcome, 'not_requested');
  assert.deepEqual([claims, reads], [0, 1]);
  const joined = await (await request(acceptedKey)).json();
  assert.equal(joined.outcome, 'shared');
  assert.equal(joined.joinedOutcome, 'healthy');
  assert.equal(joined.state.readiness, 'checking'); // A successor is still in progress and is not mistaken for the joined result.
  assert.ok(!JSON.stringify(joined).includes(joins[0]));
  assert.deepEqual([claims, reads], [1, 3]);
});

Deno.test('requestReadinessRecheck: exact selection, idle lease, healthy last check, bounded, never throws', async () => {
  const { requestReadinessRecheck, RECHECK_MIN_SPACING_MS } = await import('./modelReadinessStore.ts');
  const at = Date.parse('2026-11-29T12:00:00.000Z');
  const seen: Array<[string, string, unknown]> = [];
  const client = (result: unknown) => ({ from: (table: string) => {
    assert.equal(table, 'coaching_model_selection');
    const chain: Record<string, unknown> = {};
    chain.update = (v: Record<string, unknown>) => { seen.push(['update', 'user_next_check_at', v.user_next_check_at]); return chain; };
    for (const op of ['eq', 'gt', 'lt', 'in', 'is']) chain[op] = (col: string, v: unknown) => { seen.push([op, col, v]); return chain; };
    chain.select = () => chain;
    chain.abortSignal = () => chain;
    chain.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => (result instanceof Error ? reject(result) : resolve(result));
    return chain;
  } });
  const run = (result: unknown) => requestReadinessRecheck(client(result) as never, { model: 'gemini-4-hydrogen', revision: 7 }, new AbortController().signal, () => at);
  assert.equal(await run({ data: [{ single: true }], error: null }), 'requested');
  assert.deepEqual(seen, [
    ['update', 'user_next_check_at', '2026-11-29T12:00:00.000Z'],
    ['eq', 'single', true],
    ['eq', 'model', 'gemini-4-hydrogen'],
    ['eq', 'revision', 7],
    ['gt', 'user_next_check_at', '2026-11-29T12:00:00.000Z'],
    ['lt', 'last_check_at', new Date(at - RECHECK_MIN_SPACING_MS).toISOString()],
    ['in', 'last_check_outcome', ['healthy', 'promoted']],
    ['is', 'probe_deadline', null], // Codex P2: a running OR expired-unfinished claim leaves it set, so no self re-arm
  ]);
  assert.equal(RECHECK_MIN_SPACING_MS, 300_000);
  // Any unmet condition matches no row: another revision or model, an active probe, no pending wait, a recent check, or a
  // last check that was not healthy (a sustained outage: the recovery check failed, so no further recovery).
  assert.equal(await run({ data: [], error: null }), 'not_needed');
  assert.equal(await run({ data: null, error: { message: 'denied' } }), 'unavailable');
  assert.equal(await run(new Error('network')), 'unavailable');
});

Deno.test('adapter refactor: the Ops coaching-model check (/admin/coaching-model → admin_model_check) probes, discovers and records against the reviewed three-signal wire', async () => {
  const savedFetch = globalThis.fetch;
  const acceptedKey = 'k'.repeat(40);
  const hydrogen = 'gemini-4-hydrogen';
  const wire: unknown[] = [];
  const completions: Array<Record<string, unknown>> = [];
  let incumbentStatus = 503;
  globalThis.fetch = async (url, init) => {
    const redact = (v: string) => v.split('test-key').join('<KEY>');
    const sent = (init ?? {}) as RequestInit;
    wire.push({ method: sent.method ?? 'GET', url: redact(String(url)), redirect: sent.redirect ?? null,
      headers: [...new Headers(sent.headers).entries()].map(([k, v]) => [k, redact(v)]).sort(),
      body: typeof sent.body === 'string' ? redact(sent.body) : null });
    const endpoint = new URL(String(url));
    if (endpoint.pathname === '/v1beta/models') {
      return Response.json({ models: [contract.model, hydrogen].map((id) => ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] })) });
    }
    const id = endpoint.pathname.match(/^\/v1beta\/models\/([^:]+):generateContent$/)?.[1];
    const status = id === contract.model ? incumbentStatus : 200;
    return status === 200
      ? Response.json({ modelVersion: id, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({
        what_worked: 'You opened with the onboarding checklist.', what_to_try_next: 'Give one concrete example of the expected improvement.' }) }] } }] })
      : Response.json({ error: { status: 'UNAVAILABLE', message: 'echo' } }, { status });
  };
  const service = {
    rpc: async (name: string, data: Record<string, unknown>) => {
      if (name === 'claim_coaching_model_probe_v2') {
        return { data: { kind: 'claimed', lease: { state: { model: contract.model, revision: 1 }, token: lease, deadlineMs: Date.now() + 30_000 } }, error: null };
      }
      completions.push(data);
      return { data: true, error: null };
    },
    from: (table: string) => {
      if (table === 'coaching_model_pin') return noPin();
      const q = { select: () => q, eq: () => q, abortSignal: () => q,
        maybeSingle: async () => ({ data: { model: hydrogen, revision: 2, checked: true, verified: true, probe_deadline: null,
          last_check_outcome: 'promoted' }, error: null }) };
      return q;
    },
  };
  const run = async () => {
    const response = await handler(new Request('http://localhost/functions/v1/get-ai-suggestions', {
      method: 'POST', headers: { 'x-ops-coaching-check-token': acceptedKey }, body: JSON.stringify({ operation: 'admin_model_check' }),
    }), (() => { throw Error('ordinary path reached'); }) as Parameters<typeof handler>[1],
    (() => service) as unknown as NonNullable<Parameters<typeof handler>[2]>, () => true,
    { readbackKey: () => undefined, adminKey: () => acceptedKey, providerKey: (name) => { assert.equal(name, 'GEMINI_API_KEY'); return 'test-key'; } }, INCUMBENT_DEFAULT);
    return { status: response.status, body: await response.json() };
  };
  try {
    const promoted = await run();     // incumbent 503 → ListModels → Hydrogen passes → promoted
    incumbentStatus = 200;
    const healthy = await run();      // incumbent passes → healthy, no discovery
    const VOLATILE = /(token|_at$|_ms$|deadline|lease|At$|After$)/i;
    const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !VOLATILE.test(k)).map(([k, x]) => [k, stable(x)])) : v;
    const actual = JSON.parse(JSON.stringify(stable({ promoted, healthy, wire, completions })));
    if (Deno.args.includes('--write-golden')) await Deno.writeTextFile(new URL('./__golden__/admin-model-check-three-signal-wire.json', import.meta.url), `${JSON.stringify(actual, null, 2)}\n`);
    else assert.deepEqual(actual, JSON.parse(JSON.stringify(goldenAdminCheckWire)));
  } finally {
    globalThis.fetch = savedFetch;
  }
});

Deno.test('turn-key: an ADOPTED selection is never probed around or reported as another model, even with a ready row for a different model', async () => {
  // The injected adopted pair's model, named here directly (not resolved through the registry).
  const adopted = ADOPTED_MODEL;
  const other = adopted === 'gemini-3.5-flash-lite' ? 'gemini-3.6-flash' : 'gemini-3.5-flash-lite';
  const savedFetch = globalThis.fetch;
  let fetches = 0, rowReads = 0, rpcs = 0;
  globalThis.fetch = () => { fetches++; throw Error('provider reached'); };
  const readyOther = { model: other, revision: 7, checked: true, verified: true,
    verified_until: new Date(Date.now() + 60_000).toISOString(), next_probe_at: new Date(Date.now() + 60_000).toISOString(), probe_deadline: null };
  const service = {
    rpc: () => { rpcs++; throw Error('probe claim reached'); },
    from: (table: string) => {
      if (table === 'coaching_model_pin') return noPin();
      assert.equal(table, 'coaching_model_selection');
      const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => { rowReads++; return { data: readyOther, error: null }; } };
      return q;
    },
  };
  // The ordinary handler admits the caller's profile first; readiness must stop before consent, lease or entitlement reads.
  const userTables: string[] = [];
  const user = { auth: { getUser: async () => ({ data: { user: { id: '0da395d5-2ee3-4c84-9200-5ae232b20c00' } }, error: null }) },
    rpc: () => { throw Error('entitlement reached'); },
    from: (name: string) => { userTables.push(name); const q = { select: () => q, eq: () => q, abortSignal: () => q,
      single: async () => ({ data: { id: '0da395d5-2ee3-4c84-9200-5ae232b20c00' }, error: null }), maybeSingle: async () => ({ data: null, error: null }) }; return q; } };
  const adminKey = 'x'.repeat(43);
  const call = (operation: string, headers: Record<string, string>) => handler(new Request('http://localhost/functions/v1/get-ai-suggestions', {
    method: 'POST', headers, body: JSON.stringify({ operation, consentRevision: 3, leaseId: lease }),
  }), (() => user) as unknown as Parameters<typeof handler>[1], (() => service) as unknown as NonNullable<Parameters<typeof handler>[2]>,
  () => true, { readbackKey: () => 'mock-service-role', adminKey: () => adminKey, providerKey: () => { throw Error('provider key read'); } }, ADOPTED_DEFAULT);
  try {
    // Ops "check now": no probe, no claim; the state names the adopted pair.
    const check = await (await call('admin_model_check', { 'x-ops-coaching-check-token': adminKey })).json();
    assert.deepEqual([check.outcome, check.state.provider, check.state.model, check.state.bootstrapModel, check.state.source],
      ['not_requested', 'google_gemini', adopted, adopted, 'bootstrap']);
    // Ops Health readback: the adopted pair serves, never the ready row's model.
    const readback = await (await call('active_model_readback', { Authorization: 'Bearer mock-service-role' })).json();
    assert.deepEqual([readback.provider, readback.model, readback.observed], ['google_gemini', adopted, null]);
    assert.ok(!JSON.stringify([check, readback]).includes(other));
    // Mic-start: readiness is off for an adopted pair, so it returns before any user, row, claim or provider access.
    assert.equal((await call('mic_start_readiness', { Authorization: 'Bearer synthetic' })).status, 204);
    assert.deepEqual([fetches, rowReads, rpcs], [0, 0, 0]);
    assert.deepEqual(userTables, ['user_profiles']);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

// Coaching fallback (PO 2026-12-04, plan v2): readiness tests the preferred Gemini first; when it passes (or a discovered Gemini is
// promoted) a Claude override ends early, and discovery's ranking is kept for Auto's third hop. Ops sees Auto's state. All of it
// only with the kill switch on — off, readiness and both readbacks are exactly today's (control below; golden above).
Deno.test('coaching fallback: a passing readiness check clears the Claude override; discovery keeps its ranking; Ops shows Auto — only with the switch on', async () => {
  const savedFetch = globalThis.fetch;
  const acceptedKey = 'f'.repeat(40);
  const hydrogen = 'gemini-4-hydrogen';
  const plan = Object.freeze({ claude: Object.freeze({ provider: 'anthropic_claude', model: 'claude-sonnet-5-5' }),
    order: Object.freeze(['selected_gemini', 'claude', 'other_gemini'] as const), capNanoUsd: 5_000_000_000, overrideMs: 600_000 });
  const expiresAt = new Date(Date.now() + 240_000).toISOString();
  let statuses: Record<string, number> = {};
  let monthUsed = 1_000_000_000;
  // Sam on #2059: the override readiness sees when its check starts (its id), and the Gemini it is waiting to see recover.
  const overrideId = '0f0e0d0c-0b0a-4909-8807-060504030201';
  let preferred: string = contract.model;
  // Sam on #2059 (second review): the Gemini readiness has leased (it may have promoted another while the override waits), each
  // model a check probed, in order, and the selection its finish wrote.
  let leaseModel: string = contract.model;
  const probed: string[] = [];
  let promoteTo: unknown = null;
  const fallbackRpcs: Array<[string, Record<string, unknown>]> = [];
  globalThis.fetch = async (url) => {
    const endpoint = new URL(String(url));
    if (endpoint.pathname === '/v1beta/models') {
      return Response.json({ models: [contract.model, hydrogen].map((id) => ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] })) });
    }
    const id = endpoint.pathname.match(/^\/v1beta\/models\/([^:]+):generateContent$/)?.[1] ?? '';
    probed.push(id);
    const status = statuses[id] ?? 200;
    return status === 200
      ? Response.json({ modelVersion: id, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({
        what_worked: 'You opened with the onboarding checklist.', what_to_try_next: 'Give one concrete example of the expected improvement.' }) }] } }] })
      : Response.json({ error: { status: 'UNAVAILABLE', message: 'echo' } }, { status });
  };
  const settle = <T>(value: T) => Object.assign(Promise.resolve(value), { abortSignal: () => Promise.resolve(value) });
  const service = {
    rpc: (name: string, data: Record<string, unknown>) => {
      if (name === 'claim_coaching_model_probe_v2') {
        return settle({ data: { kind: 'claimed', lease: { state: { model: leaseModel, revision: 1 }, token: lease, deadlineMs: Date.now() + 30_000 } }, error: null });
      }
      if (name === 'finish_coaching_model_probe_v2') promoteTo = data.p_promote_to;
      if (name.includes('coaching_fallback')) {
        fallbackRpcs.push([name, data]);
        return settle(name === 'read_coaching_fallback_state_v1'
          ? { data: { ranking: [hydrogen], month_used_nano_usd: monthUsed, override: { id: overrideId, provider: 'anthropic_claude',
            model: 'claude-sonnet-5-5', preferred_model: preferred, expires_at: expiresAt } }, error: null }
          : { data: true, error: null });
      }
      return settle({ data: true, error: null });
    },
    from: (table: string) => {
      if (table === 'coaching_model_pin') return noPin();
      const q = { select: () => q, eq: () => q, abortSignal: () => q,
        maybeSingle: async () => ({ data: { model: contract.model, revision: 2, checked: true, verified: true, probe_deadline: null,
          last_check_outcome: 'healthy' }, error: null }) };
      return q;
    },
  };
  const run = async (fallback: Parameters<typeof handler>[6], operation = 'admin_model_check') => {
    fallbackRpcs.length = 0;
    probed.length = 0;
    promoteTo = null;
    const response = await handler(new Request('http://localhost/functions/v1/get-ai-suggestions', {
      method: 'POST', headers: { 'x-ops-coaching-check-token': acceptedKey }, body: JSON.stringify({ operation }),
    }), (() => { throw Error('ordinary path reached'); }) as Parameters<typeof handler>[1],
    (() => service) as unknown as NonNullable<Parameters<typeof handler>[2]>, () => true,
    { readbackKey: () => undefined, adminKey: () => acceptedKey, providerKey: () => 'test-key' }, INCUMBENT_DEFAULT, fallback);
    return { status: response.status, body: await response.json(), rpcs: fallbackRpcs.map(([name, data]) => [name, data]), probed: [...probed], promoteTo };
  };
  const on = { enabled: () => true, plan: () => plan };
  const off = { enabled: () => false, plan: () => plan };
  const expectedFallback = (used: number, capReached: boolean) => ({ mode: 'auto', claude: 'claude-sonnet-5-5', order: 'selected_gemini>claude>other_gemini',
    capNanoUsd: 5_000_000_000, overrideMaxMinutes: 10, stateReadable: true, monthUsedNanoUsd: used, capReached,
    override: { provider: 'anthropic_claude', model: 'claude-sonnet-5-5', preferredModel: contract.model, expiresAt } });
  try {
    // The preferred Gemini passes: the override ends at once; no discovery, so no ranking write. Sam on #2059: the clear names the
    // override seen when the check started and the Gemini that passed, so it can end only that override, and only as its proof.
    statuses = {};
    preferred = contract.model;
    const healthy = await run(on);
    assert.equal(healthy.body.outcome, 'healthy');
    assert.deepEqual(healthy.rpcs.filter(([n]) => n !== 'read_coaching_fallback_state_v1'),
      [['clear_coaching_fallback_override_v1', { p_override_id: overrideId, p_reason: 'readiness_healthy', p_recovered_model: contract.model }]]);
    assert.deepEqual(healthy.body.state.fallback, expectedFallback(1_000_000_000, false));
    // Sam on #2059: the preferred Gemini fails and discovery promotes ANOTHER: the ranking is kept for the third hop, but the
    // override stays — only the Gemini it waits for may end it early (its own 10 minutes still bound it).
    statuses = { [contract.model]: 503 };
    const promoted = await run(on);
    assert.equal(promoted.body.outcome, 'promoted');
    const writes = promoted.rpcs.filter(([n]) => n !== 'read_coaching_fallback_state_v1');
    assert.deepEqual(writes.map(([n]) => n), ['record_coaching_fallback_ranking_v1']);
    assert.deepEqual((writes[0][1] as { p_models: string[] }).p_models.toSorted(), [contract.model, hydrogen].toSorted());
    // The same promotion when the override waits for the Gemini that was promoted: that is its proof, so it ends.
    preferred = hydrogen;
    const recovered = await run(on);
    assert.equal(recovered.body.outcome, 'promoted');
    assert.deepEqual(recovered.rpcs.filter(([n]) => n === 'clear_coaching_fallback_override_v1'),
      [['clear_coaching_fallback_override_v1', { p_override_id: overrideId, p_reason: 'readiness_promoted', p_recovered_model: hydrogen }]]);
    // Sam on #2059 (second review): readiness had promoted ANOTHER Gemini (leased: hydrogen) while the Claude override still waits
    // for the one it replaced (contract.model). Until now a healthy hydrogen ended every check without ever probing that Gemini,
    // so it could not end the override however soon it recovered. Each check now probes the Gemini the override waits for first.
    leaseModel = hydrogen;
    preferred = contract.model;
    // Still down: it is probed, then the leased Gemini is checked as before. Hydrogen's pass proves nothing about the Gemini the
    // override waits for, so the override stays and the selection stays on hydrogen.
    statuses = { [contract.model]: 503 };
    const stillDown = await run(on);
    assert.deepEqual([stillDown.body.outcome, stillDown.probed, stillDown.promoteTo], ['healthy', [contract.model, hydrogen], null]);
    assert.equal(stillDown.rpcs.some(([n]) => n === 'clear_coaching_fallback_override_v1'), false);
    // It recovers: probed first, its own pass switches the selection back to it and ends that override (by id, naming it).
    statuses = {};
    const back = await run(on);
    assert.deepEqual([back.body.outcome, back.probed, back.promoteTo], ['promoted', [contract.model], contract.model]);
    assert.deepEqual(back.rpcs.filter(([n]) => n === 'clear_coaching_fallback_override_v1'),
      [['clear_coaching_fallback_override_v1', { p_override_id: overrideId, p_reason: 'readiness_promoted', p_recovered_model: contract.model }]]);
    // Control, switch off: the same lease with nothing to wait for probes only the leased Gemini, exactly as before.
    const offLeased = await run(off);
    assert.deepEqual([offLeased.body.outcome, offLeased.probed, offLeased.promoteTo, offLeased.rpcs], ['healthy', [hydrogen], null, []]);
    leaseModel = contract.model;
    // Nothing passes: the override stays (only a PASSING check ends it early; its own 10 minutes still bound it).
    statuses = { [contract.model]: 503, [hydrogen]: 503 };
    const down = await run(on);
    assert.notEqual(down.body.outcome, 'healthy');
    assert.notEqual(down.body.outcome, 'promoted');
    assert.equal(down.rpcs.some(([n]) => n === 'clear_coaching_fallback_override_v1'), false);
    // Ops: a cap that cannot cover one more typical call reads as reached; the passive readback shows the same state.
    statuses = {};
    monthUsed = 4_999_990_000;
    const passive = await run(on, 'admin_model_readback');
    assert.deepEqual(passive.body.state.fallback, expectedFallback(4_999_990_000, true));
    assert.deepEqual(passive.rpcs.map(([n]) => n), ['read_coaching_fallback_state_v1'], 'a passive readback writes nothing');
    // Control — switch off: the same checks make no fallback read or write and the readback carries no fallback field.
    for (const [operation, codes] of [['admin_model_check', {}], ['admin_model_check', { [contract.model]: 503 }], ['admin_model_readback', {}]] as const) {
      statuses = { ...codes };
      const r = await run(off, operation);
      assert.deepEqual(r.rpcs, [], operation);
      assert.equal('fallback' in (r.body.state ?? {}), false, operation);
    }
  } finally {
    globalThis.fetch = savedFetch;
  }
});
