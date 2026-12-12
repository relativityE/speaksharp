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
 * Non-default checkout refs, each allowed ONLY where its verifier is ENFORCED, not merely present (Sam on #2100 0cf1a0d1):
 * the verifier cannot soft-fail or be skipped, and the checkout cannot run unless it succeeded. Anything else, including
 * any other input- or event-derived ref, is a violation.
 */
const SOFT = (x) => x?.['continue-on-error'] !== undefined && x['continue-on-error'] !== false;
const RUNS_AFTER_FAILURE = /\b(always|failure|cancelled)\s*\(/;
/** The top-level `&&` conjuncts of an `if:` expression (parenthesised `||` groups stay whole), whitespace-normalised. */
function conjuncts(expr) {
    const e = String(expr ?? '').replace(/^\s*\$\{\{/, '').replace(/\}\}\s*$/, '');
    const parts = []; let depth = 0; let cur = '';
    for (let i = 0; i < e.length; i++) {
        const c = e[i];
        if (c === '(') depth += 1; else if (c === ')') depth -= 1;
        if (depth === 0 && e.startsWith('&&', i)) { parts.push(cur); cur = ''; i += 1; continue; }
        if (depth === 0 && e.startsWith('||', i)) return []; // a top-level OR enforces nothing
        cur += c;
    }
    parts.push(cur);
    return parts.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
const needsOf = (job) => (typeof job?.needs === 'string' ? [job.needs] : job?.needs ?? []);
/** The production-policy job is a real verifier: its `allowed` output is the authorize step's, which cannot soft-fail or be skipped. */
function policyEnforces(wf) {
    const job = wf.jobs['production-policy'];
    const step = (job?.steps ?? []).find((st) => st.id === 'policy');
    return Boolean(job && step && !SOFT(job) && !SOFT(step) && step.if === undefined
        && /^node scripts\/production-release-policy\.mjs authorize\s*$/.test(String(step.run ?? '').trim())
        && String(job.outputs?.allowed ?? '').replace(/\s+/g, '') === '${{steps.policy.outputs.allowed}}');
}
/** The job runs only if production-policy allowed it: directly, or through needs links that each require `result == 'success'`. */
function gatedByPolicy(wf, jobId, seen = new Set()) {
    if (seen.has(jobId)) return false;
    seen.add(jobId);
    const job = wf.jobs[jobId];
    const c = conjuncts(job?.if);
    const needs = needsOf(job);
    if (needs.includes('production-policy') && c.includes("needs.production-policy.outputs.allowed == 'true'")) return true;
    // A soft-failing intermediate job cannot carry the gate (Sam on #2100 53a6d512).
    return needs.some((d) => c.includes(`needs.${d}.result == 'success'`) && !SOFT(wf.jobs[d]) && gatedByPolicy(wf, d, seen));
}
const VERIFIED_REFS = {
    '${{ github.sha }}': () => null, // the event's own commit; with a main-only environment it is a main commit
    '${{ inputs.expected_head_sha }}': (wf, jobId) => (policyEnforces(wf) && gatedByPolicy(wf, jobId)
        ? null : 'inputs.expected_head_sha not gated by an enforced production-policy authorization'),
    // Validates THIS checkout (its own index), not the first one using the same ref (Sam on #2100 53a6d512).
    '${{ steps.served.outputs.release_sha }}': (wf, jobId, checkout) => {
        const steps = wf.jobs[jobId].steps ?? [];
        const served = steps.findIndex((st) => st.id === 'served');
        const verifier = steps[served];
        const ok = served >= 0 && served < checkout && !SOFT(verifier) && verifier.if === undefined
            && /^node scripts\/production-release-policy\.mjs discover\s*$/.test(String(verifier.run ?? '').trim())
            && !RUNS_AFTER_FAILURE.test(String(steps[checkout].if ?? ''));
        return ok ? null : 'served release SHA without an enforced discover step (a commit on main) before the checkout';
    },
};
const TRUSTED_REPOSITORY = (repo) => repo === undefined || String(repo).replace(/\s+/g, '') === '${{github.repository}}';

/** Every string in a parsed value, keys included, unescaped (JSON text would turn `"` into `\"` and hide the bracket form). */
const strings = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object'
    ? Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]) : []);
const referenced = (value) => new Set(strings(value).flatMap((t) => [...t.matchAll(SECRET_RE)].map((m) => m[1] ?? m[2])));
const envName = (job) => (typeof job.environment === 'object' && job.environment !== null ? job.environment.name : job.environment);
const triggers = (wf) => { const on = wf.on ?? wf[true]; return typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {}); };
const localCallee = (job) => (typeof job.uses === 'string' && job.uses.startsWith('./.github/workflows/') ? job.uses.slice('./.github/workflows/'.length) : null);
/** A reusable call this guard cannot follow inside this repository (repository-qualified or missing) is treated as credentialed. */
const unproven = (job, workflows) => typeof job.uses === 'string' && (localCallee(job) === null || !workflows[localCallee(job)]);
/** A workflow is credentialed if any job references either secret, declares an allow-listed environment, or calls one. */
function credentialed(name, workflows, seen = new Set()) {
    if (!workflows[name]) return true; // fail closed: an unresolved callee cannot be proven credential-free
    if (seen.has(name)) return false;
    seen.add(name);
    return Object.values(workflows[name].jobs ?? {}).some((j) => referenced(j).size > 0 || ALLOWED_ENV_NAMES.has(envName(j))
        || unproven(j, workflows) || (localCallee(j) !== null && credentialed(localCallee(j), workflows, seen)));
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
            if (privileged.length && (names.size || ALLOWED_ENV_NAMES.has(env) || unproven(job, workflows) || (callee && credentialed(callee, workflows)))) {
                out.push(`${where}: R3 ${privileged.join('+')} workflow reaches a credentialed job`);
            }
            if (job.uses && job.secrets && typeof job.secrets === 'object') {
                const passed = new Set([...Object.keys(job.secrets).filter((k) => SECRETS.includes(k)), ...referenced(job.secrets)]);
                for (const s of passed) out.push(`${where}: R4 passes ${s} by name into ${job.uses}`);
            }
            if (job.secrets === 'inherit' && unproven(job, workflows)) out.push(`${where}: R4 inherits every secret into ${job.uses}, outside the trusted chain`);
            if (names.size) {
                for (const [index, step] of (job.steps ?? []).entries()) {
                    if (!String(step.uses ?? '').startsWith('actions/checkout')) continue;
                    if (!TRUSTED_REPOSITORY(step.with?.repository)) out.push(`${where}: R5 checkout of another repository ${JSON.stringify(step.with.repository)}`);
                    const ref = step.with?.ref;
                    if (ref === undefined) continue;
                    const verify = VERIFIED_REFS[String(ref).trim()];
                    const why = verify ? verify(wf, id, index) : `unverified checkout ref ${JSON.stringify(ref)}`;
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
            envName(wf['diagnostics.yml'].jobs['read-authority-preflight']),
            envName(wf['diagnostics.yml'].jobs['db-grant-check']),
            envName(wf['ci.yml'].jobs['domain-hosted-config']),
        ]).toEqual(['production-db', 'production-db', 'trusted-main-credentials', 'trusted-main-credentials', 'trusted-main-credentials', 'trusted-main-credentials']);
    });
    it('finds every reference the guard is meant to cover (so a parser blind spot cannot pass the tree)', () => {
        const wf = realWorkflows();
        const jobs = Object.entries(wf).flatMap(([f, w]) => Object.entries(w.jobs ?? {}).filter(([, j]) => referenced(j).size).map(([id]) => `${f} › ${id}`));
        const grep = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f) && /secrets\s*(\.|\[)\s*['"]?SUPABASE_(ACCESS_TOKEN|DB_PASSWORD)/.test(readFileSync(`${DIR}/${f}`, 'utf8')));
        expect(new Set(jobs.map((j) => j.split(' › ')[0]))).toEqual(new Set(grep));
        // 17 credentialed jobs on main at 177c3ed0: 18 at step 1 minus canary.yml › migration-readiness, which #2149 moved to
        // the credential-free canary-readiness environment (#2143 consolidated three jobs into ci.yml and diagnostics.yml).
        expect(jobs.length).toBeGreaterThanOrEqual(17);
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
    const POLICY = `  production-policy:\n    runs-on: x\n    outputs: { allowed: "\${{ steps.policy.outputs.allowed }}" }\n    steps:\n      - id: policy\n        run: node scripts/production-release-policy.mjs authorize\n`;
    const GATED = (iff, policy = POLICY) => `on: workflow_dispatch\njobs:\n${policy}  j:\n    needs: production-policy\n    if: \${{ ${iff} }}\n    runs-on: x\n${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`;
    it('R5: a reviewed SHA is allowed when its verifier gates the checkout', () => {
        expect(one(GATED("inputs.deploy_production == true && needs.production-policy.outputs.allowed == 'true'"))).toEqual([]);
        // ...and through a needs link that itself requires success, as the release jobs do.
        expect(one(`on: workflow_dispatch\njobs:\n${POLICY}  gate:\n    needs: production-policy\n    if: \${{ needs.production-policy.outputs.allowed == 'true' && (inputs.op == 'a' || inputs.op == 'b') }}\n    runs-on: x\n    steps: [{ run: "true" }]\n  j:\n    needs: [gate]\n    if: \${{ needs.gate.result == 'success' }}\n    runs-on: x\n${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`)).toEqual([]);
    });
    it('R5 control: a verifier that is present but not enforced', () => {
        const noGate = one(GATED("inputs.deploy_production == true"));
        expect(noGate[0]).toContain('not gated by an enforced production-policy authorization');
        // A top-level OR defeats the gate.
        expect(one(GATED("needs.production-policy.outputs.allowed == 'true' || inputs.force == true"))[0]).toContain('not gated');
        // `&&` binds tighter than `||`: this contains the clause as a conjunct but is `force || (x && allowed)`.
        expect(one(GATED("inputs.force == true || inputs.x == true && needs.production-policy.outputs.allowed == 'true'"))[0]).toContain('not gated');
        // No verifier job at all.
        expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`))[0]).toContain('not gated');
        // A downstream job that runs regardless of the gate's result.
        expect(one(`on: workflow_dispatch\njobs:\n${POLICY}  gate:\n    needs: production-policy\n    if: \${{ needs.production-policy.outputs.allowed == 'true' }}\n    runs-on: x\n    steps: [{ run: "true" }]\n  j:\n    needs: [gate]\n    if: \${{ always() }}\n    runs-on: x\n${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`)[0]).toContain('not gated');
    });
    it('R5 control: a soft-failing or skippable verifier', () => {
        const allowed = "needs.production-policy.outputs.allowed == 'true'";
        expect(one(GATED(allowed, POLICY.replace('        run: node', '        continue-on-error: true\n        run: node')))[0]).toContain('not gated');
        expect(one(GATED(allowed, POLICY.replace('    runs-on: x\n    outputs', '    continue-on-error: true\n    runs-on: x\n    outputs')))[0]).toContain('not gated');
        expect(one(GATED(allowed, POLICY.replace('        run: node', "        if: ${{ inputs.check }}\n        run: node")))[0]).toContain('not gated');
        expect(one(GATED(allowed, POLICY.replace('authorize', 'authorize || true')))[0]).toContain('not gated');
        const served = (pre, post = '') => one(JOB(`${CRED}      - id: served\n${pre}        run: node scripts/production-release-policy.mjs discover\n      - uses: actions/checkout@v6\n${post}        with: { ref: "\${{ steps.served.outputs.release_sha }}" }\n`));
        expect(served('')).toEqual([]);
        expect(served('        continue-on-error: true\n')[0]).toContain('without an enforced discover step');
        expect(served('', '        if: ${{ always() }}\n')[0]).toContain('without an enforced discover step');
        expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ steps.served.outputs.release_sha }}" }\n      - id: served\n        run: node scripts/production-release-policy.mjs discover\n`))[0]).toContain('without an enforced discover step');
    });
    it('R5 control: each served-SHA checkout is validated on its own (the second one, before the verifier, fails)', () => {
        const two = (body) => one(JOB(`${CRED}${body}`));
        const CO = '      - uses: actions/checkout@v6\n        with: { ref: "${{ steps.served.outputs.release_sha }}" }\n';
        const SERVED = '      - id: served\n        run: node scripts/production-release-policy.mjs discover\n';
        expect(two(`${SERVED}${CO}${CO}`)).toEqual([]);
        expect(two(`${CO}${SERVED}${CO}`)).toEqual(['fixture.yml › j: R5 served release SHA without an enforced discover step (a commit on main) before the checkout']);
        expect(two(`${SERVED}${CO}${CO.replace('      - uses', '      - if: ${{ always() }}\n        uses')}`)).toHaveLength(1);
    });
    it('R5 control: a soft-failing intermediate dependency cannot carry the policy gate', () => {
        const chain = (gateExtra) => one(`on: workflow_dispatch\njobs:\n${POLICY}  gate:\n    needs: production-policy\n${gateExtra}    if: \${{ needs.production-policy.outputs.allowed == 'true' }}\n    runs-on: x\n    steps: [{ run: "true" }]\n  j:\n    needs: [gate]\n    if: \${{ needs.gate.result == 'success' }}\n    runs-on: x\n${CRED}      - uses: actions/checkout@v6\n        with: { ref: "\${{ inputs.expected_head_sha }}" }\n`);
        expect(chain('')).toEqual([]);
        expect(chain('    continue-on-error: true\n')[0]).toContain('not gated');
    });
    it('R5 control: checking out another repository, whatever the ref', () => {
        expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { repository: someone/fork }\n`))).toEqual(['fixture.yml › j: R5 checkout of another repository "someone/fork"']);
        expect(one(JOB(`${CRED}      - uses: actions/checkout@v6\n        with: { repository: "\${{ github.repository }}", ref: "\${{ github.sha }}" }\n`))).toEqual([]);
    });
    it('reusable calls fail closed when the chain cannot be proven to stay in this repository', () => {
        expect(one('on: workflow_dispatch\njobs:\n  k: { uses: other/repo/.github/workflows/x.yml@main, secrets: inherit }\n'))
            .toEqual(['fixture.yml › k: R4 inherits every secret into other/repo/.github/workflows/x.yml@main, outside the trusted chain']);
        expect(one('on: workflow_dispatch\njobs:\n  k: { uses: ./.github/workflows/missing.yml, secrets: inherit }\n'))
            .toEqual(['fixture.yml › k: R4 inherits every secret into ./.github/workflows/missing.yml, outside the trusted chain']);
        // A privileged trigger reaching any unresolved call is refused even without secrets.
        expect(one('on: pull_request_target\njobs:\n  k: { uses: other/repo/.github/workflows/x.yml@v1 }\n')[0]).toContain('R3 pull_request_target');
        expect(one('on: workflow_run\njobs:\n  k: { uses: ./.github/workflows/missing.yml }\n')[0]).toContain('R3 workflow_run');
    });
});
