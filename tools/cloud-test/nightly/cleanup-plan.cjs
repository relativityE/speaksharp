"use strict";
// Nightly AHT suite: each journey's protected cleanup reserve, sized to the STRUCTURAL worst case of its cleanup
// steps (#1864 2a40e87 §6, Sam's #1865 review): every operation times its bounded attempts, never a measured average,
// because a cleanup that runs short leaves test data behind.
//
// The operations are the ones the existing cleanup code makes, read from it (a drift test in
// tests/cleanup.test.cjs fails if the code changes under these counts):
//   - deleting each run-owned account: tests/live/helpers/runOwnedCleanup.ts cleanupRunOwnedAccount, once per harness
//     case in the journey, because each case signs up its own account today;
//   - settling its stopped takes first: settleRunOwnedTakes (three reads of sessions + leases, one close per open take);
//   - the feedback fence of a case that writes feedback (AHT-01/02/07/08, #1859/#1860): close, clean, verify.
// Each operation is one attempt: the cleanup code fails closed rather than retrying.
//
// One step is deliberately NOT in the reserve: recovering an account's id by listing users (cleanupRunOwnedAccount
// polls up to 12 times over up to 50 pages, 600 requests and a minute of waiting) when the page never captured it. A
// nightly can't reserve that inside a job, so a run that has to do it stops cleanup there and records the account as
// left behind (cleanup-evidence.cjs); the next run is refused until the protected recovery route has removed it.
//
// Time: every cleanup request has its own deadline, CLEANUP_REQUEST_DEADLINE_S, which the harness handoff must enforce
// on each call (the repo's existing bound for a cleanup-side read, runAttemptsTerminal's AbortSignal.timeout(10_000)).
// A journey's time reserve is its requests times that deadline, so it is a ceiling, not an estimate.
const fs = require('node:fs');
const path = require('node:path');
const { JOURNEYS, JOURNEY_INVOCATIONS, isInvocation } = require('./journey-plan.cjs');

/**
 * Harness cases that run on a maintained, long-lived account instead of signing one up: read from each case's harness
 * template (`account.mode`), so a case that changes mode changes the count. AHT-15 needs an account with history.
 */
const CASE_TEMPLATES = path.join(__dirname, '..', 'harness', 'bundle', 'config', 'cases');
const caseAccountMode = (caseId) => JSON.parse(fs.readFileSync(path.join(CASE_TEMPLATES, `${caseId}.TEMPLATE.json`), 'utf8')).account?.mode;
// A journey invocation has no legacy template: its account comes from the plan (J8: one fresh run-owned account).
const MAINTAINED_CASES = Object.freeze([...new Set(JOURNEYS.flatMap((j) => j.legs.map((l) => l.caseId)).filter(Boolean))]
    .filter((c) => !isInvocation(c))
    .filter((c) => caseAccountMode(c) === 'maintained-read-only').sort());
// An invocation that reuses another leg's run-owned account (J1D on J1.a's, Sam 16 Nov) signs up nothing of its own.
const REUSING_INVOCATIONS = Object.freeze(Object.keys(JOURNEY_INVOCATIONS)
    .filter((c) => String(JOURNEY_INVOCATIONS[c].account).startsWith('reuses:')).sort());
const signsUpNothing = (caseId) => MAINTAINED_CASES.includes(caseId) || REUSING_INVOCATIONS.includes(caseId);
/**
 * The run-owned accounts a set of legs signs up, as the harness is today: every harness case signs up its own account
 * (prepareRunOwnedAccount in each spec) except a case on a maintained account, and a journey's legs that have no
 * harness case yet add one account between them (their adapter signs up at least one). A journey invocation (J8) is one
 * signup for all its legs. It falls to one per journey once the harness handoff shares one signup across a journey's cases.
 */
/**
 * Sam, 15 Nov (#1867): the leg that OWNS each sign-up, so the run budget freezes one sign-up per created account on that leg
 * and none on the sibling legs that reuse its account. Same rule as `signedUpAccounts` (one per non-maintained harness case,
 * one per journey for its case-less legs), taking the first such leg in plan order; `signupOwnerLegs(l).size` always equals
 * `signedUpAccounts(l)`.
 */
function signupOwnerLegs(legs) {
    const owners = new Set();
    const seenCases = new Set();
    const seenCaseless = new Set();
    for (const l of legs) {
        if (l.caseId !== null) {
            if (signsUpNothing(l.caseId) || seenCases.has(l.caseId))
                continue;
            seenCases.add(l.caseId);
            owners.add(l.id);
        }
        else if (!seenCaseless.has(l.journey)) {
            seenCaseless.add(l.journey);
            owners.add(l.id);
        }
    }
    return owners;
}
function signedUpAccounts(legs) {
    const cases = new Set(legs.map((l) => l.caseId).filter((c) => c !== null && !signsUpNothing(c)));
    const caseless = new Set(legs.filter((l) => l.caseId === null).map((l) => l.journey));
    return cases.size + caseless.size;
}

// The supervised J4 legs (#1884; Sam, 15 Dec adds J4.b). A missing resource record must not narrow either leg's cleanup scope.
const REQUIRED_CASE_RESIDUE_KINDS = Object.freeze({
    'J4.a': Object.freeze(['account', 'session', 'lease']), 'J4.b': Object.freeze(['account', 'session', 'lease']),
});
const CLEANUP_REQUEST_DEADLINE_S = 10;
/** Cases whose run writes feedback behind a fence (#1859, #1860): each needs its fence closed, cleaned and verified. */
// J8 is one invocation with ONE AHT-07+AHT-08 fence (#1870), so it closes, cleans and verifies one fence, not two.
const FENCED_CASES = Object.freeze(['AHT-01', 'AHT-02', 'J8']);
/** The counts read from the cleanup code. tests/cleanup.test.cjs re-reads them from the source and fails on drift. */
const SOURCE_COUNTS = Object.freeze({
    residueChecks: 23, // RESIDUE_CHECKS entries
    preDeleteTables: 1, // PRE_DELETE_TABLES entries
    takeReadsPerSettlement: 3, // readTakes calls in settleRunOwnedTakes (first, fresh, final)
    requestsPerTakeRead: 2, // sessions + active_recording_lease
    fenceRpcs: 3, // close_rwt_feedback_fence_v1, clean_rwt_feedback_fence_v1, verify_rwt_feedback_fence_v1
});
/** One run-owned account's deletion, per attempt (1 each). `perOpenTake` scales with the takes the journey can open. */
const ACCOUNT_DELETION = Object.freeze([
    { op: 'read the account (getUserById)', requests: 1 },
    { op: 'settle stopped takes: reads', requests: SOURCE_COUNTS.takeReadsPerSettlement * SOURCE_COUNTS.requestsPerTakeRead },
    { op: 'settle stopped takes: close one open take', requests: 0, perOpenTake: 1 },
    { op: 'pre-delete tables', requests: SOURCE_COUNTS.preDeleteTables },
    { op: 'delete the account (deleteUser)', requests: 1 },
    { op: 'verify it is gone (getUserById)', requests: 1 },
    { op: 'residue reads', requests: SOURCE_COUNTS.residueChecks },
    { op: 'trial_entitlements residue read', requests: 1 },
].map(Object.freeze));
/**
 * Cleanup a journey can't have reserved yet because the step itself is not written: J2 opens a live Checkout Session,
 * and the reviewed step that expires it and settles the checkout operation does not exist (J2 stays gated off).
 */
const UNDEFINED_CLEANUP = Object.freeze({
    J2: 'expiring the Checkout Session and settling the checkout operation has no reviewed cleanup step yet',
});
class CleanupUndefined extends Error {}
/** The run-owned accounts a journey can leave, every leg counted (signedUpAccounts), so a gate opening never outruns it. */
const runOwnedAccounts = (j) => Math.max(1, signedUpAccounts(j.legs));

/**
 * The structural worst case of one journey's cleanup: { requests, seconds, steps }. J9 reads a long-lived account and
 * deletes nothing, so its reserve is zero. A journey whose cleanup step is undefined throws: no allocation is guessed.
 */
function cleanupReserve(journeyId) {
    const j = JOURNEYS.find((x) => x.id === journeyId);
    if (!j)
        throw new Error(`unknown journey ${journeyId}`);
    if (UNDEFINED_CLEANUP[journeyId])
        throw new CleanupUndefined(`${journeyId}: ${UNDEFINED_CLEANUP[journeyId]}`);
    const steps = [];
    if (j.account === 'fresh-run-owned') {
        // Each Start press can open at most one take, so the journey's Start presses bound the takes left to close.
        const openTakes = j.legs.reduce((n, l) => n + l.startPresses, 0);
        const accounts = runOwnedAccounts(j);
        for (const o of ACCOUNT_DELETION)
            steps.push({ op: accounts > 1 ? `${o.op}, ${accounts} accounts` : o.op, requests: o.requests * accounts + (o.perOpenTake ?? 0) * openTakes });
    }
    const fenced = [...new Set(j.legs.map((l) => l.caseId).filter((c) => FENCED_CASES.includes(c)))];
    for (const c of fenced)
        steps.push({ op: `${c} feedback fence: close, clean, verify`, requests: SOURCE_COUNTS.fenceRpcs });
    const requests = steps.reduce((n, s) => n + s.requests, 0);
    return Object.freeze({ journey: journeyId, requests, seconds: requests * CLEANUP_REQUEST_DEADLINE_S, steps: Object.freeze(steps.map(Object.freeze)) });
}
/** Whole minutes for a reserve's seconds, rounded up (limits.cjs adds them per journey). */
const reserveMinutes = (r) => Math.ceil(r.seconds / 60);

module.exports = {
    ACCOUNT_DELETION, CLEANUP_REQUEST_DEADLINE_S, REQUIRED_CASE_RESIDUE_KINDS, CleanupUndefined, FENCED_CASES, SOURCE_COUNTS, UNDEFINED_CLEANUP,
    MAINTAINED_CASES, cleanupReserve, reserveMinutes, runOwnedAccounts, signedUpAccounts, signupOwnerLegs,
};
