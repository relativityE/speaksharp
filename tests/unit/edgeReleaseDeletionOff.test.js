// @vitest-environment node
// `edge-functions-deletion-off`: one approval that switches account deletion off and then publishes the Edge Functions.
// The job's own step scripts are run here, in order, with GitHub's own step rules and stand-in commands. No network, database or
// credential. Every step is failed in turn: nothing may be published unless deletion read back as off and its authority was revoked.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

const load = name => yaml.load(readFileSync(resolve(process.cwd(), `.github/workflows/${name}.yml`), 'utf8'));
const edge = load('deploy-supabase-migrations'), release = load('production-release');
const OPERATION = 'edge-functions-deletion-off';
const SHA = 'a'.repeat(40);
const steps = edge.jobs['deploy-edge-functions'].steps;
const named = name => steps.find(step => step.name === name);
const evaluate = (expression, context) => runInNewContext(String(expression).replace(/^\$\{\{|\}\}$/g, '').replace(/(needs|steps)\.([\w-]+)\./g, '$1["$2"].'), context);

const MAIN = 'production-release-policy.mjs authorize', EARLY = 't2-migration-postflight.mjs verify before-deletion-off', STRICT = 't2-migration-postflight.mjs verify edge-release';
const OFF = 'account-completion-activation.mjs disable', REVOKE = 'account-closure-invalidate.mjs', PUBLISH = 'publish-edge-functions.mjs';
const PLAIN = [MAIN, STRICT, MAIN, REVOKE, MAIN, PUBLISH];
const COMBINED = [MAIN, EARLY, MAIN, OFF, ...PLAIN.slice(1)];

/** Runs the job up to and including its report. `failAt` fails that one production command by its place in the order. */
function run({ switchOff = true, failAt = -1, code = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deletion-off-'));
  try {
    // Every production command is one of these `node` calls; each is logged, and the chosen one fails.
    writeFileSync(join(dir, 'node'), `#!/bin/bash
echo "\${*#scripts/}" >> "$LOG"
[ "$(wc -l < "$LOG")" -eq "$FAIL_AT" ] && exit "$CODE"
exit 0
`, { mode: 0o755 });
    writeFileSync(join(dir, 'bash'), '#!/bin/bash\ncase "$1" in *pooler-connection.sh) echo "PGHOST=synthetic" > "$2" ;; esac\nexit 0\n', { mode: 0o755 });
    for (const name of ['sudo']) writeFileSync(join(dir, name), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    for (const file of ['log', 'summary']) writeFileSync(join(dir, file), '');
    const outcomes = {}; let ok = true;
    for (const step of steps.filter(({ run: script, name }) => script && !/^(Capture|Reconcile) /.test(name))) {
      const context = { inputs: { switch_deletion_off: switchOff }, needs: { 'invalidate-account-closure-authority': { result: 'skipped' } },
        steps: new Proxy({}, { get: (_target, id) => ({ outcome: outcomes[id] ?? '' }) }), always: () => true };
      const wanted = step.if === undefined ? true : evaluate(step.if, context);
      const starts = wanted && (ok || /always\(\)/.test(step.if ?? ''));
      if (!starts) { if (step.id) outcomes[step.id] = 'skipped'; continue; }
      const env = Object.fromEntries(Object.entries(step.env ?? {}).filter(([, value]) => /^\$\{\{ .*steps\./.test(value)).map(([key, value]) => [key, evaluate(value, context)]));
      const result = spawnSync('/bin/bash', ['-e', '-c', step.run], { encoding: 'utf8', timeout: 10_000, env: { PATH: `${dir}:/usr/bin:/bin`, LOG: join(dir, 'log'), FAIL_AT: String(failAt + 1),
        CODE: String(code), RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', SUPABASE_PROJECT_ID: 'synthetic',
        SUPABASE_DB_PASSWORD: 'synthetic', SUPABASE_ACCESS_TOKEN: 'synthetic', ...env } });
      if (step.id) outcomes[step.id] = result.status === 0 ? 'success' : 'failure';
      ok &&= result.status === 0;
    }
    const commands = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(line => (line.startsWith(PUBLISH) ? PUBLISH : line));
    return { ok, commands, report: readFileSync(join(dir, 'summary'), 'utf8').trim() };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('one approval switches account deletion off and then publishes the Edge Functions', () => {
  it('reads first, switches off, proves OFF again, revokes authority, then publishes', () => {
    expect(run()).toEqual({ ok: true, commands: COMBINED, report:
      'Account deletion was switched off and read back as off. Deletion authority was revoked, then the publish step succeeded. The version checks decide the release. Nothing was retried or switched back on.' });
  });

  it('a plain Edge release runs exactly what it ran before and never touches the switch', () => {
    expect(run({ switchOff: false })).toMatchObject({ ok: true, commands: PLAIN });
    for (const value of [null, '', 'true']) expect(run({ switchOff: value }).commands).not.toContain(OFF);
  });

  const unknown = 'Switching account deletion off was NOT confirmed: its state is unknown, so read it back before anything else. Deletion authority was not touched and NO function was published.';
  const verified = 'Account deletion was switched off and read back as off';
  /** What must be said when the command at this place in the order fails. */
  const saidAt = (index, command) => {
    const off = COMBINED.indexOf(OFF), revoke = COMBINED.indexOf(REVOKE);
    if (index < off) return ['Stopped before any change'];
    if (index === off) return [unknown];
    if (index < revoke) return [`${verified}, and stays off. Deletion authority was not touched and NO function was published.`];
    if (index === revoke) return [`${verified}. `, 'Revoking deletion authority was NOT confirmed', 'NO function was published'];
    return command === PUBLISH ? [`${verified}. `, 'STOPPED partway', 'Account deletion stays off'] : [`${verified}. `, 'NO function was published. Account deletion stays off.'];
  };
  it.each(COMBINED.map((command, index) => [index + 1, command, index]))('stops at step %i (%s) when it fails, and says what is true then', (_place, command, index) => {
    const { ok, commands, report } = run({ failAt: index });
    expect(ok).toBe(false);
    expect(commands).toEqual(COMBINED.slice(0, index + 1));
    for (const part of saidAt(index, command)) expect(report).toContain(part);
    expect(report.endsWith('Nothing was retried or switched back on.')).toBe(true);
  });

  it.each([1, 3])('a switch-off that is refused or only held (exit %i) publishes nothing', code => {
    const { commands, report } = run({ failAt: COMBINED.indexOf(OFF), code });
    expect(commands.at(-1)).toBe(OFF);
    expect(report).toContain(unknown);
  });

  it.each(['failure', 'cancelled'])('a switch-off that ends as "%s" is reported as unknown', outcome => {
    const said = spawnSync('/bin/bash', ['-ec', steps.at(-1).run], { encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', AUTHORITY_OUTCOME: 'skipped', DEPLOY_OUTCOME: 'skipped', DELETION_OFF_OUTCOME: outcome, GITHUB_STEP_SUMMARY: '/dev/null' } });
    expect(said.stdout).toContain(unknown);
  });

  /** The real switch-off step and the real command, against a database stand-in that holds one on/off row. */
  const switchOff = (start, { fails = '', keeps = false } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'deletion-switch-'));
    const scope = 'd'.repeat(64), activationId = '11111111-1111-4111-8111-111111111111';
    try {
      writeFileSync(join(dir, 'state'), start);
      for (const file of ['summary', 'calls']) writeFileSync(join(dir, file), '');
      writeFileSync(join(dir, 't2-pooler.env'), 'PGHOST=synthetic\n');
      // The stand-in below uses require; say so, because a temporary folder inside this repository would make it an ES module.
      writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
      writeFileSync(join(dir, 'psql'), `#!${process.execPath}
const fs = require('node:fs'), dir = ${JSON.stringify(dir)}, text = fs.readFileSync(0, 'utf8');
const writes = text.includes('deactivate_account_completion_v1'), call = writes ? 'write' : 'read';
fs.appendFileSync(dir + '/calls', call + (process.env.SUPABASE_ACCESS_TOKEN ? ' TOKEN' : '') + (writes === /read_only=on/.test(process.env.PGOPTIONS ?? '') ? ' WRONG_MODE' : '') + '\\n');
const count = fs.readFileSync(dir + '/calls', 'utf8').split('\\n').filter(line => line.startsWith(call)).length;
if (${JSON.stringify(fails)} === call + count) process.exit(2);
if (writes) { if (!${keeps}) fs.writeFileSync(dir + '/state', 'off'); console.log(JSON.stringify({ outcome: 'deactivated', activationId: '${activationId}' })); }
else console.log(JSON.stringify(fs.readFileSync(dir + '/state', 'utf8') === 'off' ? { enabled: false, scopeDigest: null, open: null }
  : { enabled: true, scopeDigest: '${scope}', open: { activationId: '${activationId}', confirmed: true, scopeDigest: '${scope}' } }));
`, { mode: 0o755 });
      const step = named('Switch account deletion off and read it back');
      const result = spawnSync('/bin/bash', ['-e', '-c', step.run], { encoding: 'utf8', timeout: 20_000, env: { PATH: `${dir}:${resolve(process.execPath, '..')}:/usr/bin:/bin`, RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', SUPABASE_PROJECT_ID: 'synthetic', SUPABASE_DB_PASSWORD: 'synthetic-password', SUPABASE_ACCESS_TOKEN: 'synthetic-token' } });
      const { outcome, reason } = JSON.parse(result.stdout);
      return { status: result.status, outcome, reason, state: readFileSync(join(dir, 'state'), 'utf8'), calls: readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it.each([
    ['deletion on is switched off and read back', 'on', {}, { status: 0, outcome: 'disabled', reason: 'deactivated', state: 'off', calls: ['read', 'write', 'read'] }],
    ['deletion already off writes nothing', 'off', {}, { status: 0, outcome: 'disabled', reason: 'not_active', state: 'off', calls: ['read'] }],
    ['a first read that fails writes nothing', 'on', { fails: 'read1' }, { status: 3, outcome: 'held', reason: 'state_unreadable', state: 'on', calls: ['read'] }],
    ['a write without an answer is not repeated', 'on', { fails: 'write1' }, { status: 3, outcome: 'held', reason: 'deactivation_unreadable', state: 'on', calls: ['read', 'write'] }],
    ['a read-back that fails is not success', 'on', { fails: 'read2' }, { status: 3, outcome: 'held', reason: 'readback_failed', state: 'off', calls: ['read', 'write', 'read'] }],
    ['a read-back that still shows on is not success', 'on', { keeps: true }, { status: 3, outcome: 'held', reason: 'readback_failed', state: 'on', calls: ['read', 'write', 'read'] }],
  ])('the real switch-off: %s', (_name, start, over, expected) => {
    expect(switchOff(start, over)).toEqual(expected);
  });
});

describe('the operation is explicit, exact and separate', () => {
  const confirm = (operation, text) => spawnSync('/bin/bash', ['-c', release.jobs['validate-release'].steps[0].run],
    { env: { PATH: '/usr/bin:/bin', OPERATION: operation, EXPECTED_HEAD_SHA: SHA, CONFIRM: text, AUTHORIZE_COACHING_DRAIN: 'false' } }).status;
  it('needs its own typed confirmation for the exact commit', () => {
    expect(confirm(OPERATION, `RELEASE ${OPERATION} AT ${SHA}`)).toBe(0);
    for (const text of [`RELEASE edge-functions AT ${SHA}`, `RELEASE disable-account-deletion AT ${SHA}`, `RELEASE ${OPERATION} AT ${'b'.repeat(40)}`, '']) expect(confirm(OPERATION, text)).not.toBe(0);
    expect(confirm('edge-functions', `RELEASE ${OPERATION} AT ${SHA}`)).not.toBe(0);
  });

  /** The gate step's real script, against a stand-in `gh` that answers with the given environment. */
  const gate = step => (environment, branches) => {
    const dir = mkdtempSync(join(tmpdir(), 'deletion-off-gate-'));
    try {
      const answer = value => (value === undefined ? 'exit 1' : `cat <<'JSON'\n${JSON.stringify(value)}\nJSON`);
      writeFileSync(join(dir, 'gh'), `#!/bin/bash\ncase "$*" in\n*deployment-branch-policies) ${answer(branches)}\n;;\n*) ${answer(environment)}\n;;\nesac\n`, { mode: 0o755 });
      return spawnSync('/bin/bash', ['-c', step.run], { env: { PATH: `${dir}:${process.env.PATH}`, REPOSITORY: 'o/r', GH_TOKEN: 'synthetic' } }).status;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it('is refused before the protected job unless the existing environment is reviewed and allows main only', () => {
    const [, step] = release.jobs['validate-release'].steps;
    expect(release.jobs['release-edge'].needs).toContain('validate-release');
    for (const operation of release.on.workflow_dispatch.inputs.operation.options) expect(evaluate(step.if, { inputs: { operation } })).toBe([OPERATION, 'full-release'].includes(operation));
    // Word for word the check the separate deletion operations make.
    const check = text => text.slice(text.indexOf('gh api "repos'), text.indexOf('== ["main"]')).replace(/\s+/g, ' ');
    expect(check(step.run)).toBe(check(release.jobs['validate-account-deletion-operation'].steps[0].run));
    const status = gate(step);
    const reviewed = { deployment_branch_policy: { custom_branch_policies: true }, protection_rules: [{ type: 'required_reviewers', reviewers: [{}] }] };
    const main = [{ branch_policies: [{ name: 'main' }] }];
    expect(status(reviewed, main)).toBe(0);
    for (const [environment, branches] of [[undefined, main], [reviewed, undefined], [{ ...reviewed, protection_rules: [] }, main], [{ ...reviewed, protection_rules: [{ type: 'required_reviewers', reviewers: [] }] }, main],
      [{ ...reviewed, deployment_branch_policy: null }, main], [{ ...reviewed, deployment_branch_policy: { custom_branch_policies: false } }, main],
      [reviewed, [{ branch_policies: [] }]], [reviewed, [{ branch_policies: [{ name: 'main' }, { name: 'release/*' }] }]], [reviewed, [{ branch_policies: [{ name: 'dev' }] }]]]) expect(status(environment, branches)).not.toBe(0);
  });

  const needs = { 'production-policy': { outputs: { allowed: 'true' } }, 'validate-release': { result: 'success' }, 'validate-account-deletion-operation': { result: 'success', outputs: {} },
    'verify-coaching-readiness-release-gate': { result: 'success' } };
  const github = { event_name: 'workflow_dispatch', ref: 'refs/heads/main', run_attempt: 1 };
  const publishing = operation => Object.entries(release.jobs).filter(([name, job]) => !['production-policy', 'validate-release'].includes(name)
    && evaluate(job.if, { inputs: { deploy_production: true, operation, authorize_coaching_drain_invalidation: false }, needs, github })).map(([name]) => name);
  it('starts only the one Edge job, and no other operation ever asks for the switch-off', () => {
    expect(publishing(OPERATION)).toEqual(['release-edge']);
    expect(publishing('edge-functions')).toEqual(['release-edge']);
    expect(publishing('disable-account-deletion')).toEqual(['validate-account-deletion-operation', 'disable-account-deletion']);
    const caller = release.jobs['release-edge'];
    const asks = operation => evaluate(caller.with.switch_deletion_off, { inputs: { operation } });
    for (const operation of release.on.workflow_dispatch.inputs.operation.options) expect(asks(operation)).toBe([OPERATION, 'full-release'].includes(operation));
    // Account deletion is later switched on against this same job's version record, so the job and operation names stay the same.
    expect(caller.with.operation).toBe('edge-functions');
    expect(release.jobs['release-account-closure'].with.switch_deletion_off).toBeUndefined();
  });

  it('defaults to off, cannot be asked for by a direct dispatch, and is refused with any other operation', () => {
    expect(edge.on.workflow_call.inputs.switch_deletion_off).toMatchObject({ type: 'boolean', required: false, default: false });
    expect(edge.on.workflow_dispatch.inputs.switch_deletion_off).toBeUndefined();
    const step = edge.jobs['validate-edge-configuration'].steps.find(({ id }) => id === 'resolve');
    const dir = mkdtempSync(join(tmpdir(), 'deletion-off-scope-'));
    try {
      const status = (operation, value) => spawnSync('/bin/bash', ['-c', step.run], { env: { PATH: '/usr/bin:/bin', EVENT_NAME: 'workflow_dispatch', OPERATION: operation, CONFIRM_INPUT: 'DEPLOY',
        CALLED_DEPLOY_EDGE: 'true', SWITCH_DELETION_OFF: value, GITHUB_OUTPUT: join(dir, 'output') } }).status;
      expect(status('edge-functions', 'true')).toBe(0);
      for (const operation of ['edge-functions', 'migrations', 'all', 'account-closure-only']) for (const value of ['false', '']) expect(status(operation, value)).toBe(0);
      for (const operation of ['migrations', 'migrations-and-edge-functions', 'secrets', 'all', 'account-closure-only']) expect(status(operation, 'true')).toBe(1);
      expect(status('edge-functions', 'yes')).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('adds no job, approval, lock or credential', () => {
    const job = edge.jobs['deploy-edge-functions'];
    expect(job.environment).toBe('production-db');
    const added = steps.filter(step => step.if === '${{ inputs.switch_deletion_off == true }}');
    expect(added.map(step => step.name)).toEqual(['Check the database before switching account deletion off (read-only)',
      'Recheck exact green main immediately before switching account deletion off', 'Switch account deletion off and read it back']);
    expect([...new Set(added.flatMap(step => Object.values(step.env)).join(' ').match(/secrets\.\w+/g))]).toEqual(['secrets.SUPABASE_DB_PASSWORD']);
    for (const step of added) expect(step['continue-on-error']).toBeUndefined();
    expect(named('Switch account deletion off and read it back').run).toContain('unset DB_URL SUPABASE_ACCESS_TOKEN');
  });
});
