/**
 * #1265 / #1458 — did the next comparable take meet the goal the person was given?
 *
 * The cue (`deriveNextActionSignal`) gave the goal: pace inside the target band (the shared `pacePractice` band, 130–150 words
 * a minute). Once the repeat is recorded on the cue's pace goal (`paceGoalForCue`), the repeat take is judged against that
 * same band and nothing else:
 *   - `achieved`: the repeat's pace is inside the band, or as close to it as the cue itself treats as on track (`paceOnTrack`);
 *   - `not_yet`:  it is outside the band;
 *   - `no_claim`: there is no valid comparison (not completed, not comparable, values unavailable, another metric's
 *                 values), the original take's saved cue gave no pace goal in that direction (a legacy row's derived
 *                 target is not a goal the person was shown), or the goal cannot be judged in the units it was given in.
 *
 * Fillers make no claim yet: the cue's goal is fillers a MINUTE, while the stored repeat value is the server's percent of
 * words; judging one against the other would invent a result. A target the cue did not name (clear delivery) makes none.
 */
import { PACE_MIN_WPM, PACE_MAX_WPM, paceOnTrack } from '@/contracts/pacePractice';
import { pauseDirectionFor, SILENCE_IDEAL } from '@/contracts/pausePractice';
import type { StructuredTarget } from './progressPresentation';
import type { RepeatResultView } from './loadSessionProgress';

export type RepeatGoalVerdict =
    | { kind: 'achieved' | 'not_yet'; metric: 'pace'; min: number; max: number; value: number }
    | { kind: 'no_claim' };

export interface RepeatGoalInput {
    target: StructuredTarget;
    lifecycle: string;
    outcome: string | null | undefined;
    repeatResult: RepeatResultView | null | undefined;
    /** The pace goal the original take's saved cue gave (`loadRepeatOrigin`); absent when it gave none. */
    originalPaceGoal?: 'decrease' | 'increase';
}

export function repeatGoalVerdict({ target, lifecycle, outcome, repeatResult, originalPaceGoal }: RepeatGoalInput): RepeatGoalVerdict {
    const none: RepeatGoalVerdict = { kind: 'no_claim' };
    // Only a pace goal the person was actually shown can be "achieved": a legacy row's derived pace target, or one whose
    // direction differs from the saved cue, makes no claim.
    if (target.metric !== 'pace' || originalPaceGoal !== target.direction) return none;
    if (lifecycle !== 'completed' || (outcome !== 'moved' && outcome !== 'did_not_move')) return none;
    if (!repeatResult || repeatResult.status !== 'available' || repeatResult.metric !== target.metric) return none;
    if (!Number.isFinite(repeatResult.after)) return none;
    const min = PACE_MIN_WPM;
    const max = PACE_MAX_WPM;
    const value = repeatResult.after;
    return { kind: paceOnTrack(value) ? 'achieved' : 'not_yet', metric: 'pace', min, max, value };
}

/** What the repeat's page says. Nothing at all for `no_claim`. */
export function repeatGoalCopy(verdict: RepeatGoalVerdict): string | null {
    if (verdict.kind === 'no_claim') return null;
    // Same units as the cue the take showed (`PACE_PRACTICE` copy: "Slow toward 150 words per minute").
    const goal = `Pace goal of ${verdict.min}–${verdict.max} words per minute`;
    const inBand = verdict.value >= verdict.min && verdict.value <= verdict.max;
    return verdict.kind === 'achieved' ? `${goal}: ${inBand ? 'achieved' : 'close enough to count'} on this repeat.` : `${goal}: not yet on this repeat.`;
}

/** PO 2027-01-01: the pause step's goal, judged on the repeat's own silence with the rule that gave the step. Null when either is missing. */
export function repeatPauseGoalCopy({ lifecycle, pauseGoal }: { lifecycle: string; pauseGoal?: { silencePercent: number | null } }): string | null {
    const silence = pauseGoal?.silencePercent;
    if (lifecycle !== 'completed' || silence === null || silence === undefined) return null;
    const [min, max] = SILENCE_IDEAL;
    const goal = `Pause goal of ${min}\u2013${max}% silence`;
    return pauseDirectionFor(silence) !== null ? `${goal}: not yet on this repeat (${Math.round(silence)}%).`
        : `${goal}: ${silence >= min && silence <= max ? 'achieved' : 'close enough to count'} on this repeat (${Math.round(silence)}%).`;
}
