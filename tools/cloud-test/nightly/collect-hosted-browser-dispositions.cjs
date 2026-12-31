"use strict";
const {isDeepStrictEqual} = require('node:util');
const {ordinaryBrowserCommand} = require('./ordinary-browser-command.cjs');
const {DISPATCHES} = require('./regression-sequence.cjs');
const {cleanupProven} = require('./leg-proof.cjs');
const {BLOCKED_CLAIMS, BLOCKED_PHASE_LEGS, RECONNECT_LEGS, WITNESS_LABELS, witnessesOf} = require('./ordinary-take-witness.cjs');
const {REQUIRED_PRODUCT_IDS, SETUP_IDS} = require('./coaching-row-allowlist.cjs');
const {TELEMETRY_REFUSALS, READBACK_CAUSES, readbackCodes} = require('./telemetry-refusals.cjs');

const sha = /^[a-f0-9]{40}$/;
const run = /^[1-9]\d{0,15}$/;
const TELEMETRY = Object.freeze(['verified', 'not-declared', 'unverified']);
const REOPEN_FIELDS = Object.freeze(['listed', 'detailShown', 'reloadShown', 'reopenedMatchesSaved', 'reloadedMatchesSaved']);

/** J5.c's two checks that only the same run's disposable stack can exercise (hosted-nightly-report-cli.cjs judges them). */
const J5C_ISOLATED_ROWS = Object.freeze(['late-retry-save-saves-once', 'never-return-take-keeps-nothing-past-its-keep']);
/** The live run must itself show every other required row as PASS, and neither isolated row in any state: a missing, failing or contradictory one refuses. */
const J5C_LIVE_ROWS = Object.freeze(Object.fromEntries(REQUIRED_PRODUCT_IDS.get('abandon-and-two-tabs-close-tab')
    .filter(id => !J5C_ISOLATED_ROWS.includes(id)).map(id => [id, 'PASS'])));
/** True only when the disposition's own diagnostics name exactly those two rows as held and nothing else as not passing. */
const heldOnlyForIsolatedRows = (parsed) => isDeepStrictEqual(parsed.diagnostics, {byOwner:{'J5.c':{
    notPassing:J5C_ISOLATED_ROWS.map(id => ({id, verdict:'HOLD'})), truncated:0}}, unlisted:0});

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
        // Sam/PO 12-17: an observed product assertion failure on this exact identity is FAIL whatever its cleanup or
        // telemetry. Cleanup stays recorded separately ('unverified' still blocks the next admission); it never hides a FAIL.
        const fail = isDeepStrictEqual(parsed.legs, {[id]:'FAIL'});
        // PASS only when the job itself published PASS for exactly this leg on its verified independent readback.
        // A leg with a reviewed saved-take witness also needs that exact verified witness in the same disposition.
        const witnessed = !Object.hasOwn(WITNESS_LABELS, id)
            || isDeepStrictEqual(parsed.takeWitness, {scope:'evidence-only', witness:'verified', reason:'one_saved_take'});
        // J7.b/c: and the blocked-phase zero, verified before recovery started.
        const blockedZero = !BLOCKED_PHASE_LEGS.includes(id)
            || isDeepStrictEqual(parsed.blockedWitness, {scope:'evidence-only', witness:'verified', reason:BLOCKED_CLAIMS[id]});
        // J7.c (Sam, 12-18): offline it holds exactly its pre-download lease, and after reconnect, before Retry, that lease cleared.
        const reconnectCleared = !RECONNECT_LEGS.includes(id)
            || isDeepStrictEqual(parsed.reconnectWitness, {scope:'evidence-only', witness:'verified', reason:'lease_cleared_online'});
        const pass = cleanup === 'verified' && isDeepStrictEqual(parsed.legs, {[id]:'PASS'}) && parsed.reason === 'scored-settled-receipts'
            && witnessed && blockedZero && reconnectCleared;
        // Sam 12-17: the two verdicts beside the strict one. Product: an observed FAIL, or PASS on this leg's own product
        // PASS with verified cleanup and the same witnesses; telemetry: the job's own closed state, anything else unverified.
        const productFail = fail || isDeepStrictEqual(parsed.product, {[id]:'FAIL'});
        const productPass = cleanup === 'verified' && isDeepStrictEqual(parsed.product, {[id]:'PASS'}) && witnessed && blockedZero && reconnectCleared;
        const telemetry = TELEMETRY.includes(parsed.telemetry) ? parsed.telemetry : 'unverified';
        // Sam 12-17 19:52: J7.b's five review-reopen booleans, exactly those keys, evidence only.
        const reopen = id === 'J7.b' && parsed.reopen !== null && typeof parsed.reopen === 'object' &&
            REOPEN_FIELDS.every(k => typeof parsed.reopen[k] === 'boolean') && Object.keys(parsed.reopen).length === REOPEN_FIELDS.length
            ? Object.fromEntries(REOPEN_FIELDS.map(k => [k, parsed.reopen[k]])) : undefined;
        // Sam 12-17 20:02: the leg's exact evaluated product rows, by reviewed id: only this leg's reviewed ids, PASS/FAIL.
        const allowed = Object.entries(dispatch.suites ?? {}).filter(([, legs]) => legs.includes(id))
            .flatMap(([suite]) => REQUIRED_PRODUCT_IDS.get(suite) ?? []);
        const own = parsed.rows !== null && typeof parsed.rows === 'object' ? parsed.rows[id] : undefined;
        const evaluated = own !== null && typeof own === 'object' && !Array.isArray(own) &&
            Object.entries(own).every(([k, v]) => allowed.includes(k) && (v === 'PASS' || v === 'FAIL'))
            ? Object.fromEntries(Object.entries(own)) : {};
        // The same three checks as the leg's own statuses, for a picked row that rests on one of them (ordinary-take-witness.cjs).
        const proven = {take:witnessed, blocked:blockedZero, reconnect:reconnectCleared};
        const witnesses = Object.fromEntries(witnessesOf(id).map(w => [w, proven[w] ? 'verified' : 'held']));
        // The leg's own setup rows (SETUP_IDS), only as an exact PASS each; anything else in the field discards all of it.
        const setup = parsed.setup !== null && typeof parsed.setup === 'object' && !Array.isArray(parsed.setup) &&
            Object.entries(parsed.setup).every(([k, v]) => SETUP_IDS.includes(k) && v === 'PASS') ? {...parsed.setup} : {};
        const isolatedOnly = id === 'J5.c' && cleanup === 'verified' && isDeepStrictEqual(parsed.legs, {[id]:'HOLD'})
            && isDeepStrictEqual(parsed.product, {[id]:'HOLD'}) && witnessed && heldOnlyForIsolatedRows(parsed)
            && isDeepStrictEqual(own, J5C_LIVE_ROWS);
        // PO 2026-12-22 (evidence only): which readback check refused, as the job's own closed labels; only beside an
        // unverified readback, and never read by any outcome here or in the report.
        const refusal = !pass && telemetry !== 'verified' && TELEMETRY_REFUSALS.includes(parsed.telemetryRefusal)
            ? {telemetryRefusal:parsed.telemetryRefusal, ...(parsed.telemetryRefusal === 'readback-not-qualified'
                && READBACK_CAUSES.includes(parsed.telemetryReadbackCause) ? {telemetryReadbackCause:parsed.telemetryReadbackCause,
                    ...(readbackCodes(parsed.telemetryReadbackCodes) ? {telemetryReadbackCodes:readbackCodes(parsed.telemetryReadbackCodes)} : {})} : {})}
            : {};
        rows.push({id, executed:true, cleanup, rows:evaluated, setup, ...(witnessesOf(id).length ? {witnesses} : {}), ...(reopen ? {reopen} : {}), ...(isolatedOnly ? {isolatedOnly} : {}), ...refusal, product:productFail?'FAIL':productPass?'PASS':'HOLD',
            telemetry:pass ? 'verified' : telemetry === 'verified' ? 'unverified' : telemetry,
            outcome:fail?'FAIL':pass?'PASS':'HOLD',
            reason: fail ? 'browser-assertion-failed' : pass ? 'scored-settled-receipts'
                : cleanup==='unverified' ? 'run-owned-cleanup-unverified' : 'independent-telemetry-readback-not-proven'});
    }
    return {qualification:'nightly-browser-subset-only', required:rows.length, executed:rows.filter(r=>r.executed).length,
        countsAsFullRun:false, rows};
}
module.exports = {J5C_ISOLATED_ROWS, collectHostedBrowserDispositions};
