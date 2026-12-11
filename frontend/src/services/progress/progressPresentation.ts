/**
 * #1045 PR-C — deterministic Progress presentation.
 *
 * Turns evaluation records (PR-B) into the exact user-facing output `PROGRESS_AND_NEXT_ACTION.md`
 * requires: a neutral direction statement (§6) and EXACTLY TWO takeaways, of which exactly one is an
 * action (§7).
 *
 * Deterministic and pure: no AI generation participates in selection or phrasing (§9), no provider call,
 * no network. The same evaluation always produces the same words.
 *
 * Prohibited by §2 and enforced here by construction: no absolute score, no grade, no ranking, no
 * cross-user comparison, no "overall speaking quality" claim, and no fabricated positive.
 */
import { pacePracticeFor, PACE_PRACTICE, PACE_MIN_WPM, PACE_MAX_WPM } from '@/contracts/pacePractice';
import type { NextActionSignal } from '@/contracts/nextActionSignal';
import type { ProgressEvaluation } from './buildProgressEvaluation';

/**
 * §6 — the minimum movement that counts as meaningful. This is a PRODUCT POLICY value, not a statistic
 * inferred from observed variance: a calculable difference is not automatically meaningful user
 * progress. Recorded with the formula version so a later change is a new version, never a silent
 * restatement.
 *
 * PROVISIONAL `clarity_v1` product policy — provisionally approved by the Product Owner (2026-07-31),
 * to be revised on real-user evidence. Not a proven fact.
 */
export const MEANINGFUL_MOVEMENT_POINTS = 3;

/**
 * PROVISIONAL `clarity_v1` action-selection thresholds and targets — provisionally approved
 * (2026-07-31), to be revised on real-user evidence. These are product policy, not proven facts.
 */
export const PROVISIONAL_ACTION_POLICY = {
    fillerTriggerPercent: 5,
    fillerTargetPercent: 3,
} as const;

export type ProgressDirection = 'improved' | 'declined' | 'below_policy' | 'baseline' | 'unavailable';

/** Why a comparison could not be made — shown to the user, never a blank or a zero. */
export type UnavailableReason = 'not_eligible' | 'no_comparable_session' | 'new_cohort';

export interface DirectionResult {
    direction: ProgressDirection;
    /** Signed internal clear-delivery points, retained for policy/tests but never presented as a score. */
    deltaPoints: number | null;
    /** Signed relative movement vs the named comparable session. Null when no valid denominator exists. */
    deltaPercent: number | null;
    /** The sentence shown to the user. Never implies a grade or a ranking. */
    text: string;
    reason: UnavailableReason | null;
}

/** §6 direction, computed from unrounded values and rounded only for display. */
export function describeDirection(
    current: ProgressEvaluation,
    reference: ProgressEvaluation | null,
    opts: { meaningfulPoints?: number; referenceLabel?: string } = {},
): DirectionResult {
    const threshold = opts.meaningfulPoints ?? MEANINGFUL_MOVEMENT_POINTS;
    const referenceLabel = opts.referenceLabel ?? 'previous comparable session';

    if (!current.eligible || current.clarityRaw === null) {
        return {
            direction: 'unavailable',
            deltaPoints: null,
            deltaPercent: null,
            reason: 'not_eligible',
            text: 'Not enough comparable data yet',
        };
    }
    // FAIL CLOSED: a baseline that is null, ineligible, or carries no clarity is not a comparison —
    // never compare against it. (`baseline.eligible` was previously unchecked, so an ineligible baseline
    // could slip through.)
    if (!reference || !reference.eligible || reference.clarityRaw === null) {
        return {
            direction: 'baseline',
            deltaPoints: null,
            deltaPercent: null,
            reason: null,
            text: "Baseline established — we'll compare future eligible sessions with this one.",
        };
    }
    if (reference.cohortKey !== current.cohortKey) {
        // §4: a cohort change restarts the comparison. Saying so plainly beats a false jump.
        return {
            direction: 'unavailable',
            deltaPoints: null,
            deltaPercent: null,
            reason: 'new_cohort',
            text: 'Not enough comparable data yet — your setup changed, so the comparison restarted.',
        };
    }

    // Arithmetic on stored unrounded values; rounding happens only for display.
    const delta = current.clarityRaw - reference.clarityRaw;
    const deltaPercent = reference.clarityRaw === 0
        ? null
        : ((current.clarityRaw - reference.clarityRaw) / reference.clarityRaw) * 100;

    // G18 (Designer + PM, 2026-09-20) — state THE MOVE in the unit the app already prints for clarity
    // (`96%` in the session rows, the analytics table and the export). A percent-OF-PREVIOUS here
    // ("improved 7.3%") was a second, different percent for the same metric, and it put the display in a
    // different unit from the 3-point significance rule below. Both scores are shown, so "why wasn't that an
    // improvement" is answerable by looking.
    const move = `${Math.round(reference.clarityRaw)}% → ${Math.round(current.clarityRaw)}%`;

    if (Math.abs(delta) < threshold) {
        // A real comparison that the copy declines to celebrate: below the meaningful-change threshold.
        return { direction: 'below_policy', deltaPoints: delta, deltaPercent, reason: null, text: `Holding steady since your ${referenceLabel}: ${move}.` };
    }
    if (deltaPercent === null) {
        // Zero-reference: a relative movement measured against a zero clear-delivery baseline has no
        // defensible percentage, so it is NOT a claimable improvement/decline. Present a neutral,
        // no-defensible-change state (never an up/down claim) — the raw points are retained for tests.
        return {
            direction: 'below_policy',
            deltaPoints: delta,
            deltaPercent: null,
            reason: null,
            text: `No defensible change — your ${referenceLabel} had no clear-delivery baseline (zero) to compare against.`,
        };
    }
    return {
        direction: delta > 0 ? 'improved' : 'declined',
        deltaPoints: delta,
        // Retained as evidence for the inspectable disclosure and the tests; no longer displayed (G18).
        deltaPercent,
        reason: null,
        text: `${delta > 0 ? 'Clearer' : 'Less clear'} than your ${referenceLabel}: ${move}.`,
    };
}

/** A measurable target carried into the next session — names a metric, a direction and a value. */
export interface StructuredTarget {
    metric: 'filler_rate' | 'pace' | 'clear_delivery';
    direction: 'decrease' | 'increase' | 'maintain';
    targetValue: number;
    units: string;
}

export interface Takeaways {
    /** ≤6 words. Observation, never an action. Neutral when there is no valid positive. */
    whatWorked: string;
    /** ≤8 words. THE single action. Canonical label: "Practice this next". */
    practiceThisNext: string;
    target: StructuredTarget;
}

/** The approved user-facing label for the action takeaway. "Try next"/"Try this next" are superseded. */
export const PRACTICE_THIS_NEXT_LABEL = 'Practice this next';

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * #1265 / #1458 — the pace goal of the next comparable take comes from the cue the person was shown.
 *
 * The take's cue is its saved next action (next_action_signal, from `deriveNextActionSignal`): what the immediate review,
 * the saved review and the PDF show. When that cue says slow down or speed up, the repeat is recorded on the same pace
 * target, in the same units (words per minute). When the saved cue names no pace goal (on track, a baseline, or fillers),
 * no pace goal is invented from the evaluation's own pace, which can sit on the other side of the band edge. Filler cues
 * stay on the existing path (Sam, sprint scope: pace only). A take with no saved cue keeps the existing rule.
 */
export function paceGoalForCue(cue: NextActionSignal): (typeof PACE_PRACTICE)[keyof typeof PACE_PRACTICE] | null {
    if (cue.metric !== 'wpm') return null;
    if (cue.actionCode === PACE_PRACTICE.fast.actionCode) return PACE_PRACTICE.fast;
    if (cue.actionCode === PACE_PRACTICE.slow.actionCode) return PACE_PRACTICE.slow;
    return null;
}

/**
 * §7 — exactly two takeaways, selected deterministically.
 *
 * `opts.cue` is the take's saved cue. When present it alone decides whether the action is a pace goal
 * (`paceGoalForCue`); without one, pace follows the evaluation as before.
 *
 * `whatWorked` prefers a genuine positive; when every measured metric declined or sits outside its
 * healthy band there is NO valid positive, so it falls back to a NEUTRAL factual observation rather than
 * inventing praise or omitting the takeaway (the §7 non-positive fallback).
 */
export function buildTakeaways(
    current: ProgressEvaluation,
    previous: ProgressEvaluation | null,
    opts: { meaningfulPoints?: number; cue?: NextActionSignal } = {},
): Takeaways {
    const fillerRate = current.wordCount > 0 && current.fillerCount !== null
        ? (current.fillerCount / current.wordCount) * 100
        : null;

    // ── Action selection (PROVISIONAL clarity_v1 policy). Action copy is aligned to the target it
    //    carries, so the words and the structured target can never disagree. ──
    const P = PROVISIONAL_ACTION_POLICY;
    let target: StructuredTarget;
    let practiceThisNext: string;
    const pace = opts.cue ? paceGoalForCue(opts.cue) : pacePracticeFor(current.wpm);
    if (pace) {
        target = { ...pace.target };
        practiceThisNext = pace.copy;
    } else if (fillerRate !== null && fillerRate >= P.fillerTriggerPercent) {
        target = { metric: 'filler_rate', direction: 'decrease', targetValue: P.fillerTargetPercent, units: 'percent of words' };
        practiceThisNext = `Cut filler words toward ${P.fillerTargetPercent}%`;
    } else {
        target = { metric: 'clear_delivery', direction: 'maintain', targetValue: current.clarityRaw ?? 0, units: 'points' };
        practiceThisNext = 'Hold this clear delivery next time';
    }

    // ── Observation: a genuine positive when one exists, otherwise a NEUTRAL MEASURED fact. The fallback
    //    must never be participation/completion-based — §7c "completion is not performance". ──
    let whatWorked: string;
    // #1254 (Sam 6243870280): "Clearer than your previous comparable session" — the comparison is the previous ELIGIBLE,
    // same-cohort evaluation, which need not be the last recording (an intervening ineligible take is skipped), so the
    // copy names exactly that. It is a COMPARISON claim, so it must clear the SAME two gates the
    // direction statement does: the previous session must be eligible and in the SAME cohort, and the
    // gain must reach the meaningful-movement threshold (§6). A sub-threshold or cross-cohort tick is not
    // a claimable improvement — otherwise takeaways and direction could disagree.
    const improvedVsPrevious =
        previous != null && previous.eligible
        && previous.clarityRaw != null && current.clarityRaw != null
        && previous.cohortKey === current.cohortKey
        && (current.clarityRaw - previous.clarityRaw) >= (opts.meaningfulPoints ?? MEANINGFUL_MOVEMENT_POINTS);

    if (improvedVsPrevious) {
        whatWorked = 'Clearer than your previous comparable session';
    } else if (fillerRate !== null && fillerRate < P.fillerTargetPercent) {
        whatWorked = 'Very few filler words';
    } else if (current.wpm !== null && current.wpm >= PACE_MIN_WPM && current.wpm <= PACE_MAX_WPM) {
        whatWorked = 'Pace stayed in range';
    } else {
        // No valid positive: a neutral MEASURED observation — a fact about this session's delivery, not
        // praise, not improvement, and never "you finished / you showed up".
        whatWorked = current.fillerCount !== null
            ? `${current.fillerCount} filler words this session`
            : 'Pace measured this session';
    }

    return { whatWorked, practiceThisNext, target };
}

/** §7 word limits — enforced, not merely documented. */
export function takeawaysWithinLimits(t: Takeaways): boolean {
    return wordCount(t.whatWorked) <= 6 && wordCount(t.practiceThisNext) <= 8;
}
