/**
 * #1258 saved Focus identity oracle.
 * Bind the rail's ordered labels/statuses to the saved brief points and evidence rows. PO 2026-12-23 (item 7): a saved row does not
 * record what judged it, so the reopened review must say so once and never present a point as detected, missed or timed.
 * Pure and content-free: callers keep labels and IDs local; diagnostics return only affected ordinal numbers.
 */
export type FocusRailStatus = 'pending' | 'partial' | 'covered' | 'missing' | 'unverified' | 'unavailable' | null;
export type SavedEvidenceVerdict = 'detected' | 'not_detected' | 'unavailable' | 'pending' | string;
/** frontend/src/services/review/sessionEvidence.ts `FOCUS_MEANING_UNVERIFIED`. */
export const REOPENED_UNVERIFIED_LINE = 'Meaning unverified for this take’s points.';

export interface ExpectedFocusPoint {
    label: string;
    railStatus: FocusRailStatus;
}

export interface SavedFocusPointIdentity {
    id: string;
    brief_id: string;
    sort_order: number;
    label: string;
}

export interface SavedFocusEvidenceRow {
    brief_point_id: string;
    verdict: SavedEvidenceVerdict;
}

export interface SavedFocusIdentityObservation {
    expectedBriefId: string;
    savedBriefId: string;
    expected: readonly ExpectedFocusPoint[];
    savedPoints: readonly SavedFocusPointIdentity[];
    evidence: readonly SavedFocusEvidenceRow[];
    visibleEvidence: readonly string[];
    /** Separate Analytics coverage panel: ordered, directly visible values, independent of the coaching pair. */
    visiblePanel?: readonly { ordinal: number; label: string; status: string | null }[];
}

export interface SavedFocusIdentityResult {
    verdict: 'PASS' | 'FAIL';
    mismatchedOrdinals: number[];
    errors: string[];
}

const expectedVerdict = (status: FocusRailStatus): 'detected' | 'not_detected' | null =>
    status === 'covered' || status === 'partial' ? 'detected' : status === 'missing' ? 'not_detected' : null;

/** What is wrong with a reopened review's visible point evidence: exactly the neutral line, plus an optional heading and length. */
export function reopenedEvidenceErrors(lines: readonly string[]): string[] {
    const errors: string[] = [];
    let neutral = 0;
    let durations = 0;
    for (const line of lines.flatMap((l) => l.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean)) {
        if (/^From this session$/i.test(line)) continue;
        if (line === REOPENED_UNVERIFIED_LINE) neutral += 1;
        else if (/^Recorded for \d+:[0-5]\d\.$/.test(line)) durations += 1;
        else errors.push(/^(Detected|Not detected|Not checked):/i.test(line) ? 'the reopened review presents a point result as verified' : 'unrecognized visible evidence line');
    }
    if (neutral !== 1) errors.push('the reopened review does not say once that meaning is unverified');
    if (durations > 1) errors.push('duplicate duration line');
    return errors;
}

/**
 * Strictly compare one saved Focus take against the exact in-memory rail observation, and require the reopened page to be neutral.
 * `sort_order` is zero-based. Covered/partial both persist as `detected`; missing persists as `not_detected`.
 */
export function savedFocusIdentityVerdict(input: SavedFocusIdentityObservation): SavedFocusIdentityResult {
    const errors: string[] = [];
    const mismatched = new Set<number>();
    const failAt = (ordinal: number, reason: string) => {
        mismatched.add(ordinal + 1);
        errors.push(`${reason} at point ${ordinal + 1}`);
    };
    const expectedCount = input.expected.length;
    if (!input.expectedBriefId || input.savedBriefId !== input.expectedBriefId) errors.push('saved brief identity mismatch');
    if (expectedCount === 0) errors.push('no expected Focus points');
    if (input.savedPoints.length !== expectedCount) errors.push('saved point count mismatch');

    const ordered = [...input.savedPoints].sort((a, b) => a.sort_order - b.sort_order);
    const ids = new Set<string>();
    ordered.forEach((point, index) => {
        if (!point.id || ids.has(point.id)) failAt(index, 'missing or duplicate saved point id');
        ids.add(point.id);
        if (point.brief_id !== input.expectedBriefId) failAt(index, 'point belongs to another brief');
        if (!Number.isInteger(point.sort_order) || point.sort_order !== index) failAt(index, 'saved point order is not contiguous');
        if (point.label !== input.expected[index]?.label) failAt(index, 'saved point label/order differs from expected');
    });

    const pointIndex = new Map(ordered.map((point, index) => [point.id, index] as const));
    const evidenceById = new Map<string, SavedFocusEvidenceRow[]>();
    for (const row of input.evidence) {
        const index = pointIndex.get(row.brief_point_id);
        if (index === undefined) {
            errors.push('evidence references an out-of-brief point');
            continue;
        }
        const rows = evidenceById.get(row.brief_point_id) ?? [];
        rows.push(row);
        evidenceById.set(row.brief_point_id, rows);
    }
    for (let index = 0; index < expectedCount; index += 1) {
        const point = ordered[index];
        const rows = evidenceById.get(point?.id ?? '') ?? [];
        const wanted = expectedVerdict(input.expected[index]?.railStatus ?? null);
        if (wanted === null) {
            failAt(index, 'rail status is pending or unavailable');
            continue;
        }
        if (rows.length !== 1) {
            failAt(index, rows.length === 0 ? 'missing saved verdict' : 'duplicate saved verdict');
            continue;
        }
        if (rows[0].verdict !== wanted) failAt(index, 'saved verdict differs from rail status');
    }
    if (input.evidence.length === 0) errors.push('no saved evidence rows');

    if (input.visiblePanel === undefined) {
        errors.push(...reopenedEvidenceErrors(input.visibleEvidence));
    } else {
        if (input.visiblePanel.length !== expectedCount) errors.push('visible point count mismatch');
        input.visiblePanel.forEach((row, index) => {
            if (row.ordinal !== index + 1 || row.label !== input.expected[index]?.label) failAt(index, 'visible point label or order differs');
            if (row.status !== 'unverified') failAt(index, 'the reopened panel presents a point result as verified');
        });
    }
    return { verdict: errors.length === 0 ? 'PASS' : 'FAIL', mismatchedOrdinals: [...mismatched].sort((a, b) => a - b), errors };
}
