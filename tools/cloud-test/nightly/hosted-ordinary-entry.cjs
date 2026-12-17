"use strict";
const {isDeepStrictEqual} = require('node:util');
const {readHostedOccurrence} = require('./hosted-occurrence.cjs');
const {executeRunOwnedBrowser} = require('./run-owned-browser.cjs');
const {DISPATCHES} = require('./regression-sequence.cjs');
const {scoreDispatch} = require('./regression-run.cjs');
const {launchDiagnosis} = require('./launch-diagnosis.cjs');
const {BLOCKED_PHASE_LEGS} = require('./ordinary-take-witness.cjs');

const hold = (reason) => ({admitted:false, executed:false, reason, qualification:'nightly-only'});

/**
 * Hosted same-run path for zero-coaching dispatches. The workflow must provide
 * the protected, reviewed authority, reservation and separate readback ports.
 * Failed assertions do not block the next test when cleanup was proven.
 */
async function runHostedOrdinary({ env, cwd, checkoutSha, servedSha, dispatchId, ports } = {}) {
    if (!['readGithub','discoverServed','isAncestor','readServedSha','readAdmission','reserve','settle']
        .every(name => typeof ports?.[name] === 'function')) return hold('hosted-nightly-ports-not-installed');
    // Sam, 15 Dec: hosted J7.b/c start recovery only on the parent's verified zero. Without a take-witness port the launch would
    // carry no handoff directory, the spec would read `not_requested` and start recovery unwitnessed. So hosted J7.b/c never
    // launch without the port (the standalone diagnostic is not this entry and keeps its behavior).
    if (BLOCKED_PHASE_LEGS.includes(dispatchId) && ports.takeWitness === undefined) return hold('hosted-take-witness-port-missing');
    const result = await readHostedOccurrence({env,checkoutSha,readGithub:ports.readGithub});
    if (!result.admitted) return hold(result.reason);
    try {
        const serving = await ports.discoverServed();
        if (serving?.allowed !== true || serving.state !== 'SERVED' || serving.releaseSha !== servedSha ||
            await ports.isAncestor(servedSha,checkoutSha) !== true) return hold('hosted-served-release-unverified');
        const browser = await executeRunOwnedBrowser({
            occurrence:result.occurrence, dispatchId, servedSha, cwd, jobEnv:env,
            readAdmission:ports.readAdmission, readServedSha:ports.readServedSha,
            reserve:ports.reserve, launch:ports.launch,
            ...(ports.takeWitness !== undefined ? {takeWitness:ports.takeWitness} : {}),
        });
        // No receipts: carry the launcher's content-free facts (as the coaching path does) so a wrapper timeout can be
        // told apart from a product failure. They never change the refusal, cleanup or next-safe decision.
        if (!browser.files) return {...hold(browser.reason), admitted:browser.admitted, ...launchDiagnosis(browser)};
        const settled = await ports.settle({identity:browser.identity, files:new Map(browser.files)});
        if (!isDeepStrictEqual(settled?.identity,browser.identity) || !(settled?.files instanceof Map) ||
            [...browser.files].some(([name,bytes])=>settled.files.get(name)!==bytes)) {
            return {...hold('hosted-readback-identity-mismatch'), admitted:true, executed:true};
        }
        if (await ports.readServedSha() !== servedSha) return {...hold('hosted-release-drift'), admitted:true, executed:true};
        const dispatch = DISPATCHES.find(d=>d.id===dispatchId);
        const score = scoreDispatch(dispatch,settled.files,servedSha);
        return {
            admitted:true, executed:true, qualification:'nightly-only', identity:browser.identity,
            stop:score.stop, legs:Object.fromEntries(score.legs), suites:score.suites,
            // Verified only by the settle port's own bound readback (ordinary-readback.cjs); never inferred here.
            telemetryVerified:settled.telemetryVerified===true,
            // Evidence only: carried beside the score, never read by it (ordinary-take-witness.cjs).
            ...('takeWitness' in browser ? {takeWitness:browser.takeWitness} : {}),
            ...('blockedWitness' in browser ? {blockedWitness:browser.blockedWitness} : {}),
        };
    } catch {
        return hold('hosted-ordinary-runtime-unreadable');
    }
}

// An uncomposed job cannot create accounts, even if someone supplies argument or
// environment values. The protected runtime constructs the ports explicitly.
if (require.main === module) {
    runHostedOrdinary().then(r => { process.stdout.write(`${JSON.stringify(r)}\n`); process.exitCode=78; });
}
module.exports = {runHostedOrdinary};
