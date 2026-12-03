import { PGlite } from '@electric-sql/pglite';
import { it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

/**
 * PO 2026-11-29 (PR 2): the synthetic-run review evidence table, against the ACTUAL migration. Clients can neither read nor
 * write it; only the service role can; a row never outlives 24 hours by construction and disappears with its take or account.
 */
const MIGRATION = 'backend/supabase/migrations/20261129190000_coaching_review_evidence.sql';
const SHA = 'a'.repeat(64);
const RUN_A = '46282594793-1';
const RUN_B = '46282872183-1';

it('coaching_review_evidence: service role only, bound to its take, cascades away and cannot outlive 24 hours', async () => {
  const bytes = await readFile(MIGRATION);
  const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
  const pg = new PGlite();
  try {
    await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.user_profiles (id uuid PRIMARY KEY);
      CREATE TABLE public.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES public.user_profiles(id) ON DELETE CASCADE);
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`);
    await pg.exec(bytes.toString('utf8'));
    const user = '11111111-1111-4111-8111-111111111111';
    const session = '22222222-2222-4222-8222-222222222222';
    const request = '33333333-3333-4333-8333-333333333333';
    const ATTEMPT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const ATTEMPT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await pg.exec(`INSERT INTO public.user_profiles VALUES ('${user}'); INSERT INTO public.sessions VALUES ('${session}', '${user}');`);
    const insert = (extra = '', pre = `'{"what_worked":"a","what_to_try_next":"b"}'`) =>
      `INSERT INTO public.coaching_review_evidence (session_id, user_id, request_id, attempt_id, run_id, provider, model, guard_decision, pre_guard, pre_guard_sha256${extra ? ', expires_at' : ''})
       VALUES ('${session}', '${user}', '${request}', '${ATTEMPT_1}', '${RUN_A}', 'google_gemini', 'gemini-4-hydrogen', 'replaced_omission_claim', ${pre}, '${SHA}'${extra})`;

    // Clients: no privileges at all (RLS on, no policies, privileges revoked) — table or reader.
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      await assert.rejects(pg.query('SELECT * FROM public.coaching_review_evidence'), /permission denied/, `${role} select`);
      await assert.rejects(pg.exec(insert()), /permission denied/, `${role} insert`);
      await assert.rejects(pg.query('SELECT * FROM public.read_coaching_review_evidence_v1($1, $2, $3)', [user, session, RUN_A]), /permission denied/, `${role} reader`);
      await pg.exec('RESET ROLE');
    }
    // Service role: writes its row; the sanctioned reader returns it only for the same owner, take and run.
    await pg.exec('SET ROLE service_role');
    await pg.exec(insert());
    const read = async (u: string, s: string, r: string) => (await pg.query('SELECT * FROM public.read_coaching_review_evidence_v1($1, $2, $3)', [u, s, r])).rows;
    assert.equal((await read(user, session, RUN_A)).length, 1);
    // Review of #2015 (Codex P2): a save retry reuses the request id with a new attempt id; BOTH answers are kept, distinctly.
    await pg.exec(insert().replace(ATTEMPT_1, ATTEMPT_2).replace('"a"', '"second"'));
    const both = await read(user, session, RUN_A);
    assert.deepEqual(both.map((r) => [r.request_id, r.attempt_id, (r.pre_guard as { what_worked: string }).what_worked]),
      [[request, ATTEMPT_1, 'a'], [request, ATTEMPT_2, 'second']]);
    // Control: the SAME attempt cannot be written twice (one answer per attempt).
    await assert.rejects(pg.exec(insert()), /duplicate key|unique/, 'one row per attempt');
    await pg.exec(`DELETE FROM public.coaching_review_evidence WHERE attempt_id = '${ATTEMPT_2}'`);
    assert.equal((await read(user, session, RUN_B)).length, 0, 'run B cannot read run A');
    assert.equal((await read(user, '99999999-9999-4999-8999-999999999999', RUN_A)).length, 0, 'wrong take');
    assert.equal((await read('88888888-8888-4888-8888-888888888888', session, RUN_A)).length, 0, 'another owner');
    await assert.rejects(pg.exec(insert().replace(RUN_A, 'not a run')), /check constraint/, 'run id shape');
    // Expired: never returned by the reader, and purged by it.
    await pg.exec('RESET ROLE');
    await pg.exec(`UPDATE public.coaching_review_evidence SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'`);
    await pg.exec('SET ROLE service_role');
    assert.equal((await read(user, session, RUN_A)).length, 0, 'expired rows are never returned');
    assert.equal((await pg.query('SELECT 1 FROM public.coaching_review_evidence')).rows.length, 0, 'and are purged');
    await pg.exec(insert());
    // Never past 24 hours; never a non-pair, an unknown decision or an unsafe provider/model id.
    await assert.rejects(pg.exec(insert(`, now() + interval '25 hours'`).replace(request, '44444444-4444-4444-8444-444444444444')), /check constraint/);
    await assert.rejects(pg.exec(insert('', `'{"what_worked":"a"}'`).replace(request, '55555555-5555-4555-8555-555555555555')), /check constraint/);
    await assert.rejects(pg.exec(insert().replace(request, '66666666-6666-4666-8666-666666666666').replace("'replaced_omission_claim'", "'other'")), /check constraint/);
    await assert.rejects(pg.exec(insert().replace(request, '77777777-7777-4777-8777-777777777777').replace("'google_gemini'", "'Bad Provider!'")), /check constraint/);
    await pg.exec('RESET ROLE');

    // Removed with its take, and with its account.
    await pg.exec(`DELETE FROM public.sessions WHERE id = '${session}'`);
    assert.equal((await pg.query('SELECT 1 FROM public.coaching_review_evidence')).rows.length, 0, 'gone with the take');
    await pg.exec(`INSERT INTO public.sessions VALUES ('${session}', '${user}');`);
    await pg.exec('SET ROLE service_role');
    await pg.exec(insert());
    await pg.exec('RESET ROLE');
    await pg.exec(`DELETE FROM public.user_profiles WHERE id = '${user}'`);
    assert.equal((await pg.query('SELECT 1 FROM public.coaching_review_evidence')).rows.length, 0, 'gone with the account');
  } finally { await pg.close(); }
  // Execution evidence: the exact migration bytes this test consumed, unchanged by the run.
  const afterSha256 = sha(await readFile(MIGRATION));
  const beforeSha256 = sha(bytes);
  assert.equal(afterSha256, beforeSha256);
  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
  if (binding?.sql) await writeFile(binding.sql.witnessFile, JSON.stringify({
    schemaVersion: 1, phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
    consumer: 'tests/db/coaching-review-evidence.test.ts',
    consumed: [{ file: MIGRATION, sha256: beforeSha256, beforeSha256, afterSha256 }],
  }));
}, 15_000);
