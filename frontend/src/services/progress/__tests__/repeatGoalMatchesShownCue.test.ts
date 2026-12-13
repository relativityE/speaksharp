/**
 * #1265 / #1458: the repeat's pace verdict must agree with the pace action the person is shown.
 *
 * The original take showed one pace action (its saved cue, `deriveNextActionSignal`: "Slow toward 150 words per minute" or
 * "Lift pace toward 130 words per minute"). The repeat's page then says "achieved" or "not yet". Those two must never
 * disagree with what the repeat take's OWN review shows: "achieved" exactly when the repeat earns no pace action of its own,
 * "not yet" exactly when it is told to change pace again (still too fast or slow, or overshot the other way). The sweep runs
 * across both band edges, including fractional rates that round onto an edge, for both goals.
 */
import { describe, expect, it } from 'vitest';
import { deriveNextActionSignal } from '@/utils/nextAction';
import { PACE_PRACTICE } from '@/contracts/pacePractice';
import { repeatGoalCopy, repeatGoalVerdict } from '../repeatGoalVerdict';
import { paceGoalForCue } from '../progressPresentation';

const take = (wpm: number) => deriveNextActionSignal({ durationSeconds: 60, wordCount: 200, wpm, countedFillerTotal: 0 });

const RATES = [100, 120, 129, 129.4, 129.6, 129.99, 130, 130.01, 140, 149.99, 150, 150.01, 150.4, 150.6, 151, 160, 190];

describe('the repeat verdict agrees with the pace action the person is shown', () => {
    it.each([
        ['told to slow down', 172, PACE_PRACTICE.fast],
        ['told to speed up', 112, PACE_PRACTICE.slow],
    ] as const)('%s: the original take shows that goal, and its repeat is scored on it', (_label, originalWpm, practice) => {
        const goal = paceGoalForCue(take(originalWpm));
        expect(goal).toBe(practice);
        const target = { ...goal!.target };
        for (const after of RATES) {
            const verdict = repeatGoalVerdict({
                target, lifecycle: 'completed', outcome: 'moved', originalPaceGoal: target.direction,
                repeatResult: { status: 'available', metric: 'pace', direction: target.direction, units: target.units, before: originalWpm, after },
            });
            const repeatOwnAction = paceGoalForCue(take(after));
            expect({ after, kind: verdict.kind }).toEqual({ after, kind: repeatOwnAction ? 'not_yet' : 'achieved' });
            // The verdict names the cue's own units, never a different phrasing of the goal.
            expect(repeatGoalCopy(verdict)).toContain(practice.target.units);
        }
    });
});
