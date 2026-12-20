import { PGlite } from '@electric-sql/pglite';
import { it } from 'vitest';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * #2011 (Codex P2 on 3dc00293): the 503 recovery re-check against the ACTUAL selection migrations. The SQL below is the exact
 * condition `requestReadinessRecheck` sends through PostgREST (the source check at the end binds the two). A recovery whose
 * claimed probe expires unfinished must not be able to re-arm itself; only a later FINISHED healthy check re-enables it.
 */
const RECOVERY = `UPDATE public.coaching_model_selection SET user_next_check_at = $3
  WHERE single AND model = $1 AND revision = $2 AND user_next_check_at > $3 AND last_check_at < $3 - interval '5 minutes'
    AND last_check_outcome IN ('healthy','promoted') AND probe_deadline IS NULL RETURNING single`;
// Negative control: the previous head's condition (probe idle OR its lease already past).
const PREVIOUS = RECOVERY.replace('AND probe_deadline IS NULL', 'AND (probe_deadline IS NULL OR probe_deadline <= $3)');

it('an expired, unfinished recovery probe cannot re-arm the 503 recovery; a finished healthy check re-enables it', async () => {
  const pg = new PGlite();
  try {
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    await pg.exec(await readFile('backend/supabase/migrations/20261126005433_coaching_model_readiness.sql', 'utf8'));
    await pg.exec(await readFile('backend/supabase/migrations/20261127144500_coaching_model_selection_checks.sql', 'utf8'));
    await pg.exec('SET ROLE service_role');
    const one = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) => (await pg.query<T>(sql, values)).rows[0];
    const claim = async () => (await one<{ v: { kind: string; lease: { token: string; state: { revision: number } } } }>(
      'SELECT public.claim_coaching_model_probe_v2($1,false) AS v', ['gemini-4-hydrogen'])).v;
    const finish = async (revision: number, token: string, outcome: string, verified: boolean | null) =>
      (await one('SELECT public.finish_coaching_model_probe_v2($1,$2,$3,NULL,NULL,$4) AS v', [revision, token, verified, outcome])).v;
    const now = async () => (await one<{ v: string }>('SELECT clock_timestamp() AS v')).v;
    const recover = async (sql = RECOVERY) => (await pg.query(sql, ['gemini-4-hydrogen', 1, await now()])).rows.length;
    const ageLastCheck = () => pg.exec("UPDATE public.coaching_model_selection SET last_check_at = clock_timestamp() - interval '10 minutes'");

    // A normal hourly check finishes healthy; ten minutes later the served model answers a terminal 503 → one recovery.
    const normal = await claim();
    assert.equal(normal.kind, 'claimed');
    assert.equal(await finish(normal.lease.state.revision, normal.lease.token, 'healthy', true), true);
    await ageLastCheck();
    assert.equal(await recover(), 1);

    // The next Start claims the recovery probe, whose worker dies: the lease expires and its finish is refused.
    const recovery = await claim();
    assert.equal(recovery.kind, 'claimed');
    await pg.exec("UPDATE public.coaching_model_selection SET probe_deadline = clock_timestamp() - interval '1 second'");
    assert.equal(await finish(recovery.lease.state.revision, recovery.lease.token, 'healthy', true), false);
    await ageLastCheck(); // last_check_at / outcome still describe the OLD healthy check

    // Repeated terminal 503s: the expired, unfinished recovery leaves probe_deadline set, so nothing re-arms.
    for (let i = 0; i < 3; i++) assert.equal(await recover(), 0, `terminal 503 #${i + 1} after an abandoned recovery`);
    // Negative control: the previous condition re-arms every time (Codex's PGlite reproduction).
    assert.equal(await recover(PREVIOUS), 1);
    await pg.exec("UPDATE public.coaching_model_selection SET user_next_check_at = clock_timestamp() + interval '1 hour'");

    // Only a later check that FINISHES (the hourly one) re-enables recovery.
    await pg.exec("UPDATE public.coaching_model_selection SET user_next_check_at = '-infinity'");
    const later = await claim();
    assert.equal(later.kind, 'claimed');
    assert.equal(await recover(), 0, 'never while a check holds the lease');
    assert.equal(await finish(later.lease.state.revision, later.lease.token, 'healthy', true), true);
    await ageLastCheck();
    assert.equal(await recover(), 1);

    // A failed last check never enables recovery (sustained outage), and another revision is never touched.
    await pg.exec("UPDATE public.coaching_model_selection SET user_next_check_at = clock_timestamp() + interval '1 hour', last_check_outcome = 'unavailable'");
    assert.equal(await recover(), 0);
    await pg.exec("UPDATE public.coaching_model_selection SET last_check_outcome = 'healthy'");
    assert.equal((await pg.query(RECOVERY, ['gemini-4-hydrogen', 2, await now()])).rows.length, 0);
  } finally { await pg.close(); }

  // The SQL above is the condition the Edge actually sends.
  const store = await readFile('backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts', 'utf8');
  const fn = store.slice(store.indexOf('export async function requestReadinessRecheck('));
  for (const filter of [".eq('single', true)", ".eq('model', failed.model)", ".eq('revision', failed.revision)", ".gt('user_next_check_at', nowIso)",
    ".lt('last_check_at', new Date(at - RECHECK_MIN_SPACING_MS).toISOString())", ".in('last_check_outcome', ['healthy', 'promoted'])", ".is('probe_deadline', null)"]) {
    assert.ok(fn.includes(filter), filter);
  }
  assert.ok(!fn.includes('.or('), 'no probe-deadline escape hatch');
});
