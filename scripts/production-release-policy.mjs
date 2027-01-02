import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CANONICAL_PRODUCTION_ORIGIN, extractDeployedRelease } from './lib/releaseEvidenceEligibility.mjs';

const SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = 'relativityE/speaksharp';
export const REQUIRED_RELEASE_JOBS = ['build', 'edge-tests', 'unit-coverage-merge', 'health-check',
    'full-evidence', 'exact-head-review-qualification', 'merge-qualification',
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((shard) => `unit-shard-${shard}`),
    ...[1, 2, 3, 4].map((shard) => `e2e-shard-${shard}`)];

// Main may carry these from the pull request run that tested the identical content (scripts/lib/ciMergedEvidence.mjs).
// REQUIRED_RELEASE_JOBS is unchanged: each one still ran and passed, here or in that named run. The rest always run here.
export const CARRIED_RELEASE_JOBS = REQUIRED_RELEASE_JOBS.filter((name) => ['edge-tests', 'unit-coverage-merge',
    'health-check', 'full-evidence'].includes(name) || /^(?:unit|e2e)-shard-\d+$/.test(name));
// How GitHub lists the jobs a carried main leaves out: each once, a skipped matrix once under its unfilled name.
export const CARRIED_SKIPPED_JOBS = ['deps-prep', 'quality', 'edge-tests', 'unit-coverage-merge', 'health-check',
    'lighthouse-advisory', 'full-evidence', 'unit-shard-${{ matrix.shard }}', 'e2e-shard-${{ matrix.shard }}'];
const FRESH_ON_MAIN = ['scope', 'report', 'sca-osv', 'zero-reference scan', 'hosted ALLOWED_ORIGIN read-only check',
    ...REQUIRED_RELEASE_JOBS.filter((name) => !CARRIED_RELEASE_JOBS.includes(name))];

async function boundedBody(response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('missing body');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let text = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) return text + decoder.decode();
            size += value.byteLength;
            if (size > 2_000_000) throw new Error('body limit');
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        void reader.cancel().catch(() => {});
    }
}

export function releaseIntent(input = {}) {
    if (input.deployProduction === false || input.deployProduction === 'false'
        || input.deployProduction === undefined || input.deployProduction === '') {
        return { allowed: false, state: 'OFF' };
    }
    if (input.deployProduction !== true && input.deployProduction !== 'true') {
        return { allowed: false, state: 'HOLD' };
    }
    return input.eventName === 'workflow_dispatch' && input.ref === 'refs/heads/main'
        && input.repository === REPOSITORY && SHA.test(input.expectedSha ?? '')
        && input.resolvedSha === input.expectedSha
        ? { allowed: true, state: 'INTENT' } : { allowed: false, state: 'HOLD' };
}

// Read-only qualification. No provider credential, production environment or mutation belongs here.
// In particular, false/missing inputs return BEFORE invoking even the GitHub reader.
export async function authorizeProductionRelease(input, readGithub) {
    const intent = releaseIntent(input);
    if (!intent.allowed) return intent;
    // No release or migration starts, or changes anything, while an earlier frontend upload may still reach production.
    // Loaded here only: the nightly and evidence tools that read this file never authorize a release, and copy it without that module.
    try {
        const { unsettledUploads } = await import('./lib/fullRelease.mjs');
        if ((await unsettledUploads(readGithub, { runId: input.runId, attempt: input.runAttempt })).length) return { allowed: false, state: 'HOLD', reason: 'earlier_frontend_upload_unsettled' };
    } catch { return { allowed: false, state: 'HOLD', reason: 'earlier_releases_unreadable' }; }
    return qualifyExactMain(input.expectedSha, readGithub);
}

// The read-only exact-main CI qualification behind authorizeProductionRelease, shared with the release record.
// It authorizes nothing by itself: every caller owns its own intent check. A malformed SHA holds before any read.
// `observe` (optional) receives what was read, for the release record: {reason} on every HOLD, the exact CI run, and
// each required job's conclusion. It never changes the verdict; the release gate calls this without it.
const JOB_CONCLUSIONS = new Set(['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'neutral',
    'action_required', 'stale', 'startup_failure']);
function requiredJobResults(jobs) {
    return REQUIRED_RELEASE_JOBS.map((name) => {
        const matches = jobs.filter((job) => job.name === name);
        if (matches.length !== 1) return { name, conclusion: matches.length ? 'duplicate' : 'missing' };
        if (matches[0].status !== 'completed') return { name, conclusion: 'not_completed' };
        return { name, conclusion: JOB_CONCLUSIONS.has(matches[0].conclusion) ? matches[0].conclusion : 'other' };
    });
}

export async function qualifyExactMain(expectedSha, readGithub, observe = () => {}) {
    const hold = (reason) => { observe({ reason }); return { allowed: false, state: 'HOLD' }; };
    if (!SHA.test(expectedSha ?? '')) return hold('sha_invalid');
    try {
        const prefix = `/repos/${REPOSITORY}`;
        const main = await readGithub(`${prefix}/git/ref/heads/main`);
        if (main.object?.sha !== expectedSha) return hold('main_not_at_sha');
        const runs = await readGithub(`${prefix}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${expectedSha}&per_page=100`);
        if (!Array.isArray(runs.workflow_runs)) throw new Error('missing runs');
        // Never choose an older success over a newer failure, pending run or rerun.
        const candidates = runs.workflow_runs.filter((run) => run.head_sha === expectedSha
            && run.head_branch === 'main' && run.event === 'push');
        candidates.sort((a, b) => b.id - a.id);
        const run = candidates[0];
        if (!Number.isSafeInteger(run?.id) || !Number.isSafeInteger(run?.run_attempt)
            || run.run_attempt < 1 || run.status !== 'completed' || run.conclusion !== 'success') {
            return hold('ci_run_not_green');
        }
        observe({ ci: { runId: run.id, attempt: run.run_attempt } });
        const jobs = [];
        for (let page = 1; page <= 10; page++) {
            const result = await readGithub(`${prefix}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`);
            if (!Array.isArray(result.jobs)) throw new Error('missing jobs');
            jobs.push(...result.jobs);
            if (result.jobs.length < 100) break;
            if (page === 10) throw new Error('incomplete pagination');
        }
        const passed = (name) => jobs.filter((job) => job.name === name).length === 1
            && jobs.find((job) => job.name === name).status === 'completed'
            && jobs.find((job) => job.name === name).conclusion === 'success';
        observe({ requiredJobs: requiredJobResults(jobs) });
        let carriedFrom = null;
        if (!REQUIRED_RELEASE_JOBS.every(passed)) {
            carriedFrom = await carriedEngineering({ run, jobs, passed, expectedSha, readGithub });
            if (!carriedFrom) return hold('required_job_not_passed');
            observe({ carriedFrom, requiredJobs: REQUIRED_RELEASE_JOBS.map((name) => ({ name,
                conclusion: CARRIED_RELEASE_JOBS.includes(name) ? 'carried' : 'success' })) });
        }
        // Recheck after qualification reads; callers also recheck immediately before mutation.
        const latest = await readGithub(`${prefix}/git/ref/heads/main`);
        if (latest.object?.sha !== expectedSha) return hold('main_moved_during_read');
        return { allowed: true, state: 'QUALIFIED', releaseSha: expectedSha, ciRunId: run.id, ciAttempt: run.run_attempt,
            ...(carriedFrom ? { carriedFrom } : {}) };
    } catch {
        return hold('ci_unreadable');
    }
}

// Main's first push run may leave the carried jobs unrun, never failed, and only while GitHub's own records still show
// the pull request run that executed all of them on this exact content. A later attempt must have run everything here.
async function carriedEngineering({ run, jobs, passed, expectedSha, readGithub }) {
    const skipped = (name) => jobs.filter((job) => job.name === name).length === 1
        && jobs.some((job) => job.name === name && job.status === 'completed' && job.conclusion === 'skipped');
    // Exactly these jobs, each once: a missing, doubled, renamed or extra one is not a carried run.
    if (run.run_attempt !== 1 || !FRESH_ON_MAIN.every(passed) || !CARRIED_SKIPPED_JOBS.every(skipped)
        || jobs.length !== FRESH_ON_MAIN.length + CARRIED_SKIPPED_JOBS.length) return null;
    const { carriedWitness, isCarriedWitness, verifyMergedSource } = await import('./lib/ciMergedEvidence.mjs');
    const verified = await verifyMergedSource({ sha: expectedSha, read: readGithub });
    if (!verified.eligible) return null;
    const { runId, attempt, head: headSha, checkoutHead: testedSha } = verified.source;
    const carriedFrom = { runId, attempt, headSha, testedSha };
    // The same source main itself accepted then, in all three jobs that decided it; never another one found now.
    const witness = carriedWitness(carriedFrom, expectedSha);
    return ['scope', 'report', 'merge-qualification'].every((name) => isCarriedWitness(jobs.find((job) => job.name === name), witness))
        ? carriedFrom : null;
}

// One read of production's public page: exactly one `window.__APP_RELEASE__` marker carrying a full lowercase SHA.
//   production-unreadable  the page could not be fetched, or it does not carry exactly one release marker
//   served-sha-invalid     the one marker is present, but its value is not a full 40-character SHA
async function readServedMarker(fetchImpl) {
    let html;
    try {
        const response = await fetchImpl(`${CANONICAL_PRODUCTION_ORIGIN}/`, {
            redirect: 'error', signal: AbortSignal.timeout(15_000),
            headers: { accept: 'text/html', 'cache-control': 'no-cache' },
        });
        if (!response.ok) throw new Error('unavailable');
        html = await boundedBody(response);
    } catch {
        return { reason: 'production-unreadable' };
    }
    const markers = [...html.matchAll(/window\.__APP_RELEASE__\s*=\s*(["'])([^"'\n]{0,200})\1/g)];
    if ([...html.matchAll(/window\.__APP_RELEASE__\s*=/g)].length !== 1 || markers.length !== 1) {
        return { reason: 'production-unreadable' };
    }
    const value = markers[0][2];
    if (!SHA.test(value)) return { reason: 'served-sha-invalid' };
    // Same reading the release receipts use; kept so both paths agree on the identity they report.
    if (extractDeployedRelease(html) !== value) return { reason: 'production-unreadable' };
    return { observed: value };
}

// HOLD always fails closed. `reason` only says WHICH hold it is, so an empty binding is never misread as
// production drift (canary runs from 27 Oct to 10 Nov all held on an EMPTY PRODUCTION_RELEASE_SHA):
//   binding-missing        the expected SHA is empty or not a full 40-character SHA; production was not read
//   production-unreadable  production could not be read, or did not carry exactly one release marker
//   served-sha-invalid     production's one marker is not a full 40-character SHA
//   served-mismatch        production serves another release; `observedSha` is that public value
// Used by production-release.yml to read back the exact release it just uploaded.
export async function verifyServedRelease(expectedSha, fetchImpl = globalThis.fetch) {
    if (!SHA.test(expectedSha ?? '')) return { allowed: false, state: 'HOLD', reason: 'binding-missing' };
    const { observed, reason } = await readServedMarker(fetchImpl);
    if (!observed) return { allowed: false, state: 'HOLD', reason };
    if (observed !== expectedSha) {
        return { allowed: false, state: 'HOLD', reason: 'served-mismatch', observedSha: observed };
    }
    return { allowed: true, state: 'SERVED', releaseSha: expectedSha };
}

// Outcome 10 (#1806 follow-up): the scheduled canary binds to whatever production serves NOW, read from the page at
// run time. A hand-maintained repository variable drifted after every frontend release and held every canary.
//
// The page is public, and the canary checks this SHA out in a job that holds the database password. So the value
// is only trusted once GitHub confirms it is a commit already on `main` (an ancestor of, or equal to, main): a
// commit from another branch or a fork in the network never reaches that job. Any read failure holds.
//   production-unreadable / served-sha-invalid   as above
//   served-not-on-main     the served SHA is not a commit on main, or GitHub could not confirm that it is
export async function discoverServedRelease(fetchImpl = globalThis.fetch, readGithubImpl = readGithub) {
    const { observed, reason } = await readServedMarker(fetchImpl);
    if (!observed) return { allowed: false, state: 'HOLD', reason };
    try {
        const comparison = await readGithubImpl(`/repos/${REPOSITORY}/compare/${observed}...main`);
        const onMain = (comparison?.status === 'ahead' || comparison?.status === 'identical')
            && comparison?.behind_by === 0
            && comparison?.base_commit?.sha === observed;
        if (!onMain) return { allowed: false, state: 'HOLD', reason: 'served-not-on-main', observedSha: observed };
    } catch {
        return { allowed: false, state: 'HOLD', reason: 'served-not-on-main', observedSha: observed };
    }
    return { allowed: true, state: 'SERVED', releaseSha: observed };
}

export function inputFromEnvironment(env) {
    return { deployProduction: env.DEPLOY_PRODUCTION, eventName: env.GITHUB_EVENT_NAME,
        ref: env.GITHUB_REF, repository: env.GITHUB_REPOSITORY,
        expectedSha: env.EXPECTED_HEAD_SHA, resolvedSha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT };
}

export async function readGithub(path) {
    if (!process.env.GH_TOKEN) throw new Error('missing read token');
    const response = await fetch(`https://api.github.com${path}`, {
        redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw Object.assign(new Error('read unavailable'), { status: response.status });
    return JSON.parse(await boundedBody(response));
}

async function main() {
    const command = process.argv[2];
    const result = command === 'authorize'
        ? await authorizeProductionRelease(inputFromEnvironment(process.env), readGithub)
        : command === 'served' ? await verifyServedRelease(process.env.EXPECTED_RELEASE_SHA)
            : command === 'discover' ? await discoverServedRelease()
                : { allowed: false, state: 'HOLD' };
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, `allowed=${result.allowed}\nrelease_sha=${result.releaseSha ?? ''}\n`
            + `reason=${result.reason ?? ''}\nobserved_sha=${result.observedSha ?? ''}\n`);
    }
    console.log(JSON.stringify(result));
    // OFF is an explicit no-op, never qualification. HOLD must remain distinguishable from PASS.
    process.exitCode = result.allowed || result.state === 'OFF' ? 0 : 1;
}

// Never awaited at the top level: a module loaded above imports this file back, and each would wait for the other for good.
// Refused until main() has decided: a read that never answers, or an error, must never end as a pass.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = 1;
    main().catch(() => { process.exitCode = 1; console.error('The release check could not finish.'); });
}
