/**
 * #1046 Focus Points — view-side coverage derivation.
 *
 * The session-overhaul view watches the growing transcript and needs, at every render, a per-point
 * coverage read for slot C (the count), slot D (the ticking checklist), the transcript coverage
 * highlights, and the after-state evidence. This wraps the SAME local, deterministic keyword matcher the
 * stop-seam uses (`computeObjectiveCoverage` → `mapTalkingPointCoverage`), so nothing leaves the device
 * (Private-only) and the live read agrees with the finalized one.
 *
 * Two view-only concerns live here, not in the service:
 *  - **Timestamps are position-approximated.** The view has the transcript text + elapsed seconds but no
 *    real per-segment timing, so a covering span's second is estimated from its word position across the
 *    elapsed window ("Covered at 0:21"). The persisted RPC evidence is a separate, authoritative path.
 *  - **Covered never un-ticks.** The matcher is effectively monotonic as text grows, but a caller can
 *    pass `latched` (indices already covered this session) to make that a hard guarantee — a tick, once
 *    lit, stays lit even if a later recompute would drop it (spec §6).
 */
import { computeObjectiveCoverage, type TranscriptSegment } from '@/services/objective/objectiveCoverage';
import type { CoverageStatus } from '@/services/rehearsal/outcomeScorecard';
import { emitCoverageEvaluation } from '@/services/telemetry/coverageTelemetry';
import { COVERED_RATIO, PARTIAL_RATIO, extractKeywords } from '@/services/rehearsal/outcomeScorecard';
import { countWords } from '@/lib/contentDigest';
import type { CoverageRailPoint } from '@/components/session/CoverageRail';

export interface FocusCoverageRow {
    label: string;
    status: CoverageStatus;
    /** Exact point result from a completed meaning evaluation, never inferred from model readiness or a keyword latch. */
    meaningVerified?: boolean;
    covered: boolean;
    /** Approximate second the covering span landed (position-derived); null when not covered. */
    coveredAtSec: number | null;
    /** The transcript phrase that covered the point; null when not covered. */
    quote: string | null;
}

export interface FocusCoverage {
    rows: FocusCoverageRow[];
    total: number;
    coveredCount: number;
    /** Verified semantic detection total, or null if any point lacks provenance. */
    verifiedDetected?: number | null;
    /** Full verified covered-point denominator, null when no point was verifiably covered. */
    verifiedCovered?: number | null;
    /** First not-yet-covered point index — the during-state "Still to cover"; null when all covered. */
    nextIndex: number | null;
    /** Covering phrases, in transcript order, for the coverage highlights in slot B. */
    coveredQuotes: string[];
}

/**
 * Apply the stop-seam result to the terminal presentation.
 *
 * The retained transcript is useful for quotes/highlights, but it is not the terminal scoring authority:
 * the stop seam evaluated timestamped segments against the immutable brief (including its configured
 * cues). Re-running the weaker view matcher over flattened text can disagree and turn a detected point
 * into a false negative. A missing/misaligned authority returns null so the caller can render an honest
 * pending state instead of manufacturing a score. A null derivation renders only the verified
 * verdicts; the original metrics-only review has no retained text to derive from.
 */
/** A claimed meaning check must carry a coherent result for this exact row. */
export function isMeaningVerifiedFocusRow(row: FocusCoverageRow): boolean {
    return row.meaningVerified === true && (row.status === 'missing' ? !row.covered
        : (row.status === 'covered' || row.status === 'partial') && row.covered);
}

export function summarizeVerifiedFocus(rows: readonly FocusCoverageRow[]): { verifiedDetected: number | null; verifiedCovered: number | null } {
    const verified = rows.filter(isMeaningVerifiedFocusRow);
    const covered = verified.filter(r => r.status === 'covered' && r.covered).length;
    return {
        verifiedDetected: rows.length > 0 && verified.length === rows.length ? verified.filter(r => r.covered).length : null,
        verifiedCovered: covered > 0 ? covered : null,
    };
}

export function applyFinalizedCoverageAuthority(
    derived: FocusCoverage | null,
    points: string[],
    authority: Array<CoverageRailPoint & { meaningVerified?: boolean }> | null,
): FocusCoverage | null {
    const cleanPoints = (points ?? []).filter((p) => (p ?? '').trim() !== '');
    if (!authority || authority.length !== cleanPoints.length || (derived && derived.rows.length !== cleanPoints.length)) {
        return null;
    }
    if (authority.some((row, index) =>
        row.label !== cleanPoints[index] || !['covered', 'partial', 'missing'].includes(row.status))) return null;

    const rows = cleanPoints.map((label, index) => {
        const status = authority[index].status;
        // The stop seam sends an evidence offset for both `covered` and `partial`; both are therefore
        // detected. Preserve the richer status for the amber/green rail while keeping the binary count
        // aligned with the server verdict.
        const covered = status === 'covered' || status === 'partial';
        return {
            label,
            status,
            meaningVerified: authority[index].meaningVerified === true,
            covered,
            // The persisted stop-seam authority currently carries status only. Even when the weaker
            // presentation matcher reaches the same status, it may have selected a different span. Do
            // not attach a quote or timestamp that the terminal result cannot verify.
            coveredAtSec: null,
            quote: null,
        };
    });
    const coveredCount = rows.filter((row) => row.covered).length;
    const nextIndex = rows.findIndex((row) => !row.covered);
    return {
        rows,
        total: rows.length,
        coveredCount,
        ...summarizeVerifiedFocus(rows),
        nextIndex: nextIndex === -1 ? null : nextIndex,
        // Terminal attribution is withheld until the stop-seam authority carries exact evidence.
        coveredQuotes: [],
    };
}

/**
 * Split the transcript into sentence-ish segments and assign each an approximate start second from its
 * word position across the elapsed window. Deterministic; empty for empty text.
 */
export function segmentTranscript(text: string, elapsedSeconds: number): TranscriptSegment[] {
    const trimmed = (text ?? '').trim();
    if (!trimmed) return [];
    // Split on sentence terminators but keep the words; fall back to the whole text as one segment.
    const parts = trimmed.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    const totalWords = Math.max(1, trimmed.split(/\s+/).length);
    const elapsed = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0 ? elapsedSeconds : 0;
    let wordsBefore = 0;
    return parts.map((sentence) => {
        const startSec = Math.round((wordsBefore / totalWords) * elapsed);
        wordsBefore += Math.max(1, sentence.split(/\s+/).length);
        return { text: sentence, startSec };
    });
}

/**
 * Mark the transcript tokens that fall inside a covering phrase, so slot B can highlight coverage (purple
 * during / green after) instead of fillers. Matching is word-normalized and punctuation-tolerant; each
 * quote marks the FIRST contiguous run of tokens it matches. Unmatched quotes simply mark nothing — a
 * missed highlight is fine, a wrong one is not. `filler` is cleared so orange never competes with coverage.
 */
export function markCoveredTokens<T extends { text: string; filler?: boolean }>(
    tokens: T[],
    quotes: string[],
): (T & { covered?: boolean })[] {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9']+/g, '');
    const out = tokens.map((t) => ({ ...t, covered: false, filler: false }));
    const nonEmpty = out.map((t, i) => ({ w: norm(t.text), i })).filter((x) => x.w);

    for (const quote of quotes) {
        const qWords = quote.split(/\s+/).map(norm).filter(Boolean);
        if (qWords.length === 0) continue;
        for (let start = 0; start + qWords.length <= nonEmpty.length; start++) {
            let match = true;
            for (let k = 0; k < qWords.length; k++) {
                if (nonEmpty[start + k].w !== qWords[k]) { match = false; break; }
            }
            if (match) {
                const from = nonEmpty[start].i;
                const to = nonEmpty[start + qWords.length - 1].i;
                for (let j = from; j <= to; j++) out[j].covered = true;
                break;
            }
        }
    }
    return out;
}

/**
 * Derive the full Focus Points coverage read for the view. `latched` indices are forced covered so a tick
 * never regresses across renders.
 */
export function deriveFocusCoverage(
    points: string[],
    transcript: string,
    elapsedSeconds: number,
    /**
     * RESOLVED IN FAVOUR OF `main`'s Map (#1427's shipped latch), keeping #1421's `settled` flag.
     *
     * Both sides changed this signature for unrelated reasons. `main` strengthened the latch from a
     * Set of indices to a Map of the strongest observed status, so a transcript rewrite cannot erase a
     * partial match or turn a prior full match amber — strictly stronger, and it wins outright rather
     * than being blended. `settled` is #1421's and is orthogonal: it gates telemetry emission, and
     * dropping it would restore the O(updates x points) interim rows that made a readback unable to
     * tell a live read from the review verdict.
     */
    latched?: ReadonlyMap<number, FocusCoverageRow>,
    /**
     * Whether this evaluation is the SETTLED one — the review verdict — rather than a live interim read.
     *
     * The evaluator runs on every render of a growing transcript. Emitting from all of them produced
     * O(updates x points) rows that were shape-identical to the final verdict, so readback could not tell
     * an interim read from the result; and it marked `evaluation_complete` on the FIRST during-state
     * render, before `stop_intent`, which `markCompletionStage` then deduplicated permanently — leaving
     * every completion receipt out of order with recording time attributed to evaluation.
     *
     * Defaults to false so a caller that has not thought about it emits nothing, rather than emitting a
     * claim it did not mean to make.
     */
    settled = false,
    /** The take's finalized results, when the caller shows those instead of these rows: a settled read reports what is shown. */
    finalized?: Array<CoverageRailPoint & { meaningVerified?: boolean }> | null,
): FocusCoverage {
    const cleanPoints = (points ?? []).filter((p) => (p ?? '').trim() !== '');
    const total = cleanPoints.length;
    if (total === 0) {
        return { rows: [], total: 0, coveredCount: 0, verifiedDetected: null, verifiedCovered: null, nextIndex: null, coveredQuotes: [] };
    }

    const segments = segmentTranscript(transcript, elapsedSeconds);
    const briefPoints = cleanPoints.map((label, i) => ({ id: `fp-${i}`, label }));
    const { coverage } = computeObjectiveCoverage(briefPoints, segments, elapsedSeconds);

    const statusRank: Record<CoverageStatus, number> = { missing: 0, partial: 1, covered: 2 };
    const rows: FocusCoverageRow[] = coverage.map((c, i) => {
        // Live STT corrections may temporarily remove or weaken a match. Preserve the strongest status
        // actually observed in this take without converting partial evidence into a full detection.
        const current: FocusCoverageRow = {
            label: cleanPoints[i],
            status: c.status,
            meaningVerified: false, // this deriver is the keyword matcher, not NLI
            covered: c.status === 'covered' || c.status === 'partial',
            coveredAtSec: c.status === 'missing' ? null : (c.evidence?.timestampSec ?? null),
            quote: c.status === 'missing' ? null : (c.evidence?.quote ?? null),
        };
        const prior = latched?.get(i);
        // Contract (J3.b): a strictly stronger latched row is returned BY REFERENCE, never copied. SessionOverhaulView
        // relies on that identity to keep quote-less detection rows out of the transcript latch
        // (focusDetectionLatch.test.ts pins it).
        return prior && (prior.meaningVerified === true || statusRank[prior.status] > statusRank[current.status]) ? prior : current;
    });

    // #1259 F06/F14/F18 — emitted HERE, where the ratio, the thresholds and the keyword count are all
    // in scope. Downstream only the verdict survives, and the verdict is precisely what is disputed.
    // Only for the SETTLED evaluation: see `settled`.
    // The verdict reported is the one shown: the finalized result when there is one. If it cannot be used, no verdict is reported.
    const reported = finalized === undefined ? rows : applyFinalizedCoverageAuthority(null, cleanPoints, finalized)?.rows;
    if (settled && reported) emitCoverageEvaluation({
        pointsSupplied: (points ?? []).length,
        pointsEvaluated: total,
        coveredThreshold: COVERED_RATIO,
        partialThreshold: PARTIAL_RATIO,
        transcriptWordCount: countWords(transcript),
        observations: coverage.map((c, i) => ({
            position: i,
            matchRatio: typeof c.matchRatio === 'number' ? c.matchRatio : 0,
            // Zero keywords means this point could never match anything the user said.
            keywordCount: extractKeywords(briefPoints[i].label).length,
            verdict: reported[i].status,
            latched: finalized === undefined && (latched?.has(i) ?? false),
            meaningVerified: isMeaningVerifiedFocusRow(reported[i]),
        })),
    });

    // #1259 F16 / #1258 item 5 (PM 6216341052) — `evaluation_complete` is NOT marked here. A render is presentation, not
    // the take's authoritative Focus evaluation, and it can land after `session_saved`. The stage is produced by the
    // controller at the successful, owned Focus finalization (`finalizeObjectiveAndGateProgress`), before the save marker.

    const coveredCount = rows.filter((r) => r.covered).length;
    const nextIndex = rows.findIndex((r) => !r.covered);
    const coveredQuotes = rows.filter(isMeaningVerifiedFocusRow).map((r) => r.quote).filter((q): q is string => Boolean(q));

    return {
        rows,
        total,
        coveredCount,
        ...summarizeVerifiedFocus(rows),
        nextIndex: nextIndex === -1 ? null : nextIndex,
        coveredQuotes,
    };
}
// #1046 reviewer truthfulness: the former deriveMissedReason ("you spent Ns on point X — the time went
// there") was removed. The local keyword engine measures keyword evidence + timestamps, NOT causal time
// allocation, so that sentence overclaimed. An undetected point now simply reads "Not detected" with an
// action for the retry (see FocusPointsRail).

const DETECTION_RANK: Record<CoverageStatus, number> = { missing: 0, partial: 1, covered: 2 };

/**
 * J3.b overlap marker pass. Scores each NEW detection text (the engine's re-decode of two live pieces) with the same
 * matcher, alone, and latches the strongest status per point into `detectionLatch`. A detection row carries no quote and
 * no time, so nothing from the detection text can be highlighted, quoted or shown; only the status reaches the rail.
 * Returns how many texts have now been consumed. Never emits telemetry (settled is always false here).
 */
export function latchDetectionCoverage(
    points: string[],
    detectionTexts: readonly string[],
    consumed: number,
    detectionLatch: Map<number, FocusCoverageRow>,
): number {
    for (let k = Math.max(0, consumed); k < detectionTexts.length; k++) {
        const read = deriveFocusCoverage(points, detectionTexts[k] ?? '', 0, undefined, false);
        read.rows.forEach((row, i) => {
            if (row.status === 'missing') return;
            const prior = detectionLatch.get(i);
            if (prior && (prior.meaningVerified === true || DETECTION_RANK[prior.status] >= DETECTION_RANK[row.status])) return;
            detectionLatch.set(i, { label: row.label, status: row.status, meaningVerified: false, covered: row.covered, coveredAtSec: null, quote: null });
        });
    }
    return detectionTexts.length;
}

/** The live latch to score with during a take: the transcript latch, raised by any strictly stronger detection status. */
export function mergeDetectionLatch(
    transcriptLatch: ReadonlyMap<number, FocusCoverageRow>,
    detectionLatch: ReadonlyMap<number, FocusCoverageRow>,
): Map<number, FocusCoverageRow> {
    const merged = new Map(transcriptLatch);
    detectionLatch.forEach((row, i) => {
        const prior = merged.get(i);
        if (!prior || (row.meaningVerified === true && prior.meaningVerified !== true)
            || (prior.meaningVerified !== true && DETECTION_RANK[row.status] > DETECTION_RANK[prior.status])
            || (row.meaningVerified === true && prior.meaningVerified === true && DETECTION_RANK[row.status] > DETECTION_RANK[prior.status])) merged.set(i, row);
    });
    return merged;
}
