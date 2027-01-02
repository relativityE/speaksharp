import { FILLER_METHOD_DIFFERS, PACE_METHOD_DIFFERS, compareCountedFillers, countedFillerRepeat } from './countedFillers';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { hasCompleteEligibleProgressEvidence, PROGRESS_FORMULA_VERSION } from './buildProgressEvaluation';
import { paceGoalForCue, type StructuredTarget } from './progressPresentation';
import { judgedSilencePercent } from '@/contracts/pausePractice';
import { pauseInstruction } from '@/services/review/savedNextAction';
import { validateNextActionSignal } from '@/contracts/nextActionSignal';
import type { ProgressAttemptView, RepeatResultView } from './loadSessionProgress';
import { isRepeatPaceComparisonEnabled } from '@/config/repeatPaceComparison';
import { hasValidPauseEvidence } from '@/utils/metricValidity';
import { pauseDenominatorSeconds } from '@/contracts/pauseMethod';
import { pacesShareMethod, pausesShareMethod } from './pauseComparison';
import { comparePace, PACE_LENGTH_RATIO, type PaceTake, type RepeatPaceComparison } from './repeatPaceComparison';

/**
 * Outcome 4, first increment — "the repeat shows what it repeated".
 *
 * When this session is the practice take that resolved a linked repeat, the server stored it as the attempt's
 * `practice_session_id` (`advance_recommendation_attempt`, 20260731130000). Only a RESOLVED attempt carries it: a
 * `completed` or `not_comparable` one. A pending attempt has none yet, and an abandoned one never gets one, so neither
 * makes this session a repeat.
 *
 *   - `none`: this session is not a linked repeat (or the link cannot be identified unambiguously) — show nothing;
 *   - `error`: a read failed — never shown as "not a repeat"; the caller offers a retry;
 *   - `repeat`: the original session, the stored target and outcome, and (completed only) the stored before → after
 *     under the same guards `loadRepeatResult` applies on the original session's Progress. A completed attempt whose
 *     next-comparable session is not THIS session never shows values: they would describe another take.
 *
 * AHT-01 hold: `loadSessionProgress.ts` and `ProgressPanel.tsx` are the files AHT-01's numeric check reads and pins by
 * git blob, so they stay byte-identical until that run is done. The pair guards and the value derivation below mirror
 * `loadRepeatResult` / `metricValue` there, and `loadRepeatOrigin.test.ts` runs both readers over the same rows so any
 * drift fails. Folding the two into one exported helper is the follow-up once AHT-01 has run.
 */
export type RepeatOriginView =
    | { status: 'none'; sessionId: string }
    | { status: 'error'; sessionId: string }
    | {
        status: 'repeat';
        sessionId: string;
        originalSessionId: string;
        /** The original session's stored `created_at`; null when it is missing or not a valid timestamp. */
        originalCreatedAt: string | null;
        target: StructuredTarget;
        lifecycle: 'completed' | 'not_comparable';
        outcome: ProgressAttemptView['outcome'];
        /** Present only for a `completed` attempt. */
        repeatResult: RepeatResultView | null;
        comparisons?: RepeatDeliveryComparisons;
        /** The original's coaching tip as it stood when Practice again was pressed (outcome 4 D2). Never measured. */
        tip: PractisedTipView;
        /**
         * Open Mic repeat pace comparison (`repeatPaceComparison.ts`). Present ONLY when that flag is on; with the flag
         * off the key is absent and no extra read is made, so today's view is unchanged.
         */
        pace?: RepeatPaceComparison;
        /**
         * #1265: the pace goal the ORIGINAL take's saved cue (next_action_signal) gave the person, when it gave one. Absent
         * for an on-track, filler or baseline cue, and for a legacy take with no saved cue. Only this can back a claim
         * that the repeat met "the goal you were given".
         */
        originalPaceGoal?: 'decrease' | 'increase';
        /** PO 2027-01-01: the original take's stored instruction was its pause step. `silencePercent` is this repeat's own, null when it can't be judged. */
        pauseGoal?: { silencePercent: number | null };
    };

/**
 * `saved`: the server snapshotted the tip onto the attempt. `not_saved`: the attempt carries none (no valid review,
 * recorded before the snapshot existed, or cleared by retention). `unavailable`: this database has no snapshot column
 * yet, so nothing is said about a tip.
 */
export type PractisedTipView =
    | { status: 'saved'; text: string }
    | { status: 'not_saved' }
    | { status: 'unavailable' };

interface OriginAttemptRow {
    id: string;
    user_id: string;
    recommendation_id: string;
    lifecycle: ProgressAttemptView['lifecycle'];
    outcome: ProgressAttemptView['outcome'];
    practice_session_id: string | null;
    next_comparable_session_id: string | null;
    practised_tip?: unknown;
}

interface OriginRecommendationRow {
    id: string;
    user_id: string;
    source_session_id: string;
    target_metric: StructuredTarget['metric'];
    target_direction: StructuredTarget['direction'];
    target_value: number;
    target_units: string;
    shown_text: string;
    source_metric_value: number | null;
}

type ComparisonValues = { before: number; after: number };
/** PO/Sam 2026-12-24: measured delivery only. Legacy clarity is not compared; each is null when either take lacks it. */
export interface RepeatDeliveryComparisons {
    /** Words per minute. */
    pace: ComparisonValues | null;
    /** um, uh, ah and "you know" per 100 words. */
    countedFillers: ComparisonValues | null;
    /** #1818: `countedFillers` is null because the two takes counted fillers in different ways. */
    fillerMethodDiffers?: true;
    /** Criterion 6: `pace` is null because it was measured over different parts of the two takes. */
    paceMethodDiffers?: true;
    extendedPausesPerMinute: ComparisonValues | null;
}

/** The persisted evaluation columns the pair guards read (same names as `loadSessionProgress`'s EVAL_FIELDS). */
interface OriginEvalRow {
    session_id: string;
    eligible: boolean;
    clarity_raw: number | null;
    duration_seconds?: number | string | null;
    filler_count: number | null;
    error_marker_count: number | null;
    wpm: number | null;
    word_count: number | null;
    cohort_key: string | null;
}

const EVAL_FIELDS = 'session_id, user_id, eligible, clarity_raw, duration_seconds, filler_count, error_marker_count, wpm, word_count, cohort_key';
const RECOMMENDATION_FIELDS = 'id, user_id, source_session_id, target_metric, target_direction, target_value, target_units, shown_text, source_metric_value';

/** Pace comparison reads: each take's persisted evaluation and its product marker (owner-scoped, both takes at once). */
const PACE_EVAL_FIELDS = 'session_id, user_id, eligible, exclusion_reasons, duration_seconds, wpm, cohort_key';
const PACE_SESSION_FIELDS = 'id, user_id, product, pause_metrics';

const ATTEMPT_FIELDS = 'id, user_id, recommendation_id, lifecycle, outcome, practice_session_id, next_comparable_session_id';
/** Mirrors the server's `prec_att_practised_tip_shape` bound. */
const MAX_TIP_CHARS = 4000;
const RESOLVED_LIFECYCLES = ['completed', 'not_comparable'] as const;
const METRICS: ReadonlyArray<StructuredTarget['metric']> = ['filler_rate', 'pace', 'clear_delivery'];
const DIRECTIONS: ReadonlyArray<StructuredTarget['direction']> = ['decrease', 'increase', 'maintain'];

/** Read only this owner's persisted attempt for this exact session. Client history/order is never link authority. */
export async function loadRepeatOrigin(sessionId: string, userId: string): Promise<RepeatOriginView> {
    const none: RepeatOriginView = { status: 'none', sessionId };
    const failed: RepeatOriginView = { status: 'error', sessionId };
    if (!sessionId || !userId) return none;
    const supabase = getSupabaseClient();

    const readAttempts = (fields: string) => supabase
        .from('progress_recommendation_attempts')
        .select(fields)
        .eq('practice_session_id', sessionId)
        .eq('user_id', userId)
        .in('lifecycle', [...RESOLVED_LIFECYCLES]);
    // Until the D2 migration is applied the column does not exist; read without it rather than failing the block.
    let tipColumn = true;
    let { data: attemptData, error: attemptError } = await readAttempts(`${ATTEMPT_FIELDS}, practised_tip`);
    if (attemptError && isMissingTipColumn(attemptError)) {
        tipColumn = false;
        ({ data: attemptData, error: attemptError } = await readAttempts(ATTEMPT_FIELDS));
    }
    if (attemptError || !Array.isArray(attemptData)) return failed;
    // RLS already limits reads to the owner; the row checks repeat every filter so a wider read can never match.
    const attempts = (attemptData as unknown as OriginAttemptRow[]).filter((row) => row.user_id === userId
        && row.practice_session_id === sessionId
        && (RESOLVED_LIFECYCLES as readonly string[]).includes(row.lifecycle));
    // One take resolves one attempt. Two attempts naming the same take cannot say which original it repeated.
    if (attempts.length !== 1) return none;
    const attempt = attempts[0];

    const { data: recData, error: recError } = await supabase
        .from('progress_recommendations')
        .select(RECOMMENDATION_FIELDS)
        .eq('id', attempt.recommendation_id)
        .eq('formula_version', PROGRESS_FORMULA_VERSION)
        .maybeSingle();
    if (recError) return failed;
    const recommendation = (recData as OriginRecommendationRow | null) ?? null;
    if (!recommendation
        || recommendation.id !== attempt.recommendation_id
        || recommendation.user_id !== userId
        || !recommendation.source_session_id
        || recommendation.source_session_id === sessionId
        || !METRICS.includes(recommendation.target_metric)
        || !DIRECTIONS.includes(recommendation.target_direction)
        || !Number.isFinite(recommendation.target_value)
        || typeof recommendation.target_units !== 'string'
        || recommendation.target_units.trim().length === 0
        || typeof recommendation.shown_text !== 'string'
        || recommendation.shown_text.trim().length === 0) return none;
    const originalSessionId = recommendation.source_session_id;

    // Read the two exact, owner-scoped session rows together. No extra pause request on a repeat.
    const { data: sessionData, error: originalError } = await supabase
        .from('sessions')
        .select('id, created_at, user_id, status, product, pause_metrics, filler_counts, next_action_signal, wpm, duration')
        .eq('user_id', userId).in('id', [originalSessionId, sessionId]);
    if (originalError || !Array.isArray(sessionData)) return failed;
    const sessionRows = sessionData as unknown as RepeatSessionRow[];
    const original = exactSession(sessionRows, userId, originalSessionId);
    // The original is the attempt's own parent (cascade-deleted with it), so a missing row is not a repeat we can link.
    if (!original) return none;
    const originalCreatedAt = typeof original.created_at === 'string' && Number.isFinite(Date.parse(original.created_at))
        ? original.created_at : null;

    const target: StructuredTarget = {
        metric: recommendation.target_metric,
        direction: recommendation.target_direction,
        targetValue: recommendation.target_value,
        units: recommendation.target_units,
    };
    const originalPaceGoal = savedPaceGoal(original.next_action_signal);
    const repeatRow = exactSession(sessionRows, userId, sessionId);
    // Only the words stored when the original was saved prove the step was given; its row alone would credit takes from before the step existed.
    const gavePauseGoal = target.metric === 'clear_delivery' && recommendation.shown_text === pauseInstruction(original);
    const base = {
        status: 'repeat' as const, sessionId, originalSessionId, originalCreatedAt, target,
        ...(originalPaceGoal ? { originalPaceGoal } : {}),
        ...(gavePauseGoal ? { pauseGoal: { silencePercent: repeatRow ? judgedSilencePercent(repeatRow) : null } } : {}),
        outcome: attempt.outcome,
        tip: tipColumn ? practisedTip(attempt.practised_tip) : { status: 'unavailable' as const },
    };
    const withPace = async <T extends object>(view: T): Promise<T | (T & { pace: RepeatPaceComparison })> =>
        isRepeatPaceComparisonEnabled()
            ? { ...view, pace: await loadPaceComparison(supabase, userId, originalSessionId, sessionId) }
            : view;
    if (attempt.lifecycle === 'not_comparable') return withPace({ ...base, lifecycle: 'not_comparable' as const, repeatResult: null });

    const completed = await completedRepeatResult(supabase, userId, sessionId, originalSessionId, recommendation, attempt, sessionRows);
    return withPace({ ...base, lifecycle: 'completed' as const, ...completed });
}

interface PaceEvalRow {
    session_id: string;
    user_id: string;
    eligible: boolean;
    exclusion_reasons: unknown;
    duration_seconds: number | string | null;
    wpm: number | null;
    cohort_key: string | null;
}

interface PaceSessionRow {
    id: string;
    user_id: string;
    product: string | null;
    pause_metrics?: unknown;
}

const finiteNumber = (value: unknown): number | null => {
    const n = typeof value === 'string' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/**
 * Both takes' evaluations (same formula version) and product markers, read for this owner only. Any read error, or a
 * take without exactly one row of each, is `unavailable`: pace is then not mentioned, and the rest of the block stands.
 */
async function loadPaceComparison(
    supabase: ReturnType<typeof getSupabaseClient>,
    userId: string,
    originalSessionId: string,
    sessionId: string,
): Promise<RepeatPaceComparison> {
    const unavailable: RepeatPaceComparison = { status: 'unavailable' };
    const ids = [originalSessionId, sessionId];
    try {
        const [evaluations, sessions] = await Promise.all([
            supabase.from('session_progress_evaluations').select(PACE_EVAL_FIELDS)
                .eq('formula_version', PROGRESS_FORMULA_VERSION).eq('user_id', userId).in('session_id', ids),
            supabase.from('sessions').select(PACE_SESSION_FIELDS).eq('user_id', userId).in('id', ids),
        ]);
        if (evaluations.error || sessions.error || !Array.isArray(evaluations.data) || !Array.isArray(sessions.data)) return unavailable;
        const evalRows = (evaluations.data as unknown as PaceEvalRow[]).filter((row) => row.user_id === userId);
        const sessionRows = (sessions.data as unknown as PaceSessionRow[]).filter((row) => row.user_id === userId);
        const take = (id: string): PaceTake | null => {
            const ev = evalRows.filter((row) => row.session_id === id);
            const session = sessionRows.filter((row) => row.id === id);
            if (ev.length !== 1 || session.length !== 1) return null;
            return {
                product: typeof session[0].product === 'string' ? session[0].product : null,
                eligible: ev[0].eligible === true,
                exclusionReasons: Array.isArray(ev[0].exclusion_reasons)
                    ? (ev[0].exclusion_reasons as unknown[]).filter((r): r is string => typeof r === 'string') : [],
                durationSeconds: finiteNumber(ev[0].duration_seconds),
                wpm: finiteNumber(ev[0].wpm),
                cohortKey: typeof ev[0].cohort_key === 'string' ? ev[0].cohort_key : null,
                measurements: session[0].pause_metrics,
            };
        };
        return comparePace(take(originalSessionId), take(sessionId));
    } catch {
        return unavailable;
    }
}

function isMissingTipColumn(error: unknown): boolean {
    const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
    return (code === '42703' || code === 'PGRST204') && typeof message === 'string' && message.includes('practised_tip');
}

function practisedTip(value: unknown): PractisedTipView {
    if (typeof value !== 'string') return { status: 'not_saved' };
    const text = value.trim();
    return text.length > 0 && text.length <= MAX_TIP_CHARS ? { status: 'saved', text } : { status: 'not_saved' };
}

/** The server's derivation of a session's value for the recommendation metric (`advance_recommendation_attempt`). */
function metricValue(row: OriginEvalRow, metric: StructuredTarget['metric']): number | null {
    const value = metric === 'filler_rate'
        ? (Number.isInteger(row.word_count) && (row.word_count as number) > 0
            && Number.isInteger(row.filler_count) && (row.filler_count as number) >= 0
            ? ((row.filler_count as number) / (row.word_count as number)) * 100 : null)
        : metric === 'pace' ? row.wpm
            : row.clarity_raw;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const completeEvidence = (row: OriginEvalRow): boolean => hasCompleteEligibleProgressEvidence({
    eligible: row.eligible, wordCount: row.word_count ?? 0, clarityRaw: row.clarity_raw, fillerCount: row.filler_count,
    errorMarkerCount: row.error_marker_count, wpm: row.wpm,
});

/**
 * Compare only observed pause measurements for the exact, completed linked pair.
 * Older Private takes may carry the all-zero default without any audio frames. A measured short
 * pause still supports a true zero for long pauses; an all-zero/default snapshot supports no claim.
 */
type RepeatSessionRow = {
    id: string; user_id: string; created_at: string | null;
    status?: string | null; product?: string | null; pause_metrics?: unknown; filler_counts?: unknown; next_action_signal?: unknown; wpm?: unknown; duration?: unknown;
};

/** The pace goal a saved cue gave, read through the strict cue contract; anything else gave none. */
function savedPaceGoal(raw: unknown): 'decrease' | 'increase' | null {
    const cue = validateNextActionSignal(raw);
    if (!cue.ok) return null;
    const goal = paceGoalForCue(cue.value);
    return goal && (goal.target.direction === 'decrease' || goal.target.direction === 'increase') ? goal.target.direction : null;
}

function exactSession(rows: RepeatSessionRow[], userId: string, id: string): RepeatSessionRow | null {
    const matches = rows.filter(row => row.id === id);
    return matches.length === 1 && matches[0].user_id === userId ? matches[0] : null;
}

function compareExtendedPauseRates(
    rows: RepeatSessionRow[], userId: string, source: OriginEvalRow, next: OriginEvalRow,
): ComparisonValues | null {
    const beforeSeconds = finiteNumber(source.duration_seconds);
    const afterSeconds = finiteNumber(next.duration_seconds);
    if (beforeSeconds === null || afterSeconds === null || beforeSeconds <= 0 || afterSeconds <= 0) return null;
    const ratio = afterSeconds / beforeSeconds;
    if (ratio < PACE_LENGTH_RATIO.MIN || ratio > PACE_LENGTH_RATIO.MAX) return null;
    const original = exactSession(rows, userId, source.session_id);
    const repeat = exactSession(rows, userId, next.session_id);
    if (original?.status !== 'completed' || repeat?.status !== 'completed'
        || !original.product || original.product !== repeat.product) return null;
    const measured = (snapshot: unknown, seconds: number): number | null => {
        if (!hasValidPauseEvidence(snapshot)) return null;
        const { silencePercentage, transitionPauses, extendedPauses, longestPause } = snapshot as Record<string, number>;
        if (silencePercentage < 0 || silencePercentage > 100 || !Number.isSafeInteger(transitionPauses) || transitionPauses < 0
            || !Number.isSafeInteger(extendedPauses) || extendedPauses < 0 || longestPause <= 0 || longestPause > seconds
            || transitionPauses + extendedPauses <= 0) return null;
        const measuredOver = pauseDenominatorSeconds(snapshot, seconds);
        return measuredOver === null ? null : 60 * extendedPauses / measuredOver;
    };
    // Criterion 6: long pauses are set side by side only when both takes' pauses were measured the same way. The repeat link stays.
    if (!pausesShareMethod({ pause_metrics: original.pause_metrics, duration: beforeSeconds }, { pause_metrics: repeat.pause_metrics, duration: afterSeconds })) return null;
    const before = measured(original.pause_metrics, beforeSeconds);
    const after = measured(repeat.pause_metrics, afterSeconds);
    return before === null || after === null ? null : { before, after };
}

/**
 * The stored before → after for a completed attempt, only when its persisted next-comparable session is THIS session.
 * `before` is the recommendation's persisted `source_metric_value`; `after` is derived from this session's evaluation
 * for the same formula version, eligible, complete, and in the original session's cohort. Any read error or failed
 * guard is `unavailable` — never a zero, never another session.
 */
async function completedRepeatResult(
    supabase: ReturnType<typeof getSupabaseClient>,
    userId: string,
    sessionId: string,
    originalSessionId: string,
    recommendation: OriginRecommendationRow,
    attempt: OriginAttemptRow,
    sessionRows: RepeatSessionRow[],
): Promise<{ repeatResult: RepeatResultView; comparisons?: RepeatDeliveryComparisons }> {
    const unavailable = { repeatResult: { status: 'unavailable' as const } };
    const before = recommendation.source_metric_value;
    if (attempt.outcome !== 'moved' && attempt.outcome !== 'did_not_move') return unavailable;
    if (attempt.next_comparable_session_id !== sessionId || sessionId === originalSessionId) return unavailable;
    if (typeof before !== 'number' || !Number.isFinite(before)) return unavailable;
    const { data, error } = await supabase
        .from('session_progress_evaluations')
        .select(EVAL_FIELDS)
        .eq('formula_version', PROGRESS_FORMULA_VERSION)
        .eq('user_id', userId).in('session_id', [originalSessionId, sessionId]);
    if (error || !Array.isArray(data)) return unavailable;
    const rows = (data as (OriginEvalRow & { user_id: string })[]).filter(row => row.user_id === userId);
    const only = (id: string): OriginEvalRow | null => {
        const matches = rows.filter((row) => row.session_id === id);
        return matches.length === 1 ? matches[0] : null;
    };
    const source = only(originalSessionId);
    const next = only(sessionId);
    // The original's own Progress shows no comparison at all over incomplete evidence, so neither does its repeat.
    if (!source || !completeEvidence(source) || !source.cohort_key) return unavailable;
    if (!next || !next.eligible || next.cohort_key !== source.cohort_key) return unavailable;
    // Parity with opening this session's own Progress: evidence the normal loader calls incomplete is never shown here.
    if (!completeEvidence(next)) return unavailable;
    const after = metricValue(next, recommendation.target_metric);
    if (after === null) return unavailable;
    const originalRow = exactSession(sessionRows, userId, originalSessionId), repeatRow = exactSession(sessionRows, userId, sessionId);
    const originalFillers = { fillerCounts: originalRow?.filler_counts, words: source.word_count, measurements: originalRow?.pause_metrics };
    const repeatFillers = { fillerCounts: repeatRow?.filler_counts, words: next.word_count, measurements: repeatRow?.pause_metrics };
    const methodDiffers = Boolean(originalRow && repeatRow) && !sameFillerMethod(originalFillers.measurements, repeatFillers.measurements);
    // A take that could not be read says nothing about how its pace was measured.
    const paceShared = Boolean(originalRow && repeatRow) && pacesShareMethod({ pause_metrics: originalRow?.pause_metrics, duration: finiteNumber(source.duration_seconds) },
        { pause_metrics: repeatRow?.pause_metrics, duration: finiteNumber(next.duration_seconds) });
    const paceBefore = metricValue(source, 'pace');
    const paceAfter = metricValue(next, 'pace');
    const comparisons: RepeatDeliveryComparisons = {
        pace: paceShared && paceBefore !== null && paceAfter !== null && paceBefore > 0 && paceAfter > 0 ? { before: paceBefore, after: paceAfter } : null,
        countedFillers: compareCountedFillers(originalFillers, repeatFillers),
        ...(methodDiffers ? { fillerMethodDiffers: true as const } : {}),
        ...(originalRow && repeatRow && !paceShared ? { paceMethodDiffers: true as const } : {}),
        extendedPausesPerMinute: compareExtendedPauseRates(sessionRows, userId, source, next),
    };
    return {
        repeatResult: recommendation.target_metric === 'filler_rate'
            ? (originalRow && repeatRow ? countedFillerRepeat(recommendation, { before, after }, originalFillers, repeatFillers) : { status: 'unavailable' as const, legacyConflict: true as const })
            // The legacy clarity score counts fillers too.
            : recommendation.target_metric === 'clear_delivery' && (methodDiffers || !originalRow || !repeatRow)
                ? (methodDiffers ? FILLER_METHOD_DIFFERS : { status: 'unavailable' as const })
                // Pace, and the delivery score that counts it.
                : !paceShared ? (originalRow && repeatRow ? PACE_METHOD_DIFFERS : { status: 'unavailable' as const }) : { status: 'available', metric: recommendation.target_metric,
                direction: recommendation.target_direction, units: recommendation.target_units, before, after },
        comparisons,
    };
}
