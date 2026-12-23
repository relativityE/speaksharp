// @vitest-environment node
// Real-port wiring for the deletion operator step, with every effect injected. Synthetic values only: no database, no
// network, no credential. The central property: with the reviewed collector as it is today, enable can only refuse, and it
// refuses before any registration, proposal or confirmation.
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { createPsql, runAccountCompletionActivationCommand } from '../../scripts/account-completion-activation.mjs';
import { ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS, ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 as RUNNER_SCHEMA,
  createAccountCompletionActivationPorts } from '../../scripts/lib/accountCompletionActivationPorts.mjs';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 as WORKER_SCHEMA }
  from '../../backend/supabase/functions/_shared/accountClosureCompletionRuntimeBinding.ts';
import { createAccountClosureCurrentFacts } from '../../scripts/lib/accountClosureCurrentFacts.mjs';

const projectId = 'abcdefghijklmnopqrst';
const url = `https://${projectId}.supabase.co`;
const SHA = 'a'.repeat(40);
const SERVICE = 'synthetic-service-credential';
const ACTIVATION = '11111111-1111-4111-8111-111111111111';
const PIN = '0f8f6b1e-1111-4222-8333-444455556666';
const environment = { RELEASE_REF: '123-1', EXPECTED_HEAD_SHA: SHA, SUPABASE_URL: url, SUPABASE_PROJECT_ID: projectId, SUPABASE_SERVICE_ROLE_KEY: SERVICE };
const holdWithFacts = () => ({ status: 'HOLD', reason: 'MISSING_AUTHORITATIVE_DRAIN_EVIDENCE', activationAuthorized: false,
  facts: { configDigest: 'b'.repeat(64), functions: [{ function: 'account-closure', id: PIN, version: 41, candidateSha: SHA }],
    effectiveRuntimeObservations: [{ function: 'account-closure', projectId, deploymentId: `${projectId}_${PIN}_41` }] } });

/** Records every statement and request. State reads answer dormant; everything else answers as scripted. */
function world(over = {}) {
  const calls = { sql: [], fetch: [], authorize: 0, out: [] };
  const state = over.state ?? { enabled: false, scopeDigest: null, open: null };
  return { calls,
    dependencies: { environment: over.environment ?? environment, stdout: text => calls.out.push(text),
      authorize: () => { calls.authorize += 1; if (over.notGreen) throw new Error('not green'); },
      readFacts: over.readFacts,
      sql: (text, options = {}) => {
        calls.sql.push({ text, readOnly: options.readOnly, vars: options.vars });
        if (over.sql) { const answer = over.sql(text, options); if (answer !== undefined) return answer; }
        if (text.includes("jsonb_build_object('enabled'")) return `${JSON.stringify(state)}\n`;
        return 'ok\n';
      },
      fetcher: async (endpoint, init) => { calls.fetch.push({ endpoint, init }); return new Response('{}', { status: 500 }); } } };
}
const writes = calls => calls.sql.filter(call => call.readOnly !== true);
const lastLine = calls => JSON.parse(calls.out.at(-1));

describe('account completion activation: real ports fail closed', () => {
  it('the runner pins the same runtime schema digest as the deployed worker', () => {
    expect(RUNNER_SCHEMA).toBe(WORKER_SCHEMA);
  });

  it('enable with no collector configured refuses before any write, registration, proposal or confirm request', async () => {
    const w = world();
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toEqual({ operation: 'enable', outcome: 'refused', reason: 'worker_scope_unavailable',
      activationBlockers: ['AUTHORITATIVE_LEGACY_WORKER_DRAIN_EVIDENCE', 'PROTECTED_EFFECTIVE_RUNTIME_CONFIG_READBACK'] });
    expect(w.calls.authorize).toBe(1);
    expect(writes(w.calls)).toEqual([]);
    expect(w.calls.fetch).toEqual([]);
  });

  it('enable with the collector holding (as it always does today) refuses at drain authority with nothing written or requested', async () => {
    let reads = 0;
    const w = world({ readFacts: async () => { reads += 1; return holdWithFacts(); } });
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toMatchObject({ operation: 'enable', outcome: 'refused', reason: 'drain_authority_unavailable',
      activationBlockers: ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS });
    // Fresh evidence for the scope and again for the drain; never a registration, a proposal or a confirm request.
    expect(reads).toBe(2);
    expect(writes(w.calls)).toEqual([]);
    expect(w.calls.sql.some(call => call.text.includes('SELECT public.propose_account_completion_activation_v1('))).toBe(false);
    expect(w.calls.fetch).toEqual([]);
  });

  it('the reviewed collector itself can only hold: its named missing capabilities are exactly the listed blockers', async () => {
    // Every read is refused, so nothing is observed; what matters is the only status the collector can return.
    const collector = createAccountClosureCurrentFacts({ url, projectId, environment: 'production', candidateSha: SHA,
      managementToken: 'synthetic', serviceKey: SERVICE, stripeKey: 'synthetic', stripeAccountId: 'acct_synthetic',
      artifacts: ['stripe-checkout', 'account-closure'].map(name => ({ function: name, id: PIN, version: 1, bundleDigest: 'c'.repeat(64), candidateSha: SHA })) },
      async () => new Response('{}', { status: 403 }));
    const result = await collector.readAvailableFacts();
    expect(result.status).toBe('HOLD');
    expect(result.activationAuthorized).toBe(false);
    const source = (await import('node:fs')).readFileSync('scripts/lib/accountClosureCurrentFacts.mjs', 'utf8');
    for (const blocker of ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS) expect(source).toContain(`'${blocker}'`);
    expect(source.match(/status: '([A-Z_]+)'/g).every(status => status === "status: 'HOLD'")).toBe(true);
  });

  it.each([
    ['not green main', { notGreen: true }, 'not_authorized'],
    ['deletion already enabled', { state: { enabled: true, scopeDigest: 'd'.repeat(64), open: { activationId: ACTIVATION, confirmed: true, scopeDigest: 'd'.repeat(64) } } }, 'not_dormant'],
    ['unreadable state', { sql: text => (text.includes("jsonb_build_object('enabled'") ? 'not json\n' : undefined) }, 'state_unreadable'],
    ['two state rows', { sql: text => (text.includes("jsonb_build_object('enabled'") ? '{"enabled":false}\n{"enabled":false}\n' : undefined) }, 'state_unreadable'],
    ['drifted install', { sql: text => { if (text.includes('never-billed routine differs')) throw new Error('drift'); return undefined; } }, 'postflight_failed'],
  ])('enable refuses with nothing written: %s', async (_name, over, reason) => {
    const w = world({ readFacts: async () => holdWithFacts(), ...over });
    expect(await runAccountCompletionActivationCommand(['enable'], w.dependencies)).toBe(1);
    expect(lastLine(w.calls)).toMatchObject({ outcome: 'refused', reason });
    expect(writes(w.calls)).toEqual([]);
    expect(w.calls.fetch).toEqual([]);
  });

  it('a stale expected scope (worker redeployed since the manifest was prepared) refuses before any proposal', async () => {
    const ports = createAccountCompletionActivationPorts({ sql: () => 'ok\n', fetcher: fetch, authorize: () => {}, readFacts: async () => holdWithFacts(),
      target: { url, projectId }, candidateSha: SHA, serviceKey: SERVICE, expectedScopeDigest: 'f'.repeat(64) });
    await expect(ports.workerScope()).rejects.toThrow('ACCOUNT_COMPLETION_PORT_SCOPE_STALE');
    const fresh = createAccountCompletionActivationPorts({ sql: () => 'ok\n', fetcher: fetch, authorize: () => {}, readFacts: async () => holdWithFacts(),
      target: { url, projectId }, candidateSha: SHA, serviceKey: SERVICE });
    expect(await fresh.workerScope()).toMatch(/^[a-f0-9]{64}$/);
    await expect(fresh.drain()).rejects.toMatchObject({ message: 'ACCOUNT_COMPLETION_PORT_DRAIN_EVIDENCE_MISSING' });
  });

  it('values reach SQL only as variables, writes are the only non-read-only statements, and the confirm request goes to the one fixed route', async () => {
    const w = world();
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
      drain: { attestationId: ACTIVATION, generation: '7', bindingDigest: 'b'.repeat(64), context: { candidateSha: SHA } } });
    const issued = w.calls.sql.slice(-3);
    expect(issued.map(call => call.readOnly)).toEqual([false, false, false]);
    expect(issued[0].vars).toEqual({ release_ref: '123-1', activation_id: ACTIVATION });
    expect(issued[1].vars).toEqual({ release_ref: '123-1' });
    expect(issued[2].vars).toMatchObject({ generation: '7', context: JSON.stringify({ candidateSha: SHA }) });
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
    const w = world({ readFacts: async () => holdWithFacts() });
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

  it('the service credential exists in exactly one step (enable), no provider credential anywhere, and no workflow input reaches a script', () => {
    const service = [enable, disable, validate].flatMap(stepEnv).filter(entry => entry.value.includes('SUPABASE_SERVICE_ROLE_KEY'));
    expect(service).toEqual([{ step: 'Enable account deletion (refuses until the drain evidence exists)', name: 'SUPABASE_SERVICE_ROLE_KEY',
      value: '${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}' }]);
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

  it('the workflow states that enable is not production-ready and names both blockers', () => {
    expect(text).toContain('NOT PRODUCTION-READY');
    for (const blocker of ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS) expect(text).toContain(blocker);
  });
});
