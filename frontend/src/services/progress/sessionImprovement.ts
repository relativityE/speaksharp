import { countedFillerEvidence, measuredFillerTotal } from '@/contracts/fillerEvidence';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { FILLER_RATE_ZERO_QUALITY, PACE_IDEAL, PACE_TOLERANCE, SILENCE_IDEAL, SILENCE_TOLERANCE } from '@/utils/aggregateProgress';
import { hasValidPauseEvidence } from '@/utils/metricValidity';
import { PROGRESS_ELIGIBILITY, PROGRESS_FORMULA_VERSION } from './buildProgressEvaluation';

/**
 * PO 2026-12-24: a session's score is its three delivery measures, averaged, out of 100. Session improvement is that score plus the
 * points it sits above or below the average of up to this many earlier matching sessions. The persisted Progress formula and
 * linked-repeat behavior are unchanged.
 */
export const SESSION_IMPROVEMENT_WINDOW = 4;
const METRICS = ['filler', 'pace', 'pause'] as const;
type DeliveryEvidence = Record<typeof METRICS[number], number>;
type AvailableDeliveryEvidence = Record<typeof METRICS[number], number | null>;
type SeparateTrend = { metric: 'pace' | 'pause'; before: number; after: number };
export type SessionImprovement =
    /** `failed`: the saved takes could not be read, so nothing is known about them. Never the same as `unavailable`. */
    | { status: 'unavailable' | 'failed' }
    /** `firstSession`: there is no earlier matching session at all; false when the earlier ones could not be compared fairly. */
    | { status: 'baseline'; score: number; firstSession: boolean }
    /** This session has no score (a signal was not measured); what it did measure is set beside the earlier averages. */
    | { status: 'partial'; trends: SeparateTrend[] }
    /** `score` and `average` are whole numbers and `points` is exactly their difference, so the shown sum is always right. */
    | { status: 'comparison'; score: number; average: number; points: number; reference: DeliveryEvidence; current: DeliveryEvidence;
        /** How many earlier sessions the average uses, and how many of the last four were left out (unmeasured, or fillers counted another way). */
        earlierTakes: number; skipped: number; firstSession: boolean };

export type ImprovementEvaluation = {
    session_id: string; user_id: string; eligible: boolean; cohort_key: string | null;
    duration_seconds: number; word_count: number;
    wpm: number | null;
    previous_comparable_session_id: string | null; baseline_session_id: string | null;
};
export type ImprovementSession = {
    id: string; user_id: string; status: string | null; created_at: string | null; product: string | null; pause_metrics: unknown;
    filler_counts: unknown;
};

const unavailable = { status: 'unavailable' } as const;
const finiteIn = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const integerIn = (n: unknown, lo: number, hi: number): n is number => finiteIn(n, lo, hi) && Number.isSafeInteger(n);
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const inBand = (n: number, [lo, hi]: [number, number], tolerance: number) => clamp(100 * (1 - Math.max(lo - n, n - hi, 0) / tolerance));

/** Use content-free measurements saved from the final transcript; never fetch transcript text or call AI. */
function assessAvailableDelivery(row: ImprovementEvaluation, session: ImprovementSession): AvailableDeliveryEvidence | null {
    if (row.session_id !== session.id || row.user_id !== session.user_id || !row.eligible ||
        session.status !== 'completed' || !['open_mic', 'focus_points'].includes(session.product ?? '') ||
        !finiteIn(row.duration_seconds, PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS, Number.MAX_SAFE_INTEGER) ||
        !integerIn(row.word_count, PROGRESS_ELIGIBILITY.MIN_WORD_COUNT, Number.MAX_SAFE_INTEGER)) return null;

    let pause: number | null = null;
    if (hasValidPauseEvidence(session.pause_metrics)) {
        const { silencePercentage, transitionPauses, extendedPauses, longestPause } = session.pause_metrics as Record<string, unknown>;
        // Older rows may carry a zero-filled placeholder rather than a measured snapshot.
        if (finiteIn(silencePercentage, 0, 100) && integerIn(transitionPauses, 0, Number.MAX_SAFE_INTEGER) &&
            integerIn(extendedPauses, 0, Number.MAX_SAFE_INTEGER) && transitionPauses + extendedPauses > 0 &&
            finiteIn(longestPause, Number.MIN_VALUE, row.duration_seconds)) {
            pause = inBand(silencePercentage, SILENCE_IDEAL, SILENCE_TOLERANCE);
        }
    }
    // #38 (PO 2026-12-23): the review's counted words from the take's own saved map, not the evaluation's all-word total.
    const fillers = measuredFillerTotal(countedFillerEvidence({ filler_counts: session.filler_counts, total_words: row.word_count }));
    return {
        filler: integerIn(fillers, 1, Number.MAX_SAFE_INTEGER)
            ? clamp(100 * (1 - (60 * fillers / row.duration_seconds) / FILLER_RATE_ZERO_QUALITY)) : null,
        pace: finiteIn(row.wpm, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER) ? inBand(row.wpm, PACE_IDEAL, PACE_TOLERANCE) : null,
        pause,
    };
}

const complete = (take: AvailableDeliveryEvidence): take is DeliveryEvidence => METRICS.every(key => finiteIn(take[key], 0, 100));

/** The combined assessment requires every signal; partial evidence is never promoted to a full assessment. */
export function assessDelivery(row: ImprovementEvaluation, session: ImprovementSession): DeliveryEvidence | null {
    const take = assessAvailableDelivery(row, session);
    return take && complete(take) ? take : null;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const measuredOnly = (values: (number | null)[]) => values.filter((value): value is number => value !== null);
/** A take's score as a person reads it: a whole number out of 100. */
const scoreOf = (take: DeliveryEvidence) => Math.round(mean(METRICS.map(key => take[key])));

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
        return trends.length ? { status: 'partial', trends } : unavailable;
    }
    const score = scoreOf(current);
    const usable = earlier.filter((take): take is DeliveryEvidence => take !== null && complete(take));
    if (!usable.length) return { status: 'baseline', score, firstSession: earlier.length === 0 };
    const average = Math.round(mean(usable.map(scoreOf)));
    return {
        status: 'comparison', score, average, points: score - average, current,
        reference: { filler: mean(usable.map(t => t.filler)), pace: mean(usable.map(t => t.pace)), pause: mean(usable.map(t => t.pause)) },
        earlierTakes: usable.length, skipped: earlier.length - usable.length, firstSession: earlier.length === 1,
    };
}

type Ports = {
    evaluation: (id: string) => Promise<ImprovementEvaluation | null>;
    sessions: (ids: string[]) => Promise<ImprovementSession[] | null>;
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
            (!row.previous_comparable_session_id && row.baseline_session_id)) return unavailable;
        chain.push(row);
        next = row.previous_comparable_session_id;
    }
    if (next && chain.some(row => row.session_id === next)) return unavailable;
    const rows = await ports.sessions(chain.map(row => row.session_id));
    if (!rows || rows.length !== chain.length) return unavailable;
    const evidence: (AvailableDeliveryEvidence | null)[] = [];
    let newestMeasurements: unknown;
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
        if (!current) newestMeasurements = session.pause_metrics;
        // #1818: fillers counted another way (or an unknown way) are not set beside the newest take's, so that take has no score here.
        evidence.push(delivery && !sameFillerMethod(newestMeasurements, session.pause_metrics) ? { ...delivery, filler: null } : delivery);
        current = { id: session.id, date, product: current ? current.product : session.product };
    }
    return calculateSessionImprovement(evidence.reverse());
}

/** Rejects when a read fails: a failed read says nothing about how many comparable takes there are. */
export function loadSessionImprovement(sessionId: string, ownerId: string): Promise<SessionImprovement> {
    const supabase = getSupabaseClient();
    return readSessionImprovement(sessionId, ownerId, {
        async evaluation(id) {
            const { data, error } = await supabase.from('session_progress_evaluations')
                .select('session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id')
                .eq('user_id', ownerId).eq('session_id', id).eq('formula_version', PROGRESS_FORMULA_VERSION).maybeSingle();
            if (error) throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
            return data as ImprovementEvaluation | null;
        },
        async sessions(ids) {
            const { data, error } = await supabase.from('sessions')
                .select('id,user_id,created_at,status,product,pause_metrics,filler_counts').eq('user_id', ownerId).in('id', ids);
            if (error) throw new Error('SESSION_IMPROVEMENT_READ_FAILED');
            return data as ImprovementSession[] | null;
        },
    });
}
