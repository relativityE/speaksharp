// Prototype: read-only release documentation. Not connected to a workflow or a release gate.
import { authorizeProductionRelease, verifyServedRelease } from '../production-release-policy.mjs';

const CODE_RELEASES = new Set(['frontend', 'edge-functions']);
const hold = () => ({ state: 'HOLD', record: null });

export async function generateReleaseRecord({ intent, operation, phase }, dependencies) {
    if (!CODE_RELEASES.has(operation) || !['candidate', 'live'].includes(phase)) return hold();
    // Edge needs its own verified receipt. A frontend readback cannot certify it.
    if (phase === 'live' && operation !== 'frontend') return hold();

    const proof = await authorizeProductionRelease(intent, dependencies.readGithub);
    if (proof.state === 'OFF') return { state: 'OFF', record: null };
    if (!proof.allowed || proof.state !== 'QUALIFIED' || proof.releaseSha !== intent.expectedSha
        || !Number.isSafeInteger(proof.ciRunId) || proof.ciRunId < 1
        || !Number.isSafeInteger(proof.ciAttempt) || proof.ciAttempt < 1) return hold();

    const production = Object.fromEntries(
        ['frontend', 'edge', 'schema', 'settings'].map(key => [key, { state: 'UNVERIFIED' }]),
    );
    if (phase === 'live') {
        const served = await verifyServedRelease(proof.releaseSha, dependencies.fetchFrontend);
        if (!served.allowed || served.state !== 'SERVED' || served.releaseSha !== proof.releaseSha) return hold();
        production.frontend = { state: 'VERIFIED', sha: served.releaseSha };
    }
    const state = phase === 'candidate' ? 'CANDIDATE' : 'VERIFIED_LIVE';
    const observedAt = (dependencies.now ?? (() => new Date()))().toISOString();
    return {
        state,
        record: {
            schemaVersion: 1, state, operation, releaseSha: proof.releaseSha, observedAt,
            ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: proof.ciRunId, attempt: proof.ciAttempt },
            production, acceptance: 'NOT_EVALUATED',
        },
    };
}

// Call only on a record produced by generateReleaseRecord; not a validator or release credential.
export function markdownReleaseRecord(record) {
    return [
        '# Release record', '',
        '- State: ' + record.state,
        '- Operation: ' + record.operation,
        '- Release SHA: `' + record.releaseSha + '`',
        '- Exact main CI: ' + record.ci.runId + ', attempt ' + record.ci.attempt,
        '- Observed at: ' + record.observedAt,
        ...Object.entries(record.production).map(([name, result]) =>
            '- ' + name + ': ' + result.state + (result.sha ? ' `' + result.sha + '`' : '')),
        '- MVP acceptance: ' + record.acceptance,
        '',
    ].join('\n');
}
