import { countedFillerEvidence, measuredFillerTotal } from '@/contracts/fillerEvidence';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { FILLER_RATE_ZERO_QUALITY, PACE_IDEAL, PACE_TOLERANCE, SILENCE_IDEAL, SILENCE_TOLERANCE } from '@/utils/aggregateProgress';
import { hasValidPauseEvidence } from '@/utils/metricValidity';
import { PROGRESS_ELIGIBILITY, PROGRESS_FORMULA_VERSION } from './buildProgressEvaluation';

/** Three-signal delivery assessment. The persisted Progress formula and linked-repeat behavior are unchanged. */
export const SESSION_IMPROVEMENT_WINDOW = 4;
const METRICS = ['filler', 'pace', 'pause'] as const;
type DeliveryEvidence = Record<typeof METRICS[number], number>;
type AvailableDeliveryEvidence = Record<typeof METRICS[number], number | null>;
type SeparateTrend = { metric: 'pace' | 'pause'; before: number; after: number };
export type SessionImprovement =
    | { status: 'unavailable' | 'baseline' }
    /** `fillerMethodDiffers` (#1818): fillers are left out because these takes counted them in different ways. */
    | { status: 'partial'; trends: SeparateTrend[]; fillerMethodDiffers?: true }
    | { status: 'comparison'; before: number; after: number; percent: number; reference: DeliveryEvidence; current: DeliveryEvidence;
        /** PO 2026-12-23: how many comparable takes each rolling window averaged (reporting only; no formula change). */
        latestTakes: number; priorTakes: number };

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
const round1 = (value: number) => Math.round(value * 10) / 10 || 0;

export function calculateSessionImprovement(oldestFirst: readonly AvailableDeliveryEvidence[]): SessionImprovement {
    if (!oldestFirst.length || oldestFirst.some(take => METRICS.some(key => take[key] !== null && !finiteIn(take[key], 0, 100)))) return unavailable;
    if (oldestFirst.length === 1) return complete(oldestFirst[0]) ? { status: 'baseline' } : unavailable;
    const prior = oldestFirst.slice(0, -1).slice(-SESSION_IMPROVEMENT_WINDOW);
    const latest = oldestFirst.slice(-SESSION_IMPROVEMENT_WINDOW);
    const smooth = (takes: readonly AvailableDeliveryEvidence[], key: typeof METRICS[number]): number | null => {
        const values = takes.map(take => take[key]);
        return values.every((value): value is number => finiteIn(value, 0, 100)) ? mean(values) : null;
    };
    const vector = (takes: readonly AvailableDeliveryEvidence[]): AvailableDeliveryEvidence => ({
        filler: smooth(takes, 'filler'), pace: smooth(takes, 'pace'), pause: smooth(takes, 'pause'),
    });
    const reference = vector(prior);
    const current = vector(latest);
    if (!complete(reference) || !complete(current)) {
        // Only compare like-for-like windows. Never skip an unmeasured value or invent a two-signal headline.
        const trends: SeparateTrend[] = [];
        for (const metric of ['pace', 'pause'] as const) {
            const before = reference[metric];
            const after = current[metric];
            if (before !== null && after !== null) trends.push({ metric, before, after });
        }
        return trends.length ? { status: 'partial', trends } : unavailable;
    }
    const before = mean(Object.values(reference));
    const after = mean(Object.values(current));
    // The denominator shown in the breakdown must not round to zero.
    if (round1(before) <= 0) return unavailable;
    return { status: 'comparison', before, after, percent: round1(100 * (after - before) / before), reference, current, latestTakes: latest.length, priorTakes: prior.length };
}

type Ports = {
    evaluation: (id: string) => Promise<ImprovementEvaluation | null>;
    sessions: (ids: string[]) => Promise<ImprovementSession[] | null>;
};

/** Follow persisted predecessor IDs, not UI ordering. No skipping across missing or mismatched evidence. */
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
    const evidence: AvailableDeliveryEvidence[] = [];
    let newestMeasurements: unknown;
    let fillerMethodDiffers = false;
    let current: { id: string; date: number; product: string | null } | null = null;
    for (const row of chain) {
        const matches = rows.filter(session => session.id === row.session_id);
        if (matches.length !== 1 || matches[0].user_id !== ownerId) return unavailable;
        const session = matches[0];
        const date = Date.parse(session.created_at ?? '');
        if (!Number.isFinite(date) || (current && (session.product !== current.product ||
            date > current.date || (date === current.date && session.id >= current.id)))) return unavailable;
        const delivery = assessAvailableDelivery(row, session);
        if (!delivery) return unavailable;
        if (!current) newestMeasurements = session.pause_metrics;
        // #1818: a take counted another way (or an unknown way) keeps its pace and pauses; its fillers are not set beside the newest take's.
        const comparable = sameFillerMethod(newestMeasurements, session.pause_metrics);
        if (!comparable) fillerMethodDiffers = true;
        evidence.push(comparable ? delivery : { ...delivery, filler: null });
        current = { id: session.id, date, product: session.product };
    }
    const improvement = calculateSessionImprovement(evidence.reverse());
    return improvement.status === 'partial' && fillerMethodDiffers ? { ...improvement, fillerMethodDiffers } : improvement;
}

export function loadSessionImprovement(sessionId: string, ownerId: string): Promise<SessionImprovement> {
    const supabase = getSupabaseClient();
    return readSessionImprovement(sessionId, ownerId, {
        async evaluation(id) {
            const { data, error } = await supabase.from('session_progress_evaluations')
                .select('session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id')
                .eq('user_id', ownerId).eq('session_id', id).eq('formula_version', PROGRESS_FORMULA_VERSION).maybeSingle();
            return error ? null : data as ImprovementEvaluation | null;
        },
        async sessions(ids) {
            const { data, error } = await supabase.from('sessions')
                .select('id,user_id,created_at,status,product,pause_metrics,filler_counts').eq('user_id', ownerId).in('id', ids);
            return error ? null : data as ImprovementSession[] | null;
        },
    });
}
