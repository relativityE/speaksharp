"use strict";
// Real-product J1–J9 nightly regression: the ORDERED plan (PO, 4 Dec, while J8 is on hold).
//
// One run, in order J1 → J2 → … → J9, on one verified release, scored as nine journey rows mapped to the 24 legs of
// journey-plan.cjs. Every journey that runs uses an EXISTING live spec through the existing rc-gates.yml Gate 3 diagnostic
// route (J8: its dedicated parent-runner route). Nothing here writes a second version of a journey; this file only names
// which spec, which exact test titles, which consent mode and which receipts each step must produce.
//
// Offline only. This module builds plans and `gh` argument vectors; it never dispatches, and nothing calls it on a
// schedule. Dispatching is a separate, approved action.
const { ALL_LEGS, JOURNEYS, legById } = require('./journey-plan.cjs');
const J8 = require('./j8-live-adapters.cjs');
const { J8_SUITE } = require('./j8-receipt-mapping.cjs');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SHA = /^[0-9a-f]{40}$/;

// The exact acknowledgement values rc-gates.yml accepts (see its workflow_dispatch input descriptions).
const WRITES_ACK = 'RWT-DISPOSABLE-ACCOUNT-WRITES';
const CANARY_ACK = 'RWT-CANARY-CLAIM-RUN-OWNED';
const J1D_ON_J1A = 'J1D-ON-J1A';
const J8_PARENT_RUNNER = 'J8-PARENT-RUNNER';
const BASE_URL = 'https://speaksharp-public.vercel.app';
const WORKFLOW = 'rc-gates.yml';
/** Each coaching request may cost up to this many provider attempts (providerRetry.ts MAX_PROVIDER_ATTEMPTS). */
const PROVIDER_ATTEMPTS_PER_REQUEST = 3;
/** One readiness check may probe the serving model and up to 8 fallbacks (modelReadiness.ts, Gemini-only today). */
const READINESS_REQUESTS_PER_CHECK = 9;
/** Measured wall time of one RWT diagnostic dispatch (11-29 runs: about 15 minutes each). */
const MINUTES_PER_DISPATCH = 15;

/**
 * The dispatches, in run order. `suites` maps every receipt the dispatch must produce to the legs it proves; a receipt
 * outside this list is an unexpected write and stops the run. `coaching` is the number of real coaching requests the
 * dispatch sends on the happy path (save_on means AI coaching No, so 0).
 */
const DISPATCHES = Object.freeze([
    {
        id: 'J1', journey: 'J1', spec: 'tests/live/rwt-open-mic-first-session.live.spec.ts',
        describe: ['RWT — Open Mic first session @live'], tests: ['a new person completes a first Open Mic session end to end'],
        // The runner's admission record still names J1.a's run-owned email (rwt_j1d_leg); J1.d itself no longer runs here.
        consent: 'save_on_coaching_on', canaryClaim: true, inputs: { rwt_j1d_leg: J1D_ON_J1A },
        // G10/G11 (Dec 25): J1.c and J1.d run on their OWN run-owned accounts (the J1.c and J1.d dispatches below). J1.b is the
        // coaching, review, PDF and repeat OF J1.a's first take: a true prerequisite, so it stays here and shares J1.a's receipt.
        suites: { 'open-mic-first-session': ['J1.a', 'J1.b'] },
        coaching: 4, claudeGrantFor: 'J1.b',
        notes: ['one receipt proves J1.a and J1.b together, so they share its verdict; J1.b needs J1.a\'s saved first take',
            'filler rows (PO 12-20): they pass when every scripted um and uh is caught in its place as um, uh or ah; a label difference is a known limit'],
    },
    // G10 (NOT-RUN-GATES.md, Dec 25; reviewed isolation terms): each on its own run-owned account, own takes, own receipt and own
    // cleanup, in its own job beside J1, so a J1.a stop can never leave it unrun. Save: Yes, AI coaching: No — zero coaching.
    {
        id: 'J1.c', journey: 'J1', spec: 'tests/live/rwt-j1-own-account.live.spec.ts',
        describe: ['RWT — J1 legs on their own run-owned account @live'],
        tests: ['J1.c: a short Stop saves nothing, on its own run-owned account after its own saved take'],
        consent: 'save_on', canaryClaim: true, suites: { 'short-stop-own-account-j1c': ['J1.c'] }, coaching: 0,
    },
    {
        id: 'J1.d', journey: 'J1', spec: 'tests/live/rwt-j1-own-account.live.spec.ts',
        describe: ['RWT — J1 legs on their own run-owned account @live'],
        tests: ['J1.d: sign out and return, deep link, history preserved, on its own run-owned account and saved takes'],
        consent: 'save_on', canaryClaim: true, suites: { 'returning-signout-j1d': ['J1.d'] }, coaching: 0,
    },
    {
        id: 'J3.a', journey: 'J3', spec: 'tests/live/rwt-focus-points-session.live.spec.ts',
        describe: ['RWT — Focus Points @live'], tests: ['PO corpus — all four points detected live'],
        consent: 'save_on_coaching_on', canaryClaim: true, suites: { 'focus-points-session': ['J3.a'] }, coaching: 7,
    },
    {
        id: 'J3.b', journey: 'J3', spec: 'tests/live/rwt-focus-points-partial.live.spec.ts',
        describe: ['RWT — Focus Points @live'], tests: ['partial fixture — one paraphrased and one absent point'],
        consent: 'save_on_coaching_on', canaryClaim: true, suites: { 'focus-points-partial': ['J3.b'] }, coaching: 4, claudeGrantFor: 'J3.b',
        notes: ['includes the repeat take'],
    },
    {
        id: 'J4.a', journey: 'J4', spec: 'tests/live/rwt-save-retry-recovery.live.spec.ts',
        describe: ['RWT — Retry Save and recovery @live'],
        tests: ["request lost: the completion never reaches the server; Retry Save saves the take once"],
        consent: 'save_on', canaryClaim: true, suites: { "save-retry-recovery-request-lost": ["J4.a"] }, coaching: 0,
    },
    {
        id: 'J4.b', journey: 'J4', spec: 'tests/live/rwt-save-retry-recovery.live.spec.ts',
        describe: ['RWT — Retry Save and recovery @live'],
        tests: ["response lost: the server saved but the page was not told; Retry Save does not save it twice"],
        consent: 'save_on', canaryClaim: true, suites: { "save-retry-recovery-response-lost": ["J4.b"] }, coaching: 0,
    },
    {
        id: 'J5.a', journey: 'J5', spec: 'tests/live/rwt-pending-start-navigation.live.spec.ts',
        describe: [], tests: ['leaving during a cold Start does not leave a recording or session behind @live'],
        consent: 'save_on', canaryClaim: true, suites: { 'pending-start-navigation': ['J5.a'] }, coaching: 0,
    },
    {
        id: 'J5.b', journey: 'J5', spec: 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts',
        describe: ['RWT — leaving a recording, and two tabs @live'],
        tests: ["navigate away mid-recording, return, and the next take saves only itself"],
        consent: 'save_on', canaryClaim: true, suites: { "abandon-and-two-tabs-navigate-away": ["J5.b"] }, coaching: 0,
    },
    {
        id: 'J5.c', journey: 'J5', spec: 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts',
        describe: ['RWT — leaving a recording, and two tabs @live'],
        tests: ["close the tab mid-recording, reopen, and the next take saves only itself"],
        consent: 'save_on', canaryClaim: true, suites: { "abandon-and-two-tabs-close-tab": ["J5.c"] }, coaching: 0,
    },
    {
        id: 'J6', journey: 'J6', spec: 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts',
        describe: ['RWT — leaving a recording, and two tabs @live'],
        tests: ['one account, one open app: a second tab and another device are refused until the first is closed'],
        consent: 'save_on', canaryClaim: true, suites: { 'one-instance-strict': ['J6'] }, coaching: 0,
        // PO 2026-12-06: strict refusal for MVP; a login is valid until it is closed. The receipt proves enforcement was ON only
        // when the first browser's own open answered exactly true (rwtOneInstance.ts G0); OFF, unverified or a legacy
        // take-over receipt can never pass J6.
        requireMeta: { J6: { key: 'oneInstance', value: 'STRICT_ENFORCED', outcome: 'HOLD',
            reason: 'one-instance enforcement was not proven ON for this run (receipt meta oneInstance is not STRICT_ENFORCED), so the strict rule was not judged' } },
    },
    {
        id: 'J7.a', journey: 'J7', spec: 'tests/live/rwt-adverse-mic-denied.live.spec.ts',
        describe: ['RWT — adverse microphone and model states @live', 'mic denied (real permission decision)'],
        tests: ['mic denied: stated truthfully, capture never starts, no take saved, no Cloud; then allowed on the same page, a take saves and reopens'],
        // #2081: the recovery saves a take, so Save Yes / Coaching No (MIC_DENIED_CONSENT_MODE in rwtPracticeConsent.ts).
        consent: 'save_on', canaryClaim: true, suites: { 'adverse-mic-model-mic-denied': ['J7.a'] }, coaching: 0,
        // The leg is "denied, then allowed on the same page": a receipt whose recovery was NOT exercised proves only the
        // denial half, so it can never pass J7.a (rwtMicRecovery.ts SAME_PAGE_RECOVERY_STATES; Sam, 12-05).
        requireMeta: { 'J7.a': { key: 'samePageRecovery', value: 'EXERCISED', outcome: 'HOLD',
            reason: 'the same-page recovery was not exercised (receipt meta samePageRecovery is not EXERCISED), so the denial half alone cannot pass J7.a' } },
    },
    {
        id: 'J7.b', journey: 'J7', spec: 'tests/live/rwt-adverse-mic-model.live.spec.ts',
        describe: ['RWT — adverse microphone and model states @live'],
        tests: ["model download fails: Retry, never ready, stays Private, no Cloud; fixed → Retry saves a take"],
        consent: 'save_on', canaryClaim: true, suites: { "adverse-mic-model-download-fails": ["J7.b"] }, coaching: 0,
    },
    {
        id: 'J7.c', journey: 'J7', spec: 'tests/live/rwt-adverse-mic-model.live.spec.ts',
        describe: ['RWT — adverse microphone and model states @live'],
        tests: ["offline mid-download: Retry, never ready, stays Private, no Cloud; back online → Retry saves a take"],
        consent: 'save_on', canaryClaim: true, suites: { "adverse-mic-model-offline-mid-download": ["J7.c"] }, coaching: 0,
    },
    {
        id: 'J8', journey: 'J8', spec: J8.SPEC, grep: J8.SPEC_GREP, describe: [J8.J8_DESCRIBE], tests: [J8.J8_TEST],
        consent: 'save_on_coaching_on', canaryClaim: true, inputs: { rwt_j8_runner: J8_PARENT_RUNNER },
        suites: { [J8_SUITE]: ['J8.a', 'J8.b', 'J8.c'] }, coaching: 2, parentRunner: true,
        notes: ['runs through its own parent runner; legs are split by j8-receipt-mapping.cjs'],
    },
].map((d) => Object.freeze({ inputs: {}, cleanupBy: {}, cap: {}, requireMeta: {}, notes: [], exceptions: [], ...d })));

/** Legs with no live adapter, or that must not run: NOT RUN with the named gap, every night, until a reviewed change. */
const GAP_LEGS = Object.freeze({
    'J1.f': 'coverage gap: no live spec yet for deleting the account from the trial wall',
    J2: 'NOT RUN: opening live Stripe Checkout on production stays off until a reviewed cleanup expires the session; no test-mode substitute is counted',
    'J7.d': 'coverage gap: no live spec yet for deleting the account from the Account page during the trial',
    'J9.a': 'candidate exception only: billing-local-stack-journey.yml paid_account_kept is a Stripe test-mode run on a local stack, not a production-paid result; not dispatched or counted without the PO',
    'J9.b': 'NOT RUN by design: no safe, approved way to hold a paid account on production; no test account is ever charged for real',
});

/** A shipped implementation or a disposable proof cannot substitute for an exact deployed witness. */
const BLOCKED_LEGS = Object.freeze({
    'J1.e': 'HOLD: #1900 and #2119 landed in source; no hosted adapter yet proves a take admitted during trial saves once across expiry, the next sign-in shows the wall, and the server refuses expired access. The hosted check requires scoped approval for trial expiry on its run-owned account.',
});

const MODES = Object.freeze({
    // First rehearsal (PO): same order, J8 marked NOT RUN under the PO hold, and the run continues to J9.
    rehearsal: Object.freeze({ held: Object.freeze({ J8: 'NOT RUN (PO hold: J8 waits for the coaching fallback to be live)' }) }),
    full: Object.freeze({ held: Object.freeze({}) }),
});

/** The exact Playwright --grep for a dispatch: describe path then the test title(s), anchored at the end (as J8's adapter does). */
function grepFor(d) {
    if (d.grep) return d.grep;
    const prefix = d.describe.length ? `${d.describe.map(escapeRe).join(' ')} ` : '';
    const titles = d.tests.map(escapeRe);
    return `${prefix}${titles.length === 1 ? titles[0] : `(?:${titles.join('|')})`}$`;
}

/**
 * The ordered plan for a mode. Every one of the 24 legs appears exactly once: in a dispatch, as a named gap, or held.
 * `claudeGrant` is a PO-approved one-time grant id: J1.b and J3.b never run on Gemini (PO 11-29), so a dispatch that
 * carries one of them is BLOCKED (its legs HOLD, nothing dispatched) without it.
 */
/**
 * The live grant contract: claudeGrantId() (tests/live/helpers/rwtJourney.ts) accepts only a lowercase v4 UUID and turns any
 * other value into null, which leaves the run-owned account with no Claude pin, so J1.b / J3.b would run on ordinary provider
 * selection (Gemini). The runner refuses any other id before a plan or a dispatch is built (Codex P2 on 7a8b86bb).
 */
const CLAUDE_GRANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const checkGrant = (claudeGrant) => {
    if (claudeGrant && !CLAUDE_GRANT_ID.test(claudeGrant)) {
        throw new Error('the Claude grant id must be the lowercase v4 UUID the live spec accepts; anything else would run J1.b / J3.b off Claude');
    }
};

function buildPlan({ mode = 'rehearsal', claudeGrant = '' } = {}) {
    const m = MODES[mode];
    if (!m) throw new Error(`unknown mode ${mode}: use rehearsal or full`);
    checkGrant(claudeGrant);
    const steps = [];
    for (const j of JOURNEYS) {
        for (const d of DISPATCHES.filter((x) => x.journey === j.id)) {
            const legs = Object.values(d.suites).flat();
            if (m.held[d.id]) { steps.push({ kind: 'held', id: d.id, journey: j.id, legs, reason: m.held[d.id] }); continue; }
            if (d.claudeGrantFor && !claudeGrant) {
                steps.push({ kind: 'blocked', id: d.id, journey: j.id, legs, reason: `needs a PO-approved Claude grant: ${d.claudeGrantFor} never runs on Gemini (PO 11-29)` });
                continue;
            }
            steps.push({ kind: 'dispatch', id: d.id, journey: j.id, legs, dispatch: d });
        }
        for (const leg of j.legs.map((l) => l.id).filter((id) => BLOCKED_LEGS[id])) steps.push({ kind: 'blocked', id: leg, journey: j.id, legs: [leg], reason: BLOCKED_LEGS[leg] });
        for (const leg of j.legs.map((l) => l.id).filter((id) => GAP_LEGS[id])) steps.push({ kind: 'gap', id: leg, journey: j.id, legs: [leg], reason: GAP_LEGS[leg] });
    }
    // Fail closed: the plan must account for each of the 24 legs exactly once.
    const seen = steps.flatMap((s) => s.legs);
    const want = ALL_LEGS.map((l) => l.id);
    if (seen.length !== want.length || want.some((id) => seen.filter((x) => x === id).length !== 1))
        throw new Error(`the plan does not cover the 24 legs exactly once: ${seen.join(',')}`);
    return Object.freeze({ mode, steps: Object.freeze(steps) });
}

/** The `gh` argument vector for one dispatch, pinned to the expected release. Built only; never executed here. */
function dispatchArgv(d, { expectedSha, claudeGrant = '' }) {
    if (!SHA.test(expectedSha ?? '')) throw new Error('a dispatch needs the exact 40-hex release SHA');
    if (d.claudeGrantFor && !claudeGrant) throw new Error(`${d.id}: needs a PO-approved Claude grant`);
    checkGrant(claudeGrant);
    for (const leg of Object.values(d.suites).flat()) legById(leg);
    const f = (k, v) => ['-f', `${k}=${v}`];
    return [
        'workflow', 'run', WORKFLOW, '--ref', 'main',
        ...f('gate', 'gate-3-dast'), ...f('base_url', BASE_URL),
        ...f('diagnostic_dast_spec', d.spec), ...f('diagnostic_dast_grep', grepFor(d)),
        ...f('diagnostic_release_sha', expectedSha),
        ...f('rwt_writes_ack', WRITES_ACK), ...f('rwt_practice_consent', d.consent),
        ...(d.canaryClaim ? f('rwt_canary_claim_ack', CANARY_ACK) : []),
        ...Object.entries(d.inputs).flatMap(([k, v]) => f(k, v)),
        ...(d.claudeGrantFor ? f('rwt_claude_grant', claudeGrant) : []),
    ];
}

/**
 * Real-provider quota for one run of the plan. Happy path: one provider call per coaching request. Worst case: every
 * request uses all its attempts, plus readiness checks (one per hourly window the run spans, plus one forced re-check
 * after each coaching dispatch that fails) at up to 9 requests each. Readiness counts are an upper bound: whether a
 * run-owned trial account triggers the mic-start check at all is not verified offline.
 */
function quotaEstimate(plan) {
    const run = plan.steps.filter((s) => s.kind === 'dispatch');
    const coachingDispatches = run.filter((s) => s.dispatch.coaching > 0);
    const onClaude = coachingDispatches.filter((s) => s.dispatch.claudeGrantFor);
    const onGemini = coachingDispatches.filter((s) => !s.dispatch.claudeGrantFor);
    const sum = (xs) => xs.reduce((n, s) => n + s.dispatch.coaching, 0);
    const minutes = run.length * MINUTES_PER_DISPATCH;
    const readinessWindows = Math.ceil(minutes / 60) + 1;
    const readinessChecksWorst = readinessWindows + coachingDispatches.length;
    return Object.freeze({
        dispatches: run.length, minutes,
        coachingRequests: sum(coachingDispatches),
        claude: Object.freeze({ requests: sum(onClaude), worstCalls: sum(onClaude) * PROVIDER_ATTEMPTS_PER_REQUEST, dispatches: onClaude.map((s) => s.id) }),
        gemini: Object.freeze({
            requests: sum(onGemini), worstCalls: sum(onGemini) * PROVIDER_ATTEMPTS_PER_REQUEST, dispatches: onGemini.map((s) => s.id),
            readinessChecksHappy: readinessWindows, readinessChecksWorst, readinessCallsWorst: readinessChecksWorst * READINESS_REQUESTS_PER_CHECK,
        }),
    });
}

module.exports = {
    BLOCKED_LEGS,
    BASE_URL, CANARY_ACK, CLAUDE_GRANT_ID, DISPATCHES, GAP_LEGS, J1D_ON_J1A, J8_PARENT_RUNNER, MINUTES_PER_DISPATCH, MODES,
    PROVIDER_ATTEMPTS_PER_REQUEST, READINESS_REQUESTS_PER_CHECK, WRITES_ACK,
    buildPlan, dispatchArgv, grepFor, quotaEstimate,
};
