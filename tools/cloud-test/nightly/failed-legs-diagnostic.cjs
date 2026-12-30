"use strict";
/**
 * The failed-legs diagnostic rerun (Dec 25 15:41Z product decision: once the fixes merge, rerun only the legs that failed in the last full
 * nightly, to confirm the fixes). No network; the prior report binding is failed-legs-reference.cjs (two reviewed
 * selections only, each bound to the prior run's committed report copy). Used by the plan (nightly-plan.cjs) before any reservation and by the report
 * (hosted-nightly-report.cjs) when it reads the plan back.
 *
 * What it allows that an ordinary subset does not: the coaching legs J1.a, J1.b, J3.a and J3.b. Everything else about them
 * stays exactly as in the full nightly (review, Dec 25: retain exact run/leg/row proof, quota/caps, cleanup and every shared-
 * account prerequisite; a diagnostic subset never equals 23/23):
 *   - each runs through its own unchanged coaching job and child admission (hosted-coaching-plan.cjs, additional-nightly-
 *     admission.cjs): the same run-owned account, the same reviewed request count, the same Gemini-first route and the same
 *     reviewed Claude fallback digest. Nothing here reads or changes a grant;
 *   - it is judged on its strict, same-run leg verdict, exactly as the full nightly judges it (its rows are checked inside
 *     that verdict, hosted-nightly-report.cjs), never row by row from anything else;
 *   - J1.b needs J1.a in the same dispatch (journey-plan needs + the shared runner), so one without the other is refused;
 *   - its cleanup is recorded and gated like every other leg (prior-cleanup-gate.cjs, unchanged: no bypass).
 *   - J1.f and J7.d (Dec 30) run together in their own unchanged account-deletion job, on its own disposable stack in Stripe test
 *     mode, judged on the same combined receipt and teardown proof as in the full nightly.
 * Trial, billing and J8 legs stay refused in every subset, this one included.
 */
const { isDeepStrictEqual } = require('node:util');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { hasEvaluatedRowAdapter } = require('./receipt-subtests.cjs');
const { resolveReviewedRerun } = require('./failed-legs-reference.cjs');

/** The coaching legs a failed-legs plan may carry, judged on their strict leg verdict (J1 = J1.a + J1.b, J3.a, J3.b). */
const LEG_VERDICT_LEGS = Object.freeze(['J1.a', 'J1.b', 'J3.a', 'J3.b']);
/** The one sandbox job a failed-legs plan may carry: both of its legs, judged on their strict leg verdict. */
const SANDBOX_DELETION_LEGS = Object.freeze(['J1.f', 'J7.d']);
const LEG_VERDICT_DISPATCHES = Object.freeze(['J1', 'J3.a', 'J3.b']);
/**
 * Mirrors CLAUDE_FALLBACK_CAP in tests/live/helpers/rwtCoachingCollector.ts (a drift test reads that source). Report only:
 * the cap is enforced by the leg's own coaching request budget row; nothing here can raise it. J3.a alone has its own cap (PO 12-25).
 */
const CLAUDE_FALLBACK_CAP = 4;
const J3A_CLAUDE_FALLBACK_CAP = 7;
const fallbackCapOf = (dispatch) => (dispatch === 'J3.a' ? J3A_CLAUDE_FALLBACK_CAP : CLAUDE_FALLBACK_CAP);
/** The free Gemini tier's requests per model per day (no paid Gemini tier). A plan that plans more is refused. */
const GEMINI_DAILY_REQUESTS = 20;

/** True when `leg` may launch in a failed-legs plan: an ordinary leg with evaluated rows, a coaching leg, or a deletion leg. */
function allowedInFailedLegs(leg) {
    return hasEvaluatedRowAdapter(leg) || LEG_VERDICT_LEGS.includes(leg) || SANDBOX_DELETION_LEGS.includes(leg);
}

/**
 * The plan's coaching quota, from its runs. Every run that names a dispatch must carry exactly that dispatch's reviewed
 * request count (`coaching`, 0 omitted), so a plan can never carry a raised budget; the whole plan must fit one free Gemini
 * day. `ceiling` and `dispatches` are injectable for tests only.
 */
function failedLegsQuota(runs, { ceiling = GEMINI_DAILY_REQUESTS, dispatches = DISPATCHES } = {}) {
    if (!Array.isArray(runs)) return { ok: false, reason: 'failed-legs-quota-unreviewed' };
    const perDispatch = {};
    let total = 0;
    for (const r of runs) {
        const d = r?.dispatch ? dispatches.find(x => x.id === r.dispatch) : null;
        if (r?.dispatch && !d) return { ok: false, reason: 'failed-legs-quota-unreviewed' };
        const reviewed = d?.coaching ?? 0;
        const carried = r?.coaching ?? 0;
        if (carried !== reviewed || (Object.hasOwn(r ?? {}, 'coaching') && reviewed === 0)) return { ok: false, reason: 'failed-legs-quota-unreviewed' };
        if (reviewed > 0) {
            perDispatch[d.id] = { requests: reviewed, claudeFallbackCap: Math.min(fallbackCapOf(d.id), reviewed) };
            total += reviewed;
        }
    }
    if (total > ceiling) return { ok: false, reason: 'failed-legs-coaching-over-daily-budget', total, ceiling };
    return { ok: true, coachingRequests: total, perDispatch, geminiDailyRequests: ceiling };
}

/**
 * Why a failed-legs plan's binding does not hold, or null: its prior run, report identity and reviewed selection must
 * resolve again exactly (failed-legs-reference.cjs), and its coaching total must be that selection's reviewed total (4 or
 * 11) and fit one free Gemini day. Used by the planner before any reservation and by the report on a stored plan.
 */
function failedLegsTermsProblem(plan, opts = {}) {
    const bound = resolveReviewedRerun({ rerunOf: plan?.rerunOf, legs: plan?.legs, report: plan?.rerunReport });
    if (!bound.ok) return bound.reason.replace(/^selection-/, '');
    if (!isDeepStrictEqual(plan.reviewedSelection, bound.selection)) return 'failed-legs-selection-not-reviewed';
    const q = failedLegsQuota(plan.runs, opts);
    if (!q.ok) return q.reason;
    if (q.coachingRequests !== bound.selection.coachingRequests) return 'failed-legs-quota-not-reviewed';
    return null;
}

/**
 * Why a failed-legs plan does not hold to the reviewed terms, or null. `catalog` is the selection catalog the plan bound.
 * Each requested leg carries every one of its catalog tests (the full nightly's subtests), each launched leg is allowed,
 * and the quota holds.
 */
function failedLegsPlanProblem(plan, catalog) {
    for (const leg of plan.legs) {
        if (!allowedInFailedLegs(leg)) return 'failed-legs-leg-not-supported';
        const want = catalog?.legs?.[leg]?.tests;
        const got = plan.tests.filter(t => t.split('::')[0] === leg).sort();
        if (!Array.isArray(want) || JSON.stringify(got) !== JSON.stringify([...want].sort())) return 'failed-legs-subtests-not-full';
    }
    return failedLegsTermsProblem(plan);
}

/** The coaching count a planned run carries in a failed-legs plan (0 for a run with no coaching dispatch). */
function runCoaching(dispatchId) {
    const d = dispatchId ? DISPATCHES.find(x => x.id === dispatchId) : null;
    return d?.coaching ?? 0;
}

module.exports = { LEG_VERDICT_LEGS, SANDBOX_DELETION_LEGS, LEG_VERDICT_DISPATCHES, CLAUDE_FALLBACK_CAP, J3A_CLAUDE_FALLBACK_CAP, GEMINI_DAILY_REQUESTS, allowedInFailedLegs,
    failedLegsQuota, failedLegsTermsProblem, failedLegsPlanProblem, runCoaching };
