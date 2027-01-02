import type { ProgressGoal } from '@/lib/progressGoals';
import { PACE_IDEAL, SILENCE_IDEAL } from '@/utils/aggregateProgress';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import { samePauseMethod } from '@/contracts/pauseMethod';
import { hasValidPauseEvidence } from '@/contracts/pauseEvidence';

/** One saved take's own measures; null = not measured, or saved in a way that can't be read. */
export interface GoalTake {
    product: string | null; wpm: number | null; pausesPerMin: number | null; silencePercent: number | null; fillersPerMin: number | null;
    /** pause_metrics, which says how the fillers were counted and how the pace and pauses were measured. */
    measurements: unknown;
}
export type MeasuredGoal = Exclude<ProgressGoal, 'ai_feedback'>;
/** The newest take that has the measure, against the average of up to four earlier ones of the same product. */
export interface GoalProgress { now: string; before: string | null; earlier: number; aim: string }

const MAX_EARLIER = 4;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const measured = (goal: MeasuredGoal, t: GoalTake): number[] | null => {
    // A pause number without valid measurements behind it is not one.
    if (goal === 'pauses' && !hasValidPauseEvidence(t.measurements)) return null;
    const values = goal === 'pace' ? [t.wpm] : goal === 'fillers' ? [t.fillersPerMin] : [t.silencePercent, t.pausesPerMin];
    return values.every((v): v is number => typeof v === 'number' && Number.isFinite(v)) ? values : null;
};
const shown = (goal: MeasuredGoal, v: number[]) => goal === 'pace' ? `${Math.round(v[0])} words a minute`
    : goal === 'fillers' ? `${v[0].toFixed(1)} a minute` : `${Math.round(v[0])}% silence, ${v[1].toFixed(1)} pauses a minute`;
const AIM: Record<MeasuredGoal, string> = {
    pace: `Aim for ${PACE_IDEAL[0]}\u2013${PACE_IDEAL[1]} words a minute.`,
    fillers: 'Aim for fewer.',
    pauses: `Aim for ${SILENCE_IDEAL[0]}\u2013${SILENCE_IDEAL[1]}% silence. More or fewer pauses is not better by itself.`,
};

/** `takes`: newest first. null when no take has the measure. */
export function goalProgress(goal: MeasuredGoal, takes: readonly GoalTake[]): GoalProgress | null {
    const at = takes.findIndex(t => measured(goal, t) !== null);
    if (at < 0) return null;
    const newest = takes[at];
    const now = measured(goal, newest)!;
    const earlier = takes.slice(at + 1)
        .filter(t => t.product === newest.product && (goal !== 'fillers' || sameFillerMethod(newest.measurements, t.measurements))
            && (goal === 'fillers' || samePauseMethod(newest.measurements, t.measurements)))
        .map(t => measured(goal, t)).filter((v): v is number[] => v !== null).slice(0, MAX_EARLIER);
    return {
        now: goal === 'fillers' && now[0] === 0 ? '0 detected, best effort' : shown(goal, now),
        before: earlier.length ? shown(goal, now.map((_, i) => mean(earlier.map(v => v[i])))) : null,
        earlier: earlier.length, aim: AIM[goal],
    };
}
