// Read-only release record. It documents verified evidence; it authorizes no release, deployment or merge,
// and nothing in a release gate reads it.
//
// Schema v2 is complete on its own, so it can be saved in Git (product_release/release-records/) and still be read
// after GitHub deletes the Actions run: exact SHA, state (HOLD included, with a reason), CI run and attempt, every
// required job's conclusion, both safety checks and the time. It holds only sanitized metadata: SHAs, ids, job names,
// conclusions, states, reason codes and timestamps. Never tokens, environment, logs, provider bodies or run URLs.
import { REQUIRED_RELEASE_JOBS, qualifyExactMain, verifyServedRelease } from '../production-release-policy.mjs';
import { CANONICAL_PRODUCTION_ORIGIN } from './releaseEvidenceEligibility.mjs';

const REPOSITORY = 'relativityE/speaksharp';
const SHA = /^[0-9a-f]{40}$/;
const CODE_RELEASES = new Set(['frontend', 'edge-functions']);
const PHASES = new Set(['candidate', 'live']);
// A record is written after CI or a release finishes on main (workflow_run), or on a manual main dispatch.
const TRIGGERS = new Set(['workflow_dispatch', 'workflow_run']);

export const RECORD_SCHEMA_VERSION = 2;
// A required job the record never read is `unread`, distinct from a job the CI run lacked (`missing`) or failed.
const unreadJobs = () => REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'unread' }));
export const HOLD_REASONS = Object.freeze([
    'operation_or_phase_invalid', 'trigger_invalid', 'edge_needs_own_receipt',
    'sha_invalid', 'main_not_at_sha', 'ci_run_not_green', 'ci_unreadable', 'required_job_not_passed',
    'main_moved_during_read', 'served_not_verified',
]);

// Who asked for the record. This is not a release intent: a record never deploys, so DEPLOY_PRODUCTION is not read.
export function recordTrigger(env) {
    return { eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, repository: env.GITHUB_REPOSITORY,
        expectedSha: env.EXPECTED_HEAD_SHA };
}

const unverified = () => Object.fromEntries(
    ['frontend', 'edge', 'schema', 'settings'].map(key => [key, { state: 'UNVERIFIED' }]),
);

export async function generateReleaseRecord({ trigger, operation, phase }, dependencies) {
    const observedAt = (dependencies.now ?? (() => new Date()))().toISOString();
    const evidence = { ci: null, requiredJobs: unreadJobs() };
    const record = (state, fields) => ({
        schemaVersion: RECORD_SCHEMA_VERSION, state,
        phase: PHASES.has(phase) ? phase : null,
        operation: CODE_RELEASES.has(operation) ? operation : null,
        releaseSha: SHA.test(trigger?.expectedSha ?? '') ? trigger.expectedSha : null,
        observedAt,
        ...(state === 'HOLD' ? { reason: fields.reason } : {}),
        ci: evidence.ci && { workflow: 'ci.yml', event: 'push', branch: 'main', ...evidence.ci },
        requiredJobs: evidence.requiredJobs,
        production: fields.production ?? unverified(),
        acceptance: 'NOT_EVALUATED',
    });
    const hold = (reason) => ({ state: 'HOLD', record: record('HOLD', { reason }) });

    if (!CODE_RELEASES.has(operation) || !PHASES.has(phase)) return hold('operation_or_phase_invalid');
    if (!TRIGGERS.has(trigger?.eventName) || trigger.ref !== 'refs/heads/main'
        || trigger.repository !== REPOSITORY || !SHA.test(trigger.expectedSha ?? '')) return hold('trigger_invalid');
    // Edge needs its own verified receipt. A frontend readback cannot certify it.
    if (phase === 'live' && operation !== 'frontend') return hold('edge_needs_own_receipt');

    // The same exact-main qualification the production release uses: main's tip is this SHA, before and after
    // the reads, and its newest push CI run passed every required release job.
    let reason = 'ci_unreadable';
    const proof = await qualifyExactMain(trigger.expectedSha, dependencies.readGithub, (seen) => {
        if (seen.reason) reason = seen.reason;
        if (seen.ci) evidence.ci = { runId: seen.ci.runId, attempt: seen.ci.attempt };
        // A post-merge reuse names the pull request run that executed the carried jobs; they are never written as success.
        if (seen.carriedFrom) evidence.ci = { ...evidence.ci, carriedFrom: seen.carriedFrom };
        if (seen.requiredJobs) evidence.requiredJobs = seen.requiredJobs.map(({ name, conclusion }) => ({ name, conclusion }));
    });
    if (!proof.allowed || proof.state !== 'QUALIFIED' || proof.releaseSha !== trigger.expectedSha
        || !Number.isSafeInteger(proof.ciRunId) || proof.ciRunId < 1
        || !Number.isSafeInteger(proof.ciAttempt) || proof.ciAttempt < 1) return hold(reason);

    const production = unverified();
    if (phase === 'live') {
        const served = await verifyServedRelease(proof.releaseSha, dependencies.fetchFrontend);
        if (!served.allowed || served.state !== 'SERVED' || served.releaseSha !== proof.releaseSha) {
            return hold('served_not_verified');
        }
        production.frontend = { state: 'VERIFIED', sha: served.releaseSha, source: CANONICAL_PRODUCTION_ORIGIN };
    }
    const state = phase === 'candidate' ? 'CANDIDATE' : 'VERIFIED_LIVE';
    return { state, record: record(state, { production }) };
}

// The two safety checks every automatic record proves, run with the same trigger: an earlier commit that is not
// main's tip, and an Edge live record without an Edge receipt. Each is an observed result, never synthesized:
//   HELD        it came back HOLD for the reason the check exists to prove
//   NOT_HELD    it did not hold (a defect: the workflow fails)
//   UNVERIFIED  it held for some other reason (for example GitHub was unreadable), so it proves nothing
export async function releaseRecordControls({ trigger, staleSha }, dependencies) {
    const observe = async (input, expected) => {
        const result = await generateReleaseRecord(input, dependencies);
        if (result.state !== 'HOLD') return 'NOT_HELD';
        return result.record.reason === expected ? 'HELD' : 'UNVERIFIED';
    };
    return {
        staleSha: await observe({ trigger: { ...trigger, expectedSha: staleSha }, operation: 'frontend', phase: 'candidate' },
            'main_not_at_sha'),
        edgeWithoutReceipt: await observe({ trigger, operation: 'edge-functions', phase: 'live' }, 'edge_needs_own_receipt'),
    };
}

const requiredJobsLine = (jobs) => {
    if (!jobs?.length || jobs.every(job => job.conclusion === 'unread')) return 'not read';
    const passed = jobs.filter(job => job.conclusion === 'success').length;
    const carried = jobs.filter(job => job.conclusion === 'carried').length;
    const other = jobs.filter(job => !['success', 'carried'].includes(job.conclusion)).map(job => `${job.name}=${job.conclusion}`);
    return `${passed}/${REQUIRED_RELEASE_JOBS.length} success` + (carried ? `, ${carried} carried` : '') + (other.length ? ` (${other.join(', ')})` : '');
};

// Call only on a record produced by generateReleaseRecord; not a validator or release credential.
// The run link is a convenience for the next day only: GitHub deletes the run, the saved record is the evidence.
export function markdownReleaseRecord(record) {
    const ci = record.ci
        ? `[run ${record.ci.runId}, attempt ${record.ci.attempt}](https://github.com/${REPOSITORY}/actions/runs/${record.ci.runId}/attempts/${record.ci.attempt})`
        : 'not read';
    const sha = record.releaseSha
        ? `[\`${record.releaseSha}\`](https://github.com/${REPOSITORY}/commit/${record.releaseSha})` : 'not valid';
    return [
        '# Release record', '',
        '- State: ' + record.state + (record.reason ? ` (${record.reason}): nothing was recorded as verified` : ''),
        '- Phase: ' + (record.phase ?? 'not valid') + '; operation: ' + (record.operation ?? 'not valid'),
        '- Release SHA: ' + sha,
        '- Exact main CI: ' + ci,
        ...(record.ci?.carriedFrom ? ['- Carried, not run on main: executed by pull request run '
            + `${record.ci.carriedFrom.runId}, attempt ${record.ci.carriedFrom.attempt}, at \`${record.ci.carriedFrom.headSha}\`, tested as \`${record.ci.carriedFrom.testedSha}\` (identical content)`] : []),
        '- Required jobs: ' + requiredJobsLine(record.requiredJobs),
        ...(record.controls ? [`- Safety checks: stale SHA ${record.controls.staleSha}; `
            + `Edge live without an Edge receipt ${record.controls.edgeWithoutReceipt}`] : []),
        '- Observed at: ' + record.observedAt,
        ...Object.entries(record.production).map(([name, result]) =>
            '- ' + name + ': ' + result.state + (result.sha ? ' `' + result.sha + '`' : '')
            + (result.source ? ' (read from ' + result.source + ')' : '')),
        '- MVP acceptance: ' + record.acceptance,
        '',
    ].join('\n');
}
