/**
 * #1258 saved Focus identity oracle.
 * Bind the rail's ordered labels/statuses to the saved brief points and evidence rows. PO 2026-12-25: each saved row now records
 * what decided it (migration 20261225140000). When the meaning check decided every point, the reopened review must show exactly
 * those results. Otherwise (keywords, an older row, a point with no result) it must say once that meaning is unverified and never
 * present a point as detected, missed or timed (PO 2026-12-23, item 7).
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
    /** 'nli' when the meaning check decided this point; anything else, or absent, is unverified. */
    decided_by?: string | null;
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

/** The reopened take shows findings only when the meaning check decided EVERY point: one saved row each, all 'nli', none unavailable. */
export function meaningDecidedEveryPoint(rows: readonly SavedFocusEvidenceRow[], pointCount: number): boolean {
    return pointCount > 0 && rows.length === pointCount && new Set(rows.map((r) => r.brief_point_id)).size === pointCount
        && rows.every((r) => r.decided_by === 'nli' && (r.verdict === 'detected' || r.verdict === 'not_detected'));
}

type EvidenceRead<R> = PromiseLike<{ data: R; error: { code?: string; message?: string } | null }>;
/** Saved rows with `decided_by`; a database without that column yet is read without it, so its rows stay unverified. */
export async function withDecidedBy<R>(columns: string, read: (columns: string) => EvidenceRead<R>): Promise<{ data: R; error: { code?: string; message?: string } | null }> {
    const result = await read(`${columns}, decided_by`);
    return result.error?.code === '42703' && /\bdecided_by\b/.test(result.error.message ?? '') ? read(columns) : result;
}

const FINDINGS = [['covered', 'Detected'], ['partial', 'Partly detected'], ['missing', 'Not detected']] as const;
const spoken = (label: string) => `“${label.trim().replace(/[.,;:]+$/, '')}”`;

/** What is wrong with the findings a verified reopened take shows: each result line, in point order, names exactly its own points. */
export function reopenedFindingErrors(lines: readonly string[], expected: readonly ExpectedFocusPoint[]): string[] {
    const wanted = FINDINGS.map(([status, word]) => ({ word, labels: expected.filter((p) => p.railStatus === status).map((p) => spoken(p.label)) }))
        .filter((w) => w.labels.length > 0).map((w) => `${w.word}: ${w.labels.join(', ')}.`);
    const shown = lines.flatMap((l) => l.split(/\r?\n/)).map((l) => l.trim()).filter((l) => l !== '' && !/^From this session$/i.test(l));
    const durations = shown.filter((l) => /^Recorded for \d+:[0-5]\d\.$/.test(l)).length;
    // Only a fully made point may carry its time; a time on any other line is left in place and fails the comparison.
    const results = shown.filter((l) => !/^Recorded for \d+:[0-5]\d\.$/.test(l))
        .map((l) => (l.startsWith('Detected: ') ? l.replace(/” at \d+:[0-5]\d(?=[,.])/g, '”') : l));
    const errors: string[] = [];
    if (results.includes(REOPENED_UNVERIFIED_LINE)) errors.push('the reopened review lost results its meaning check gave');
    if (results.length !== wanted.length || results.some((l, i) => l !== wanted[i])) errors.push('the reopened results differ from the take\'s own');
    if (durations > 1) errors.push('duplicate duration line');
    return errors;
}

/** What is wrong with an unverified take's visible point evidence: exactly the neutral line, plus an optional heading and length. */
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
 * Strictly compare one saved Focus take against the exact in-memory rail observation, and require the reopened page to show those
 * results when the meaning check decided every point, or to be neutral when it did not.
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
        errors.push(...(meaningDecidedEveryPoint(input.evidence, expectedCount) ? reopenedFindingErrors(input.visibleEvidence, input.expected) : reopenedEvidenceErrors(input.visibleEvidence)));
    } else {
        if (input.visiblePanel.length !== expectedCount) errors.push('visible point count mismatch');
        input.visiblePanel.forEach((row, index) => {
            if (row.ordinal !== index + 1 || row.label !== input.expected[index]?.label) failAt(index, 'visible point label or order differs');
            // The panel marks point by point: a point meaning decided keeps its own mark even when another point is unverified.
            const saved = evidenceById.get(ordered[index]?.id ?? '') ?? [];
            const verified = saved.length === 1 && saved[0].decided_by === 'nli' && saved[0].verdict !== 'unavailable';
            if (verified ? row.status !== input.expected[index]?.railStatus : row.status !== 'unverified') {
                failAt(index, verified ? 'the reopened panel shows another result for this point' : 'the reopened panel presents a point result as verified');
            }
        });
    }
    return { verdict: errors.length === 0 ? 'PASS' : 'FAIL', mismatchedOrdinals: [...mismatched].sort((a, b) => a - b), errors };
}
