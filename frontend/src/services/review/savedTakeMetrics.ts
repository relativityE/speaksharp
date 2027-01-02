/**
 * PO 2026-12-23 (#8, A6): the ONE source of a saved take's numbers for every review surface.
 *
 * The controller (sole writer) publishes `savedTakeSnapshot` at the confirmed-save acknowledgment and at Retry Save
 * settlement. A reader may use it only for the SAME take and the SAME signed-in owner; any mismatch, or no snapshot,
 * returns null and the caller keeps its own honest fallback. Pause evidence is passed through untouched, so an absent
 * measure stays absent and is never turned into a measured zero.
 */
import { pauseMethodOf } from '@/contracts/pauseMethod';
import type { FinalTakeMetrics, SavedTakeSnapshot } from '@/stores/useSessionStore';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import { readPersistedFillerCounts } from '@/contracts/fillerCounts';
import { selectReviewFillerSnapshot } from '@/utils/sessionAnalysis';
import { hasCompletePauseSnapshot, hasValidPauseEvidence } from '@/contracts/pauseEvidence';

export function selectSavedTakeMetrics(
    snapshot: SavedTakeSnapshot | null | undefined,
    sessionId: string | null | undefined,
    ownerId: string | null | undefined,
): FinalTakeMetrics | null {
    if (!snapshot || !sessionId || !ownerId) return null;
    if (snapshot.sessionId !== sessionId || snapshot.ownerId !== ownerId) return null;
    return snapshot.metrics;
}

/**
 * #8 (PO 2026-12-23) — the numbers the `session_saved` receipt may carry: the acknowledged snapshot of the exact take that
 * just stopped, for the signed-in owner. A field that take did not save, or any other take or person, is ABSENT. The page's
 * live counters are never a fallback, so the receipt, the review and the saved row cannot disagree.
 */
export function savedReceiptNumbers(metrics: FinalTakeMetrics | null): {
    duration_seconds?: number; word_count?: number; wpm?: number; filler_count?: number; clarity_score?: number;
} {
    if (!metrics) return {};
    return {
        duration_seconds: metrics.durationSeconds,
        word_count: metrics.wordCount,
        ...(metrics.wpm === null ? {} : { wpm: metrics.wpm }),
        ...(metrics.fillerCount === null ? {} : { filler_count: metrics.fillerCount }),
        ...(metrics.clarityScore === null ? {} : { clarity_score: Math.round(metrics.clarityScore) }),
    };
}

/** The pace every surface shows for a saved take: the snapshot's value, rounded once, here. */
export function savedTakeDisplayedWpm(metrics: FinalTakeMetrics | null): number | null {
    if (!metrics || metrics.wpm === null || !Number.isFinite(metrics.wpm)) return null;
    return Math.round(metrics.wpm);
}

/**
 * The take's words, duration and filler counts, and where they may come from. `live` only for a genuinely live/unsaved
 * take; inside `saved`, a field that was not saved is null and stays unavailable.
 */
export type ReviewTotals =
    | { kind: 'live' }
    | {
        kind: 'saved'; words: number | null; durationSeconds: number | null; fillerCounts: FillerCounts | null;
        /** The person's own tracked words, only from this take's owned snapshot; never part of the filler numbers. */
        ownWordCounts?: Readonly<Record<string, number>>;
    }
    | { kind: 'unavailable' };

const savedCount = (value: unknown): number | null =>
    (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

const countedTotal = (counts: FillerCounts | null): number | null => {
    const read = selectReviewFillerSnapshot({ inAfter: true, finalizedFillerData: counts });
    return read.available ? read.total : null;
};

/**
 * PO 2026-12-23 (#2, #17, A6) and its control: once the save is CONFIRMED, words, duration and fillers come only from
 * the owned snapshot, else the persisted row for the same take and owner, else they are unavailable. The page's timer,
 * live counts and finalized values are never a fallback for a confirmed save.
 *
 * The per-word map is the persisted row's; before it arrives, the map frozen with this same save. Equal totals never prove
 * the same words (2 um is not 2 uh), so the page's own map is not an input at all. A map that does not add up to the
 * acknowledged total is refused; with none left, fillers are unavailable.
 */
export function resolveReviewTotals(input: {
    snapshotMetrics: FinalTakeMetrics | null;
    savedRow: { id: string; user_id: string; total_words?: number | null; duration?: number | null; filler_counts?: unknown } | null | undefined;
    reviewSessionId: string | null | undefined;
    authUserId: string | null | undefined;
    saveConfirmed: boolean;
}): ReviewTotals {
    const row = input.savedRow;
    const ownRow = row && input.reviewSessionId && input.authUserId && row.id === input.reviewSessionId
        && row.user_id === input.authUserId ? row : null;
    const rowFillers = ownRow ? readPersistedFillerCounts(ownRow.filler_counts) as FillerCounts | null : null;
    const snapshot = input.snapshotMetrics;
    if (snapshot) {
        // A withheld total (`null`: unobservable, no speech) is a counted zero in the map; the view's evidence rule words it.
        const total = snapshot.fillerEvidenceKind === 'unavailable' ? null : snapshot.fillerCount ?? 0;
        const fillerCounts = total === null ? null
            : [rowFillers, readPersistedFillerCounts(snapshot.fillerCounts) as FillerCounts | null]
                .find((map) => map !== null && countedTotal(map) === total) ?? null;
        const own = snapshot.ownWordCounts;
        return {
            kind: 'saved', words: savedCount(snapshot.wordCount), durationSeconds: savedCount(snapshot.durationSeconds), fillerCounts,
            ...(own && Object.keys(own).length > 0 ? { ownWordCounts: own } : {}),
        };
    }
    if (!input.saveConfirmed) return { kind: 'live' };
    if (!ownRow) return { kind: 'unavailable' };
    return { kind: 'saved', words: savedCount(ownRow.total_words), durationSeconds: savedCount(ownRow.duration), fillerCounts: rowFillers };
}

/** What a review surface may show as the take's pace. `live` only for a genuinely live/unsaved take. */
export type ReviewPace = { kind: 'live' } | { kind: 'saved'; wpm: number } | { kind: 'unavailable' };

/**
 * 2026-12-23 control: once the save is CONFIRMED, pace comes only from the owned snapshot, else from the
 * authoritative persisted row for the same take and owner, else it is unavailable. A confirmed saved review never
 * falls back to the page timer, and a wrong take or owner never recreates the 66/67 split.
 */
export function resolveReviewPace(input: {
    snapshotMetrics: FinalTakeMetrics | null;
    savedRow: { id: string; user_id: string; wpm?: number | null } | null | undefined;
    reviewSessionId: string | null | undefined;
    authUserId: string | null | undefined;
    saveConfirmed: boolean;
}): ReviewPace {
    const fromSnapshot = savedTakeDisplayedWpm(input.snapshotMetrics);
    if (fromSnapshot !== null) return { kind: 'saved', wpm: fromSnapshot };
    // This take was saved without a pace; the page must not work one out from its timer.
    if (input.snapshotMetrics) return { kind: 'unavailable' };
    if (!input.saveConfirmed) return { kind: 'live' };
    const row = input.savedRow;
    if (row && input.reviewSessionId && input.authUserId && row.id === input.reviewSessionId
        && row.user_id === input.authUserId && typeof row.wpm === 'number' && Number.isFinite(row.wpm)) {
        return { kind: 'saved', wpm: Math.round(row.wpm) };
    }
    return { kind: 'unavailable' };
}

/** What a review may show as the take's pauses. `live` before the save is confirmed: the count is still settling. */
export type ReviewPauses =
    | { kind: 'live' }
    /** `measurements` only for a take measured over its speech: what its rate is divided by (`contracts/pauseMethod.ts`). */
    | { kind: 'measured'; count: number; measurements?: unknown }
    | { kind: 'unavailable'; reason: string };

export const PAUSES_NOT_MEASURED_REASON = 'Pauses weren’t measured for this take.';
/** A saved all-zero row can't say whether it was measured (see `hasValidPauseEvidence`), so it claims neither. */
export const PAUSES_ALL_ZERO_REASON = 'No pauses were saved for this take, so its pause rate isn’t known.';

/**
 * PO 2026-12-23: the take's pauses right after recording, from the SAVED take like its pace and words. The owned snapshot
 * knows whether this take's detector heard audio, so a true zero shows as 0. A reopened row has no such witness.
 */
export function resolveReviewPauses(input: {
    snapshotMetrics: FinalTakeMetrics | null;
    savedRow: { id: string; user_id: string; pause_metrics?: unknown } | null | undefined;
    reviewSessionId: string | null | undefined;
    authUserId: string | null | undefined;
    saveConfirmed: boolean;
}): ReviewPauses {
    const measured = (pauses: unknown): ReviewPauses => {
        const { transitionPauses, extendedPauses } = pauses as Record<string, number>;
        return { kind: 'measured', count: transitionPauses + extendedPauses, ...(pauseMethodOf(pauses) === 'whole_recording' ? {} : { measurements: pauses }) };
    };
    const snapshot = input.snapshotMetrics;
    if (snapshot) {
        return snapshot.pauseEvidence === 'measured' ? measured(snapshot.pauseMetrics)
            : { kind: 'unavailable', reason: PAUSES_NOT_MEASURED_REASON };
    }
    if (!input.saveConfirmed) return { kind: 'live' };
    const row = input.savedRow;
    if (!row || !input.reviewSessionId || !input.authUserId || row.id !== input.reviewSessionId || row.user_id !== input.authUserId) {
        return { kind: 'unavailable', reason: PAUSES_NOT_MEASURED_REASON };
    }
    if (hasValidPauseEvidence(row.pause_metrics)) return measured(row.pause_metrics);
    return { kind: 'unavailable', reason: hasCompletePauseSnapshot(row.pause_metrics) ? PAUSES_ALL_ZERO_REASON : PAUSES_NOT_MEASURED_REASON };
}
