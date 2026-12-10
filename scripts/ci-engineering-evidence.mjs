/**
 * #1573 (Browser PM 6067238534) — THE REVIEW LANE REUSES ENGINEERING EVIDENCE; IT NEVER RE-RUNS IT.
 *
 * Review activity used to trigger `ci.yml` itself, forcing the full lane and cancelling the code run in the shared
 * `ci-<PR>` group. The review lane (`review-qualification.yml`) instead asks one narrow question here: is there a
 * COMPLETED, SUCCESSFUL engineering run of `ci.yml` for this PR's exact live head, against its live base? Anything less —
 * a moved head, no run, a newer run still going or failed, a cancelled run, a draft-lane run, a missing job, another
 * base — HOLDS. The newest run for the head decides; an older green run never stands in for a newer one.
 *
 * `report` (the only required context), `full-evidence` and `scope` must all be `success`. `full-evidence` itself refuses
 * to succeed unless unit, edge, build, health and E2E succeeded, so the full lane's evidence is covered without restating
 * matrix job names.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Why engineering evidence did not qualify. Bounded and content-free. */
export const ENGINEERING_HOLD = Object.freeze({
    HEAD_MOVED: 'engineering_head_moved',
    NO_RUN: 'engineering_no_run_for_exact_head',
    NOT_COMPLETED: 'engineering_run_not_completed',
    RUN_NOT_SUCCESSFUL: 'engineering_run_not_successful',
    JOB_NOT_SUCCESSFUL: 'engineering_required_job_not_successful',
    BASE_MISMATCH: 'engineering_base_mismatch',
    WORKFLOW_MODIFIED: 'engineering_workflow_modified',
    EVIDENCE_INCOMPLETE: 'engineering_evidence_incomplete',
});

/**
 * The engineering run's OWN review gates. While reviews are pending they fail closed, so the run concludes `failure`
 * with every engineering job green — that is exactly the state this lane exists to re-qualify (live, run 37835913578).
 * Requiring run-level success made the lane circular. Only these two may have failed; anything else holds.
 */
export const REVIEW_GATE_JOBS = Object.freeze(['exact-head-review-qualification', 'merge-qualification']);

/** Runs of `ci.yml` started by a code event. Review-event runs (pre-#1573) are not engineering evidence. */
export const ENGINEERING_EVENTS = Object.freeze(['pull_request', 'push', 'merge_group', 'workflow_dispatch']);
export const REQUIRED_ENGINEERING_JOBS = Object.freeze(['scope', 'full-evidence', 'report']);

const newestFirst = (a, b) => (Date.parse(b.created_at) - Date.parse(a.created_at)) || (b.id - a.id);
const fullSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

/** PO-selected #1740 only: an actual reviewed transition, never workflowUnchanged=true. */
function reviewed1740Transition(input) {
    const blobs = input.workflowBlobs;
    if (input.workflowUnchanged !== false || input.repository !== 'relativityE/speaksharp' || input.pr !== 1740
        || input.baseRepository !== input.repository || input.headRepository !== input.repository || input.baseRef !== 'main'
        || !fullSha(input.liveHeadSha) || !fullSha(input.liveBaseSha) || !fullSha(input.expectedHeadSha)
        || input.headContainsBase !== true || input.runsComplete !== true || input.jobsComplete !== true
        || !blobs || blobs.baseCi !== '9a45994600c44f35ec72e27998b20f313ab83e29'
        || blobs.headCi !== 'f2d3223191d8cbbb0ccfcc328270a1d51e54d491'
        || !fullSha(blobs.baseReview) || blobs.headReview !== blobs.baseReview) return null;
    return { repository: input.repository, pr: input.pr, baseRef: input.baseRef,
        baseCi: blobs.baseCi, headCi: blobs.headCi, reviewWorkflowUnchanged: true,
        reviewWorkflowBlob: blobs.baseReview, authority: 'PO bounded #1740 transition, 2026-10-28' };
}

/** Separately selected #1747 only; the #1740 admission above remains unchanged. */
function reviewed1747Transition(input) {
    const blobs = input.workflowBlobs;
    if (input.workflowUnchanged !== false || input.repository !== 'relativityE/speaksharp' || input.pr !== 1747
        || input.baseRepository !== input.repository || input.headRepository !== input.repository || input.baseRef !== 'main'
        || !fullSha(input.liveHeadSha) || !fullSha(input.liveBaseSha) || !fullSha(input.expectedHeadSha)
        || input.headContainsBase !== true || input.runsComplete !== true || input.jobsComplete !== true
        || !blobs || blobs.baseCi !== 'f2d3223191d8cbbb0ccfcc328270a1d51e54d491'
        || blobs.headCi !== '8dd161fdee91ff4f3f9f1dcc3d635c047c590b54'
        || blobs.baseReview !== '9c948004790029105bf437058d8913ecf7439c40'
        || blobs.headReview !== blobs.baseReview) return null;
    return { repository: input.repository, pr: input.pr, baseRef: input.baseRef,
        baseCi: blobs.baseCi, headCi: blobs.headCi, reviewWorkflowUnchanged: true,
        reviewWorkflowBlob: blobs.baseReview, authority: 'PO bounded #1747 generic transition, 2026-10-28' };
}

/** Separately selected #1763 only; the prior admissions above remain unchanged. */
function reviewed1763Transition(input) {
    const blobs = input.workflowBlobs;
    if (input.workflowUnchanged !== false || input.repository !== 'relativityE/speaksharp' || input.pr !== 1763
        || input.baseRepository !== input.repository || input.headRepository !== input.repository || input.baseRef !== 'main'
        || !fullSha(input.liveHeadSha) || !fullSha(input.liveBaseSha) || !fullSha(input.expectedHeadSha)
        || input.headContainsBase !== true || input.runsComplete !== true || input.jobsComplete !== true
        || !blobs || blobs.baseCi !== '8dd161fdee91ff4f3f9f1dcc3d635c047c590b54'
        || blobs.headCi !== '489d497b965be832e8f57c8a22ab7883b99d48c7'
        || blobs.baseReview !== '9c948004790029105bf437058d8913ecf7439c40'
        || blobs.headReview !== blobs.baseReview) return null;
    return { repository: input.repository, pr: input.pr, baseRef: input.baseRef,
        baseCi: blobs.baseCi, headCi: blobs.headCi, reviewWorkflowUnchanged: true,
        reviewWorkflowBlob: blobs.baseReview, authority: 'PO-directed #1763 completion transition, 2026-10-31' };
}

/** PO workflow overhaul; one bounded reviewed transition, never an unchanged-workflow receipt. */
const TRANSITION_2143 = Object.freeze({
    pr: 2143,
    repository: 'relativityE/speaksharp',
    changedPathCount: 187,
    changedPathsSha256: 'ac3e1b7c015cfdf983b346609ffb75da630370498bcc19d89ea3059c41580c10',
    workflowBlobs: Object.freeze({
        baseCi: 'e4cc6d7c378467e0a0fbc939b79396857736b4de',
        headCi: 'f054b2c5714b96ffbe1198f35e5f0969a3806ffe',
        baseReview: '9c948004790029105bf437058d8913ecf7439c40',
        headReview: '699708f084c07897913bc7dc0d999dabae4b072b',
    }),
    supplemental: Object.freeze({
        'db-contract-matrix.yml': Object.freeze({ count: 56, sha256: '970173b040299c6dfbcac669d0908ab6404ec92eac7aad1240fa2fe20c118ba9' }),
        'stt-evidence.yml': Object.freeze({ count: 3, exactSkipped: 'generate', sha256: 'e6fde4d12d893a882e0e954111c698a9b2769b76fc6a90ef7aaa5236611cb37a' }),
    }),
});
const TRANSITION_CORE_JOBS = Object.freeze(['sca-osv', 'zero-reference scan',
    'deps-prep (U3 reviewed head)', 'cross-page-evidence']);
const hashRows = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const byUtf8 = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function exactTreeEntries(payload) {
    if (payload?.truncated !== false || !Array.isArray(payload.tree)) throw Error('Transition tree is incomplete');
    const paths = new Set();
    const leaves = new Map();
    const allowedTreeModes = { '040000': 'tree', '100644': 'blob', '100755': 'blob', '120000': 'blob', '160000': 'commit' };
    for (const item of payload.tree) {
        const { path, mode, type, sha } = item ?? {};
        if (typeof path !== 'string' || !path || /[\u0000\r\n]/.test(path) || paths.has(path)
            || !Object.hasOwn(allowedTreeModes, mode) || allowedTreeModes[mode] !== type || !fullSha(sha)) {
            throw Error('Transition tree entry is ambiguous');
        }
        paths.add(path);
        if (type !== 'tree') leaves.set(path, [mode, type, sha]);
    }
    return leaves;
}

/** Hash all changed leaves without executing candidate source or trusting path enumeration from a PR. */
export function fingerprintWorkflowTransition(baseTree, headTree) {
    const base = exactTreeEntries(baseTree);
    const head = exactTreeEntries(headTree);
    const paths = [...new Set([...base.keys(), ...head.keys()])].sort(byUtf8);
    const rows = paths.flatMap((path) => {
        const before = base.get(path) ?? null;
        const after = head.get(path) ?? null;
        return JSON.stringify(before) === JSON.stringify(after) ? [] : [[path, before, after]];
    });
    return { count: rows.length, sha256: hashRows(rows) };
}

function linksExactTransitionPR(run, { pr, liveHeadSha, liveBaseSha }) {
    const links = run?.pull_requests?.filter((p) => p?.number === pr) ?? [];
    return run?.event === 'pull_request' && run?.head_sha === liveHeadSha
        && Number.isSafeInteger(run?.id) && run.id > 0 && links.length === 1
        && links[0].base?.sha === liveBaseSha && links[0].base?.ref === 'main'
        && links[0].head?.sha === liveHeadSha;
}

function supplementalJobProof(observation, expected, input) {
    const { run, jobs, complete } = observation ?? {};
    const exactSkipped = expected.exactSkipped;
    const exactJobTotal = expected.count + (exactSkipped === undefined ? 0 : 1);
    if (complete !== true || !linksExactTransitionPR(run, input) || run.status !== 'completed'
        || run.conclusion !== 'success' || !Array.isArray(jobs) || jobs.length !== exactJobTotal
        || jobs.some((job) => !job || typeof job.name !== 'string'
            || job.conclusion !== (job.name === exactSkipped ? 'skipped' : 'success'))) return null;
    const allNames = jobs.map((job) => job.name);
    if (new Set(allNames).size !== allNames.length
        || (exactSkipped !== undefined && !allNames.includes(exactSkipped))) return null;
    const names = allNames.filter(name => name !== exactSkipped).sort(byUtf8);
    if (names.length !== expected.count || hashRows(names) !== expected.sha256) return null;
    return run.id;
}

function mayRead2143Transition(input) {
    const policy = TRANSITION_2143;
    return input.workflowUnchanged === false && input.repository === policy.repository && input.pr === policy.pr
        && input.baseRepository === policy.repository && input.headRepository === policy.repository && input.baseRef === 'main'
        && fullSha(input.liveHeadSha) && fullSha(input.liveBaseSha) && input.expectedHeadSha === input.liveHeadSha
        && input.headContainsBase === true && input.runsComplete === true && input.jobsComplete === true
        && Object.entries(policy.workflowBlobs).every(([key, sha]) => input.workflowBlobs?.[key] === sha);
}

function reviewed2143Transition(input) {
    if (!mayRead2143Transition(input) || input.changedPaths?.count !== TRANSITION_2143.changedPathCount
        || input.changedPaths?.sha256 !== TRANSITION_2143.changedPathsSha256) return null;
    const supplementalRuns = {};
    for (const [file, expected] of Object.entries(TRANSITION_2143.supplemental)) {
        const runId = supplementalJobProof(input.supplemental?.[file], expected, input);
        if (!runId) return null;
        supplementalRuns[file] = runId;
    }
    return { repository: input.repository, pr: input.pr, baseRef: input.baseRef,
        ...TRANSITION_2143.workflowBlobs, reviewWorkflowUnchanged: false,
        changedPaths: { ...input.changedPaths }, supplementalRuns,
        authority: 'Bounded #2143 workflow transition from reviewed trusted main' };
}

/**
 * `workflowUnchanged` (Codex Security P2 4233624706): a PR runs ITS OWN `ci.yml`, so a candidate that edits it could replace
 * the jobs with no-ops carrying the same names. Job names only prove anything when the head's `ci.yml` is the live base's.
 *
 * @param {{ pr: number, liveHeadSha: string, liveBaseSha: string, expectedHeadSha?: string, runs: object[],
 *           jobsByRun: Record<string, Record<string, string>>, headContainsBase: boolean, workflowUnchanged: boolean }} input
 */
export function evaluateEngineeringEvidence(input) {
    const { pr, liveHeadSha, liveBaseSha, expectedHeadSha, runs, jobsByRun, headContainsBase, workflowUnchanged,
        runsComplete, jobsComplete } = input;
    const hold = (reason, runId = null) => ({ qualified: false, runId, reasons: [reason] });
    if (expectedHeadSha && expectedHeadSha !== liveHeadSha) return hold(ENGINEERING_HOLD.HEAD_MOVED);
    const transition2143 = reviewed2143Transition(input);
    const workflowTransition = reviewed1740Transition(input) || reviewed1747Transition(input)
        || reviewed1763Transition(input) || transition2143;
    if (workflowUnchanged !== true && !workflowTransition) return hold(ENGINEERING_HOLD.WORKFLOW_MODIFIED);
    if (runsComplete === false || jobsComplete === false) return hold(ENGINEERING_HOLD.EVIDENCE_INCOMPLETE);
    const candidates = (runs ?? [])
        .filter((r) => r && r.head_sha === liveHeadSha && ENGINEERING_EVENTS.includes(r.event))
        .sort(newestFirst);
    const newest = candidates[0];
    if (!newest) return hold(ENGINEERING_HOLD.NO_RUN);
    if (newest.status !== 'completed') return hold(ENGINEERING_HOLD.NOT_COMPLETED, newest.id);
    if (newest.conclusion !== 'success' && newest.conclusion !== 'failure') return hold(ENGINEERING_HOLD.RUN_NOT_SUCCESSFUL, newest.id);
    const jobs = jobsByRun?.[newest.id] ?? {};
    if (transition2143 && !linksExactTransitionPR(newest, input)) return hold(ENGINEERING_HOLD.BASE_MISMATCH, newest.id);
    const requiredJobs = transition2143 ? [...REQUIRED_ENGINEERING_JOBS, ...TRANSITION_CORE_JOBS] : REQUIRED_ENGINEERING_JOBS;
    if (requiredJobs.some((name) => jobs[name] !== 'success')) return hold(ENGINEERING_HOLD.JOB_NOT_SUCCESSFUL, newest.id);
    // Every other job must have succeeded or been skipped; only the run's own review gates may have failed.
    const otherFailure = Object.entries(jobs).some(([name, conclusion]) => !REVIEW_GATE_JOBS.includes(name)
        && conclusion !== 'success' && conclusion !== 'skipped');
    if (otherFailure) return hold(ENGINEERING_HOLD.JOB_NOT_SUCCESSFUL, newest.id);
    const prLink = (newest.pull_requests ?? []).find((p) => p && p.number === pr);
    const baseOk = prLink?.base?.sha ? prLink.base.sha === liveBaseSha : headContainsBase === true;
    if (!baseOk) return hold(ENGINEERING_HOLD.BASE_MISMATCH, newest.id);
    return { qualified: true, runId: newest.id, reasons: [], ...(workflowTransition ? { workflowTransition } : {}) };
}

async function gh(path, token) {
    const res = await fetch(`https://api.github.com${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path.split('?')[0]}`);
    return res.json();
}

async function main() {
    const repository = process.env.GITHUB_REPOSITORY ?? '';
    const token = process.env.GITHUB_TOKEN ?? '';
    const pr = Number(process.env.PR_NUMBER);
    const expectedHeadSha = process.env.EXPECTED_HEAD_SHA ?? '';
    if (!repository || !token || !Number.isInteger(pr) || pr <= 0) {
        console.error('::error::ci-engineering-evidence: GITHUB_REPOSITORY, GITHUB_TOKEN and PR_NUMBER are required');
        process.exit(2);
    }
    const pull = await gh(`/repos/${repository}/pulls/${pr}`, token);
    const liveHeadSha = pull.head.sha;
    const liveBaseSha = pull.base.sha;
    const history = await gh(`/repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${liveHeadSha}&per_page=50`, token);
    const runs = history.workflow_runs;
    const runsComplete = Array.isArray(runs) && Number.isSafeInteger(history.total_count) && history.total_count <= runs.length;
    const newest = (runs ?? []).filter((r) => r.head_sha === liveHeadSha && ENGINEERING_EVENTS.includes(r.event)).sort(newestFirst)[0];
    const jobsByRun = {};
    let jobsComplete = !newest;
    if (newest) {
        const result = await gh(`/repos/${repository}/actions/runs/${newest.id}/jobs?filter=latest&per_page=100`, token);
        const jobs = result.jobs;
        jobsComplete = Array.isArray(jobs) && Number.isSafeInteger(result.total_count) && result.total_count <= jobs.length;
        jobsByRun[newest.id] = Object.fromEntries((jobs ?? []).map((j) => [j.name, j.conclusion]));
    }
    const compare = await gh(`/repos/${repository}/compare/${liveBaseSha}...${liveHeadSha}`, token);
    const headContainsBase = compare.status === 'ahead' || compare.status === 'identical';
    // The engineering workflow file at the head must be byte-identical (same blob) to the live base's.
    const blob = async (file, ref) => {
        const sha = (await gh(`/repos/${repository}/contents/.github/workflows/${file}?ref=${ref}`, token)).sha;
        if (!fullSha(sha)) throw new Error('Workflow identity unavailable');
        return sha;
    };
    const workflowBlobs = { baseCi: await blob('ci.yml', liveBaseSha), headCi: await blob('ci.yml', liveHeadSha),
        baseReview: await blob('review-qualification.yml', liveBaseSha), headReview: await blob('review-qualification.yml', liveHeadSha) };
    const workflowUnchanged = workflowBlobs.baseCi === workflowBlobs.headCi;
    const input = { repository, baseRepository: pull.base.repo?.full_name,
        headRepository: pull.head.repo?.full_name, baseRef: pull.base.ref, pr, liveHeadSha, liveBaseSha,
        expectedHeadSha, runs, jobsByRun, headContainsBase, workflowUnchanged, workflowBlobs, runsComplete, jobsComplete };
    if (mayRead2143Transition(input)) {
        const readTree = async (ref) => {
            const commit = await gh(`/repos/${repository}/git/commits/${ref}`, token);
            if (commit.sha !== ref || !fullSha(commit.tree?.sha)) throw Error('Transition commit tree unavailable');
            const tree = await gh(`/repos/${repository}/git/trees/${commit.tree.sha}?recursive=1`, token);
            if (tree.sha !== commit.tree.sha) throw Error('Transition tree does not match commit');
            return tree;
        };
        input.changedPaths = fingerprintWorkflowTransition(await readTree(liveBaseSha), await readTree(liveHeadSha));
        if (input.changedPaths.count === TRANSITION_2143.changedPathCount
            && input.changedPaths.sha256 === TRANSITION_2143.changedPathsSha256) {
            input.supplemental = {};
            for (const file of Object.keys(TRANSITION_2143.supplemental)) {
                const history = await gh(`/repos/${repository}/actions/workflows/${file}/runs?head_sha=${liveHeadSha}&per_page=50`, token);
                const historyComplete = Array.isArray(history.workflow_runs) && Number.isSafeInteger(history.total_count)
                    && history.total_count === history.workflow_runs.length;
                const latest = (history.workflow_runs ?? []).filter((r) => r.head_sha === liveHeadSha).sort(newestFirst)[0];
                if (!historyComplete || !linksExactTransitionPR(latest, input) || latest.status !== 'completed'
                    || latest.conclusion !== 'success') continue;
                const jobs = await gh(`/repos/${repository}/actions/runs/${latest.id}/jobs?filter=latest&per_page=100`, token);
                input.supplemental[file] = { run: latest, jobs: jobs.jobs,
                    complete: Array.isArray(jobs.jobs) && Number.isSafeInteger(jobs.total_count) && jobs.total_count === jobs.jobs.length };
            }
        }
    }
    const decision = evaluateEngineeringEvidence(input);
    const record = { pr, liveHeadSha, liveBaseSha, workflowUnchanged, workflowBlobs, runsComplete, jobsComplete, ...decision };
    console.log(JSON.stringify(record));
    if (process.env.ENGINEERING_EVIDENCE_FILE) writeFileSync(process.env.ENGINEERING_EVIDENCE_FILE, `${JSON.stringify(record, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Engineering evidence\n\n${decision.qualified ? `Qualified by run ${decision.runId}` : `HOLD: ${decision.reasons.join(', ')}`}\n`);
    }
    if (!decision.qualified) {
        console.log(`::error::engineering evidence does not qualify head ${liveHeadSha}: ${decision.reasons.join(', ')}`);
        process.exit(1);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
