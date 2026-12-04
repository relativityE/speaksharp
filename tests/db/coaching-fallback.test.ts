// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { beforeAll, it } from 'vitest';

/**
 * PO 2026-12-04 (coaching fallback plan v2): the Auto-mode migration, against the ACTUAL migration file.
 *  - the override accepts only an approved Claude pair, one row, at most 10 minutes; setting never extends a live override;
 *    clearing ends it; an expired override reads as none;
 *  - readiness's ranking keeps 1 to 16 distinct Gemini ids;
 *  - the monthly cap: reservations never exceed the cap the request names; idempotent per attempt; settlement records actual
 *    usage once; unknown usage keeps counting at its reservation; last month's spend does not count (resets on the 1st, UTC);
 *  - the Edge principal can only READ the tables (despite inherited default privileges) and EXECUTE the functions; clients
 *    can do neither.
 * Two-session contention (two reservations racing for the last room under the cap) is proved natively in
 * coaching-fallback-realpg.test.mjs, which WASM cannot do.
 */
const MIGRATION = 'backend/supabase/migrations/20261204120000_coaching_fallback.sql';
const REQ = '33333333-3333-4333-8333-333333333333';
const A = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const DOLLAR = 1_000_000_000; // nano-USD
const TABLES = ['coaching_fallback_override', 'coaching_fallback_state', 'coaching_fallback_months', 'coaching_fallback_attempts'];
// The cap assertions compare against the current UTC month's row, so the test must run inside one month. PGlite's now() reads
// this process's clock. Before the test starts, at least its whole time limit (plus a margin) must remain before the month turns;
// within that of 00:00 UTC on the 1st, wait until the month has turned (at most once a month, for under 40 s).
const TEST_MS = 30_000; // the configured testTimeout, stated here so the guard below can rely on it
const ONE_MONTH_MS = TEST_MS + 5_000;
const msLeftInUtcMonth = (now = Date.now()) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - now;
};
beforeAll(async () => {
  for (let left = msLeftInUtcMonth(); left < ONE_MONTH_MS; left = msLeftInUtcMonth()) {
    await new Promise(resolve => setTimeout(resolve, left + 1_000));
  }
}, ONE_MONTH_MS + 10_000);

it('coaching fallback migration: override, ranking and monthly Claude cap, fail closed', async () => {
  const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
  const bytes = await readFile(MIGRATION);
  const migration = bytes.toString('utf8');
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      -- The real chain's 20251219150000 grants service_role ALL on every NEW table by default.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`);
    await pg.exec(migration);
    const one = async <T,>(sql: string, values: unknown[] = []) => (await pg.query<T>(sql, values)).rows[0];
    const state = async () => (await one<{ v: Record<string, unknown> }>('SELECT public.read_coaching_fallback_state_v1() AS v'))!.v;

    // 1. Access: clients can neither read the tables nor call the functions; the Edge may only READ the tables.
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      for (const table of TABLES) await assert.rejects(pg.query(`SELECT * FROM public.${table}`), /permission denied/, `${role} ${table}`);
      await assert.rejects(pg.query('SELECT public.read_coaching_fallback_state_v1()'), /permission denied/, `${role} read`);
      await assert.rejects(pg.query(`SELECT public.reserve_coaching_fallback_spend_v1($1, $2, 'anthropic_claude', 'claude-sonnet-5-5', 1, 1)`, [A(1), REQ]),
        /permission denied/, `${role} reserve`);
      await assert.rejects(pg.query(`SELECT public.set_coaching_fallback_override_v1('anthropic_claude', 'claude-sonnet-5-5', 'gemini-3.6-flash', 'provider_429', 600000)`),
        /permission denied/, `${role} set`);
      await pg.exec('RESET ROLE');
    }
    await pg.exec('SET ROLE service_role');
    for (const table of TABLES) {
      await pg.query(`SELECT * FROM public.${table}`);
      await assert.rejects(pg.exec(`DELETE FROM public.${table}`), /permission denied/, `${table} delete`);
      await assert.rejects(pg.exec(`TRUNCATE public.${table}`), /permission denied/, `${table} truncate`);
      await assert.rejects(pg.exec(`UPDATE public.${table} SET ${table === 'coaching_fallback_months' ? 'month = month'
        : table === 'coaching_fallback_attempts' ? 'attempt_id = attempt_id' : 'singleton = singleton'}`), /permission denied/, `${table} update`);
    }
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_fallback_override (provider, model, preferred_model, reason, expires_at)
      VALUES ('anthropic_claude', 'claude-sonnet-5-5', 'gemini-3.6-flash', 'provider_429', now() + interval '1 minute')`), /permission denied/,
      'the Edge cannot write an override except through the function');
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_fallback_months (month) VALUES ('2026-11-01')`), /permission denied/, 'the Edge cannot add a month');

    // 2. The override (as the Edge would call it): approved pairs only, never extended, cleared on demand.
    const set = async (model = 'claude-sonnet-5-5', ttl = 600_000, provider = 'anthropic_claude', preferred = 'gemini-3.6-flash') =>
      (await one<{ v: boolean }>('SELECT public.set_coaching_fallback_override_v1($1, $2, $3, $4, $5) AS v', [provider, model, preferred, 'provider_429', ttl]))!.v;
    // Sam on #2059: a clear names the override it saw (its id); a readiness clear also names the Gemini that passed.
    const clear = async (id: string | null, reason: string, recovered: string | null = null) => (await one<{ v: boolean }>(
      'SELECT public.clear_coaching_fallback_override_v1($1, $2, $3) AS v', [id, reason, recovered]))!.v;
    const live = async () => (await state()).override as Record<string, string> | null;
    assert.deepEqual(await state(), { override: null, ranking: [], month: (await state()).month, month_used_nano_usd: 0, last_override_set_at: null,
      last_override_reason: null, last_override_cleared_at: null, last_clear_reason: null });
    await assert.rejects(set('claude-opus-5-5'), /check constraint/, 'an unapproved Claude model');
    await assert.rejects(set('gemini-3.6-flash', 600_000, 'google_gemini'), /check constraint/, 'a Gemini pair is not an override');
    await assert.rejects(set('claude-sonnet-5-5', 600_000, 'anthropic_claude', 'claude-sonnet-5-5'), /check constraint/, 'the preferred model is a Gemini');
    await assert.rejects(set('claude-sonnet-5-5', 600_001), /invalid coaching fallback override/, 'more than 10 minutes');
    await assert.rejects(set('claude-sonnet-5-5', 0), /invalid coaching fallback override/);
    assert.equal(await set(), true);
    const first = (await live())!;
    assert.deepEqual([first.provider, first.model, first.preferred_model, first.reason], ['anthropic_claude', 'claude-sonnet-5-5', 'gemini-3.6-flash', 'provider_429']);
    assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'every override names its id');
    assert.equal(Date.parse(first.expires_at) - Date.parse(first.set_at), 600_000);
    assert.equal(await set('claude-haiku-5-5', 60_000), false, 'a live override is never replaced or extended');
    assert.deepEqual((await state()).override, first);
    assert.equal(await clear(first.id, 'claude_failed'), true);
    const cleared = await state();
    assert.equal(cleared.override, null);
    assert.equal(cleared.last_clear_reason, 'claude_failed');
    assert.equal(cleared.last_override_reason, 'provider_429');
    assert.equal(await clear(first.id, 'readiness_healthy', 'gemini-3.6-flash'), false, 'nothing to clear');
    assert.equal((await state()).last_clear_reason, 'claude_failed', 'a no-op clear changes nothing');
    await assert.rejects(clear(first.id, 'Not A Reason!'), /invalid coaching fallback override clear/);
    await assert.rejects(clear(null, 'claude_failed'), /invalid coaching fallback override clear/, 'a clear must name the override it saw');
    await assert.rejects(clear(first.id, 'readiness_healthy'), /invalid coaching fallback override clear/, 'readiness must name the Gemini that passed');
    await assert.rejects(clear(first.id, 'claude_failed', 'gemini-3.6-flash'), /invalid coaching fallback override clear/,
      'only a readiness clear names a recovered Gemini');
    await assert.rejects(clear(first.id, 'readiness_healthy', 'claude-sonnet-5-5'), /invalid coaching fallback override clear/);
    // Sam on #2059: a STALE clear — from a request or check that saw an earlier override — never ends a newer one.
    assert.equal(await set(), true);
    const newer = (await live())!;
    assert.notEqual(newer.id, first.id);
    assert.equal(await clear(first.id, 'claude_failed'), false, 'the override that request saw is gone');
    assert.equal(await clear(first.id, 'readiness_healthy', 'gemini-3.6-flash'), false);
    assert.deepEqual(await live(), newer, 'the newer override is untouched');
    // Sam on #2059: readiness ends an override only with proof that ITS preferred Gemini recovered — another Gemini passing is not.
    assert.equal(await clear(newer.id, 'readiness_promoted', 'gemini-4-hydrogen'), false);
    assert.deepEqual(await live(), newer, 'a different Gemini passing leaves the override in place');
    assert.equal((await state()).last_clear_reason, 'claude_failed');
    assert.equal(await clear(newer.id, 'readiness_healthy', 'gemini-3.6-flash'), true, 'its own preferred Gemini passing ends it');
    assert.equal((await state()).override, null);
    assert.equal((await state()).last_clear_reason, 'readiness_healthy');
    // An expired override reads as none, a new move may start a fresh one, and clearing an expired row reports nothing cleared.
    assert.equal(await set(), true);
    await pg.exec('RESET ROLE');
    await assert.rejects(pg.exec(`UPDATE public.coaching_fallback_override SET expires_at = set_at + interval '11 minutes'`), /check constraint/,
      'the table itself refuses more than 10 minutes');
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_fallback_override (singleton, provider, model, preferred_model, reason, expires_at)
      VALUES (false, 'anthropic_claude', 'claude-sonnet-5-5', 'gemini-3.6-flash', 'x', now() + interval '1 minute')`), /check constraint/, 'one row only');
    await pg.exec(`UPDATE public.coaching_fallback_override SET set_at = now() - interval '9 minutes', expires_at = now() - interval '1 second'`);
    await pg.exec('SET ROLE service_role');
    assert.equal((await state()).override, null, 'an expired override reads as none');
    assert.equal(await set('claude-haiku-5-5', 120_000), true, 'an expired override does not block a new one');
    assert.equal(((await state()).override as Record<string, string>).model, 'claude-haiku-5-5');
    await pg.exec('RESET ROLE');
    const expiring = (await pg.query<{ id: string }>('SELECT id::text AS id FROM public.coaching_fallback_override')).rows[0].id;
    await pg.exec(`UPDATE public.coaching_fallback_override SET set_at = now() - interval '9 minutes', expires_at = now() - interval '1 second'`);
    await pg.exec('SET ROLE service_role');
    assert.equal(await clear(expiring, 'readiness_promoted', 'gemini-3.6-flash'), false, 'an expired override is removed but was not live');
    assert.equal(Number((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.coaching_fallback_override'))!.n), 0);

    // 3. Readiness's ranking: 1 to 16 distinct Gemini ids, replacing the previous one.
    const rank = (models: string[]) => one<{ v: boolean }>('SELECT public.record_coaching_fallback_ranking_v1($1) AS v', [models]);
    assert.equal((await rank(['gemini-3.6-flash', 'gemini-4-hydrogen']))!.v, true);
    assert.deepEqual((await state()).ranking, ['gemini-3.6-flash', 'gemini-4-hydrogen']);
    assert.equal((await rank(['gemini-4-hydrogen']))!.v, true);
    assert.deepEqual((await state()).ranking, ['gemini-4-hydrogen']);
    for (const bad of [[], ['claude-sonnet-5-5'], ['gemini-a', 'gemini-a'], Array.from({ length: 17 }, (_, i) => `gemini-${i}`), ['gemini-a; drop']]) {
      await assert.rejects(rank(bad), /invalid coaching fallback ranking/, JSON.stringify(bad));
    }
    assert.deepEqual((await state()).ranking, ['gemini-4-hydrogen'], 'a refused ranking changes nothing');

    // 4. The monthly cap. Every outbound Claude attempt reserves first against the cap the request names.
    let n = 0;
    const reserve = async (nano: number, o: { cap?: number; attempt?: string; model?: string; provider?: string } = {}) => (await one<{ v: Record<string, unknown> }>(
      'SELECT public.reserve_coaching_fallback_spend_v1($1, $2, $3, $4, $5, $6) AS v',
      [o.attempt ?? A(100 + ++n), REQ, o.provider ?? 'anthropic_claude', o.model ?? 'claude-sonnet-5-5', o.cap ?? DOLLAR, nano]))!.v;
    const settle = async (attempt: string, tokens: [number, number] | null, nano: number | null, cause = 'answered') => (await one<{ v: boolean }>(
      `SELECT public.settle_coaching_fallback_spend_v1($1, 'req_011CTest', $2, $3, $4, 0, 0, $5) AS v`,
      [attempt, cause, tokens?.[0] ?? null, tokens?.[1] ?? null, nano]))!.v;
    const used = async () => Number((await state()).month_used_nano_usd);
    const firstAttempt = A(1);
    assert.deepEqual(await reserve(0.4 * DOLLAR, { attempt: firstAttempt }), { reserved: true, remaining_nano_usd: 0.6 * DOLLAR });
    assert.deepEqual(await reserve(0.1 * DOLLAR, { model: 'claude-haiku-5-5' }), { reserved: true, remaining_nano_usd: 0.5 * DOLLAR });
    assert.deepEqual(await reserve(1_000, { attempt: firstAttempt }), { reserved: false, reason: 'already_reserved' }, 'a replay never authorizes a send');
    assert.deepEqual(await reserve(0.6 * DOLLAR), { reserved: false, reason: 'cap_reached', month_used_nano_usd: 0.5 * DOLLAR });
    assert.equal(await used(), 0.5 * DOLLAR, 'a refused reservation reserves nothing');
    // A lower cap (the reviewed config value was revised down) applies to the same month's spend at once.
    assert.deepEqual(await reserve(1, { cap: 0.5 * DOLLAR }), { reserved: false, reason: 'cap_reached', month_used_nano_usd: 0.5 * DOLLAR });
    // Settlement records actual usage once; the freed room can then be reserved.
    assert.equal(await settle(firstAttempt, [1500, 400], 7_000_000), true);
    assert.equal(await settle(firstAttempt, [9, 9], 9), false, 'settles once');
    assert.equal(await used(), 7_000_000 + 0.1 * DOLLAR);
    const late = A(2);
    assert.equal((await reserve(0.6 * DOLLAR, { attempt: late })).reserved, true);
    // Unknown usage (a timeout after send, an unreadable body): unsettled, keeps its reservation, request id and cause.
    assert.equal(await settle(late, null, null, 'timeout'), true);
    assert.deepEqual(await one('SELECT state, cause, provider_request_id, input_tokens FROM public.coaching_fallback_attempts WHERE attempt_id = $1', [late]),
      { state: 'unsettled', cause: 'timeout', provider_request_id: 'req_011CTest', input_tokens: null });
    assert.equal(await used(), 7_000_000 + 0.7 * DOLLAR);
    // Sam on #2059: a reservation whose call was never sent (too little of the 45 s left once it answered) is released at zero.
    const unsent = A(3);
    assert.equal((await reserve(0.2 * DOLLAR, { attempt: unsent })).reserved, true);
    assert.equal(await used(), 7_000_000 + 0.9 * DOLLAR);
    assert.equal(await settle(unsent, [0, 0], 0, 'not_sent'), true);
    assert.deepEqual(await one('SELECT state, cause, settled_nano_usd::int AS settled FROM public.coaching_fallback_attempts WHERE attempt_id = $1', [unsent]),
      { state: 'settled', cause: 'not_sent', settled: 0 });
    assert.equal(await used(), 7_000_000 + 0.7 * DOLLAR, 'its room is free again');
    const guessed = A(4);
    assert.equal((await reserve(0.2 * DOLLAR, { attempt: guessed })).reserved, true);
    await assert.rejects(settle(guessed, [10, 10], 5, 'not_sent'), /check constraint/, 'a call never sent is released at exactly zero');
    assert.equal(await settle(guessed, [0, 0], 0, 'not_sent'), true);
    for (const [why, o, nano] of [['zero reservation', {}, 0], ['a Gemini provider', { provider: 'google_gemini' }, 1],
      ['an unapproved model', { model: 'claude-opus-5-5' }, 1], ['a zero cap', { cap: 0 }, 1], ['a cap above $100', { cap: 100 * DOLLAR + 1 }, 1]] as const) {
      await assert.rejects(reserve(nano, o), /invalid coaching fallback reservation/, why);
    }
    assert.equal(await settle(A(999), [1, 1], 1), false, 'an unknown attempt settles nothing');

    // 5. The cap resets on the 1st (UTC): last month's spend does not count against this month.
    await pg.exec('RESET ROLE');
    await pg.exec(`INSERT INTO public.coaching_fallback_months (month) VALUES ((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month')::date);
      INSERT INTO public.coaching_fallback_attempts (attempt_id, month, provider, model, request_id, cap_nano_usd, reserved_nano_usd)
      VALUES ('${A(50)}', (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month')::date, 'anthropic_claude', 'claude-sonnet-5-5', '${REQ}', ${5 * DOLLAR}, ${5 * DOLLAR})`);
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_fallback_months (month) VALUES ('2026-12-04')`), /check constraint/, 'a month starts on the 1st');
    await pg.exec('SET ROLE service_role');
    assert.equal(await used(), 7_000_000 + 0.7 * DOLLAR, 'last month is not this month');
    assert.equal((await reserve(0.2 * DOLLAR)).reserved, true, 'this month still has room');
  } finally {
    await pg.close();
  }

  // Execution-evidence witness (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS): written only when the quality run
  // binds this consumer, naming the exact migration bytes that ran.
  const beforeSha256 = sha(bytes);
  const afterSha256 = sha(await readFile(MIGRATION));
  assert.equal(afterSha256, beforeSha256);
  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
  if (binding?.sql) await writeFile(binding.sql.witnessFile, JSON.stringify({
    schemaVersion: 1, phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
    consumer: 'tests/db/coaching-fallback.test.ts',
    consumed: [{ file: MIGRATION, sha256: beforeSha256, beforeSha256, afterSha256 }],
  }));
}, TEST_MS);
