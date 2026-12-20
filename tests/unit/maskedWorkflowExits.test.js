// #1315 — the eight recorded masked workflow exits.
//
// Each step is EXECUTED, not read: its `run:` script is taken from the workflow file and run with the
// shell GitHub would use, while stubbed producers fail. The assertion is on the step's real exit status
// and side effects, so a step that "looks" guarded but still masks a failure cannot pass.
//
// Shell mapping (GitHub Actions documentation; not observable from this repository): a `run:` step with
// no `shell` runs as `bash -e {0}` — errexit, NO pipefail. `shell: bash` runs as
// `bash --noprofile --norc -eo pipefail {0}`. Under `-e` alone, a failure upstream of a pipe is masked by
// the last command's success; that is the defect class #1315 records.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';

const workflowPath = (file) => file === 'stress-endurance.yml'
    ? join(process.cwd(), 'product_release', 'evidence', 'retained', 'workflow-contracts', file)
    : join(process.cwd(), '.github', 'workflows', file);

function findStep(file, namePrefix, jobId) {
    const wf = yaml.load(readFileSync(workflowPath(file), 'utf8'));
    const hits = [];
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
        if (jobId && id !== jobId) continue;
        for (const st of job.steps ?? []) {
            if ((st.name ?? '').startsWith(namePrefix)) hits.push({ job, st });
        }
    }
    if (hits.length !== 1) {
        throw new Error(`${file}: expected exactly one step named "${namePrefix}…", found ${hits.length}`);
    }
    const { job, st } = hits[0];
    return { run: st.run, shell: st.shell ?? job.defaults?.run?.shell ?? wf.defaults?.run?.shell };
}

function githubShellArgs(shell) {
    if (shell === undefined) return ['-e'];
    if (shell === 'bash') return ['--noprofile', '--norc', '-eo', 'pipefail'];
    throw new Error(`shell "${shell}" is not modelled by this suite`);
}

const roots = [];
afterEach(() => {
    while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

/** Run one step in an isolated directory. `stubs` shadow real binaries on PATH; `files` seed the cwd. */
function runStep(step, { stubs = {}, files = {} } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'wf1315-'));
    roots.push(root);
    const bin = join(root, 'bin');
    const cwd = join(root, 'work');
    mkdirSync(bin);
    mkdirSync(cwd);
    for (const [name, body] of Object.entries(stubs)) {
        writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
    }
    for (const [rel, content] of Object.entries(files)) {
        mkdirSync(dirname(join(cwd, rel)), { recursive: true });
        writeFileSync(join(cwd, rel), content);
    }
    const script = join(root, 'step.sh');
    writeFileSync(script, step.run);
    const res = spawnSync('bash', [...githubShellArgs(step.shell), script], {
        cwd,
        encoding: 'utf8',
        // No inherited environment: a value leaking in from the test runner would hide what the step sets.
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, GITHUB_ENV: join(root, 'github_env') },
    });
    return { status: res.status, out: `${res.stdout}${res.stderr}`, root, cwd };
}

// ── 2–5: a psql connection failure must fail the step, not leave an empty server-version.txt ─────────
const PSQL_FAILS = {
    sudo: 'exec "$@"',
    'apt-get': 'exit 0',
    psql: 'echo "psql: could not connect to server" >&2; exit 2',
};

describe.each([
    ['db-contract-matrix.yml', 'Install psql client and record version', 'progress_mode'],
    ['db-contract-matrix.yml', 'Record server version', 'security_acl'],
    ['db-contract-matrix.yml', 'Install psql client and record version', 'commercial_trial'],
    ['db-contract-matrix.yml', 'Install psql client and record server version', 'webhook_snapshot'],
])('#1315 %s — %s [%s]', (file, name, jobId) => {
    it('fails the step when psql cannot reach the server', () => {
        const r = runStep(findStep(file, name, jobId), { stubs: PSQL_FAILS });
        expect(r.status).not.toBe(0);
    });

    it('still records the version when psql succeeds', () => {
        const r = runStep(findStep(file, name, jobId), {
            stubs: { ...PSQL_FAILS, psql: 'echo "PostgreSQL 17.4"' },
        });
        expect(r.status).toBe(0);
        expect(readFileSync(join(r.cwd, 'server-version.txt'), 'utf8')).toContain('PostgreSQL 17.4');
    });
});

// Historical stress/endurance body is retained so its negative control remains reproducible.
// ── 6–7: the endurance duration must come from tests/constants.ts, never be re-parsed from its text ───
// The masked exit itself was harmless (an empty value falls back to the constant's own default), but the
// same extraction silently produced a WRONG duration whenever the default was not a bare literal.
const RECORD_DURATION = 'printf "%s" "${SOAK_MEMORY_DURATION_MS-<unset>}" > "$HOME/duration"; exit 0';

describe.each([
    ['specialized-release-proofs.yml', 'service-level-evidence'],
    ['stress-endurance.yml'],
])('#1315 %s — Run browser endurance check', (file, jobId) => {
    it('does not derive the duration from the source line', () => {
        const r = runStep(findStep(file, 'Run browser endurance check', jobId), {
            stubs: { pnpm: RECORD_DURATION },
            files: {
                'tests/constants.ts':
                    'const SOAK_MEMORY_DURATION_MS = Number(process.env.SOAK_MEMORY_DURATION_MS) || 10 * 60000; // 10 mins\n',
            },
        });
        expect(r.status).toBe(0);
        // Unset => tests/constants.ts resolves its own default (10 * 60000). A parsed value here was 60000.
        expect(readFileSync(join(r.root, 'duration'), 'utf8')).toBe('<unset>');
    });
});

// ── 8: a password-generation failure must fail the step BEFORE any secret is written ──────────────────
describe('#1315 setup-test-users.yml — Generate and set SOAK_TEST_PASSWORD', () => {
    const step = () => findStep('setup-test-users.yml', 'Generate and set SOAK_TEST_PASSWORD');
    const RECORD_GH = 'printf "%s\\n" "$@" >> "$HOME/gh_calls"; exit 0';

    it('fails without calling gh when openssl fails', () => {
        const r = runStep(step(), { stubs: { openssl: 'exit 1', gh: RECORD_GH } });
        expect(r.status).not.toBe(0);
        expect(existsSync(join(r.root, 'gh_calls'))).toBe(false); // gh secret set must not run
    });

    it('fails without calling gh when generated output is too short', () => {
        const r = runStep(step(), { stubs: { openssl: 'printf "short"', gh: RECORD_GH } });
        expect(r.status).not.toBe(0);
        expect(existsSync(join(r.root, 'gh_calls'))).toBe(false);
    });

    it('sets a 20-character password and never prints it', () => {
        const r = runStep(step(), {
            stubs: {
                openssl: 'printf "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890+/==\\n"',
                gh: RECORD_GH,
            },
        });
        expect(r.status).toBe(0);
        const args = readFileSync(join(r.root, 'gh_calls'), 'utf8').split('\n');
        const password = args[args.indexOf('--body') + 1];
        expect(password).toMatch(/^[A-Za-z0-9]{20}$/);
        expect(r.out).not.toContain(password);
    });
});

// ── 1: ci.yml Organize Canonical Artifacts — the shard loop is fail-closed on its own ─────────────────
// `head -1` could never mask a producer failure: its only input is a shell variable, and it was reached
// only after `count == 1` was established. It is removed as redundant. These cases establish the
// fail-closed property that actually protects the required `report` check.
describe('#1315 ci.yml — Organize Canonical Artifacts', () => {
    const step = () => findStep('ci.yml', 'Organize Canonical Artifacts');
    const base = { 'artifacts/unit-artifacts/unit-metrics.json': '{"tests":1}' };
    // The real downloaded layout: each shard's artifact (blob-report + test-results/playwright) keeps its blob-report/ folder.
    const shards = (ns) => Object.fromEntries(ns.map((n) => [`artifacts/shard-report-${n}/blob-report/report-full-suite-${n}.zip`, 'zip']));

    it('copies exactly one report into each shard directory', () => {
        const r = runStep(step(), { files: { ...base, ...shards([1, 2, 3, 4]) } });
        expect(r.status).toBe(0);
        for (const n of [1, 2, 3, 4]) {
            expect(existsSync(join(r.cwd, `artifacts/playwright/shard-${n}/report-full-suite-${n}.zip`))).toBe(true);
        }
    });

    it('fails when a shard artifact is missing (find names the missing shard folder under bash -e)', () => {
        const r = runStep(step(), { files: { ...base, ...shards([1, 2, 4]) } });
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('artifacts/shard-report-3/blob-report');
        expect(existsSync(join(r.cwd, 'artifacts/playwright/shard-4/report-full-suite-4.zip'))).toBe(false);
    });

    it('fails when a shard artifact holds no report', () => {
        const files = { ...base, ...shards([1, 2, 4]), 'artifacts/shard-report-3/blob-report/notes.txt': 'not a report' };
        const r = runStep(step(), { files });
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('no Playwright report found for shard 3');
    });

    it('fails when a shard report is ambiguous', () => {
        const r = runStep(step(), {
            files: { ...base, ...shards([1, 2, 3, 4]), 'artifacts/shard-report-2/blob-report/report-other-2.zip': 'zip' },
        });
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('ambiguous Playwright reports for shard 2');
    });

    it('ignores a stray report outside its shard folder (only the shard\'s own artifact is credited)', () => {
        const r = runStep(step(), { files: { ...base, ...shards([1, 2, 3, 4]), 'artifacts/other/report-stray-2.zip': 'zip' } });
        expect(r.status).toBe(0);
        expect(existsSync(join(r.cwd, 'artifacts/playwright/shard-2/report-full-suite-2.zip'))).toBe(true);
        expect(existsSync(join(r.cwd, 'artifacts/playwright/shard-2/report-stray-2.zip'))).toBe(false);
    });

    it('fails when find returns partial output and then exits nonzero', () => {
        const r = runStep(step(), {
            files: { ...base, ...shards([1, 2, 3, 4]) },
            stubs: { find: 'printf "%s\\n" "artifacts/shard-report-1/blob-report/report-full-suite-1.zip"; exit 1' },
        });
        expect(r.status).not.toBe(0);
        expect(existsSync(join(r.cwd, 'artifacts/playwright/shard-1/report-full-suite-1.zip'))).toBe(false);
    });

    it('fails when the merged unit metrics are missing', () => {
        const r = runStep(step(), { files: shards([1, 2, 3, 4]) });
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('merged unit-metrics.json is missing or empty');
    });
});
