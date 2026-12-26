/**
 * #1258 G20 — ONE saved review, read for the Session page after Stop and for the Analytics session detail.
 *
 * Read-only. `get-ai-suggestions` generates the review once, after Stop, and saves it on the session row
 * (`sessions.ai_suggestions`). This reads that row and the session's saved Focus Points results under the existing
 * per-user RLS and writes nothing. It NEVER calls `get-ai-suggestions`: opening or reloading Analytics never
 * regenerates the review, resends the transcript or spends coaching quota (runbook v12).
 *
 * The product follows the SESSION, never the page, and is never inferred from an ABSENCE (#1535 Codex P2): the durable
 * `sessions.product` marker (#1537, written at creation) decides, and a failed Focus results read never overrides it
 * (PM RETURN 5849471237): a marked Focus take whose results can't be read stays Focus Points with a retryable read
 * error, and a marked Open Mic take stays Open Mic. A row without the marker (created before it) is Focus Points only
 * when a durable Focus row exists (`objective_session` or `objective_source_recording`), and is otherwise `unknown` —
 * never guessed as Open Mic.
 * The review ages out with the transcript (migration 20260810120000), so an expired row says so.
 */
import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';
import { readSavedReview, savedReviewVersion, type SavedReview } from '@/components/practice/lastSessionFix';
import { loadSavedFocusPointsCoverage, type SavedFocusBrief } from '@/services/objective/savedFocusPointsCoverage';
import { focusPointsEvidence, openMicEvidence } from './sessionEvidence';
import { savedFocusReview, type FocusMeaningReview } from './focusMeaningReview';
import { focusNextAction, openMicNextAction, type SavedNextAction } from './savedNextAction';

/** Shown for a Focus Points take whose point results were not saved (the marker or a source row proves it was Focus). */
export const FOCUS_RESULTS_NOT_SAVED = 'Focus Points results weren’t saved for this take.';

export type SavedCoaching =
    | { kind: 'review'; review: SavedReview }
    | { kind: 'expired' }
    | { kind: 'none' }
    | { kind: 'error' }
    /**
     * #1538 (Codex P1 r4117321439, PM 5860714332): a Focus Points take whose stored pair is the generic
     * `gemini_coaching_v1` (written before Focus-aware coaching). It is not shown as this take's Focus review; Analytics
     * stays read-only and never regenerates it.
     */
    | { kind: 'unverified' };

export interface SavedSessionReview {
    coaching: SavedCoaching;
    /** `unknown` when no durable authority says which product this was, or a read failed. */
    product: 'open_mic' | 'focus_points' | 'unknown';
    /** "From this session" lines; empty when nothing truthful was saved. */
    evidence: string[];
    /**
     * A Focus take whose saved results say the meaning check decided every point: what the review said after Stop, for a reopened
     * take. The page right after Stop reads the check that finished there instead, so it takes `neutralEvidence`, never these findings.
     */
    focusReview?: FocusMeaningReview;
    neutralEvidence?: string[];
    /** The saved point set (brief + labels in order), for the practice action on a Focus Points session. */
    focusBrief: SavedFocusBrief | null;
    focusPoints: string[];
    /** The session row this review was actually read from (equal to the requested id); absent when that is unproven. */
    loadedSessionId?: string;
    /** A marked Focus Points take whose saved results couldn't be read: its point set is unknown until a re-read. */
    focusReadFailed?: true;
    /**
     * #1577 Codex P2 4236239714: the Focus take has at least one persisted evidence row — the coaching function's own
     * readiness rule (points AND evidence), so a coaching retry is offered only when it can be served.
     */
    focusEvidenceSaved?: boolean;
    /** #1535 (Codex P2 r4116859975): the saved review ITSELF could not be read — retryable, never a product choice. */
    reviewReadFailed?: true;
    /**
     * R3 #2176: this take's ONE saved, measurable next action (`savedNextAction.ts`): its pace cue on Open Mic, its missed points
     * on Focus Points. Present only with `loadedSessionId` (the row read is provably this take); absent when there is no
     * measurable action to take, never inferred.
     */
    nextAction?: SavedNextAction;
    /** PO 2026-12-26: this take's kept transcript is longer than coaching reads, so its coaching used only the first part. */
    coachedFirstPartOnly?: true;
}

/** How much of a transcript the coaching function reads (`MAX_TRANSCRIPT_CHARS` in get-ai-suggestions; a test holds them equal). */
export const COACHING_TRANSCRIPT_CHARS = 8000;

/**
 * AHT-01 Option 1 (review RETURN on 7a4d8f4e): the saved review names the session it was ACTUALLY read from. The row's own
 * `id` is selected, and `loadedSessionId` is set only when that id equals the requested session and the read succeeded, so a
 * rendered card can positively prove whose saved review it is (absent = unproven, never inferred from the request).
 */
export async function loadSavedSessionReview(sessionId: string): Promise<SavedSessionReview> {
    const seen: Seen = {};
    const value = await readSavedSessionReview(sessionId, seen);
    if (value.reviewReadFailed || seen.rowId !== sessionId) return value;
    return { ...value, loadedSessionId: sessionId, ...(seen.nextAction ? { nextAction: seen.nextAction } : {}),
        ...(seen.firstPartOnly ? { coachedFirstPartOnly: true as const } : {}) };
}

/** What the read saw of the row itself: its id, the mode-relevant action its own saved values give, and whether it is too long to coach whole. */
type Seen = { rowId?: unknown; nextAction?: SavedNextAction | null; firstPartOnly?: boolean };

async function readSavedSessionReview(sessionId: string, seen: Seen): Promise<SavedSessionReview> {
    const failed: SavedSessionReview = {
        coaching: { kind: 'error' }, product: 'unknown', evidence: [], focusBrief: null, focusPoints: [], reviewReadFailed: true,
    };
    try {
        const supabase = getSupabaseClient();
        const readRow = (columns: string) => supabase.from('sessions').select(columns).eq('id', sessionId).maybeSingle();
        const [first, focus] = await Promise.all([
            readRow('id, ai_suggestions, transcript, transcript_state, next_action_signal, duration, product'),
            loadSavedFocusPointsCoverage(sessionId),
        ]);
        // Before the marker migration is applied the column does not exist: read the row without it (legacy NULL).
        const missingColumn = (e: { code?: string; message?: string } | null) =>
            Boolean(e && (e.code === '42703' || e.code === 'PGRST204' || /product/.test(e.message ?? '')));
        const { data, error } = first.error && missingColumn(first.error as { code?: string; message?: string })
            ? await readRow('id, ai_suggestions, transcript, transcript_state, next_action_signal, duration')
            : first;
        if (error) {
            logger.warn({ error }, '[savedSessionReview] session read failed');
            return failed;
        }
        const row = data as {
            id?: unknown; ai_suggestions?: unknown; transcript?: unknown; transcript_state?: unknown; next_action_signal?: unknown; duration?: unknown; product?: unknown;
        } | null;
        if (!row) return failed;
        seen.rowId = row.id;
        // Only the length is used; the text goes no further than this line.
        seen.firstPartOnly = row.transcript_state === 'available' && typeof row.transcript === 'string' && row.transcript.length > COACHING_TRANSCRIPT_CHARS;

        const review = readSavedReview(row.ai_suggestions);
        const coaching: SavedCoaching = review
            ? { kind: 'review', review }
            : row.transcript_state === 'expired'
                ? { kind: 'expired' }
                // A stored value that fails the contract is not a review, and not "none" either.
                : row.ai_suggestions !== null && row.ai_suggestions !== undefined
                    ? { kind: 'error' }
                    : { kind: 'none' };

        // #1538: the coaching a FOCUS take may show — its stored generic v1 pair is unverified, never Focus coaching.
        const focusCoaching: SavedCoaching = coaching.kind === 'review' && savedReviewVersion(row.ai_suggestions) === 'gemini_coaching_v1'
            ? { kind: 'unverified' }
            : coaching;
        const duration = typeof row.duration === 'number' ? row.duration : null;
        const marker = row.product === 'open_mic' || row.product === 'focus_points' ? row.product : null;
        const unknown: SavedSessionReview = { coaching, product: 'unknown', evidence: [], focusBrief: null, focusPoints: [] };
        // A Focus Points take whose point results were not saved: truthful, and its practice action opens Focus setup
        // (no brief to restore) — never Open Mic, never a cleared brief.
        const focusWithoutResults: SavedSessionReview = {
            coaching: focusCoaching, product: 'focus_points', evidence: [FOCUS_RESULTS_NOT_SAVED], focusBrief: null, focusPoints: []
        };

        // The stored marker is the product identity; a failed Focus results read never erases it.
        if (marker === 'open_mic') {
            seen.nextAction = openMicNextAction(row.next_action_signal);
            return { coaching, product: 'open_mic', evidence: openMicEvidence(row.next_action_signal), focusBrief: null, focusPoints: [] };
        }
        if (focus.kind === 'coverage') {
            seen.nextAction = focusNextAction(focus.points);
            const focusReview = savedFocusReview(focus.points);
            // One result for the whole take: unless the meaning check decided every point, none is listed as a finding.
            const neutralEvidence = focusPointsEvidence(focus.points.map((p) => ({ ...p, meaningVerified: false })), duration);
            return {
                coaching: focusCoaching, product: 'focus_points', evidence: focusReview ? focusPointsEvidence(focus.points, duration) : neutralEvidence,
                focusBrief: focus.brief, focusPoints: focus.points.map((p) => p.label),
                ...(focusReview ? { focusReview, neutralEvidence } : {}),
                // #1535 Codex P2 r4116626850: the results render, but the point set failed to READ — the practice action
                // re-reads (the same retry/no-launch state as a failed results read), never generic Focus setup.
                ...(focus.briefReadFailed ? { focusReadFailed: true as const } : {}),
                focusEvidenceSaved: (focus.evidenceRows ?? 0) > 0,
            };
        }
        if (marker === 'focus_points') {
            return focus.kind === 'error'
                ? { coaching: focusCoaching, product: 'focus_points', evidence: [], focusBrief: null, focusPoints: [], focusReadFailed: true }
                : focusWithoutResults;
        }
        if (focus.kind === 'error') return unknown; // legacy row: no evidence rather than the wrong kind

        // Legacy row (no marker): only a durable Focus row may say Focus Points; absence proves nothing.
        const { data: source, error: sourceError } = await supabase
            .from('objective_source_recording')
            .select('session_id')
            .eq('session_id', sessionId)
            .maybeSingle();
        if (sourceError) {
            logger.warn({ error: sourceError }, '[savedSessionReview] source-recording read failed');
            return unknown;
        }
        return source ? focusWithoutResults : unknown;
    } catch (err) {
        logger.warn({ err }, '[savedSessionReview] read threw');
        return failed;
    }
}
