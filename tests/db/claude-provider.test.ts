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
      GRANT SELECT ON public.user_profiles, public.ai_suggestion_usage_daily TO service_role;`);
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
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model) VALUES ('anthropic_claude', 'claude-opus-5-5')`), /check constraint/);
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model) VALUES ('google_gemini', 'claude-sonnet-5-5')`), /check constraint/);
    await pg.exec(`INSERT INTO public.coaching_model_pin (provider, model) VALUES ('anthropic_claude', 'claude-haiku-5-5')`);
    await assert.rejects(pg.exec(`INSERT INTO public.coaching_model_pin (provider, model) VALUES ('anthropic_claude', 'claude-sonnet-5-5')`), /duplicate key/);
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      for (const table of ['coaching_model_pin', 'provider_spend_grants', 'provider_spend_attempts']) {
        await assert.rejects(pg.query(`SELECT * FROM public.${table}`), /permission denied/, `${role} ${table}`);
      }
      await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, 'anthropic_claude', 'claude-sonnet-5-5', $2, 1)`, [A(9), REQ]), /permission denied/);
      await pg.exec('RESET ROLE');
    }
    await pg.exec('SET ROLE service_role');
    assert.equal((await one<{ model: string }>('SELECT model FROM public.coaching_model_pin'))?.model, 'claude-haiku-5-5');
    await assert.rejects(pg.exec(`UPDATE public.coaching_model_pin SET model = 'claude-sonnet-5-5'`), /permission denied/, 'pin changes are not an Edge capability');
    await assert.rejects(pg.exec(`INSERT INTO public.provider_spend_grants (provider, amount_nano_usd, expires_at) VALUES ('anthropic_claude', 1, now() + interval '1 day')`), /permission denied/, 'the Edge cannot grant itself money');

    // 3. Spend: no grant → refused, nothing recorded.
    const reserve = async (attempt: string, nano: number) => (await one<{ v: Record<string, unknown> }>(
      `SELECT public.reserve_provider_spend_v1($1, 'anthropic_claude', 'claude-sonnet-5-5', $2, $3) AS v`, [attempt, REQ, nano]))!.v;
    const settle = async (attempt: string, tokens: [number, number] | null, nano: number | null, cause = 'answered') => (await one<{ v: boolean }>(
      `SELECT public.settle_provider_spend_v1($1, 'req_011CTest', $2, $3, $4, 0, 0, $5) AS v`,
      [attempt, cause, tokens?.[0] ?? null, tokens?.[1] ?? null, nano]))!.v;
    assert.deepEqual(await reserve(A(1), DOLLAR / 10), { reserved: false, reason: 'no_grant' });
    await pg.exec('RESET ROLE');
    const grant = (await one<{ grant_id: string }>(`INSERT INTO public.provider_spend_grants (provider, amount_nano_usd, expires_at)
      VALUES ('anthropic_claude', ${DOLLAR}, now() + interval '7 days') RETURNING grant_id`))!.grant_id;
    await pg.exec('SET ROLE service_role');
    const used = async () => Number((await one<{ v: string }>('SELECT public.provider_spend_used_v1($1) AS v', [grant]))!.v);

    // Reservations never exceed the grant; a repeated attempt id never double counts.
    assert.equal((await reserve(A(2), 0.6 * DOLLAR)).reserved, true);
    assert.deepEqual(await reserve(A(3), 0.6 * DOLLAR), { reserved: false, reason: 'exhausted' });
    assert.equal((await reserve(A(2), 0.6 * DOLLAR)).replayed, true);
    assert.equal(await used(), 0.6 * DOLLAR);
    // Settlement records actual usage once; the freed room can then be reserved.
    assert.equal(await settle(A(2), [1500, 400], 7_000_000), true);
    assert.equal(await settle(A(2), [9, 9], 9), false, 'settles once');
    assert.equal(await used(), 7_000_000);
    assert.equal((await reserve(A(3), 0.6 * DOLLAR)).reserved, true);
    // Unknown usage (a timeout after send, a stalled body): unsettled, keeps its reservation, keeps the request id and cause.
    assert.equal(await settle(A(3), null, null, 'timeout'), true);
    const row = await one<Record<string, unknown>>('SELECT state, cause, provider_request_id, input_tokens FROM public.provider_spend_attempts WHERE attempt_id = $1', [A(3)]);
    assert.deepEqual(row, { state: 'unsettled', cause: 'timeout', provider_request_id: 'req_011CTest', input_tokens: null });
    assert.equal(await used(), 7_000_000 + 0.6 * DOLLAR);
    const report = (await pg.query<{ attempt_id: string; state: string }>('SELECT attempt_id, state FROM public.read_provider_spend_v1($1)', [grant])).rows;
    assert.deepEqual(report.map((r) => [r.attempt_id, r.state]), [[A(2), 'settled'], [A(3), 'unsettled']]);
    await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, 'anthropic_claude', 'claude-sonnet-5-5', $2, 0)`, [A(4), REQ]), /invalid spend reservation/);
    await assert.rejects(pg.query(`SELECT public.reserve_provider_spend_v1($1, 'google_gemini', 'claude-sonnet-5-5', $2, 1)`, [A(4), REQ]), /invalid spend reservation/);
    // Expiry: nothing more is reserved; an attempt reserved before expiry still settles against its own row.
    assert.equal((await reserve(A(5), 1_000)).reserved, true);
    await pg.exec('RESET ROLE');
    await pg.exec(`UPDATE public.provider_spend_grants SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second'`);
    await pg.exec('SET ROLE service_role');
    assert.deepEqual(await reserve(A(6), 1_000), { reserved: false, reason: 'no_grant' });
    assert.equal(await settle(A(5), [10, 10], 500), true);
    await pg.exec('RESET ROLE');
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
