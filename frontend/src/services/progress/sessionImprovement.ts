import { countedFillerEvidence, measuredFillerTotal } from '@/contracts/fillerEvidence';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import { readTranscriptLevels, transcriptShare, type TranscriptLevels } from '@/contracts/transcriptPoints';
import { loadSavedFocusPointsCoverage, type SavedFocusPoint } from '@/services/objective/savedFocusPointsCoverage';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { FILLER_RATE_ZERO_QUALITY, PACE_IDEAL, PACE_TOLERANCE, SILENCE_IDEAL, SILENCE_TOLERANCE } from '@/utils/aggregateProgress';
import { measuredSilencePercent } from '@/contracts/pausePractice';
import { pauseDenominatorSeconds, pauseMethodOf, type PauseMethod } from '@/contracts/pauseMethod';
import { scoresSharePauseMethod } from './pauseComparison';
import { PROGRESS_ELIGIBILITY, PROGRESS_FORMULA_VERSION } from './buildProgressEvaluation';

/**
 * PO 2026-12-24 / 12-27: a session's score is the points its measures earn, out of 100 (`SCORE_POINTS`). Session improvement is that score plus the
 * points it sits above or below the average of up to this many earlier matching sessions. The persisted Progress formula and
 * linked-repeat behavior are unchanged.
 */
export const SESSION_IMPROVEMENT_WINDOW = 4;
const METRICS = ['filler', 'pace', 'pause'] as const;
export type ScoreMetric = typeof METRICS[number] | 'content';
/**
 * PO 2026-12-27: the points each part can earn, the same in both products. `content` is the transcript: a Focus Points take's own points,
 * as the meaning check saved them, or an Open Mic take's main idea, support and ending, as AI feedback judged them. An Open Mic take that
 * AI feedback did not judge has no such part: its score is out of 80, and an 80 is never compared with, or rescaled to, a 100.
 */
export const SCORE_POINTS = { filler: 30, pause: 25, pace: 25, content: 20 } as const satisfies Record<ScoreMetric, number>;
const DELIVERY_POINTS = METRICS.reduce((sum, metric) => sum + SCORE_POINTS[metric], 0);
/** Each part out of 100. No `content` = an Open Mic take whose transcript AI feedback did not judge. */
type DeliveryEvidence = Record<typeof METRICS[number], number> & { content?: number };
type AvailableDeliveryEvidence = Record<typeof METRICS[number], number | null> & { content?: number | null };
/** The newest take's own numbers behind its score, so a person can see what each part was read from. */
export type Measured = { fillers: number; fillersPerMin: number; wpm: number; silencePercent: number; pausesPerMin: number;
    /** Which part of the take its pace and pauses were measured over. Scores made different ways are never set side by side. */
    pauseMethod: PauseMethod;
    /** How AI feedback judged an Open Mic take's transcript; absent when it did not. */
    transcript?: TranscriptLevels };
export type ScorePart = { metric: ScoreMetric; earned: number; max: number };
type SeparateTrend = { metric: 'pace' | 'pause'; before: number; after: number };
export type SessionImprovement =
    /** `failed`: the saved takes could not be read, so nothing is known about them. Never the same as `unavailable`. */
    | { status: 'failed' }
    /** `tooShort`: this session's own saved length and words, when they are what keeps it from having a score. */
    /** `pointsUnverified`: everything else was measured, but the meaning check did not decide this Focus Points take's points. */
    | { status: 'unavailable'; tooShort?: { words: number; seconds: number }; pointsUnverified?: true }
    /** `firstSession`: there is no earlier matching session at all; false when the earlier ones could not be compared fairly. */
    | { status: 'baseline'; score: number; outOf: number; firstSession: boolean; current: DeliveryEvidence; measured?: Measured }
    /** This session has no score (a signal was not measured); what it did measure is set beside the earlier averages. */
    | { status: 'partial'; trends: SeparateTrend[]; pointsUnverified?: true }
    /** `score` and `average` are whole numbers and `points` is exactly their difference, so the shown sum is always right. */
    | { status: 'comparison'; score: number; outOf: number; average: number; points: number; reference: DeliveryEvidence; current: DeliveryEvidence;
        /** How many earlier sessions the average uses, and how many of the last four were left out (unmeasured, fillers counted another way, or scored out of a different total). */
        earlierTakes: number; skipped: number; firstSession: boolean; measured?: Measured };

export type ImprovementEvaluation = {
    session_id: string; user_id: string; eligible: boolean; cohort_key: string | null;
    duration_seconds: number; word_count: number;
    wpm: number | null;
    previous_comparable_session_id: string | null; baseline_session_id: string | null;
};
export type ImprovementSession = {
    id: string; user_id: string; status: string | null; created_at: string | null; product: string | null; pause_metrics: unknown;
    filler_counts: unknown;
    transcript_points?: unknown;
};

const unavailable = { status: 'unavailable' } as const;
const hasScore = (r: SessionImprovement): r is Extract<SessionImprovement, { score: number }> => r.status === 'comparison' || r.status === 'baseline';
const finiteIn = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const integerIn = (n: unknown, lo: number, hi: number): n is number => finiteIn(n, lo, hi) && Number.isSafeInteger(n);
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const inBand = (n: number, [lo, hi]: [number, number], tolerance: number) => clamp(100 * (1 - Math.max(lo - n, n - hi, 0) / tolerance));

/**
 * PO 2026-12-27: a take whose saved count found no filler counts as 0 and gets full filler marks, accepting that a missed filler flatters
 * the score. Only a count that really ran over real words says that (`fillerCountRan`); a missing or invalid one gives no score. The review
 * and Progress read the same evidence, so all three agree.
 */
function countedFillers(row: ImprovementEvaluation, session: ImprovementSession): number | null {
    return measuredFillerTotal(countedFillerEvidence({ filler_counts: session.filler_counts, total_words: row.word_count }));
}

/** The numbers a scored take was read from; only called for a take whose measures were all valid. */
function measuredOf(row: ImprovementEvaluation, session: ImprovementSession): Measured {
    const pauses = session.pause_metrics as { silencePercentage: number; transitionPauses: number; extendedPauses: number };
    const perMinute = (n: number) => 60 * n / row.duration_seconds;
    const fillers = countedFillers(row, session) ?? 0;
    const transcript = session.product === 'open_mic' ? readTranscriptLevels(session.transcript_points) : null;
    return { fillers, fillersPerMin: perMinute(fillers), wpm: row.wpm ?? 0, silencePercent: pauses.silencePercentage,
        pausesPerMin: 60 * (pauses.transitionPauses + pauses.extendedPauses) / (pauseDenominatorSeconds(session.pause_metrics, row.duration_seconds) ?? row.duration_seconds),
        pauseMethod: pauseMethodOf(session.pause_metrics) ?? 'whole_recording',
        ...(transcript ? { transcript } : {}) };
}

/** Use content-free measurements saved from the final transcript; never fetch transcript text or call AI. */
function assessAvailableDelivery(row: ImprovementEvaluation, session: ImprovementSession): AvailableDeliveryEvidence | null {
    if (row.session_id !== session.id || row.user_id !== session.user_id || !row.eligible ||
        session.status !== 'completed' || !['open_mic', 'focus_points'].includes(session.product ?? '') ||
        !finiteIn(row.duration_seconds, PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS, Number.MAX_SAFE_INTEGER) ||
        !integerIn(row.word_count, PROGRESS_ELIGIBILITY.MIN_WORD_COUNT, Number.MAX_SAFE_INTEGER)) return null;

    // Criterion 6: a saved speech length the take cannot have makes its pauses unreadable, so the take has no score.
    const silence = pauseDenominatorSeconds(session.pause_metrics, row.duration_seconds) === null ? null
        : measuredSilencePercent(session.pause_metrics, row.duration_seconds);
    const pause = silence === null ? null : inBand(silence, SILENCE_IDEAL, SILENCE_TOLERANCE);
    // #38 (PO 2026-12-23): the review's counted words from the take's own saved map, not the evaluation's all-word total.
    const fillers = countedFillers(row, session);
    return {
        filler: integerIn(fillers, 0, Number.MAX_SAFE_INTEGER)
            ? clamp(100 * (1 - (60 * fillers / row.duration_seconds) / FILLER_RATE_ZERO_QUALITY)) : null,
        pace: finiteIn(row.wpm, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER) ? inBand(row.wpm, PACE_IDEAL, PACE_TOLERANCE) : null,
        pause,
    };
}

const complete = (take: AvailableDeliveryEvidence): take is DeliveryEvidence =>
    METRICS.every(key => finiteIn(take[key], 0, 100)) && (take.content === undefined || finiteIn(take.content, 0, 100));

/** The combined assessment requires every signal; partial evidence is never promoted to a full assessment. */
export function assessDelivery(row: ImprovementEvaluation, session: ImprovementSession): DeliveryEvidence | null {
    const take = assessAvailableDelivery(row, session);
    return take && complete(take) ? take : null;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const measuredOnly = (values: (number | null)[]) => values.filter((value): value is number => value !== null);
/** Whole points per part that add up to exactly the take's score: the parts with the largest remainders take the rounding. */
export function scoreParts(take: DeliveryEvidence): ScorePart[] {
    const parts = (Object.keys(SCORE_POINTS) as ScoreMetric[]).filter(metric => take[metric] !== undefined).map(metric => {
        const exact = SCORE_POINTS[metric] * (take[metric] ?? 0) / 100;
        return { metric, max: SCORE_POINTS[metric], exact, earned: Math.floor(exact) };
    });
    let left = Math.round(parts.reduce((sum, part) => sum + part.exact, 0)) - parts.reduce((sum, part) => sum + part.earned, 0);
    for (const part of [...parts].sort((a, b) => (b.exact - b.earned) - (a.exact - a.earned))) if (left-- > 0) part.earned += 1;
    return parts.map(({ metric, earned, max: most }) => ({ metric, earned, max: most }));
}
/** What a take's score is out of: 100, or 80 for an Open Mic take whose transcript was not judged. */
const outOf = (take: { content?: number | null }) => DELIVERY_POINTS + (take.content === undefined ? 0 : SCORE_POINTS.content);
/** A take's score as a person reads it: a whole number out of `outOf`. */
const scoreOf = (take: DeliveryEvidence) => scoreParts(take).reduce((sum, part) => sum + part.earned, 0);

/** How much of a Focus Points take's own points were made, out of 100: a partly made one counts half. null unless every point was decided. */
export function pointsMade(points: readonly SavedFocusPoint[]): number | null {
    if (!points.length || points.some(p => p.meaningVerified !== true || p.status === 'unavailable')) return null;
    return 100 * points.reduce((sum, p) => sum + (p.status !== 'detected' ? 0 : p.partial ? 0.5 : 1), 0) / points.length;
}

/** The last entry is this session; the ones before it are its earlier matching sessions. null = a take with no usable evidence. */
export function calculateSessionImprovement(oldestFirst: readonly (AvailableDeliveryEvidence | null)[]): SessionImprovement {
    const current = oldestFirst[oldestFirst.length - 1];
    if (!current || oldestFirst.some(take => take && METRICS.some(key => take[key] !== null && !finiteIn(take[key], 0, 100)))) return unavailable;
    const earlier = oldestFirst.slice(0, -1).slice(-SESSION_IMPROVEMENT_WINDOW);
    if (!complete(current)) {
        const trends: SeparateTrend[] = [];
        for (const metric of ['pace', 'pause'] as const) {
            const before = measuredOnly(earlier.map(take => take?.[metric] ?? null));
            const after = current[metric];
            if (before.length && after !== null) trends.push({ metric, before: mean(before), after });
        }
        const why = current.content === null && METRICS.every(key => current[key] !== null) ? { pointsUnverified: true as const } : {};
        return trends.length ? { status: 'partial', trends, ...why } : { ...unavailable, ...why };
    }
    const score = scoreOf(current);
    const usable = earlier.filter((take): take is DeliveryEvidence => take !== null && complete(take) && outOf(take) === outOf(current));
    if (!usable.length) return { status: 'baseline', score, outOf: outOf(current), firstSession: earlier.length === 0, current };
    const average = Math.round(mean(usable.map(scoreOf)));
    return {
        status: 'comparison', score, outOf: outOf(current), average, points: score - average, current,
        reference: { filler: mean(usable.map(t => t.filler)), pace: mean(usable.map(t => t.pace)), pause: mean(usable.map(t => t.pause)),
            ...(current.content === undefined ? {} : { content: mean(usable.map(t => t.content ?? 0)) }) },
        earlierTakes: usable.length, skipped: earlier.length - usable.length, firstSession: earlier.length === 1,
    };
}

/** Why the asked-for session itself has no score, when its own saved numbers say it was too short; otherwise just unavailable. */
function noScore(row: ImprovementEvaluation | null, sessionId: string, ownerId: string): SessionImprovement {
    if (!row || row.session_id !== sessionId || row.user_id !== ownerId ||
        !finiteIn(row.duration_seconds, 0, Number.MAX_SAFE_INTEGER) || !integerIn(row.word_count, 0, Number.MAX_SAFE_INTEGER)) return unavailable;
    return row.duration_seconds < PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS || row.word_count < PROGRESS_ELIGIBILITY.MIN_WORD_COUNT
        ? { status: 'unavailable', tooShort: { words: row.word_count, seconds: row.duration_seconds } } : unavailable;
}

type Ports = {
    evaluation: (id: string) => Promise<ImprovementEvaluation | null>;
    sessions: (ids: string[]) => Promise<ImprovementSession[] | null>;
    /** A Focus Points take's points made, out of 100; null when they were not all decided. Never asked for an Open Mic take. */
    pointsMade: (id: string) => Promise<number | null>;
};

/**
 * Follow persisted predecessor IDs, not UI ordering. A missing or misordered link gives no result at all; an earlier take that is
 * intact but was not fully measured, was recorded in the other product (or before products were recorded), or whose fillers were
 * counted another way, is only left out of the average.
 */
export async function readSessionImprovement(sessionId: string, ownerId: string, ports: Ports): Promise<SessionImprovement> {
    if (!ownerId || !sessionId) return unavailable;
    const chain: ImprovementEvaluation[] = [];
    let next: string | null = sessionId;
    while (next && chain.length < SESSION_IMPROVEMENT_WINDOW + 1) {
        if (chain.some(row => row.session_id === next)) return unavailable;
        const row: ImprovementEvaluation | null = await ports.evaluation(next);
        if (!row || row.session_id !== next || row.user_id !== ownerId || !row.eligible || !row.cohort_key ||
            (chain.length > 0 && row.cohort_key !== chain[0].cohort_key) ||
            (!row.previous_comparable_session_id && row.baseline_session_id)) return chain.length === 0 ? noScore(row, sessionId, ownerId) : unavailable;
        chain.push(row);
        next = row.previous_comparable_session_id;
    }
    if (next && chain.some(row => row.session_id === next)) return unavailable;
    const rows = await ports.sessions(chain.map(row => row.session_id));
    if (!rows || rows.length !== chain.length) return unavailable;
    const evidence: (AvailableDeliveryEvidence | null)[] = [];
    let newestMeasurements: unknown;
    const pausesOf = (row: ImprovementEvaluation, session: ImprovementSession) => ({ pause_metrics: session.pause_metrics, duration: row.duration_seconds });
    let newest: ImprovementSession | null = null;
    let current: { id: string; date: number; product: string | null } | null = null;
    for (const row of chain) {
        const matches = rows.filter(session => session.id === row.session_id);
        if (matches.length !== 1 || matches[0].user_id !== ownerId) return unavailable;
        const session = matches[0];
        const date = Date.parse(session.created_at ?? '');
        if (!Number.isFinite(date) || (current && (date > current.date || (date === current.date && session.id >= current.id)))) return unavailable;
        // A mode that was not read, or is not one we know, is ambiguous: no result. Only a mode the row positively states (or states it
        // never recorded) can be left out. PO human test 2026-12-27: one such old take used to hide the whole score.
        if (session.product !== null && session.product !== 'open_mic' && session.product !== 'focus_points') return unavailable;
        const delivery = current && session.product !== current.product ? null : assessAvailableDelivery(row, session);
        if (!current) { newestMeasurements = session.pause_metrics; newest = session; }
        if (delivery && session.product === 'open_mic') {
            const levels = readTranscriptLevels(session.transcript_points);
            if (levels) delivery.content = transcriptShare(levels);
        }
        if (delivery && session.product === 'focus_points') {
            // The newest take's failed read is a failure; an earlier take whose points can't be read is only left out of the average.
            delivery.content = current ? await ports.pointsMade(session.id).catch(() => null) : await ports.pointsMade(session.id);
        }
        // #1818: fillers counted another way (or an unknown way) are not set beside the newest take's, so that take has no score here.
        // Criterion 6: the same for pace and pauses measured over another part of the take. Its fillers still compare.
        evidence.push(delivery && {
            ...delivery,
            ...(sameFillerMethod(newestMeasurements, session.pause_metrics) ? {} : { filler: null }),
            ...(newest && scoresSharePauseMethod(pausesOf(chain[0], newest), pausesOf(row, session)) ? {} : { pace: null, pause: null }),
        });
        current = { id: session.id, date, product: current ? current.product : session.product };
    }
    const result = calculateSessionImprovement(evidence.reverse());
    return hasScore(result) && newest ? { ...result, measured: measuredOf(chain[0], newest) } : result;
}

const EVALUATION_COLUMNS = 'session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id';
const SESSION_COLUMNS = 'id,user_id,created_at,status,product,pause_metrics,filler_counts,transcript_points';

/** Reads this account's own rows. `known` holds rows already read in one go; anything not in it is read on its own, never assumed. */
function databasePorts(ownerId: string, known: { evaluations: ImprovementEvaluation[]; sessions: ImprovementSession[] } = { evaluations: [], sessions: [] }): Ports {
    const supabase = getSupabaseClient();
    return {
        async evaluation(id) {
            const held = known.evaluations.find(row => row.session_id === id);
            if (held) return held;
            const { data, error } = await supabase.from('session_progress_evaluations').select(EVALUATION_COLUMNS)
                .eq('user_id', ownerId).eq('session_id', id).eq('formula_version', PROGRESS_FORMULA_VERSION).maybeSingle();
            if (error) throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
            return data as ImprovementEvaluation | null;
        },
        async sessions(ids) {
            const held = known.sessions.filter(row => ids.includes(row.id));
            if (held.length === ids.length) return held;
            const { data, error } = await supabase.from('sessions').select(SESSION_COLUMNS).eq('user_id', ownerId).in('id', ids);
            if (error) throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
            return data as ImprovementSession[] | null;
        },
        async pointsMade(id) {
            const saved = await loadSavedFocusPointsCoverage(id);
            if (saved.kind === 'error') throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
            return saved.kind === 'coverage' ? pointsMade(saved.points) : null;
        },
    };
}

/** Rejects when a read fails: a failed read says nothing about how many comparable takes there are. */
export function loadSessionImprovement(sessionId: string, ownerId: string): Promise<SessionImprovement> {
    return readSessionImprovement(sessionId, ownerId, databasePorts(ownerId));
}

/** Two reads for a whole list of sessions. */
async function readKnown(ids: string[], ownerId: string): Promise<{ evaluations: ImprovementEvaluation[]; sessions: ImprovementSession[] }> {
    const supabase = getSupabaseClient();
    const [evaluations, sessions] = await Promise.all([
        supabase.from('session_progress_evaluations').select(EVALUATION_COLUMNS)
            .eq('user_id', ownerId).eq('formula_version', PROGRESS_FORMULA_VERSION).in('session_id', ids),
        supabase.from('sessions').select(SESSION_COLUMNS).eq('user_id', ownerId).in('id', ids),
    ]);
    if (evaluations.error || sessions.error) throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
    return { evaluations: (evaluations.data ?? []) as ImprovementEvaluation[], sessions: (sessions.data ?? []) as ImprovementSession[] };
}

/** Each session of a list, worked out from rows read in one go. */
async function searchIn(ids: string[], ownerId: string): Promise<(sessionId: string) => Promise<SessionImprovement>> {
    const ports = databasePorts(ownerId, await readKnown(ids, ownerId));
    return id => readSessionImprovement(id, ownerId, ports);
}

/** How many of the newest sessions the Trends rows look at; the other trends use the same number. */
export const TREND_SESSIONS = 10;
/** Oldest first. Only measured sessions are listed: one without a value is left out, never a zero. */
export type AssessmentTrend = {
    scores: { sessionId: string; score: number }[];
    /** What every listed score is out of, 100 or 80; null when there is no score. */
    outOf: number | null;
    /** Scored sessions left out because their score can't fairly be set beside the newest one's. */
    scoresLeftOut: number;
    /** Each Focus Points take's share of its own points made, out of 100, read the way the score reads it. */
    points: { sessionId: string; share: number }[];
    /** Whether any of these sessions is a Focus Points take. */
    hasFocusPoints: boolean;
};

/**
 * The score and the points made across the newest sessions. Every score is the one its own review shows (`readSessionImprovement`), and
 * only scores made the way the newest one was are listed: the same mode and recording setup, the same total, and fillers and
 * pauses measured the same way.
 */
export async function readAssessmentTrend(newestFirst: readonly string[], ownerId: string,
    known: { evaluations: ImprovementEvaluation[]; sessions: ImprovementSession[] }, ports: Ports): Promise<AssessmentTrend> {
    const ids = newestFirst.slice(0, TREND_SESSIONS);
    // One take is also an earlier take of the next ones: its points are read once.
    const reads = new Map<string, Promise<number | null>>();
    const once: Ports = { ...ports, pointsMade: id => {
        const read = reads.get(id) ?? ports.pointsMade(id);
        reads.set(id, read);
        return read;
    } };
    const sessionOf = (id: string) => known.sessions.find(row => row.id === id && row.user_id === ownerId);
    const evaluationOf = (id: string) => known.evaluations.find(row => row.session_id === id);
    const cohortOf = (id: string) => evaluationOf(id)?.cohort_key ?? null;
    const pausesOf = (id: string) => ({ pause_metrics: sessionOf(id)?.pause_metrics, duration: evaluationOf(id)?.duration_seconds });
    const focus = ids.filter(id => sessionOf(id)?.product === 'focus_points' && sessionOf(id)?.status === 'completed');
    const [results, shares] = await Promise.all([
        Promise.all(ids.map(id => readSessionImprovement(id, ownerId, once))),
        Promise.all(focus.map(id => once.pointsMade(id))),
    ]);
    const scored = ids.flatMap((sessionId, i) => {
        const result = results[i];
        return hasScore(result) ? [{ sessionId, score: result.score, outOf: result.outOf }] : [];
    });
    const newest = scored[0];
    const comparable = scored.filter(take => take.outOf === newest.outOf
        && cohortOf(take.sessionId) === cohortOf(newest.sessionId)
        && sessionOf(take.sessionId)?.product === sessionOf(newest.sessionId)?.product
        && sameFillerMethod(sessionOf(newest.sessionId)?.pause_metrics, sessionOf(take.sessionId)?.pause_metrics)
        && scoresSharePauseMethod(pausesOf(newest.sessionId), pausesOf(take.sessionId)));
    return {
        scores: comparable.map(({ sessionId, score }) => ({ sessionId, score })).reverse(),
        outOf: newest?.outOf ?? null,
        scoresLeftOut: scored.length - comparable.length,
        points: focus.flatMap((sessionId, i) => { const share = shares[i]; return share === null ? [] : [{ sessionId, share }]; }).reverse(),
        hasFocusPoints: focus.length > 0,
    };
}

/** Rejects when a read fails, so a failure is never shown as too few sessions. */
export async function loadAssessmentTrend(newestFirst: readonly { id: string }[], ownerId: string): Promise<AssessmentTrend> {
    const ids = newestFirst.map(s => s.id);
    const known = await readKnown(ids, ownerId);
    return readAssessmentTrend(ids, ownerId, known, databasePorts(ownerId, known));
}

export type LatestImprovement = {
    /** The session the result belongs to. */
    sessionId: string; improvement: SessionImprovement;
    /** Set when that is not the newest session: why the newest one has no score. */
    newest: SessionImprovement | null;
};

/**
 * PO 2026-12-27: Progress shows the newest session that has a score, not a dash because the last take was short. Every session in the
 * history it is given is tried, newest first. The newest one is always read first and its own reason is kept, so the score is never
 * mistaken for that session's. Rejects when a read fails.
 */
export async function loadLatestImprovement(newestFirst: readonly { id: string; duration?: number | null }[], ownerId: string,
    load: typeof loadSessionImprovement = loadSessionImprovement, search: typeof searchIn = searchIn): Promise<LatestImprovement | null> {
    if (!newestFirst.length) return null;
    const [first, ...rest] = newestFirst;
    const newest = await load(first.id, ownerId);
    const longEnough = hasScore(newest) ? [] : rest.filter(s => (s.duration ?? 0) >= PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS);
    if (longEnough.length) {
        const read = await search(longEnough.map(s => s.id), ownerId);
        for (const { id } of longEnough) {
            const improvement = await read(id);
            if (hasScore(improvement)) return { sessionId: id, improvement, newest };
        }
    }
    return { sessionId: first.id, improvement: newest, newest: null };
}
