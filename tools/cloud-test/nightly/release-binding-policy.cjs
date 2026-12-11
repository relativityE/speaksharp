"use strict";
const SHA = /^[a-f0-9]{40}$/;
const STRICT = 'strict-release';
const NIGHTLY = 'trusted-nightly';
function preflightMatches(policy, preflight, releaseSha) {
    return preflight?.served === releaseSha && (policy === NIGHTLY || preflight.main === releaseSha);
}
async function trustedNightlyKickoff({ discover, releaseSha, orchestrationSha }) {
    if (!SHA.test(releaseSha ?? '') || !SHA.test(orchestrationSha ?? '') || typeof discover !== 'function') return false;
    try {
        const result = await discover();
        return result?.allowed === true && result.state === 'SERVED' && result.releaseSha === releaseSha;
    } catch { return false; }
}
module.exports = { NIGHTLY, STRICT, preflightMatches, trustedNightlyKickoff };
