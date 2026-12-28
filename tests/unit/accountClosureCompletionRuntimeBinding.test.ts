// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, readAccountClosureCompletionRuntimeBinding } from '../../backend/supabase/functions/_shared/accountClosureCompletionRuntimeBinding';

function fixture() {
  // Written out, not computed by the code under test: payments on, LIVE configured and captured, matching, app, price, anon key.
  const live = [true, 'live', 'live', true, 'https://app.example.org', 'price_fixture1', true];
  const digestOf = (config: unknown[]) => createHash('sha256').update(JSON.stringify(config)).digest('hex');
  const context = { candidateSha: 'b'.repeat(40), configDigest: digestOf(live),
    migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: 'fixture-project', environment: 'production' };
  const manifest = { version: 1, deploymentId: 'fixture-project_function_1', context, scopeDigest: '' };
  const values: Record<string, string> = { SUPABASE_URL: 'https://fixture-project.supabase.co', DENO_DEPLOYMENT_ID: manifest.deploymentId,
    STRIPE_SECRET_KEY: 'sk_live_fixture', PAYMENTS_ENABLED: 'true', SITE_URL: 'https://app.example.org', STRIPE_PRO_PRICE_ID: 'price_fixture1', SUPABASE_ANON_KEY: 'anon' };
  const resign = () => { manifest.scopeDigest = createHash('sha256').update(JSON.stringify([1, manifest.deploymentId,
    context.candidateSha, context.configDigest, context.migrationDigest, context.projectId, context.environment,
    new URL(values.SUPABASE_URL).origin])).digest('hex'); };
  resign();
  const env = (key: string) => key === 'ACCOUNT_COMPLETION_RUNTIME_BINDING' ? JSON.stringify(manifest) : values[key];
  /** The disposable stack's settings: TEST Stripe, payments off, a plain-http app. */
  const disposable = () => { context.environment = 'disposable'; Object.assign(values, { STRIPE_SECRET_KEY: 'sk_test_fixture', PAYMENTS_ENABLED: 'false', SITE_URL: 'http://localhost:5173' });
    context.configDigest = digestOf([false, 'test', 'test', true, null, 'price_fixture1', true]); };
  return { manifest, values, env, resign, disposable, digestOf };
}
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('independent inactive completion runtime binding', () => {
  it('pins exact ordered account schema sources, not a claim they are applied', () => {
    const hashes = ['20261013180000_account_closure_tokens.sql', '20261016090000_account_closure_drain_persistence.sql',
      '20261016180000_account_closure_drain_enforcement.sql', '20261020230653_account_pending_completion_journal_1643.sql',
      '20261222160000_account_completion_never_billed_activation.sql', '20261223020000_account_closure_admission_requires_live_completion.sql',
      '20261227190000_account_deletion_for_paying_customers.sql'].map(name =>
      createHash('sha256').update(readFileSync(`backend/supabase/migrations/${name}`)).digest('hex'));
    expect(createHash('sha256').update(JSON.stringify(hashes)).digest('hex')).toBe(ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256);
  });
  it('returns only the independent fixed target/scope for the actual worker', async () => {
    const f = fixture(); expect(await readAccountClosureCompletionRuntimeBinding(f.env)).toEqual({
      projectId: 'fixture-project', environment: 'production', url: f.values.SUPABASE_URL, scopeDigest: f.manifest.scopeDigest,
    });
  });
  it.each(['ACCOUNT_COMPLETION_RUNTIME_BINDING', 'SUPABASE_URL', 'DENO_DEPLOYMENT_ID'])('missing %s defaults to refusal', async missing => {
    const f = fixture(); await expect(readAccountClosureCompletionRuntimeBinding(key => key === missing ? undefined : f.env(key))).rejects.toThrow('account_completion_runtime_unavailable');
  });
  it.each([{ name: 'empty', raw: '' }, { name: 'truncated', raw: '{' }, { name: 'array', raw: '[]' },
    { name: 'null', raw: 'null' }, { name: 'missing-fields', raw: '{}' }, { name: 'oversize', raw: 'x'.repeat(8193) }])('malformed manifest never selects runtime: $name', async ({ raw }) => {
    const f = fixture(); await expect(readAccountClosureCompletionRuntimeBinding(key => key === 'ACCOUNT_COMPLETION_RUNTIME_BINDING' ? raw : f.env(key))).rejects.toThrow();
  });
  it('rejects a legacy global-drain grant even when its worker matches', async () => {
    const f = fixture(); const old = { version: 1, deploymentId: f.manifest.deploymentId, scope: { bindingDigest: f.manifest.scopeDigest } };
    await expect(readAccountClosureCompletionRuntimeBinding(key => key === 'ACCOUNT_COMPLETION_RUNTIME_BINDING' ? JSON.stringify(old) : f.env(key))).rejects.toThrow();
  });
  it.each(['candidateSha', 'configDigest', 'migrationDigest', 'projectId', 'environment'] as const)('refuses unverified context %s', async key => {
    const f = fixture(); f.manifest.context[key] = 'invalid'; await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it.each(['http://fixture-project.supabase.co', 'https://other.supabase.co', 'https://fixture-project.supabase.co:444',
    'https://fixture-project.supabase.co/path', 'https://fixture-project.supabase.co?key=private',
    'https://user:private@fixture-project.supabase.co', 'http://127.0.0.1:54321'])('refuses wrong/unsafe production target %s', async url => {
    const f = fixture(); f.values.SUPABASE_URL = url; await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it.each(['fixture-project_function_0', 'other-project_function_1', ''])('refuses a different actual executing worker %s', async worker => {
    const f = fixture(); f.values.DENO_DEPLOYMENT_ID = worker; await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it('environment labels cannot turn production HTTPS into a disposable target', async () => {
    const f = fixture(); f.manifest.context.environment = 'disposable'; f.resign();
    await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it('a declared disposable target on the CLI stack (exactly http://kong:8000) is admitted, scope-bound to that origin', async () => {
    const f = fixture(); f.disposable(); f.values.SUPABASE_URL = 'http://kong:8000'; f.resign();
    expect(await readAccountClosureCompletionRuntimeBinding(f.env)).toMatchObject({ environment: 'disposable', url: 'http://kong:8000' });
    for (const url of ['http://kong', 'http://kong:8001', 'https://kong:8000', 'http://kong.example.test:8000', 'http://10.0.0.5:8000']) {
      f.values.SUPABASE_URL = url; f.resign(); await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
    }
  });
  it('a production manifest is refused on the CLI stack', async () => {
    const f = fixture(); f.values.SUPABASE_URL = 'http://kong:8000'; f.resign();
    await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow('account_completion_runtime_unavailable');
  });
  it('a declared disposable target is loopback-only and still scope/worker-bound', async () => {
    const f = fixture(); f.disposable(); f.values.SUPABASE_URL = 'http://127.0.0.1:54321'; f.resign();
    expect(await readAccountClosureCompletionRuntimeBinding(f.env)).toMatchObject({ environment: 'disposable', url: f.values.SUPABASE_URL });
    f.values.SUPABASE_URL = 'http://remote.example.test:54321'; f.resign(); await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it('unre-signed context or target changes cannot reuse the configured scope', async () => {
    const f = fixture(); f.manifest.context.configDigest = 'd'.repeat(64);
    await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow();
  });
  it('a setting changed after activation makes the binding unavailable, whatever the manifest says', async () => {
    for (const over of [{ STRIPE_SECRET_KEY: 'sk_live_rotated' }, { STRIPE_PRO_PRICE_ID: ' price_fixture1 ' }] as Record<string, string>[]) {
      const f = fixture(); Object.assign(f.values, over); expect((await readAccountClosureCompletionRuntimeBinding(f.env)).environment).toBe('production');
    }
    for (const [key, value] of [['STRIPE_SECRET_KEY', 'sk_test_fixture'], ['STRIPE_SECRET_KEY', ''], ['PAYMENTS_ENABLED', 'false'], ['SITE_URL', 'https://other.example.org'],
      ['SITE_URL', 'https://app.example.org/'], ['STRIPE_PRO_PRICE_ID', 'price_other'], ['SUPABASE_ANON_KEY', '']]) {
      const f = fixture(); f.values[key] = value;
      await expect(readAccountClosureCompletionRuntimeBinding(f.env), `${key}=${value}`).rejects.toThrow('account_completion_runtime_unavailable');
    }
  });
  it('production needs a LIVE key and payments on even when the manifest was made for the settings it has', async () => {
    for (const [over, config] of [[{ STRIPE_SECRET_KEY: 'sk_test_fixture' }, [true, 'test', 'test', true, 'https://app.example.org', 'price_fixture1', true]],
      [{ PAYMENTS_ENABLED: 'false' }, [false, 'live', 'live', true, 'https://app.example.org', 'price_fixture1', true]]] as [Record<string, string>, unknown[]][]) {
      const f = fixture(); Object.assign(f.values, over); f.manifest.context.configDigest = f.digestOf(config); f.resign();
      await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow('account_completion_runtime_unavailable');
    }
  });
  it('a disposable stack is never served with a LIVE key', async () => {
    const f = fixture(); f.disposable(); f.values.SUPABASE_URL = 'http://kong:8000'; f.values.STRIPE_SECRET_KEY = 'sk_live_fixture';
    f.manifest.context.configDigest = f.digestOf([false, 'live', 'live', true, null, 'price_fixture1', true]); f.resign();
    await expect(readAccountClosureCompletionRuntimeBinding(f.env)).rejects.toThrow('account_completion_runtime_unavailable');
  });
  it('detects configuration drift across the asynchronous digest boundary', async () => {
    const f = fixture(); let reads = 0;
    await expect(readAccountClosureCompletionRuntimeBinding(key => key === 'DENO_DEPLOYMENT_ID' && ++reads > 1
      ? 'fixture-project_function_2' : f.env(key))).rejects.toThrow();
  });
});
