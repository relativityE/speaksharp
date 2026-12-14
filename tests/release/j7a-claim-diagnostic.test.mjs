import { URL } from "node:url";
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const sql = readFileSync(new URL('../../scripts/j7a-exact-claim-diagnostic.sql', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../../.github/workflows/j7a-claim-diagnostic.yml', import.meta.url), 'utf8');
const fixtureDomain = 'fixtures.test';
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const digest = n => createHash('sha256').update(['speaksharp-nightly-leg-account/v1', '49002004878', '1', 'J7.a', id(n)].join('\n')).digest('hex');
const binding = {
  repository: 'relativityE/speaksharp',
  workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
  runId: '49002004878', runAttempt: '1', role: 'rwt-journey',
};
const query = sql.slice(sql.indexOf('WITH inputs AS'), sql.indexOf('ROLLBACK;'))
  .replaceAll(":'audit_pin'", '$1').replaceAll(":'fixture_domain'", '$2');
const address = n => 'rwt-journey-adverse-mic-denied-176551200000' + n + '-49002004878@' + fixtureDomain;
const output = code => [{ reason_code: code }];

test('fixed SQL returns only the correct claim word and refuses lookalike accounts', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz, raw_app_meta_data jsonb); CREATE TABLE public.account_save_journal_cleanup_claims (user_id uuid PRIMARY KEY, run_binding jsonb);');
    const user = (n, email, metadata, age = '2020-01-01') =>
      db.query('INSERT INTO auth.users VALUES ($1,$2,$3,$4)', [id(n), email, age, JSON.stringify(metadata)]);
    const claim = (n, b) => db.query('INSERT INTO public.account_save_journal_cleanup_claims VALUES ($1,$2)', [id(n), b ? JSON.stringify(b) : null]);
    const read = async pin => (await db.query(query, [pin, fixtureDomain])).rows;
    await user(1, address(1), { ct_run: binding });
    await user(2, address(2).replace('adverse-mic-denied', 'save-retry-response-lost'), { ct_run: binding });
    await claim(2, binding);
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL row_security = off;');
    assert.deepEqual(await read(digest(1)), output('no_claim'));
    assert.deepEqual(await read(digest(2)), output('unverified'));
    assert.deepEqual(await read('invalid'), output('unverified'));
    await db.exec('ROLLBACK');
    await claim(1, binding);
    assert.deepEqual(await read(digest(1)), output('claim_same_binding'));
    await db.query('UPDATE public.account_save_journal_cleanup_claims SET run_binding = NULL WHERE user_id=$1', [id(1)]);
    assert.deepEqual(await read(digest(1)), output('claim_other_or_unbound'));
    await user(3, address(3).replace(fixtureDomain, 'wrong.test'), { ct_run: binding });
    assert.deepEqual(await read(digest(1)), output('unverified'), 'same-leg near miss may not be ignored');
    await db.query('DELETE FROM auth.users WHERE id=$1', [id(3)]);
    await db.query('UPDATE auth.users SET raw_app_meta_data=$2 WHERE id=$1', [id(1), JSON.stringify({ ct_run: { ...binding, extra: 'wrong' } })]);
    assert.deepEqual(await read(digest(1)), output('unverified'));
    await db.query('UPDATE auth.users SET raw_app_meta_data=$2 WHERE id=$1', [id(1), JSON.stringify({ ct_run: binding, canary_run: binding })]);
    assert.deepEqual(await read(digest(1)), output('unverified'));
    await db.query('UPDATE auth.users SET raw_app_meta_data=$2, created_at=now() WHERE id=$1', [id(1), JSON.stringify({ ct_run: binding })]);
    assert.deepEqual(await read(digest(1)), output('unverified'));
    await db.query("UPDATE auth.users SET created_at='2020-01-01' WHERE id=$1", [id(1)]);
    await db.exec('ALTER TABLE public.account_save_journal_cleanup_claims ENABLE ROW LEVEL SECURITY; CREATE ROLE diagnostic_reader; GRANT USAGE ON SCHEMA auth TO diagnostic_reader; GRANT SELECT ON auth.users, public.account_save_journal_cleanup_claims TO diagnostic_reader; SET ROLE diagnostic_reader; BEGIN READ ONLY; SET LOCAL row_security = off;');
    await assert.rejects(read(digest(1)), { code: '42501' });
    await db.exec('ROLLBACK');
  } finally {
    await db.close();
  }
});

test('manual one-purpose read is protected and cannot report a clearance', () => {
  assert.match(workflow, /on:\n {2}workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n {2}(?:push|schedule|workflow_call|pull_request):/);
  assert.match(workflow, /environment: production-db/);
  assert.match(workflow, /needs: review/);
  assert.match(workflow, /needs\.review\.result == 'success'/);
  assert.match(workflow, /environment: trusted-main-credentials/);
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(workflow, /PGOPTIONS='-c default_transaction_read_only=on'/);
  assert.match(workflow, /-f scripts\/j7a-exact-claim-diagnostic\.sql 2>\/dev\/null/);
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(sql, /SET LOCAL row_security = off/);
  assert.match(sql, /ROLLBACK;\s*$/);
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|GRANT|CREATE)\b/i);
  assert.doesNotMatch(workflow, /CLEARED|RECOVERED|upload-artifact/);
});
