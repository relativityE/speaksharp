// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { it } from 'vitest';

/**
 * PO 2026-11-29 (Claude adapter PR): the provider migration, against the ACTUAL migration files.
 *  - the authority receipt persists `anthropic_claude` (and nothing else new); the writer's body is the reviewed one except that check;
 *  - the serving pin accepts only an approved (provider, model) pair, one row, service-role read only;
 *  - the one-time grant: no grant → refused; reservations never exceed the grant; idempotent per attempt; settlement records
 *    actual usage once; unknown usage keeps counting at the reserved amount; an expired grant reserves nothing.
 */
const RECEIPT = 'backend/supabase/migrations/20260910193000_ai_suggestion_authority_receipt.sql';
const MIGRATION = 'backend/supabase/migrations/20261129230000_claude_provider.sql';
const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const REQ = '33333333-3333-4333-8333-333333333333';
const A = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const DOLLAR = 1_000_000_000; // nano-USD

const writerBody = (sql: string) => {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.persist_ai_suggestion_with_authority_v1(');
  const end = sql.indexOf('$$;', start);
  assert.ok(start >= 0 && end > start, 'writer present');
  return sql.slice(start, end + 3);
};

it('Claude provider migration: receipt, pin and one-time grant, fail closed', async () => {
  const bytes = await readFile(MIGRATION);
  const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
  const receipt = await readFile(RECEIPT, 'utf8');
  const migration = bytes.toString('utf8');

  // The writer changes in exactly one place: the provider check.
  const before = writerBody(receipt).replace("IF p_provider <> 'google_gemini'", 'IF <provider check>');
  const after = writerBody(migration).replace("IF p_provider IS NULL OR p_provider NOT IN ('google_gemini', 'anthropic_claude')", 'IF <provider check>');
  assert.equal(after, before, 'the reviewed writer body is unchanged except the provider check');

  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.user_profiles (id uuid PRIMARY KEY);
      CREATE TABLE public.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.user_profiles(id), ai_suggestions jsonb,
        title text, duration integer, total_words integer, filler_words jsonb, custom_words jsonb, accuracy numeric, ground_truth text,
        transcript text, clarity_score numeric, wpm numeric, status text, status_reason text, pause_metrics jsonb, transcript_state text,
        updated_at timestamptz);
      CREATE TABLE public.ai_suggestion_usage_daily (user_id uuid NOT NULL REFERENCES public.user_profiles(id), usage_date date NOT NULL,
        request_count integer NOT NULL, PRIMARY KEY (user_id, usage_date));
      INSERT INTO public.user_profiles VALUES ('${USER}');
      INSERT INTO public.sessions (id, user_id) VALUES ('${SESSION}', '${USER}');
      INSERT INTO public.ai_suggestion_usage_daily VALUES ('${USER}', '2026-11-29', 2);
      GRANT SELECT, UPDATE ON public.sessions TO service_role; GRANT UPDATE ON public.sessions TO authenticated;
      GRANT SELECT ON public.user_profiles, public.ai_suggestion_usage_daily TO service_role;
      -- Codex P1 on #2018: the real chain's 20251219150000 grants service_role ALL on every NEW table by default.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`);
    await pg.exec(receipt);
    await pg.exec(migration);
    const one = async <T,>(sql: string, values: unknown[] = []) => (await pg.query<T>(sql, values)).rows[0];
    const persist = (provider: string, n: number) => pg.query(`SELECT public.persist_ai_suggestion_with_authority_v1($1, $2,
      '{"what_worked":"a","what_to_try_next":"b"}'::jsonb, $3, 'claude-sonnet-5-5', 'user_utc_day', '2026-11-29', 5, $4)`, [SESSION, USER, provider, n]);

    // 1. Receipts: Claude persists; any other provider is refused by the writer AND by the table.
    await persist('anthropic_claude', 1);
    assert.equal((await one<{ provider: string }>('SELECT provider FROM public.ai_suggestion_authority_receipts'))?.provider, 'anthropic_claude');
    await persist('google_gemini', 2);
    await assert.rejects(persist('openai', 2), /invalid AI suggestion authority receipt/);
    await assert.rejects(pg.exec(`UPDATE public.ai_suggestion_authority_receipts SET provider = 'openai'`), /check constraint/);

    // 2. Pin: only approved pairs, one row, clients cannot touch it, the service role can only read it.
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('anthropic_claude', 'claude-opus-5-5', 'exp-a')`), /check constraint/);
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('google_gemini', 'claude-sonnet-5-5', 'exp-a')`), /check constraint/);
    await pg.exec(`INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('anthropic_claude', 'claude-haiku-5-5', 'exp-a')`);
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('anthropic_claude', 'claude-sonnet-5-5', 'exp-b')`), /duplicate key/);
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      for (const table of ['coaching_model_pin', 'provider_spend_grants', 'provider_spend_attempts']) {
        await assert.rejects(pg.query(`SELECT * FROM public.${table}`), /permission denied/, `${role} ${table}`);
      }
      await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, $2, '1-1', 'J3.b', $3, 'anthropic_claude', 'claude-sonnet-5-5', $4, 1)`, [A(9), A(9), USER, REQ]), /permission denied/);
      await pg.exec('RESET ROLE');
    }
    await pg.exec('SET ROLE service_role');
    assert.equal((await one<{ model: string }>('SELECT model FROM public.coaching_model_pin'))?.model, 'claude-haiku-5-5');
    await assert.rejects(pg.exec(`UPDATE public.coaching_model_pin SET model = 'claude-sonnet-5-5'`), /permission denied/, 'pin changes are not an Edge capability');
    // Despite the inherited default privileges, the Edge principal can only READ the pin, grants and ledger.
    await assert.rejects(pg.exec(`DELETE FROM public.coaching_model_pin`), /permission denied/, 'pin delete');
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('anthropic_claude', 'claude-sonnet-5-5', 'exp-b')`), /permission denied/, 'pin insert');
    for (const table of ['provider_spend_grants', 'provider_spend_grant_runs', 'provider_spend_attempts']) {
      await assert.rejects(pg.exec(`UPDATE public.${table} SET grant_id = grant_id`), /permission denied/, `${table} update`);
      await assert.rejects(pg.exec(`DELETE FROM public.${table}`), /permission denied/, `${table} delete`);
      await assert.rejects(pg.exec(`TRUNCATE public.${table}`), /permission denied/, `${table} truncate`);
    }
    await assert.rejects(pg.exec(`INSERT INTO public.provider_spend_grants (experiment_id, provider, model, max_runs, journeys, amount_nano_usd, expires_at) VALUES ('exp-z', 'anthropic_claude', 'claude-sonnet-5-5', 2, '{J3.b,J1.b}', 1, now() + interval '1 day')`), /permission denied/, 'the Edge cannot grant itself money');

    // 3. Spend (Sam on #2018): a reservation names its grant, run and owner; there is no search across grants.
    const RUN_J3B = '46300000001-1', RUN_J1B = '46300000002-1', RUN_OTHER = '46300000003-1';
    const OWNER_J3B = USER, OWNER_J1B = '55555555-5555-4555-8555-555555555555';
    let n = 0;
    const reserve = async (grantId: string, nano: number, o: { run?: string; journey?: string; owner?: string; model?: string; attempt?: string } = {}) => (await one<{ v: Record<string, unknown> }>(
      `SELECT public.reserve_provider_spend_v1($1, $2, $3, $4, $5, 'anthropic_claude', $6, $7, $8) AS v`,
      [o.attempt ?? A(100 + ++n), grantId, o.run ?? RUN_J3B, o.journey ?? (o.run === RUN_J1B ? 'J1.b' : 'J3.b'), o.owner ?? OWNER_J3B, o.model ?? 'claude-sonnet-5-5', REQ, nano]))!.v;
    const settle = async (attempt: string, tokens: [number, number] | null, nano: number | null, cause = 'answered') => (await one<{ v: boolean }>(
      `SELECT public.settle_provider_spend_v1($1, 'req_011CTest', $2, $3, $4, 0, 0, $5) AS v`,
      [attempt, cause, tokens?.[0] ?? null, tokens?.[1] ?? null, nano]))!.v;
    const MISSING = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    assert.deepEqual(await reserve(MISSING, DOLLAR / 10), { reserved: false, reason: 'no_grant' });
    await pg.exec('RESET ROLE');
    let g = 0;
    const newGrant = async (amount: number, maxRuns = 2, model = 'claude-sonnet-5-5') => (await one<{ grant_id: string }>(
      `INSERT INTO public.provider_spend_grants (experiment_id, provider, model, max_runs, journeys, amount_nano_usd, expires_at)
       VALUES ($1, 'anthropic_claude', $2, $3, $4, $5, now() + interval '7 days') RETURNING grant_id`,
      [`test-grant-${++g}`, model, maxRuns, maxRuns === 2 ? ['J3.b', 'J1.b'] : ['J3.b'], amount]))!.grant_id;
    const grant = await newGrant(DOLLAR);
    const other = await newGrant(DOLLAR); // a second grant with room: must never be drawn by a request naming the first
    await pg.exec('SET ROLE service_role');
    const used = async (g = grant) => Number((await one<{ v: string }>('SELECT public.provider_spend_used_v1($1) AS v', [g]))!.v);

    // One grant shared by the two intended runs, each bound to its owner on first use.
    const first = A(1);
    assert.equal((await reserve(grant, 0.4 * DOLLAR, { attempt: first })).reserved, true);
    assert.equal((await reserve(grant, 0.1 * DOLLAR, { run: RUN_J1B, owner: OWNER_J1B })).reserved, true);
    // A third run, the same run under another owner, the wrong model or a replayed attempt are refused — and send nothing.
    assert.deepEqual(await reserve(grant, 1_000, { run: RUN_OTHER, owner: OWNER_J1B }), { reserved: false, reason: 'run_not_authorized' });
    // Sam on #2018 5ab49cf4: a duplicate J3.b (a new run in the J3.b slot), a journey outside the grant's slots, and one run
    // claiming the other slot are all refused.
    assert.deepEqual(await reserve(grant, 1_000, { run: RUN_OTHER, journey: 'J3.b', owner: OWNER_J3B }), { reserved: false, reason: 'run_not_authorized' }, 'duplicate J3.b');
    assert.deepEqual(await reserve(grant, 1_000, { run: RUN_OTHER, journey: 'J3.a' }), { reserved: false, reason: 'run_not_authorized' }, 'unrelated journey');
    assert.deepEqual(await reserve(grant, 1_000, { run: RUN_J3B, journey: 'J1.b' }), { reserved: false, reason: 'run_not_authorized' }, 'one run, two slots');
    assert.deepEqual(await reserve(grant, 1_000, { run: RUN_J3B, owner: OWNER_J1B }), { reserved: false, reason: 'run_not_authorized' });
    assert.deepEqual(await reserve(grant, 1_000, { model: 'claude-haiku-5-5' }), { reserved: false, reason: 'wrong_model' });
    assert.deepEqual(await reserve(grant, 1_000, { attempt: first }), { reserved: false, reason: 'already_reserved' }, 'a replay never authorizes a send');
    // Hard cap: the grant never over-commits, and nothing spills into the other grant.
    assert.deepEqual(await reserve(grant, 0.6 * DOLLAR), { reserved: false, reason: 'exhausted' });
    assert.equal(await used(other), 0, 'no spillover into another grant');
    assert.equal(await used(), 0.5 * DOLLAR);
    // Settlement records actual usage once; the freed room can then be reserved.
    assert.equal(await settle(first, [1500, 400], 7_000_000), true);
    assert.equal(await settle(first, [9, 9], 9), false, 'settles once');
    assert.equal(await used(), 7_000_000 + 0.1 * DOLLAR);
    const late = A(2);
    assert.equal((await reserve(grant, 0.6 * DOLLAR, { attempt: late })).reserved, true);
    // Unknown usage (a timeout after send, a stalled body, an error body): unsettled, keeps its reservation, request id and cause.
    assert.equal(await settle(late, null, null, 'timeout'), true);
    const row = await one<Record<string, unknown>>('SELECT state, cause, provider_request_id, input_tokens, run_id, journey, user_id FROM public.provider_spend_attempts WHERE attempt_id = $1', [late]);
    assert.deepEqual(row, { state: 'unsettled', cause: 'timeout', provider_request_id: 'req_011CTest', input_tokens: null, run_id: RUN_J3B, journey: 'J3.b', user_id: OWNER_J3B });
    assert.equal(await used(), 7_000_000 + 0.7 * DOLLAR);
    const report = (await pg.query<{ attempt_id: string; run_id: string; state: string }>('SELECT attempt_id, run_id, state FROM public.read_provider_spend_v1($1)', [grant])).rows;
    assert.deepEqual(report.map((r) => [r.run_id, r.state]).sort(), [[RUN_J1B, 'reserved'], [RUN_J3B, 'settled'], [RUN_J3B, 'unsettled']].sort());
    await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, $2, $3, 'J3.b', $4, 'anthropic_claude', 'claude-sonnet-5-5', $5, 0)`, [A(4), grant, RUN_J3B, USER, REQ]), /invalid spend reservation/);
    await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, $2, $3, 'J3.b', $4, 'google_gemini', 'claude-sonnet-5-5', $5, 1)`, [A(4), grant, RUN_J3B, USER, REQ]), /invalid spend reservation/);
    await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, $2, 'not a run', 'J3.b', $3, 'anthropic_claude', 'claude-sonnet-5-5', $4, 1)`, [A(4), grant, USER, REQ]), /invalid spend reservation/);
    // Expiry: nothing more is reserved; an attempt reserved before expiry still settles against its own row.
    const before = A(5);
    assert.equal((await reserve(grant, 1_000, { attempt: before })).reserved, true);
    await pg.exec('RESET ROLE');
    await pg.exec(`UPDATE public.provider_spend_grants SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE grant_id = '${grant}'`);
    await assert.rejects(pg.exec(`INSERT INTO public.provider_spend_grants (experiment_id, provider, model, max_runs, journeys, amount_nano_usd, expires_at) VALUES ('exp-opus', 'anthropic_claude', 'claude-opus-5-5', 2, '{J3.b,J1.b}', 1, now() + interval '1 day')`), /check constraint/, 'grants pay for an approved model only');
    await pg.exec('SET ROLE service_role');
    assert.deepEqual(await reserve(grant, 1_000), { reserved: false, reason: 'no_grant' });
    assert.equal(await settle(before, [10, 10], 500), true);
    await pg.exec('RESET ROLE');

    // 4. Setup (Sam on #2018): owner-only, atomic, idempotent on one stable experiment id; never overwrites an unrelated pin.
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await pg.exec(`SET ROLE ${role}`);
      await assert.rejects(pg.query(`SELECT public.setup_claude_test_grant_v1('claude-j3b-j1b', 'claude-sonnet-5-5')`), /permission denied/, role);
      await pg.exec('RESET ROLE');
    }
    // An unrelated pin (exp-a, Haiku) is set from part 2: the setup refuses and creates nothing.
    await assert.rejects(pg.query(`SELECT public.setup_claude_test_grant_v1('claude-j3b-j1b', 'claude-sonnet-5-5')`), /unrelated coaching model pin/);
    assert.equal((await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-j1b'`))!.n, 0);
    await pg.exec('DELETE FROM public.coaching_model_pin');
    const setup = async () => (await one<{ v: Record<string, unknown> }>(`SELECT public.setup_claude_test_grant_v1('claude-j3b-j1b', 'claude-sonnet-5-5') AS v`))!.v;
    const made = await setup();
    assert.deepEqual([made.grant_created, made.pin_created, made.model, Number(made.amount_nano_usd), made.max_runs, made.journeys], [true, true, 'claude-sonnet-5-5', DOLLAR, 2, ['J3.b', 'J1.b']]);
    // Spend some, then rerun: the SAME grant, the same expiry, spend untouched, nothing re-created.
    await pg.exec('SET ROLE service_role');
    assert.equal((await one<{ v: Record<string, unknown> }>(`SELECT public.reserve_provider_spend_v1($1, $2, $3, 'J3.b', $4, 'anthropic_claude', 'claude-sonnet-5-5', $5, 123) AS v`,
      [A(900), made.grant_id, RUN_J3B, OWNER_J3B, REQ]))!.v.reserved, true);
    await pg.exec('RESET ROLE');
    const again = await setup();
    assert.deepEqual([again.grant_id, again.expires_at, again.grant_created, again.pin_created], [made.grant_id, made.expires_at, false, false]);
    assert.equal(Number((await one<{ v: string }>('SELECT public.provider_spend_used_v1($1) AS v', [made.grant_id]))!.v), 123, 'spend is not reset');
    assert.equal((await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-j1b'`))!.n, 1);
    // The same experiment can never switch model; another experiment cannot take over the pin.
    await assert.rejects(pg.query(`SELECT public.setup_claude_test_grant_v1('claude-j3b-j1b', 'claude-haiku-5-5')`), /another model/);
    await assert.rejects(pg.query(`SELECT public.setup_claude_test_grant_v1('other-exp', 'claude-sonnet-5-5')`), /unrelated coaching model pin/);
    await assert.rejects(pg.query(`SELECT public.setup_claude_test_grant_v1('Bad Id!', 'claude-sonnet-5-5')`), /invalid Claude test setup/);

    // 5. PO 2026-11-30 (J3.b rerun): the workflow's EXACT script — one transaction that clears only the previous experiment's
    // pin, then creates the new grant and pin. The previous grant, its run slots and its spend are untouched.
    const workflow = await readFile('.github/workflows/production-release.yml', 'utf8');
    const write = workflow.slice(workflow.indexOf('result="$(printf'), workflow.indexOf('psql -XqAt -v ON_ERROR_STOP=1 -v previous='));
    const script = [...write.matchAll(/"([^"]+;)"/g)].map((m) => m[1]);
    assert.deepEqual(script.map((line) => line.split(' ')[0]), ['BEGIN;', 'DELETE', 'SELECT', 'COMMIT;'], 'exactly the reviewed four statements');
    const run = (previous: string, experiment: string) => pg.exec(script.join('\n')
      .replaceAll(":'previous'", `'${previous}'`).replaceAll(":'experiment'", `'${experiment}'`).replaceAll(":'model'", "'claude-sonnet-5-5'"));
    const pinOf = async () => (await one<{ e: string }>('SELECT experiment_id AS e FROM public.coaching_model_pin WHERE singleton'))?.e;
    await run('claude-j3b-j1b', 'claude-j3b-rerun');
    assert.equal(await pinOf(), 'claude-j3b-rerun');
    const rerun = (await one<{ g: string; n: string }>(`SELECT grant_id AS g, (SELECT count(*) FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-rerun')::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-rerun'`))!;
    assert.equal(rerun.n, 1);
    assert.notEqual(rerun.g, made.grant_id, 'a new grant');
    assert.equal(Number((await one<{ v: string }>('SELECT public.provider_spend_used_v1($1) AS v', [made.grant_id]))!.v), 123, 'previous spend untouched');
    assert.equal((await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-j1b'`))!.n, 1, 'previous grant kept');
    // Rerun of the same dispatch: idempotent, the same new grant and pin.
    await run('claude-j3b-j1b', 'claude-j3b-rerun');
    assert.equal((await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-rerun'`))!.n, 1);
    // Negative control: a pin that is NOT the previous experiment's is never cleared, and the whole transaction rolls back.
    await assert.rejects(run('claude-j3b-j1b', 'claude-j3b-third'), /unrelated coaching model pin/);
    await pg.exec('ROLLBACK').catch(() => undefined);
    assert.equal(await pinOf(), 'claude-j3b-rerun', 'the unrelated pin is untouched');
    assert.equal((await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.provider_spend_grants WHERE experiment_id = 'claude-j3b-third'`))!.n, 0, 'nothing created');
  } finally { await pg.close(); }

  const afterSha256 = sha(await readFile(MIGRATION));
  const beforeSha256 = sha(bytes);
  assert.equal(afterSha256, beforeSha256);
  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
  if (binding?.sql) await writeFile(binding.sql.witnessFile, JSON.stringify({
    schemaVersion: 1, phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
    consumer: 'tests/db/claude-provider.test.ts',
    consumed: [{ file: MIGRATION, sha256: beforeSha256, beforeSha256, afterSha256 }],
  }));
}, 30_000);
