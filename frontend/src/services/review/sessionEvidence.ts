/**
 * #1258 G20 — the "From this session" line under the saved review.
 *
 * A MEASUREMENT beside the advice, never a claim about why the AI said it (the saved coaching carries no reasons).
 * Built only from what the session saved, and only from the product that recorded it:
 *   - Open Mic: the stored next-action signal, measured at completion (fillers per minute or pace).
 *   - Focus Points: the saved point results (detected times, not-detected points) and the recorded length. The pace
 *     guide is not saved, so no "against your guide" comparison is made (PM 2026-09-25).
 * No line is better than an invented one: an unusable signal or an empty result yields nothing.
 */
import { validateNextActionSignal, type ComparatorCode } from '@/contracts/nextActionSignal';
import type { SavedFocusPoint } from '@/services/objective/savedFocusPointsCoverage';

const COMPARATOR: Partial<Record<ComparatorCode, string>> = {
    above_target: 'above your target',
    below_target: 'below your target',
    within_target: 'within your target',
    above_baseline: 'above your usual',
    below_baseline: 'below your usual',
};

/** Open Mic: the stored measured signal as one sentence, or no line at all. */
export function openMicEvidence(signal: unknown): string[] {
    const checked = validateNextActionSignal(signal);
    if (!checked.ok) return [];
    const { metric, value, comparator } = checked.value;
    const against = COMPARATOR[comparator];
    const tail = against ? `, ${against}.` : '.';
    if (metric === 'filler_rate') return [`${value.toFixed(1)} filler words a minute${tail}`];
    if (metric === 'wpm') return [`${Math.round(value)} words a minute${tail}`];
    return [];
}

function clock(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Shown for a saved Focus take whose results don't all say the meaning check decided them. */
export const FOCUS_MEANING_UNVERIFIED = 'Meaning unverified for this take’s points.';

/** PO 2026-12-24 (#46): the person's own words for the point. A number is used only when the saved label is blank. */
function pointName(point: SavedFocusPoint, index: number): string {
    const label = point.label.trim().replace(/[.,;:]+$/, '');
    return label ? `“${label}”` : `point ${index + 1}`;
}

function withDuration(lines: string[], durationSeconds: number | null): string[] {
    return lines.length > 0 && typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? [...lines, `Recorded for ${clock(durationSeconds)}.`] : lines;
}

/**
 * Focus Points: which points the matcher detected (and when), which it did not, and the recorded length.
 * "Not detected" states what the matcher found — never that the point was not said.
 */
export function focusPointsEvidence(points: readonly SavedFocusPoint[], durationSeconds: number | null): string[] {
    const lines: string[] = [];
    // PO 2026-12-23 (item 7): unless the meaning check decided every point, no verdict or time is shown as a finding.
    if (points.length > 0 && !points.every((p) => p.meaningVerified === true || p.status === 'unavailable')) {
        lines.push(FOCUS_MEANING_UNVERIFIED);
        return withDuration(lines, durationSeconds);
    }
    const detected = points.flatMap((p, i) => (p.status === 'detected' && p.partial !== true
        ? [p.detectedAtSeconds !== null ? `${pointName(p, i)} at ${clock(p.detectedAtSeconds)}` : pointName(p, i)]
        : []));
    // No time for a partly made point, as in the results panel: a saved row can't tell a reliable moment from a weak match.
    const partly = points.flatMap((p, i) => (p.status === 'detected' && p.partial === true ? [pointName(p, i)] : []));
    const notDetected = points.flatMap((p, i) => (p.status === 'not_detected' ? [pointName(p, i)] : []));
    const notChecked = points.flatMap((p, i) => (p.status === 'unavailable' ? [pointName(p, i)] : []));
    if (detected.length > 0) lines.push(`Detected: ${detected.join(', ')}.`);
    if (partly.length > 0) lines.push(`Partly detected: ${partly.join(', ')}.`);
    if (notDetected.length > 0) lines.push(`Not detected: ${notDetected.join(', ')}.`);
    if (notChecked.length > 0) lines.push(`Not checked: ${notChecked.join(', ')}.`);
    return withDuration(lines, durationSeconds);
}
