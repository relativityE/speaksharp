// Read-only release record. It documents verified evidence; it authorizes no release, deployment or merge,
// and nothing in a release gate reads it.
import { qualifyExactMain, verifyServedRelease } from '../production-release-policy.mjs';
import { CANONICAL_PRODUCTION_ORIGIN } from './releaseEvidenceEligibility.mjs';

const REPOSITORY = 'relativityE/speaksharp';
const SHA = /^[0-9a-f]{40}$/;
const CODE_RELEASES = new Set(['frontend', 'edge-functions']);
// A record is written after CI or a release finishes on main (workflow_run), or on a manual main dispatch.
const TRIGGERS = new Set(['workflow_dispatch', 'workflow_run']);
const hold = () => ({ state: 'HOLD', record: null });

// Who asked for the record. This is not a release intent: a record never deploys, so DEPLOY_PRODUCTION is not read.
export function recordTrigger(env) {
    return { eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, repository: env.GITHUB_REPOSITORY,
        expectedSha: env.EXPECTED_HEAD_SHA };
}

export async function generateReleaseRecord({ trigger, operation, phase }, dependencies) {
    if (!CODE_RELEASES.has(operation) || !['candidate', 'live'].includes(phase)) return hold();
    if (!TRIGGERS.has(trigger?.eventName) || trigger.ref !== 'refs/heads/main'
        || trigger.repository !== REPOSITORY || !SHA.test(trigger.expectedSha ?? '')) return hold();
    // Edge needs its own verified receipt. A frontend readback cannot certify it.
    if (phase === 'live' && operation !== 'frontend') return hold();

    // The same exact-main qualification the production release uses: main's tip is this SHA, before and after
    // the reads, and its newest push CI run passed every required release job.
    const proof = await qualifyExactMain(trigger.expectedSha, dependencies.readGithub);
    if (!proof.allowed || proof.state !== 'QUALIFIED' || proof.releaseSha !== trigger.expectedSha
        || !Number.isSafeInteger(proof.ciRunId) || proof.ciRunId < 1
        || !Number.isSafeInteger(proof.ciAttempt) || proof.ciAttempt < 1) return hold();

    const production = Object.fromEntries(
        ['frontend', 'edge', 'schema', 'settings'].map(key => [key, { state: 'UNVERIFIED' }]),
    );
    if (phase === 'live') {
        const served = await verifyServedRelease(proof.releaseSha, dependencies.fetchFrontend);
        if (!served.allowed || served.state !== 'SERVED' || served.releaseSha !== proof.releaseSha) return hold();
        production.frontend = { state: 'VERIFIED', sha: served.releaseSha, source: CANONICAL_PRODUCTION_ORIGIN };
    }
    const state = phase === 'candidate' ? 'CANDIDATE' : 'VERIFIED_LIVE';
    const observedAt = (dependencies.now ?? (() => new Date()))().toISOString();
    return {
        state,
        record: {
            schemaVersion: 1, state, operation, releaseSha: proof.releaseSha, observedAt,
            ci: {
                workflow: 'ci.yml', event: 'push', branch: 'main', runId: proof.ciRunId, attempt: proof.ciAttempt,
                url: `https://github.com/${REPOSITORY}/actions/runs/${proof.ciRunId}/attempts/${proof.ciAttempt}`,
            },
            production, acceptance: 'NOT_EVALUATED',
        },
    };
}

// Call only on a record produced by generateReleaseRecord; not a validator or release credential.
// Every stated fact links to the receipt it was read from. Anything unread stays UNVERIFIED.
export function markdownReleaseRecord(record) {
    return [
        '# Release record', '',
        '- State: ' + record.state,
        '- Operation: ' + record.operation,
        `- Release SHA: [\`${record.releaseSha}\`](https://github.com/${REPOSITORY}/commit/${record.releaseSha})`,
        `- Exact main CI: [run ${record.ci.runId}, attempt ${record.ci.attempt}](${record.ci.url})`,
        '- Observed at: ' + record.observedAt,
        ...Object.entries(record.production).map(([name, result]) =>
            '- ' + name + ': ' + result.state + (result.sha ? ' `' + result.sha + '`' : '')
            + (result.source ? ' (read from ' + result.source + ')' : '')),
        '- MVP acceptance: ' + record.acceptance,
        '',
    ].join('\n');
}
