"use strict";
// Launcher budget for each ordinary nightly browser leg.
//
// 12-12 run 49002004878: the ordinary path launched Playwright with the launcher's flat 450 s default, so J7.a's tree was
// killed at 452 s, mid-test. The spec allows test.setTimeout(1_800_000) and waits up to 900 s for the blocked-microphone
// copy while a fresh account downloads the model. The outer kill landed before Playwright's own timeout and the spec's
// run-owned finalizer, so the leg ended without a cleanup proof and the chain stopped.
//
// The launcher must outlast every phase Playwright itself bounds, so the spec's own timeout and its cleanup always run first:
//   budget = spec test.setTimeout                        (the test body; Playwright ends it)
//          + the leg's declared worst-case finalization  (afterEach -> JourneyFinalizer; every step has its own bound)
//          + Playwright's worker cleanup slot            (project timeout, playwright.nightly-deployed.config.ts)
//          + start-up and bookkeeping slack.
// Playwright 1.57 runs afterEach after a test timeout in a separate slot of max(project timeout, test timeout), so the
// finalization must also fit that inner slot; a larger outer budget cannot rescue a shorter inner one.
// ordinary-browser-budget.test.cjs re-derives every number below from the specs, helpers and config, and fails on drift.

const WORKER_CLEANUP_MS = 300_000; // playwright.nightly-deployed.config.ts `timeout`
const STARTUP_SLACK_MS = 120_000; // Playwright start-up, browser launch and receipt bookkeeping

/** Each leg's spec timeout and its declared worst-case finalization (summed over the finalizer source files). */
const LEGS = Object.freeze({
    // G10 (Dec 25): J1.c and J1.d on their own run-owned accounts; one shared finalization (helpers/rwtJ1OwnAccount.ts).
    // G10: + two 20 s owner reads (probe-save-isolation, owner bound) before the owned deletion.
    'J1.c': Object.freeze({ specTimeoutMs: 1_200_000, finalizerMs: 715_000 }),   // rwt-j1-own-account.live.spec.ts
    'J1.d': Object.freeze({ specTimeoutMs: 1_200_000, finalizerMs: 715_000 }),   // rwt-j1-own-account.live.spec.ts
    'J4.a': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 900_000 }),   // rwt-save-retry-recovery.live.spec.ts
    'J4.b': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 900_000 }),   // rwt-save-retry-recovery.live.spec.ts
    'J5.a': Object.freeze({ specTimeoutMs: 2_400_000, finalizerMs: 615_000 }),   // rwt-pending-start-navigation.live.spec.ts
    'J5.b': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 1_786_500 }), // rwt-abandon-and-two-tabs.live.spec.ts (all 3 journeys' steps)
    'J5.c': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 1_786_500 }), // rwt-abandon-and-two-tabs.live.spec.ts (all 3 journeys' steps)
    'J6': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 1_786_500 }),   // rwt-abandon-and-two-tabs.live.spec.ts (all 3 journeys' steps)
    'J7.a': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 971_000 }),   // helpers/rwtAdverseJourney.ts
    'J7.b': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 971_000 }),   // helpers/rwtAdverseJourney.ts
    'J7.c': Object.freeze({ specTimeoutMs: 1_800_000, finalizerMs: 971_000 }),   // helpers/rwtAdverseJourney.ts
});

/** The launcher budget in ms for an ordinary leg, or null for a leg with no reviewed budget (the launcher then refuses). */
function ordinaryBrowserBudgetMs(dispatchId) {
    if (typeof dispatchId !== 'string' || !Object.hasOwn(LEGS, dispatchId)) return null;
    const { specTimeoutMs, finalizerMs } = LEGS[dispatchId];
    return specTimeoutMs + finalizerMs + WORKER_CLEANUP_MS + STARTUP_SLACK_MS;
}

module.exports = { LEGS, STARTUP_SLACK_MS, WORKER_CLEANUP_MS, ordinaryBrowserBudgetMs };
