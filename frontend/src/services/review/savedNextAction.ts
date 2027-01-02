/**
 * R3 #2176 — the ONE saved, measurable next action for a reopened take (PO, Dec 12: "approve one saved, measurable next
 * action per take — pace when relevant in Open Mic, a point/coverage action in Focus; AI may explain it but not add a second
 * action; no valid signal means no action").
 *
 *  - Open Mic: the take's saved pace cue (`next_action_signal`), only when it asks for a pace change. A baseline or on-track
 *    cue names no pace change. PO 2027-01-01: then, only when the saved pace is on target and the saved silence is clearly too much or
 *    too little, the action is to pause less or more; otherwise there is none. Fillers never choose it (R7).
 *  - Focus Points: the points a finished MEANING check did not find, named by their own text and measured against the
 *    whole set ("1 of 2 points made"; a partly made point is counted apart and named), with one short tip each. PO 2026-12-23 (item 7): keyword results, a fallback or
 *    an unknown engine give no action at all. A saved read gives one only when the saved rows say the meaning check decided
 *    every point; right after Stop the take's own on-device check gives it (`focusMeaningReview.ts`). Never a pace cue (Focus advice is not replaced by pace).
 *  - Anything else (no valid saved value, no saved results, every point detected): no action, never an invented one.
 * Pure. The Focus action carries the person's own point text for display on their screen only; it is never sent or saved.
 */
import { validateNextActionSignal, type NextActionSignal } from '../../contracts/nextActionSignal';
import { PACE_PRACTICE, paceOnTrack } from '../../contracts/pacePractice';
import { judgedSilencePercent, PAUSE_PRACTICE_COPY, pauseDirectionFor, SILENCE_IDEAL, type PauseDirection } from '../../contracts/pausePractice';
import type { SavedFocusPoint } from '@/services/objective/savedFocusPointsCoverage';

export type SavedNextAction =
    | { kind: 'pace'; reasonCode: 'PACE_TOO_FAST' | 'PACE_TOO_SLOW'; measuredWpm: number; targetWpm: number; copy: string }
    | { kind: 'pause'; direction: PauseDirection; silencePercent: number }
    | { kind: 'focus_coverage'; missed: MissedPoint[]; /** Points only partly made, in the person's words. Absent when none. */ partly?: string[]; detected: number; total: number };

/** One point a meaning check did not find: its place in the set, the person's own words for it, and one concrete tip. */
export interface MissedPoint { number: number; label: string; tip: string }

/** What an Open Mic take saved that its one action can be read from. */
export interface SavedOpenMicTake { next_action_signal?: unknown; wpm?: unknown; duration?: unknown; pause_metrics?: unknown }
/** The columns `openMicNextAction` needs, for every reader of a saved take. */
export const OPEN_MIC_ACTION_COLUMNS = ['next_action_signal', 'wpm', 'duration', 'pause_metrics'] as const;

/** Read from the saved row alone, so the review after recording, the reopened take and its repeat all give the same action. */
export function openMicNextAction(take: SavedOpenMicTake): SavedNextAction | null {
    const checked = validateNextActionSignal(take.next_action_signal);
    if (!checked.ok) return null;
    if (checked.value.reasonCode === 'ON_TRACK') return isOnTrackCue(checked.value) ? pauseAction(take) : null;
    if (checked.value.metric !== 'wpm' || !(checked.value.value > 0)) return null;
    const { reasonCode, actionCode, comparator, value } = checked.value;
    const pace = reasonCode === 'PACE_TOO_FAST' && actionCode === 'SLOW_DOWN' && comparator === 'above_target' ? PACE_PRACTICE.fast
        : reasonCode === 'PACE_TOO_SLOW' && actionCode === 'SPEED_UP' && comparator === 'below_target' ? PACE_PRACTICE.slow
            : null;
    if (!pace) return null;
    return { kind: 'pace', reasonCode: pace.reasonCode, measuredWpm: Math.round(value), targetWpm: pace.target.targetValue, copy: pace.copy };
}

/** The whole on-track cue as it is saved (`nextAction.ts`), not its reason alone: a cue that contradicts itself gives no step. */
const isOnTrackCue = ({ actionCode, metric, value, comparator }: NextActionSignal): boolean =>
    actionCode === 'MAINTAIN' && metric === 'none' && value === 0 && comparator === 'within_target';

/**
 * Both measured and both on target. The saved on-track cue, whole and valid, is what proves the pace was judged; the saved pace must
 * agree with it, and the silence must be inside its target, not merely close to it. Anything missing or contradictory is not "on track".
 */
export function openMicOnTrack(take: SavedOpenMicTake): boolean {
    const cue = validateNextActionSignal(take.next_action_signal);
    if (!cue.ok || cue.value.reasonCode !== 'ON_TRACK' || !isOnTrackCue(cue.value)) return false;
    const silence = judgedSilencePercent(take);
    return typeof take.wpm === 'number' && paceOnTrack(take.wpm) && silence !== null && silence >= SILENCE_IDEAL[0] && silence <= SILENCE_IDEAL[1];
}

/** The pause step an Open Mic take gives, in the words its recommendation stores; null when it gives another step or none. */
export function pauseInstruction(take: SavedOpenMicTake & { product?: unknown }): string | null {
    const action = take.product === 'open_mic' ? openMicNextAction(take) : null;
    return action?.kind === 'pause' ? PAUSE_PRACTICE_COPY[action.direction] : null;
}

/** Pace comes first, so a pause action needs a saved pace that is itself on target, never one that is only missing. */
function pauseAction(take: SavedOpenMicTake): SavedNextAction | null {
    if (typeof take.wpm !== 'number' || !paceOnTrack(take.wpm)) return null;
    const silencePercent = judgedSilencePercent(take);
    const direction = silencePercent === null ? null : pauseDirectionFor(silencePercent);
    return direction === null || silencePercent === null ? null : { kind: 'pause', direction, silencePercent };
}

/** Where to say it: the one thing the point set itself can tell the speaker. It claims nothing about how they spoke. */
function placementTip(points: readonly { label: string }[], index: number): string {
    if (index === 0) return 'Open with it, before anything else.';
    if (index === points.length - 1) return 'Say it before you close.';
    return `Say it right after “${points[index - 1].label}”.`;
}

export function focusNextAction(points: readonly Pick<SavedFocusPoint, 'label' | 'status' | 'meaningVerified' | 'partial'>[]): SavedNextAction | null {
    const checked = points.every((p) => p.meaningVerified === true && (p.status === 'detected' || p.status === 'not_detected'));
    if (points.length === 0 || !checked) return null;
    const missed = points.flatMap((p, i) => (p.status === 'not_detected' ? [{ number: i + 1, label: p.label, tip: placementTip(points, i) }] : []));
    const partly = points.filter((p) => p.status === 'detected' && p.partial === true).map((p) => p.label);
    return missed.length === 0 ? null
        : { kind: 'focus_coverage', missed, ...(partly.length > 0 ? { partly } : {}), detected: points.length - missed.length, total: points.length };
}

/** "2 of 4 points made, 1 partly": a partly made point is never counted as made. */
export const pointsMadeCopy = (made: number, partly: number, total: number, separator: ' of ' | '/' = ' of '): string =>
    `${made}${separator}${total} points made${partly > 0 ? `, ${partly} partly` : ''}`;

/** Render-time copy for the one action. Copy lives in code, never in the database. */
export function savedNextActionCopy(action: SavedNextAction): { title: string; measure: string; tips?: { label: string; tip: string }[] } {
    if (action.kind === 'pace') {
        return { title: `${action.copy}.`, measure: `This take: ${action.measuredWpm} words per minute.` };
    }
    if (action.kind === 'pause') {
        return {
            title: `${PAUSE_PRACTICE_COPY[action.direction]}.`,
            measure: `This take: ${Math.round(action.silencePercent)}% silence. Aim for ${SILENCE_IDEAL[0]}\u2013${SILENCE_IDEAL[1]}%.`,
        };
    }
    const partly = action.partly ?? [];
    const quoted = action.missed.map((p) => `“${p.label}”`);
    const named = quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
    return {
        title: `Make ${quoted.length === 1 ? 'this point' : 'these points'} next run: ${named}.`,
        measure: `This take: ${pointsMadeCopy(action.detected - partly.length, partly.length, action.total)}.`,
        tips: [...action.missed.map(({ label, tip }) => ({ label, tip })), ...partly.map((label) => ({ label, tip: 'You made part of this point. Finish it.' }))],
    };
}
