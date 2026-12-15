"use strict";
const {isDeepStrictEqual} = require('node:util');
const {ordinaryBrowserCommand} = require('./ordinary-browser-command.cjs');
const {DISPATCHES} = require('./regression-sequence.cjs');
const {cleanupProven} = require('./leg-proof.cjs');
const {BLOCKED_PHASE_LEGS, WITNESS_LABELS} = require('./ordinary-take-witness.cjs');

const sha = /^[a-f0-9]{40}$/;
const run = /^[1-9]\d{0,15}$/;

/** Read-only, partial report. The caller must fetch each artifact from the exact GitHub run attempt. */
function collectHostedBrowserDispositions({runId, attempt, orchestrationSha, servedSha, artifacts} = {}) {
    if (typeof runId !== 'string' || !run.test(runId) || attempt !== 1 ||
        !sha.test(orchestrationSha ?? '') || !sha.test(servedSha ?? '') || !(artifacts instanceof Map)) return null;
    const rows = [];
    for (const dispatch of DISPATCHES.filter(d => ordinaryBrowserCommand(d.id) !== null)) {
        const {id} = dispatch;
        const name = `nightly-disposition-${id}-${runId}-1`;
        const notRun = reason => ({id, outcome:'NOT RUN', reason, cleanup:'not-run', executed:false});
        const bytes = artifacts.get(name);
        if (!bytes) {
            rows.push(notRun('same-run-browser-disposition-missing'));
            continue;
        }
        let parsed;
        try {
            if (!Buffer.isBuffer(bytes) || bytes.length > 8192) throw new Error();
            parsed = JSON.parse(bytes.toString('utf8'));
        } catch {
            rows.push(notRun('same-run-browser-disposition-invalid'));
            continue;
        }
        if (parsed?.qualification !== 'nightly-only' || parsed?.admitted !== true || parsed.executed !== true) {
            rows.push(notRun('browser-dispatch-was-not-proven'));
            continue;
        }
        const identity = {runId, attempt, orchestrationSha, servedSha, dispatchId:id};
        if (!isDeepStrictEqual(parsed.identity, identity)) {
            rows.push(notRun('same-run-browser-identity-mismatch'));
            continue;
        }
        const cleanup = cleanupProven.ordinary(parsed) ? 'verified' : 'unverified';
        const fail = cleanup === 'verified' && isDeepStrictEqual(parsed.legs, {[id]:'FAIL'});
        // PASS only when the job itself published PASS for exactly this leg on its verified independent readback.
        // A leg with a reviewed saved-take witness also needs that exact verified witness in the same disposition.
        const witnessed = !Object.hasOwn(WITNESS_LABELS, id)
            || isDeepStrictEqual(parsed.takeWitness, {scope:'evidence-only', witness:'verified', reason:'one_saved_take'});
        // J7.b/c: and the blocked-phase zero, verified before recovery started.
        const blockedZero = !BLOCKED_PHASE_LEGS.includes(id)
            || isDeepStrictEqual(parsed.blockedWitness, {scope:'evidence-only', witness:'verified', reason:'no_take_while_blocked'});
        const pass = cleanup === 'verified' && isDeepStrictEqual(parsed.legs, {[id]:'PASS'}) && parsed.reason === 'scored-settled-receipts'
            && witnessed && blockedZero;
        rows.push({id, executed:true, cleanup, outcome:fail?'FAIL':pass?'PASS':'HOLD',
            reason: fail ? 'browser-assertion-failed' : pass ? 'scored-settled-receipts'
                : cleanup==='unverified' ? 'run-owned-cleanup-unverified' : 'independent-telemetry-readback-not-proven'});
    }
    return {qualification:'nightly-browser-subset-only', required:rows.length, executed:rows.filter(r=>r.executed).length,
        countsAsFullRun:false, rows};
}
module.exports = {collectHostedBrowserDispositions};
