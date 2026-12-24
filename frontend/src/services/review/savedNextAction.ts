/**
 * R3 #2176 — the ONE saved, measurable next action for a reopened take (PO, Dec 12: "approve one saved, measurable next
 * action per take — pace when relevant in Open Mic, a point/coverage action in Focus; AI may explain it but not add a second
 * action; no valid signal means no action").
 *
 *  - Open Mic: the take's saved pace cue (`next_action_signal`), only when it asks for a pace change. A baseline or on-track
 *    cue names no measurable change, so there is no action.
 *  - Focus Points: the take's saved point results. The points the matcher did not detect are the action, measured against
 *    the whole set ("1 of 2 points detected"). Never a pace cue (Sam: Focus advice is not replaced by pace).
 *  - Anything else (no valid saved value, no saved results, every point detected): no action, never an invented one.
 * Pure and content-free: codes, counts and point numbers only.
 */
import { validateNextActionSignal } from '../../contracts/nextActionSignal';
import { PACE_PRACTICE } from '../../contracts/pacePractice';
import type { SavedFocusPoint } from '@/services/objective/savedFocusPointsCoverage';

export type SavedNextAction =
    | { kind: 'pace'; reasonCode: 'PACE_TOO_FAST' | 'PACE_TOO_SLOW'; measuredWpm: number; targetWpm: number; copy: string }
    | { kind: 'focus_coverage'; missedPoints: number[]; detected: number; total: number };

export function openMicNextAction(signal: unknown): SavedNextAction | null {
    const checked = validateNextActionSignal(signal);
    if (!checked.ok || checked.value.metric !== 'wpm' || !(checked.value.value > 0)) return null;
    const { reasonCode, actionCode, comparator, value } = checked.value;
    const pace = reasonCode === 'PACE_TOO_FAST' && actionCode === 'SLOW_DOWN' && comparator === 'above_target' ? PACE_PRACTICE.fast
        : reasonCode === 'PACE_TOO_SLOW' && actionCode === 'SPEED_UP' && comparator === 'below_target' ? PACE_PRACTICE.slow
            : null;
    if (!pace) return null;
    return { kind: 'pace', reasonCode: pace.reasonCode, measuredWpm: Math.round(value), targetWpm: pace.target.targetValue, copy: pace.copy };
}

export function focusNextAction(points: readonly SavedFocusPoint[]): SavedNextAction | null {
    if (points.length === 0) return null;
    const missedPoints = points.flatMap((p, i) => (p.status === 'not_detected' ? [i + 1] : []));
    if (missedPoints.length === 0) return null;
    return { kind: 'focus_coverage', missedPoints, detected: points.filter((p) => p.status === 'detected').length, total: points.length };
}

/** Render-time copy for the one action. Copy lives in code, never in the database. */
export function savedNextActionCopy(action: SavedNextAction): { title: string; measure: string } {
    if (action.kind === 'pace') {
        return { title: `${action.copy}.`, measure: `This take: ${action.measuredWpm} words per minute.` };
    }
    const list = action.missedPoints.map((n) => `point ${n}`);
    const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
    return { title: `Cover ${named} next run.`, measure: `This take: ${action.detected} of ${action.total} points detected.` };
}
