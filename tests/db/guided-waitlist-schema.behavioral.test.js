// @vitest-environment node
//
// The waitlist function is gone, but its table can still hold email addresses. This runs the shipped migration in a real
// PostgreSQL (PGlite) and proves the browser roles cannot reach a row, even when they hold table grants.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = readFileSync(resolve(HERE, '../../backend/supabase/migrations/20260727180000_guided_waitlist.sql'), 'utf8');

let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
  await db.exec(MIGRATION_SQL);
  // The grants a hosted project gives both roles by default: row security must be what keeps the rows private.
  await db.exec('GRANT USAGE ON SCHEMA public TO anon, authenticated; GRANT ALL ON public.guided_waitlist TO anon, authenticated;');
  await db.exec(`INSERT INTO public.guided_waitlist (product, email_normalized, self_asserted_consent, self_asserted_consent_at,
      consent_version, consent_source, acquisition_source)
    VALUES ('guided_rehearsal', 'me@example.com', true, now(), 'guided_waitlist_v1', 'anonymous_landing', 'anonymous_landing')`);
});
afterAll(async () => { await db?.close?.(); });

const INSERT = `INSERT INTO public.guided_waitlist (product, email_normalized, self_asserted_consent, self_asserted_consent_at,
    consent_version, consent_source, acquisition_source)
  VALUES ('guided_rehearsal', 'other@example.com', true, now(), 'guided_waitlist_v1', 'anonymous_landing', 'anonymous_landing')`;

async function as(role, run) {
  await db.exec(`SET ROLE ${role}`);
  try { return await run(); } finally { await db.exec('RESET ROLE'); }
}

describe('guided_waitlist keeps its email addresses from the browser roles', () => {
  it('has row security on and no policy', async () => {
    const [table] = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.guided_waitlist'::regclass`)).rows;
    expect(table.relrowsecurity).toBe(true);
    expect((await db.query(`SELECT policyname FROM pg_policies WHERE tablename = 'guided_waitlist'`)).rows).toEqual([]);
  });

  it.each(['anon', 'authenticated'])('%s can read, change, delete and add nothing', async (role) => {
    const owner = (await db.query('SELECT email_normalized FROM public.guided_waitlist')).rows;
    expect(owner, 'the row is there for the owner').toEqual([{ email_normalized: 'me@example.com' }]);
    expect((await as(role, () => db.query('SELECT * FROM public.guided_waitlist'))).rows).toEqual([]);
    expect((await as(role, () => db.query(`UPDATE public.guided_waitlist SET email_normalized = 'x@example.com' RETURNING id`))).rows).toEqual([]);
    expect((await as(role, () => db.query('DELETE FROM public.guided_waitlist RETURNING id'))).rows).toEqual([]);
    await expect(as(role, () => db.query(INSERT))).rejects.toThrow(/row-level security/);
    expect((await db.query('SELECT email_normalized FROM public.guided_waitlist')).rows).toEqual(owner);
  });
});
