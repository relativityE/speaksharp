// Offline controls for scripts/ci/local-stack-start.sh (nightly run 51690450753: #29 refused inside `supabase start`).
// Fake `supabase` and `docker`; nothing starts. The installed migrations are never edited, only held aside and put back.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

const GOAL_29 = '20261224025117_goal_sync_weekly_column_grant_29.sql';
const MIGRATIONS = ['20251217_add_webhook_idempotency.sql', '20261223020000_earlier.sql', GOAL_29, '20261224154000_later.sql', 'test_usage_rpc.sql'];
const PASS = 'goal-sync-preflight=pass; existing RLS and no end-user grants verified';
const live = readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8');

function sandbox({ startExit = 0, preflight = PASS, without29 = false, collide = false, portable = false, owner = 'billing-local-stack-1-1',
  project = 'billing-local-stack-1-1', configProject = 'billing-local-stack-1-1', touchEarlier = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-start-'));
  const migrations = join(dir, 'backend', 'supabase', 'migrations');
  mkdirSync(migrations, { recursive: true });
  mkdirSync(join(dir, 'scripts', 'ci'), { recursive: true });
  for (const f of ['scripts/goal-sync-test-baseline.sql', 'scripts/goal-sync-db-preflight.sql', 'scripts/ci/local-stack-start.sh']) copyFileSync(f, join(dir, f));
  for (const f of MIGRATIONS) if (!(without29 && f === GOAL_29)) writeFileSync(join(migrations, f), `-- ${f}\n`);
  writeFileSync(join(dir, 'backend', 'supabase', 'config.toml'), `project_id = "${configProject}"\n`);
  const log = join(dir, 'calls.log');
  // supabase: logs each call and, for start, the migrations it would apply; docker: logs which script it was fed.
  // collide: something writes a file named like a held migration while it is held, so putting it back must not overwrite it.
  writeFileSync(join(dir, 'supabase'), `#!/bin/bash\nif [ "$1" = start ]; then echo "start $(ls ${migrations} | tr '\\n' ' ')" >> ${log};${collide ? ` echo other > ${migrations}/${GOAL_29};` : ''}${touchEarlier ? ` echo changed >> ${migrations}/20261223020000_earlier.sql;` : ''} exit ${startExit}; fi\necho "$*" >> ${log}\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'docker'), `#!/bin/bash\nif [ "$1" = container ]; then echo "docker inspect $5" >> ${log}; echo "/supabase_db_${owner} ${owner}"; exit 0; fi\nbody="$(cat)"\nif grep -q 'GOAL_SYNC_TEST_BASELINE_REFUSED' <<<"$body"; then echo "docker baseline $3" >> ${log};\nelse echo "docker preflight $3" >> ${log}; echo '${preflight}'; fi\n`, { mode: 0o755 });
  // portable: only these tools, a strict `mv` that refuses every option (BSD has no -t), and no sha256sum (stock macOS).
  let path = `${dir}:${process.env.PATH}`;
  if (portable) {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const which = (tool: string) => spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    for (const tool of ['bash', 'basename', 'mktemp', 'cut', 'rmdir', 'tail', 'shasum', 'cat', 'grep', 'ls', 'tr']) symlinkSync(which(tool), join(bin, tool));
    const realMv = which('mv');
    writeFileSync(join(bin, 'mv'), `#!${which('bash')}\n[ "$1" = -- ] || { echo "mv: option $1 not supported" >&2; exit 64; }\nshift\nexec ${realMv} -- "$@"\n`, { mode: 0o755 });
    path = `${dir}:${bin}`;
  }
  const run = () => spawnSync(portable ? join(dir, 'bin', 'bash') : 'bash', ['scripts/ci/local-stack-start.sh', '-x', 'studio'], { cwd: dir, encoding: 'utf8',
    env: { PATH: path, SUPABASE_WORKDIR: 'backend', LOCAL_STACK_PROJECT: project } });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } };
  const listed = () => readdirSync(migrations).sort();
  const bytes = () => MIGRATIONS.filter(f => !(without29 && f === GOAL_29)).map(f => readFileSync(join(migrations, f), 'utf8'));
  return { dir, run, calls, listed, bytes, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('start applies only what precedes #29; then baseline, unchanged preflight, and #29 + later through the CLI, in that order', () => {
  const s = sandbox();
  try {
    const before = s.bytes();
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(s.calls(), [
      'start 20251217_add_webhook_idempotency.sql 20261223020000_earlier.sql test_usage_rpc.sql ',
      'docker inspect supabase_db_billing-local-stack-1-1',
      'docker baseline supabase_db_billing-local-stack-1-1',
      'docker preflight supabase_db_billing-local-stack-1-1',
      'migration up --workdir backend --local']);
    assert.deepEqual(s.listed(), [...MIGRATIONS].sort());
    assert.deepEqual(s.bytes(), before, 'migrations put back byte for byte');
  } finally { s.done(); }
});

test('portable: with only BSD-style tools (no mv flags, no sha256sum) the held start still runs and restores', () => {
  const s = sandbox({ portable: true });
  try {
    const before = s.bytes();
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(s.calls().at(-1), 'migration up --workdir backend --local');
    assert.deepEqual(s.listed(), [...MIGRATIONS].sort());
    assert.deepEqual(s.bytes(), before);
  } finally { s.done(); }
});

test('negative control: a held migration that cannot be put back is a loud failure, never overwritten, and stops the start', () => {
  const s = sandbox({ collide: true });
  try {
    const r = s.run();
    assert.equal(r.status, 70, r.stderr + r.stdout);
    assert.match(r.stdout, new RegExp(`::error::Cannot put back ${GOAL_29}: a file of that name is already in the migrations folder\\.`));
    assert.match(r.stdout, /::error::Held migrations were not all put back; they remain in /);
    const held = /they remain in (\S+)\./.exec(r.stdout)?.[1] ?? '';
    assert.equal(readFileSync(join(held, GOAL_29), 'utf8'), `-- ${GOAL_29}\n`, 'the held copy is kept');
    assert.equal(s.calls().length, 1, 'no baseline, preflight or migration up after a failed put-back');
    rmSync(held, { recursive: true, force: true });
  } finally { s.done(); }
});

test('negative control: a failed start whose original migration bytes changed is exit 70, not the start\'s own exit', () => {
  const s = sandbox({ startExit: 3, touchEarlier: true });
  try {
    const r = s.run();
    assert.equal(r.status, 70, r.stderr + r.stdout);
    assert.match(r.stdout, /::error::The migrations folder does not match its original bytes\./);
  } finally { s.done(); }
});

test('negative controls: only this run\'s own disposable project and database container get the baseline', () => {
  for (const [label, options, error] of [
    ['a database container labelled for another project', { owner: 'billing-local-stack-2-1' }, /::error::The database container is not this run's disposable stack; no baseline was set\./],
    ['a project id that is not run-unique', { project: 'speaksharp', configProject: 'speaksharp' }, /::error::Not a run-unique disposable stack project; refusing to start\./],
    ['a stack config for another project', { configProject: 'billing-local-stack-2-1' }, /::error::The stack config is not this run's project; refusing to start\./],
  ] as const) {
    const s = sandbox(options);
    try {
      const r = s.run();
      assert.notEqual(r.status, 0, label);
      assert.match(r.stdout, error, label);
      assert.ok(!s.calls().some(c => c.startsWith('docker baseline') || c.startsWith('migration up')), label);
      assert.deepEqual(s.listed(), [...MIGRATIONS].sort(), label);
    } finally { s.done(); }
  }
});

test('negative control: a preflight that does not pass stops before #29 is applied', () => {
  const s = sandbox({ preflight: 'something else' });
  try {
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /::error::The #29 production preflight did not pass on the test baseline\./);
    assert.ok(!s.calls().some(c => c.startsWith('migration up')));
    assert.deepEqual(s.listed(), [...MIGRATIONS].sort());
  } finally { s.done(); }
});

test('negative control: a failed start puts every held migration back and sets no baseline', () => {
  const s = sandbox({ startExit: 3 });
  try {
    const r = s.run();
    assert.equal(r.status, 3);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(s.listed(), [...MIGRATIONS].sort());
  } finally { s.done(); }
});

test('negative control: without #29 in the folder it refuses before starting anything', () => {
  const s = sandbox({ without29: true });
  try {
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test('the baseline touches only user_goals\' anon and authenticated rights and refuses once #29 is recorded', () => {
  const sql = readFileSync('scripts/goal-sync-test-baseline.sql', 'utf8').replace(/--[^\n]*\n/g, '');
  assert.deepEqual(sql.match(/\b(GRANT|REVOKE|ALTER|CREATE|DROP|INSERT|UPDATE|DELETE)\b[^;]*/gi), ['REVOKE ALL ON TABLE public.user_goals FROM anon, authenticated']);
  assert.match(sql, /schema_migrations WHERE version='20261224025117'\)\s+THEN RAISE EXCEPTION 'GOAL_SYNC_TEST_BASELINE_REFUSED'/);
});

test('the J1.d smoke stack starts the same way, under its own run-unique names only', () => {
  for (const [project, starts] of [['j1d-smoke-52209147224-1', true], ['j1d-smoke-local-20261227214500', true], ['j1d-smoke-', false], ['j1d-smoke-local', false],
    ['speaksharp-j1d-smoke-1-1', false], ['j1d-smoke-1-1-extra', false]] as const) {
    const s = sandbox({ project, configProject: project, owner: project });
    try {
      const r = s.run();
      assert.equal(r.status === 0, starts, `${project}: ${r.stdout}`);
      assert.deepEqual(s.calls().slice(-1), starts ? ['migration up --workdir backend --local'] : [], project);
    } finally { s.done(); }
  }
  const stack = readFileSync('scripts/j1d-smoke/stack.sh', 'utf8');
  assert.doesNotMatch(stack, /^\s*supabase start /m);
  assert.match(stack, /SUPABASE_WORKDIR="\$STATE\/workdir" LOCAL_STACK_PROJECT="\$PROJECT" bash scripts\/ci\/local-stack-start\.sh -x studio,imgproxy,vector,logflare\n/);
});

test('both live start sites use the held start, and a failed start records what it left before any stop', () => {
  assert.doesNotMatch(live, /^\s*supabase start /m);
  assert.equal(live.match(/bash scripts\/ci\/local-stack-start\.sh -x studio,imgproxy,vector,logflare \|\| start_status=\$\?/g)?.length, 2);
  assert.equal(live.match(/localStackResources\.mjs capture-partial "\$LOCAL_STACK_PROJECT"/g)?.length, 2);
  assert.ok(live.indexOf('capture-partial') < live.indexOf('supabase stop'));
});
