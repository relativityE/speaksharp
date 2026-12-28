// @vitest-environment node
// Real-port wiring for the deletion operator step against a stand-in provider and deployed worker. Synthetic values only: no
// database, network or credential. Enable succeeds only when the release record, the live versions and the worker's own report
// agree; every single disagreement refuses before a proposal exists.
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { createPsql, runAccountCompletionActivationCommand } from '../../scripts/account-completion-activation.mjs';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 as RUNNER_SCHEMA,
  createAccountCompletionActivationPorts } from '../../scripts/lib/accountCompletionActivationPorts.mjs';
import { createWorkerEvidence, DELETION_WORKERS } from '../../scripts/lib/accountDeletionWorkerEvidence.mjs';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 as WORKER_SCHEMA, readAccountClosureCompletionRuntimeBinding }
  from '../../backend/supabase/functions/_shared/accountClosureCompletionRuntimeBinding.ts';

const projectId = 'abcdefghijklmnopqrst';
const url = `https://${projectId}.supabase.co`;
const SHA = 'a'.repeat(40);
const SERVICE = 'synthetic-service-credential';
const ACTIVATION = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'synthetic-management-token';
const PIN = '0f8f6b1e-1111-4222-8333-444455556666';
const environment = { RELEASE_REF: '123-1', EXPECTED_HEAD_SHA: SHA, SUPABASE_URL: url, SUPABASE_PROJECT_ID: projectId, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ACCESS_TOKEN: TOKEN };
const RELEASED = ['get-ai-suggestions', ...DELETION_WORKERS];
const receipt = () => ({ schemaVersion: 1, deployOutcome: 'success', allAdvanced: true,
  functions: RELEASED.map(slug => ({ slug, before: 40, after: 41, status: 'ACTIVE', advanced: true })) });
const DEPLOYED = Date.now() - 3_600_000;
const liveList = () => [...RELEASED, 'assemblyai-token'].map(slug => ({ slug, id: PIN, version: 41, status: 'ACTIVE', updated_at: DEPLOYED }));
const configuration = { paymentsEnabled: true, configuredStripeMode: 'live', capturedStripeMode: 'live', stripeModeMatches: true,
  siteOrigin: 'https://speaksharp-public.vercel.app', proPriceId: 'price_synthetic', anonConfigured: true };
const json = (status, value) => new Response(JSON.stringify(value), { status });

/** The database's switch, the provider's API and the deployed worker, as small honest stand-ins. */
function world(over = {}) {
  const calls = { sql: [], fetch: [], authorize: 0, out: [] };
  let state = over.state ?? { enabled: false, scopeDigest: null, open: null }, manifest = null, proposed = null;
  const binding = () => readAccountClosureCompletionRuntimeBinding(name => ({ ACCOUNT_COMPLETION_RUNTIME_BINDING: manifest ?? undefined, SUPABASE_URL: url,
    DENO_DEPLOYMENT_ID: `${projectId}_${PIN}_41`, STRIPE_SECRET_KEY: 'sk_live_synthetic', PAYMENTS_ENABLED: 'true', SUPABASE_ANON_KEY: 'anon',
    SITE_URL: configuration.siteOrigin, STRIPE_PRO_PRICE_ID: configuration.proPriceId, ...over.served })[name]);
  const fetcher = async (endpoint, init) => {
    calls.fetch.push({ endpoint, init });
    const answer = over.fetch?.(endpoint, init, calls);
    if (answer !== undefined) return answer;
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (endpoint === `https://api.supabase.com/v1/projects/${projectId}/functions`) return json(200, (over.live ?? liveList)(calls));
    if (endpoint === `https://api.supabase.com/v1/projects/${projectId}/secrets`) { manifest = body[0].value; return json(201, {}); }
    const asked = /\/functions\/v1\/([a-z-]+)\?__operator_config=1$/.exec(endpoint)?.[1];
    if (asked) return json(200, { version: 1, function: asked, nonce: body.nonce, projectId,
      deploymentId: body.expectedDeploymentId, region: 'us-east-1', executionId: PIN, observedAt: Date.now(), configuration, ...over.report, ...over.reports?.[asked] });
    if (endpoint.endsWith('/completion-activation')) {
      let scope; try { scope = (await binding()).scopeDigest; } catch { return json(503, { outcome: 'unavailable' }); }
      if (!body.activationId) return json(400, { outcome: 'invalid' });
      if (scope !== proposed) return json(409, { outcome: 'refused', reason: 'not_confirmable' });
      state = { enabled: true, scopeDigest: scope, open: { activationId: ACTIVATION, confirmed: true, scopeDigest: scope } };
      return json(200, { outcome: 'activated', scopeDigest: scope });
    }
    throw new Error(`unexpected request ${endpoint}`);
  };
  return { calls, manifest: () => manifest,
    dependencies: { environment: over.environment ?? environment, stdout: text => calls.out.push(text), receipt: over.receipt ?? receipt(),
      authorize: () => { calls.authorize += 1; if (over.notGreen) throw new Error('not green'); },
      sql: (text, options = {}) => {
        calls.sql.push({ text, readOnly: options.readOnly, vars: options.vars });
        if (over.sql) { const answer = over.sql(text, options); if (answer !== undefined) return answer; }
        if (text.includes("jsonb_build_object('enabled'")) return `${JSON.stringify(state)}\n`;
        if (text.includes('propose_account_completion_activation_v2(:')) {
          proposed = options.vars.scope; state = { enabled: false, scopeDigest: null, open: { activationId: ACTIVATION, confirmed: false, scopeDigest: proposed } };
          return `${JSON.stringify({ outcome: 'proposed', activationId: ACTIVATION })}\n`;
        }
        return 'ok\n';
      },
      fetcher } };
}
const writes = calls => calls.sql.filter(call => call.readOnly !== true);
const lastLine = calls => JSON.parse(calls.out.at(-1));

describe('account completion activation: real ports fail closed', () => {
  it('the runner pins the same runtime schema digest as the deployed worker', () => {
    expect(RUNNER_SCHEMA).toBe(WORKER_SCHEMA);
  });

  it('enable goes live only through the released workers, the published manifest and the worker\'s own confirmation', async () => {
    const w = world();
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(0);
    const line = lastLine(w.calls);
    expect(line).toEqual({ operation: 'enable', outcome: 'activated', reason: 'confirmed', activationId: ACTIVATION, scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(JSON.parse(w.manifest()).scopeDigest).toBe(line.scopeDigest);
    expect(JSON.parse(w.manifest()).context).toMatchObject({ candidateSha: SHA, projectId, environment: 'production' });
    expect(writes(w.calls)).toHaveLength(1);
    const workers = JSON.parse(writes(w.calls)[0].vars.workers);
    expect(Object.keys(workers)).toEqual([...DELETION_WORKERS]);
    for (const row of Object.values(workers)) expect(row).toEqual({ version: '41', release: SHA, deployedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]{12}Z$/) });
    // Each credential goes to its one party.
    for (const { endpoint, init } of w.calls.fetch) {
      expect(init.redirect).toBe('error');
      expect(init.headers.Authorization).toBe(`Bearer ${endpoint.startsWith('https://api.supabase.com/') ? TOKEN : SERVICE}`);
    }
    expect(w.calls.out.join('')).not.toMatch(new RegExp(`${SERVICE}|${TOKEN}|speaksharp-public`));
  });

  const changed = (index, change) => () => liveList().map((row, i) => (i === index ? { ...row, ...change } : row));
  const badReceipt = change => ({ receipt: { ...receipt(), ...change } });
  const oneRow = change => badReceipt({ functions: receipt().functions.map(row => (row.slug === 'stripe-checkout' ? { ...row, ...change } : row)) });
  it.each([
    ['the release stopped midway', badReceipt({ deployOutcome: 'failure' })],
    ['a function did not advance', badReceipt({ allAdvanced: false })],
    ['checkout was not part of the release', badReceipt({ functions: receipt().functions.filter(row => row.slug !== 'stripe-checkout') })],
    ['checkout kept its old version', oneRow({ advanced: false })],
    ['the webhook was deployed again since', { live: changed(RELEASED.indexOf('stripe-webhook'), { version: 42 }) }],
    ['the billing portal is not active', { live: changed(RELEASED.indexOf('stripe-billing-portal'), { status: 'THROTTLED' }) }],
    ['a deployment time in the future', { live: changed(RELEASED.indexOf('stripe-checkout'), { updated_at: Date.now() + 60_000 }) }],
    ['an unreviewed function is still deployed', { live: () => [...liveList(), { slug: 'test-import', id: PIN, version: 67, status: 'ACTIVE', updated_at: 1 }] }],
    ['the provider refuses the list', { fetch: endpoint => (endpoint.endsWith('/functions') ? json(403, {}) : undefined) }],
    ['the worker does not answer', { fetch: endpoint => (endpoint.includes('__operator_config') ? json(503, {}) : undefined) }],
    ['the worker answers an older question', { report: { nonce: 'e'.repeat(64) } }],
    ['another worker version answers', { report: { deploymentId: `${projectId}_${PIN}_40` } }],
    ['the worker holds a test payment key', { report: { configuration: { ...configuration, configuredStripeMode: 'test', capturedStripeMode: 'test' } } }],
    ['payments are not switched on', { report: { configuration: { ...configuration, paymentsEnabled: false } } }],
    ['no price is configured', { report: { configuration: { ...configuration, proPriceId: null } } }],
    ['the webhook still holds a test payment key', { reports: { 'stripe-webhook': { configuration: { ...configuration, capturedStripeMode: 'test', stripeModeMatches: false } } } }],
    ['checkout sells another price', { reports: { 'stripe-checkout': { configuration: { ...configuration, proPriceId: 'price_other' } } } }],
    ['the billing portal has payments off', { reports: { 'stripe-billing-portal': { configuration: { ...configuration, paymentsEnabled: false } } } }],
    ['the billing portal answers as another worker', { reports: { 'stripe-billing-portal': { function: 'stripe-checkout' } } }],
    ['the app address is not configured', { report: { configuration: { ...configuration, siteOrigin: null } } }],
    ['no management credential', { environment: { ...environment, SUPABASE_ACCESS_TOKEN: undefined } }],
  ])('enable refuses before publishing or proposing anything: %s', async (_name, over) => {
    const w = world(over);
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toEqual({ operation: 'enable', outcome: 'refused', reason: 'worker_evidence_unavailable' });
    expect(w.manifest()).toBeNull();
    expect(writes(w.calls)).toEqual([]);
  });

  it('asks every one of the four workers, and a setting that changes after they answered keeps deletion off', async () => {
    const w = world({ served: { PAYMENTS_ENABLED: 'false' }, fetch: endpoint => (endpoint.endsWith('/completion-activation') ? json(503, {}) : undefined) });
    const ports = createAccountCompletionActivationPorts({ sql: w.dependencies.sql, fetcher: w.dependencies.fetcher, authorize: () => {}, receipt: receipt(),
      target: { url, projectId }, candidateSha: SHA, serviceKey: SERVICE, accessToken: TOKEN });
    const seen = await ports.workerEvidence();
    expect(w.calls.fetch.filter(call => call.endpoint.includes('__operator_config')).map(call => /v1\/([a-z-]+)\?/.exec(call.endpoint)[1])).toEqual([...DELETION_WORKERS]);
    const read = served => readAccountClosureCompletionRuntimeBinding(name => ({ ACCOUNT_COMPLETION_RUNTIME_BINDING: seen.manifestJson, SUPABASE_URL: url,
      DENO_DEPLOYMENT_ID: `${projectId}_${PIN}_41`, STRIPE_SECRET_KEY: 'sk_live_synthetic', PAYMENTS_ENABLED: 'true', SUPABASE_ANON_KEY: 'anon',
      SITE_URL: configuration.siteOrigin, STRIPE_PRO_PRICE_ID: configuration.proPriceId, ...served })[name]);
    expect((await read({})).scopeDigest).toBe(seen.scope);
    await expect(read({ PAYMENTS_ENABLED: 'false' })).rejects.toThrow('account_completion_runtime_unavailable');
  });

  it('a worker replaced while the manifest is being published refuses before a proposal', async () => {
    const w = world({ live: calls => liveList().map(row => ({ ...row, version: calls.fetch.some(call => call.endpoint.endsWith('/secrets')) ? 42 : 41 })) });
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toEqual({ operation: 'enable', outcome: 'refused', reason: 'worker_binding_unavailable' });
    expect(writes(w.calls)).toEqual([]);
  });

  it('waits for the worker to read its manifest, and gives up without proposing when it never does', async () => {
    let asked = 0; const waits = [];
    const w = world({ fetch: endpoint => (endpoint.endsWith('/completion-activation') && ++asked < 3 ? json(503, {}) : undefined) });
    const make = fetcher => createWorkerEvidence({ receipt: receipt(), fetcher, target: { url, projectId }, candidateSha: SHA, accessToken: TOKEN, serviceKey: SERVICE, pause: async ms => { waits.push(ms); } });
    const ports = createAccountCompletionActivationPorts({ sql: w.dependencies.sql, fetcher: w.dependencies.fetcher, authorize: () => {}, receipt: receipt(),
      target: { url, projectId }, candidateSha: SHA, serviceKey: SERVICE, accessToken: TOKEN });
    const seen = await ports.workerEvidence();
    await make(w.dependencies.fetcher).publish(seen.manifestJson, seen);
    expect(waits).toEqual([5000, 5000]);
    const never = world({ fetch: endpoint => (endpoint.endsWith('/completion-activation') ? json(503, {}) : undefined) });
    await expect(make(never.dependencies.fetcher).publish(seen.manifestJson, seen)).rejects.toThrow('ACCOUNT_DELETION_WORKERS_BINDING_NOT_READ');
    const refused = world({ fetch: endpoint => (endpoint.endsWith('/secrets') ? json(403, {}) : undefined) });
    await expect(make(refused.dependencies.fetcher).publish(seen.manifestJson, seen)).rejects.toThrow('ACCOUNT_DELETION_WORKERS_BINDING_NOT_PUBLISHED');
  });

  it.each([
    ['not green main', { notGreen: true }, 'not_authorized'],
    ['deletion already enabled', { state: { enabled: true, scopeDigest: 'd'.repeat(64), open: { activationId: ACTIVATION, confirmed: true, scopeDigest: 'd'.repeat(64) } } }, 'not_dormant'],
    ['unreadable state', { sql: text => (text.includes("jsonb_build_object('enabled'") ? 'not json\n' : undefined) }, 'state_unreadable'],
    ['two state rows', { sql: text => (text.includes("jsonb_build_object('enabled'") ? '{"enabled":false}\n{"enabled":false}\n' : undefined) }, 'state_unreadable'],
    ['drifted install', { sql: text => { if (text.includes('deletion routine differs')) throw new Error('drift'); return undefined; } }, 'postflight_failed'],
  ])('enable refuses with nothing written: %s', async (_name, over, reason) => {
    const w = world(over);
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toMatchObject({ outcome: 'refused', reason });
    expect(writes(w.calls)).toEqual([]);
    expect(w.calls.fetch).toEqual([]);
  });

  it('values reach SQL only as variables, writes are the only non-read-only statements, and the confirm request goes to the one fixed route', async () => {
    const w = world({ fetch: () => json(500, {}) });
    const ports = createAccountCompletionActivationPorts({ sql: w.dependencies.sql, fetcher: w.dependencies.fetcher, authorize: () => {},
      target: { url, projectId }, candidateSha: SHA, serviceKey: SERVICE });
    w.dependencies.sql = undefined;
    const answer = { outcome: 'deactivated', activationId: ACTIVATION };
    const scripted = createAccountCompletionActivationPorts({ fetcher: w.dependencies.fetcher, authorize: () => {}, target: { url, projectId },
      candidateSha: SHA, serviceKey: SERVICE,
      sql: (text, options) => { w.calls.sql.push({ text, readOnly: options.readOnly, vars: options.vars }); return `${JSON.stringify(answer)}\n`; } });
    expect(await scripted.deactivateExact('123-1', ACTIVATION)).toEqual(answer);
    expect(await scripted.deactivate('123-1')).toEqual(answer);
    await scripted.propose({ releaseRef: '123-1', scope: 'd'.repeat(64), challengeHash: 'e'.repeat(64),
      workers: { 'account-closure': { version: '41' } } });
    const issued = w.calls.sql.slice(-3);
    expect(issued.map(call => call.readOnly)).toEqual([false, false, false]);
    expect(issued[0].vars).toEqual({ release_ref: '123-1', activation_id: ACTIVATION });
    expect(issued[1].vars).toEqual({ release_ref: '123-1' });
    expect(issued[2].vars).toMatchObject({ workers: JSON.stringify({ 'account-closure': { version: '41' } }) });
    for (const call of issued) for (const value of Object.values(call.vars)) expect(call.text).not.toContain(value);
    await ports.readState();
    expect(w.calls.sql.at(-1).readOnly).toBe(true);
    const reply = await ports.confirm({ activationId: ACTIVATION, challenge: 'c'.repeat(64) });
    expect(reply).toEqual({ status: 500, body: {} });
    expect(w.calls.fetch).toHaveLength(1);
    expect(w.calls.fetch[0].endpoint).toBe(`${url}/functions/v1/account-closure/completion-activation`);
    expect(w.calls.fetch[0].init.redirect).toBe('error');
    expect(JSON.parse(w.calls.fetch[0].init.body)).toEqual({ activationId: ACTIVATION, challenge: 'c'.repeat(64) });
  });

  it('disable works without green main, without the service credential, and closes through the broad emergency mutation only', async () => {
    const scope = 'd'.repeat(64);
    let state = { enabled: true, scopeDigest: scope, open: { activationId: ACTIVATION, confirmed: true, scopeDigest: scope } };
    const w = world({ notGreen: true, environment: { ...environment, SUPABASE_SERVICE_ROLE_KEY: undefined, EXPECTED_HEAD_SHA: undefined },
      sql: text => {
        if (text.includes("jsonb_build_object('enabled'")) return `${JSON.stringify(state)}\n`;
        if (text.includes('deactivate_account_completion_v1')) { state = { enabled: false, scopeDigest: null, open: null }; return `${JSON.stringify({ outcome: 'deactivated', activationId: ACTIVATION })}\n`; }
        return undefined;
      } });
    expect(await runAccountCompletionActivationCommand(['disable'], w.dependencies)).toBe(0);
    expect(lastLine(w.calls)).toEqual({ operation: 'disable', outcome: 'disabled', reason: 'deactivated', activationId: ACTIVATION });
    expect(w.calls.authorize).toBe(0);
    expect(w.calls.fetch).toEqual([]);
    expect(writes(w.calls).map(call => call.vars)).toEqual([{ release_ref: '123-1' }]);
  });

  it('nothing sensitive is printed, a wrong target or argument refuses, and held exits 3', async () => {
    const w = world();
    await runAccountCompletionActivationCommand(['enable'], w.dependencies);
    expect(w.calls.out.join('')).not.toContain(SERVICE);
    const wrong = world({ environment: { ...environment, SUPABASE_URL: 'https://example.com' } });
    expect(await runAccountCompletionActivationCommand(['enable'], wrong.dependencies)).toBe(1);
    expect(lastLine(wrong.calls)).toMatchObject({ outcome: 'refused', reason: 'configuration_invalid' });
    expect(wrong.calls.sql).toEqual([]);
    const args = world();
    expect(await runAccountCompletionActivationCommand(['enable', '--force'], args.dependencies)).toBe(1);
    expect(lastLine(args.calls)).toEqual({ operation: 'invalid', outcome: 'refused', reason: 'arguments_invalid' });
    const held = world({ sql: text => (text.includes("jsonb_build_object('enabled'") ? 'not json\n' : undefined) });
    expect(await runAccountCompletionActivationCommand(['disable'], held.dependencies)).toBe(3);
    expect(lastLine(held.calls)).toEqual({ operation: 'disable', outcome: 'held', reason: 'state_unreadable' });
  });

  it('psql receives values as variables only, read-only by default, and never forwards its own error text', () => {
    const seen = [];
    const spawn = (command, args, options) => { seen.push({ command, args, options }); return { status: seen.length === 3 ? 1 : 0, stdout: 'row\n', stderr: 'statement text' }; };
    const sql = createPsql({ PGHOST: 'synthetic' }, spawn);
    expect(sql('SELECT 1;')).toBe('row\n');
    expect(seen[0].options.env.PGOPTIONS).toBe('-c default_transaction_read_only=on');
    sql("SELECT :'release_ref';", { readOnly: false, vars: { release_ref: '123-1' } });
    expect(seen[1].options.env.PGOPTIONS).toBeUndefined();
    expect(seen[1].args).toEqual(['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-v', 'release_ref=123-1', '-f', '-']);
    expect(seen[1].options.input).toBe("SELECT :'release_ref';");
    let message = '';
    try { sql('SELECT 1;'); } catch (error) { message = error.message; }
    expect(message).toBe('ACCOUNT_COMPLETION_SQL_FAILED');
    expect(() => sql('SELECT 1;', { vars: { 'bad name': 'x' } })).toThrow('ACCOUNT_COMPLETION_SQL_VARIABLE');
  });
});

describe('account deletion operations in the deliberate release workflow', () => {
  const text = readFileSync('.github/workflows/production-release.yml', 'utf8');
  const jobs = load(text).jobs;
  const enable = jobs['enable-account-deletion'], disable = jobs['disable-account-deletion'], validate = jobs['validate-account-deletion-operation'];
  const script = job => job.steps.map(step => step.run ?? '').join('\n');
  const stepEnv = job => job.steps.flatMap(step => Object.entries(step.env ?? {}).map(([name, value]) => ({ step: step.name, name, value: String(value) })));

  it('both run only in the reviewed production-db environment, serialized with database writes, from the current main head', () => {
    for (const job of [enable, disable]) {
      expect(job.environment).toBe('production-db');
      expect(job.concurrency).toEqual({ group: 'production-database-migrations', 'cancel-in-progress': false });
      expect(job.steps[0].with).toEqual({ ref: '${{ github.sha }}', 'persist-credentials': false });
      expect(job.needs).toContain('validate-account-deletion-operation');
      expect(job.if).toContain("needs.validate-account-deletion-operation.result == 'success'");
    }
    expect(validate.if).toContain("github.ref == 'refs/heads/main'");
    expect(validate.if).toContain("github.event_name == 'workflow_dispatch'");
    const check = script(validate);
    expect(check).toContain('[ "$EXPECTED_HEAD_SHA" = "$CURRENT_SHA" ]');
    expect(check).toContain('[ "$CONFIRM" = "RELEASE $OPERATION AT $EXPECTED_HEAD_SHA" ]');
    expect(check).toContain('required_reviewers');
    expect(check).toContain('== ["main"]');
  });

  it('enable also requires exact green main; the emergency disable deliberately does not', () => {
    expect(enable.needs).toEqual(['production-policy', 'validate-release', 'validate-account-deletion-operation']);
    expect(enable.if).toContain("needs.production-policy.outputs.allowed == 'true'");
    expect(disable.needs).toEqual(['validate-account-deletion-operation']);
    expect(disable.if).not.toContain('production-policy');
    expect(validate.needs).toBeUndefined();
  });

  it('the service credential exists in exactly one step (enable), no payment credential anywhere, and no workflow input reaches a script', () => {
    const service = [enable, disable, validate].flatMap(stepEnv).filter(entry => entry.value.includes('SUPABASE_SERVICE_ROLE_KEY'));
    expect(service).toEqual([{ step: 'Enable account deletion', name: 'SUPABASE_SERVICE_ROLE_KEY', value: '${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}' }]);
    for (const job of [enable, disable, validate]) {
      expect(JSON.stringify(job)).not.toMatch(/STRIPE/i);
      const body = script(job);
      expect(body).not.toContain('${{');
      expect(body).not.toMatch(/set -[a-z]*x|xtrace|\bprintenv\b|\benv\b\s*$/m);
      for (const step of job.steps.filter(s => s.run)) expect(step.run.startsWith('set -euo pipefail')).toBe(true);
    }
    // Inputs are compared in the validate step only; the two operation jobs take none.
    for (const job of [enable, disable]) for (const entry of stepEnv(job)) expect(entry.value.includes('inputs.') && entry.name !== 'DEPLOY_PRODUCTION').toBe(false);
    expect(script(enable)).toContain('node scripts/account-completion-activation.mjs enable');
    expect(script(disable)).toContain('node scripts/account-completion-activation.mjs disable');
  });

  it('enable reads the version record of a successful Edge release of exactly this commit, and refuses without one', () => {
    const names = enable.steps.map(step => step.name), read = enable.steps.find(step => step.name === "Read this commit's Edge release record");
    expect(names.indexOf(read.name)).toBeLessThan(names.indexOf('Enable account deletion'));
    expect(read.env.EXPECTED_HEAD_SHA).toBe('${{ github.sha }}');
    expect(read.run).toContain('head_sha=$EXPECTED_HEAD_SHA&event=workflow_dispatch&status=success');
    expect(read.run.trimEnd().endsWith('exit 1')).toBe(true);
    expect(script(enable)).toContain('export EDGE_RECONCILIATION_FILE="$RUNNER_TEMP/edge-release/edge-version-reconciliation.json"');
    expect(text).not.toContain('NOT PRODUCTION-READY');
  });
});
