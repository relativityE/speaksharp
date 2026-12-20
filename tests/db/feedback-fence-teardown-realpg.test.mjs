// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// J7.c recurrence proof for the nightly `feedback` inventory source: on the full product chain (through 20261216190000), a
// synthetic report written through the product's own authenticated insert (issueReportService's row, one per synthetic
// description family) by a run-owned account cannot end as an UNBOUND ownerless report once the run's fenced teardown
// runs: open fence -> write -> close -> (late write refused) -> owner delete -> clean -> zero ownerless synthetic reports.
// Covered: each synthetic description family, a replayed idempotency key, an unkeyed write, an ownerless write by the
// fenced account, and the order "clean before delete". Negative control: the same write with no fence leaves exactly one
// unbound ownerless synthetic report, which is the inventory's `feedback_unattributed` shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';

const DIR = 'backend/supabase/migrations';
// The inventory's exact prefixes, read from its source so the proof cannot drift from what the nightly counts.
const SYNTHETIC_FEEDBACK_PREFIXES = JSON.parse(readFileSync('tests/live/helpers/rwtNightlyRunInventory.ts', 'utf8')
  .match(/export const SYNTHETIC_FEEDBACK_PREFIXES = Object\.freeze\((\[[^\]]*\])/)[1].replaceAll("'", '"'));
const LOCK = '20261216190000_feedback_fence_open_owner_lock.sql';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
// Supabase's auth.sessions, the JWT session claim and the app metadata column the run binding lives in.
const AUTH = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;

test('J7.c: a fenced run cannot leave an unbound ownerless synthetic report (full chain, real PostgreSQL)', { timeout: 300_000 }, async t => {
  const names = ['initdb', 'pg_ctl', 'psql'];
  let bin;
  for (const directory of [...(process.env.PATH ?? '').split(delimiter), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/18/bin']) {
    if (!isAbsolute(directory)) continue;
    try {
      bin = Object.fromEntries(names.map(name => {
        const file = realpathSync(join(directory, name)); accessSync(file, constants.X_OK); return [name, file];
      }));
      break;
    } catch { /* Only a complete installed toolchain is eligible. */ }
  }
  assert.ok(bin, 'NOT RUN: installed local PostgreSQL initdb/pg_ctl/psql toolchain unavailable');
  // Scoped to this proof's own prefix (through 20261216190000); later reviewed migrations have their own suites.
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).filter(f => f <= LOCK).sort();
  assert.equal(migrations.at(-1), LOCK, `last replayed migration is ${migrations.at(-1)}`);
  const root = mkdtempSync(join(tmpdir(), 'fence-teardown-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'fence_fixture_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => execFileSync(bin.psql, [...args, '-c', text],
    { env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const last = text => sql(text).split('\n').at(-1);
  /** Runs `text`; returns { ok, out, err } instead of throwing, so a refusal can be asserted. */
  const attempt = text => {
    try { return { ok: true, out: sql(text), err: '' }; } catch (e) { return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') }; }
  };
  const file = path => execFileSync(bin.psql, [...args, '-f', path],
    { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const clients = []; let started = false;

  const BINDING = { role: 'rwt-journey', runId: '49809044924', runAttempt: '1', repository: 'relativityE/speaksharp',
    workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
  const DESCRIPTIONS = {
    'Automated RWT feedback': 'Automated RWT feedback retry control: submit.',
    'RWT automated journey check': 'RWT automated journey check from a disposable account. Please ignore.',
    'Synthetic J8 review:': 'Synthetic J8 review: Something broke.',
  };
  let runId = 49809044924;
  const account = () => {
    const uid = randomUUID(); const binding = { ...BINDING, runId: String(++runId) };
    sql(`INSERT INTO auth.users(id,email,raw_app_meta_data) VALUES('${uid}','fence-teardown-${uid}@example.test','${JSON.stringify({ ct_run: binding })}'::jsonb)`);
    return { uid, binding };
  };
  const service = text => `RESET ROLE; SET ROLE service_role; ${text}`;
  // The product's insert (issueReportService.submit): authenticated, user_id = the signed-in user, keyed by the draft.
  const asOwner = uid => `RESET ROLE; SELECT set_config('request.jwt.claim.sub','${uid}',false), set_config('request.jwt.claim.role','authenticated',false); SET ROLE authenticated;`;
  const insert = (uid, description, key = randomUUID(), owner = `'${uid}'`) => `${asOwner(uid)}
    INSERT INTO public.user_issue_reports(user_id, category, severity, title, description, page_url, metadata, idempotency_key)
    VALUES (${owner}, 'something_else', 'medium', 'Feedback', '${description}', 'https://example.test/session', '{}', ${key === null ? 'NULL' : `'${key}'::uuid`});`;
  const open = a => last(service(`SELECT public.open_rwt_feedback_fence_v1('${a.uid}','${JSON.stringify(a.binding)}'::jsonb,'AHT-01',3);`));
  const close = key => last(service(`SELECT public.close_rwt_feedback_fence_v1('${key}')::text;`));
  const clean = key => JSON.parse(last(service(`SELECT public.clean_rwt_feedback_fence_v1('${key}')::text;`)));
  const deleteOwner = a => sql(`RESET ROLE; DELETE FROM auth.users WHERE id='${a.uid}'`);
  // The nightly inventory's feedback source (rwtNightlyRunInventory.ts readFeedback): ownerless AND a synthetic prefix.
  const marked = SYNTHETIC_FEEDBACK_PREFIXES.map(p => `description LIKE '${p}%'`).join(' OR ');
  const unbound = () => Number(sql(`RESET ROLE; SELECT count(*) FROM public.user_issue_reports WHERE user_id IS NULL AND (${marked})`));

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], { encoding: 'utf8' });
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    writeFileSync(join(root, 'bootstrap.sql'), BOOTSTRAP); file(join(root, 'bootstrap.sql'));
    writeFileSync(join(root, 'auth.sql'), AUTH); file(join(root, 'auth.sql'));
    for (const migration of migrations) file(resolve(DIR, migration));
    assert.deepEqual(Object.keys(DESCRIPTIONS), [...SYNTHETIC_FEEDBACK_PREFIXES], 'one case per inventory prefix');
    assert.equal(unbound(), 0);

    for (const [prefix, description] of Object.entries(DESCRIPTIONS)) {
      await t.test(`fenced teardown leaves no unbound report: "${prefix}"`, () => {
        const a = account(); const key = open(a);
        const draft = randomUUID();
        sql(insert(a.uid, description, draft));
        assert.equal(attempt(insert(a.uid, description, draft)).ok, false, 'a replayed draft key is one row');
        assert.match(attempt(insert(a.uid, description, null)).err, /refuses an unkeyed report/);
        const ownerless = attempt(insert(a.uid, description, randomUUID(), 'NULL'));
        close(key);
        assert.match(attempt(insert(a.uid, description)).err, /fence is closed/, 'a late write after close is refused');
        deleteOwner(a);
        assert.equal(unbound(), 1 + (ownerless.ok ? 1 : 0), 'before clean, the run\'s reports are ownerless but fence-recorded');
        const cleaned = clean(key);
        assert.equal(cleaned.state, 'cleaned');
        assert.equal(unbound(), 0, 'after clean, no unbound ownerless synthetic report');
      });
    }

    await t.test('clean before the owner delete also leaves none', () => {
      const a = account(); const key = open(a);
      sql(insert(a.uid, DESCRIPTIONS['RWT automated journey check']));
      close(key); assert.equal(clean(key).state, 'cleaned'); deleteOwner(a);
      assert.equal(unbound(), 0);
    });

    await t.test('negative control: the same write with NO fence becomes one unbound ownerless report', () => {
      const a = account();
      sql(insert(a.uid, DESCRIPTIONS['RWT automated journey check']));
      deleteOwner(a);
      assert.equal(unbound(), 1);
      sql(`RESET ROLE; DELETE FROM public.user_issue_reports WHERE user_id IS NULL AND (${marked})`);
    });
  } finally {
    for (const c of clients) if (c.child.exitCode === null) c.child.kill('SIGKILL');
    if (started) {
      try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
