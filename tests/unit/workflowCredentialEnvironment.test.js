// @vitest-environment node
/**
 * Database-credential boundary (PO-approved step 1, design reviewed by Sam). SUPABASE_ACCESS_TOKEN and SUPABASE_DB_PASSWORD
 * may be referenced only by jobs that run in a main-only GitHub environment. An `if:` guard is not a boundary, because a
 * branch's pull_request run uses the branch's own copy of the workflow. An environment's branch policy is a boundary, and
 * so is its secret scope once the repo-level copies move there.
 *
 *   R1  every job referencing either secret declares an allow-listed environment (password: production-db only);
 *   R2  no workflow-level key (env, defaults, …) references them;
 *   R3  no pull_request_target / workflow_run workflow reaches a credentialed job, directly or through a reusable workflow;
 *   R4  no caller passes them by name into a reusable workflow (with `secrets: inherit` the callee must satisfy R1);
 *   R5  a credentialed job checks out only the default ref, `github.sha`, or a reviewed SHA whose verification is present.
 *
 * Static only: it reads the workflow files. It proves no setting, secret value or live behaviour.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import YAML from 'yaml';

const DIR = '.github/workflows';
const SECRETS = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD'];
const ALLOWED_ENV = { SUPABASE_ACCESS_TOKEN: ['production-db', 'trusted-main-credentials'], SUPABASE_DB_PASSWORD: ['production-db'] };
const ALLOWED_ENV_NAMES = new Set(Object.values(ALLOWED_ENV).flat());
const PRIVILEGED_TRIGGERS = ['pull_request_target', 'workflow_run'];
/** Dot and bracket forms, with optional spaces: secrets.X, secrets[ 'X' ], secrets["X"]. */
const SECRET_RE = new RegExp(`secrets\\s*(?:\\.\\s*(${SECRETS.join('|')})\\b|\\[\\s*['"](${SECRETS.join('|')})['"]\\s*\\])`, 'g');

/**
 * Non-default checkout refs, each allowed ONLY where its verification is present in the same workflow (Sam: default
 * trusted checkout or an explicitly verified immutable main SHA). Anything else, including any other input- or
 * event-derived ref, is a violation.
 */
const VERIFIED_REFS = {
    '${{ github.sha }}': () => null, // the event's own commit; with a main-only environment it is a main commit
    '${{ inputs.expected_head_sha }}': (wf, jobId) => (needsChain(wf, jobId).has('production-policy')
        && /production-release-policy\.mjs authorize/.test(JSON.stringify(wf.jobs['production-policy'] ?? {}))
        ? null : 'inputs.expected_head_sha without the production-policy authorize job upstream'),
    '${{ steps.served.outputs.release_sha }}': (wf, jobId) => {
        const steps = wf.jobs[jobId].steps ?? [];
        const served = steps.findIndex((s) => s.id === 'served');
        const checkout = steps.findIndex((s) => s.with?.ref === '${{ steps.served.outputs.release_sha }}');
        return served >= 0 && served < checkout && /production-release-policy\.mjs discover/.test(String(steps[served].run ?? ''))
            ? null : 'served release SHA without the discover step (which requires a commit on main) before the checkout';
    },
};

/** Every string in a parsed value, keys included, unescaped (JSON text would turn `"` into `\"` and hide the bracket form). */
const strings = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object'
    ? Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]) : []);
const referenced = (value) => new Set(strings(value).flatMap((t) => [...t.matchAll(SECRET_RE)].map((m) => m[1] ?? m[2])));
const envName = (job) => (typeof job.environment === 'object' && job.environment !== null ? job.environment.name : job.environment);
const triggers = (wf) => { const on = wf.on ?? wf[true]; return typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {}); };
const localCallee = (job) => (typeof job.uses === 'string' && job.uses.startsWith('./.github/workflows/') ? job.uses.slice('./.github/workflows/'.length) : null);
function needsChain(wf, jobId, seen = new Set()) {
    const n = wf.jobs[jobId]?.needs;
    for (const d of typeof n === 'string' ? [n] : n ?? []) if (!seen.has(d)) { seen.add(d); needsChain(wf, d, seen); }
    return seen;
}
/** A workflow is credentialed if any job references either secret, declares an allow-listed environment, or calls one. */
function credentialed(name, workflows, seen = new Set()) {
    if (seen.has(name) || !workflows[name]) return false;
    seen.add(name);
    return Object.values(workflows[name].jobs ?? {}).some((j) => referenced(j).size > 0 || ALLOWED_ENV_NAMES.has(envName(j))
        || (localCallee(j) !== null && credentialed(localCallee(j), workflows, seen)));
}

/** Every violation in a map of { fileName: parsed workflow }. */
export function credentialViolations(workflows) {
    const out = [];
    for (const [file, wf] of Object.entries(workflows)) {
        const top = referenced(Object.fromEntries(Object.entries(wf).filter(([k]) => k !== 'jobs')));
        for (const s of top) out.push(`${file}: R2 workflow-level reference to ${s}`);
        const privileged = triggers(wf).filter((t) => PRIVILEGED_TRIGGERS.includes(t));
        for (const [id, job] of Object.entries(wf.jobs ?? {})) {
            const where = `${file} › ${id}`;
            const names = referenced(job);
            const env = envName(job);
            for (const s of names) {
                if (!ALLOWED_ENV[s].includes(env)) out.push(`${where}: R1 ${s} outside ${ALLOWED_ENV[s].join(' / ')} (environment: ${env ?? 'none'})`);
            }
            const callee = localCallee(job);
            if (privileged.length && (names.size || ALLOWED_ENV_NAMES.has(env) || (callee && credentialed(callee, workflows)))) {
                out.push(`${where}: R3 ${privileged.join('+')} workflow reaches a credentialed job`);
            }
            if (job.uses && job.secrets && typeof job.secrets === 'object') {
                const passed = new Set([...Object.keys(job.secrets).filter((k) => SECRETS.includes(k)), ...referenced(job.secrets)]);
                for (const s of passed) out.push(`${where}: R4 passes ${s} by name into ${job.uses}`);
            }
            if (names.size) {
                for (const step of job.steps ?? []) {
                    if (!String(step.uses ?? '').startsWith('actions/checkout')) continue;
                    const ref = step.with?.ref;
                    if (ref === undefined) continue;
                    const verify = VERIFIED_REFS[String(ref).trim()];
                    const why = verify ? verify(wf, id) : `unverified checkout ref ${JSON.stringify(ref)}`;
                    if (why) out.push(`${where}: R5 ${why}`);
                }
            }
        }
    }
    return out;
}

const realWorkflows = () => Object.fromEntries(readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort()
    .map((f) => [f, YAML.parse(readFileSync(`${DIR}/${f}`, 'utf8'))]));
const one = (yaml, name = 'fixture.yml', extra = {}) => credentialViolations({ [name]: YAML.parse(yaml), ...extra });

describe('the real workflow tree keeps both database credentials inside main-only environments', () => {
    it('has no violation', () => {
        expect(credentialViolations(realWorkflows())).toEqual([]);
    });
    it('binds the six jobs that had no environment (step 1)', () => {
        const wf = realWorkflows();
        expect([
            envName(wf['deploy-supabase-migrations.yml'].jobs['deploy-edge-functions']),
            envName(wf['migrations-preflight.yml'].jobs.preflight),
            envName(wf['deploy-supabase-migrations.yml'].jobs['verify-edge-functions']),
            envName(wf['read-authority-preflight.yml'].jobs.preflight),
            envName(wf['db-grant-check.yml'].jobs['grant-check']),
            envName(wf['no-unaffiliated-domain.yml'].jobs['hosted-config']),
        ]).toEqual(['production-db', 'production-db', 'trusted-main-credentials', 'trusted-main-credentials', 'trusted-main-credentials', 'trusted-main-credentials']);
    });
    it('finds every reference the guard is meant to cover (so a parser blind spot cannot pass the tree)', () => {
        const wf = realWorkflows();
        const jobs = Object.entries(wf).flatMap(([f, w]) => Object.entries(w.jobs ?? {}).filter(([, j]) => referenced(j).size).map(([id]) => `${f} › ${id}`));
        const grep = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f) && /secrets\s*(\.|\[)\s*['"]?SUPABASE_(ACCESS_TOKEN|DB_PASSWORD)/.test(readFileSync(`${DIR}/${f}`, 'utf8')));
        expect(new Set(jobs.map((j) => j.split(' › ')[0]))).toEqual(new Set(grep));
        expect(jobs.length).toBeGreaterThanOrEqual(18); // 18 credentialed jobs on main at step 1
    });
});

describe('negative controls: each rule rejects its violation', () => {
    const JOB = (body) => `on: workflow_dispatch\njobs:\n  j:\n    runs-on: ubuntu-latest\n${body}`;
    it('R1: a token reference with no environment', () => {
        expect(one(JOB('    env:\n      T: ${{ secrets.SUPABASE_ACCESS_TOKEN }}\n    steps: [{ run: "true" }]\n'))).toEqual(
            ['fixture.yml › j: R1 SUPABASE_ACCESS_TOKEN outside production-db / trusted-main-credentials (environment: none)']);
    });
    it('R1: the database password in the reviewer-free environment', () => {
        expect(one(JOB('    environment: trusted-main-credentials\n    steps:\n      - run: x\n        env: { P: "${{ secrets.SUPABASE_DB_PASSWORD }}" }\n'))[0]).toContain('R1 SUPABASE_DB_PASSWORD outside production-db');
    });
    it('R1: any other environment, including an expression', () => {
        expect(one(JOB('    environment: production-frontend\n    env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" }\n'))[0]).toContain('R1');
        expect(one(JOB('    environment: ${{ inputs.env }}\n    env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" }\n'))[0]).toContain('R1');
        expect(one(JOB('    environment: { name: production-db }\n    env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" }\n'))).toEqual([]);
    });
    it('R1: bracket-form and spaced references are references too', () => {
        expect(one(JOB(`    steps:\n      - run: echo ok\n        env: { T: "\${{ secrets['SUPABASE_DB_PASSWORD'] }}" }\n`))[0]).toContain('R1 SUPABASE_DB_PASSWORD');
        expect(one(JOB('    steps:\n      - uses: some/action@v1\n        with: { token: "${{ secrets . SUPABASE_ACCESS_TOKEN }}" }\n'))[0]).toContain('R1 SUPABASE_ACCESS_TOKEN');
        // Double-quoted bracket form inside a run script (JSON text would have escaped these quotes and hidden it).
        expect(one(JOB('    steps:\n      - run: echo ${{ secrets[ "SUPABASE_ACCESS_TOKEN" ] }}\n'))[0]).toContain('R1 SUPABASE_ACCESS_TOKEN');
    });
    it('R2: a workflow-level env reference, even when every job is bound', () => {
        expect(one('on: workflow_dispatch\nenv:\n  T: ${{ secrets.SUPABASE_ACCESS_TOKEN }}\njobs:\n  j: { runs-on: x, environment: production-db, steps: [{ run: "true" }] }\n'))
            .toEqual(['fixture.yml: R2 workflow-level reference to SUPABASE_ACCESS_TOKEN']);
    });
    it('R3: pull_request_target or workflow_run declaring a main-only environment (the base-branch ref passes its policy)', () => {
        expect(one('on: pull_request_target\njobs:\n  j: { runs-on: x, environment: trusted-main-credentials, steps: [{ run: "true" }] }\n')[0]).toContain('R3 pull_request_target');
        expect(one('on: { workflow_run: { workflows: [CI] } }\njobs:\n  j: { runs-on: x, environment: production-db, env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" } }\n')
            .some((v) => v.includes('R3 workflow_run'))).toBe(true);
    });
    it('R3: indirect entry, where a privileged caller reaches a credentialed reusable workflow through another one', () => {
        const callee = { 'cred.yml': YAML.parse('on: workflow_call\njobs:\n  c: { runs-on: x, environment: production-db, env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" } }\n'),
            'hop.yml': YAML.parse('on: workflow_call\njobs:\n  h: { uses: ./.github/workflows/cred.yml, secrets: inherit }\n') };
        expect(one('on: workflow_run\njobs:\n  k: { uses: ./.github/workflows/hop.yml, secrets: inherit }\n', 'caller.yml', callee))
            .toEqual(['caller.yml › k: R3 workflow_run workflow reaches a credentialed job']);
        // The same chain from an ordinary dispatch is fine: the callee's own environment carries the boundary.
        expect(one('on: workflow_dispatch\njobs:\n  k: { uses: ./.github/workflows/hop.yml, secrets: inherit }\n', 'caller.yml', callee)).toEqual([]);
    });
    it('R4: passing a credential by name into a reusable workflow', () => {
        expect(one('on: workflow_dispatch\njobs:\n  k:\n    uses: ./.github/workflows/x.yml\n    secrets:\n      SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}\n'))
            .toContain('fixture.yml › k: R4 passes SUPABASE_ACCESS_TOKEN by name into ./.github/workflows/x.yml');
        expect(one('on: workflow_dispatch\njobs:\n  k:\n    uses: ./.github/workflows/x.yml\n    secrets:\n      DB: ${{ secrets.SUPABASE_DB_PASSWORD }}\n'))
            .toContain('fixture.yml › k: R4 passes SUPABASE_DB_PASSWORD by name into ./.github/workflows/x.yml');
    });
    const CRED = '    environment: production-db\n    env: { T: "${{ secrets.SUPABASE_ACCESS_TOKEN }}" }\n    steps:\n';
    it('R5: PR-controlled and input-derived checkout refs', () => {
        for (const ref of ['${{ github.head_ref }}', '${{ github.event.pull_request.head.sha }}', '${{ inputs.ref }}', '${{ github.event.inputs.sha }}', 'main']) {
            expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { ref: "${ref}" }\n`))[0]).toContain('R5 unverified checkout ref');
        }
        expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n      - uses: actions/checkout@v6\n        with: { ref: "\${{ github.sha }}" }\n`))).toEqual([]);
    });
    it('R5: a reviewed SHA is allowed only with its verification present', () => {
        const noPolicy = one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`));
        expect(noPolicy[0]).toContain('without the production-policy authorize job');
        const withPolicy = one(`on: workflow_dispatch\njobs:\n  production-policy:\n    runs-on: x\n    steps: [{ run: node scripts/production-release-policy.mjs authorize }]\n  j:\n    needs: production-policy\n    runs-on: x\n${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`);
        expect(withPolicy).toEqual([]);
        const servedAfter = one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ steps.served.outputs.release_sha }}" }\n      - id: served\n        run: node scripts/production-release-policy.mjs discover\n`));
        expect(servedAfter[0]).toContain('without the discover step');
    });
});
