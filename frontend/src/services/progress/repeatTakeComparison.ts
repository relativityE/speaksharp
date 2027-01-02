import { loadSavedFocusPointsCoverage, type SavedFocusPoint, type SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';
import { loadSessionImprovement, scoreParts, type ScoreMetric, type SessionImprovement } from './sessionImprovement';

/**
 * PO 2027-01-01: a repeat set beside the exact take it repeats. It reads only what both takes already saved: each take's own
 * score, and the saved result of each Focus Point. The general Session improvement comparison is untouched.
 */
export type PointLevel = 'made' | 'partly' | 'missed';
export interface PointChange { before: PointLevel; after: PointLevel; labels: string[] }
/** One scored part in both takes. `rounding`: the whole points moved only because of rounding; what was measured did not move that way. */
export interface PartChange { metric: ScoreMetric; before: number; after: number; max: number; rounding?: true }
export interface RepeatTakeComparison {
    /** `different_total`: one take is out of 80 and the other out of 100. `pauses_differ`: their pauses were measured in different ways. `not_scored`: a take has no score. null: not asked for. */
    score: { status: 'compared'; before: number; after: number; outOf: number; parts: PartChange[] } | { status: 'different_total' } | { status: 'pauses_differ' } | { status: 'not_scored' } | null;
    /**
     * null: neither take has Focus Points (Open Mic, where a linked repeat says nothing about the topic being the same).
     * `different_set`: not proven to be one saved set, so it is not the same talk and no score is compared either.
     * `not_checked`: a point has no meaning result in one of the takes.
     */
    points: { status: 'compared'; before: number; after: number; total: number; changes: PointChange[] } | { status: 'different_set' } | { status: 'not_checked' } | null;
}

const scored = (take: SessionImprovement) => take.status === 'baseline' || take.status === 'comparison' ? take : null;

export function compareScores(original: SessionImprovement, repeat: SessionImprovement): NonNullable<RepeatTakeComparison['score']> {
    const before = scored(original), after = scored(repeat);
    if (!before || !after) return { status: 'not_scored' };
    if (before.outOf !== after.outOf) return { status: 'different_total' };
    if (before.measured?.pauseMethod !== after.measured?.pauseMethod) return { status: 'pauses_differ' };
    // The same whole points each take's own breakdown shows, so the parts add up to the two scores.
    const earlier = new Map(scoreParts(before.current).map(part => [part.metric, part.earned]));
    const parts = scoreParts(after.current).map(({ metric, earned, max }): PartChange => {
        const was = earlier.get(metric) ?? 0;
        const measured = Math.sign((after.current[metric] ?? 0) - (before.current[metric] ?? 0));
        return { metric, before: was, after: earned, max, ...(earned !== was && Math.sign(earned - was) !== measured ? { rounding: true as const } : {}) };
    });
    return { status: 'compared', before: before.score, after: after.score, outOf: after.outOf, parts };
}

/** Only the meaning check decides a point. Anything else is unknown, never missed. */
const levelOf = (point: SavedFocusPoint): PointLevel | null =>
    point.meaningVerified !== true || point.status === 'unavailable' ? null
        : point.status === 'not_detected' ? 'missed' : point.partial === true ? 'partly' : 'made';

export function comparePoints(original: SavedFocusPointsCoverage, repeat: SavedFocusPointsCoverage): RepeatTakeComparison['points'] {
    if (original.kind === 'none' && repeat.kind === 'none') return null;
    if (original.kind !== 'coverage' || repeat.kind !== 'coverage' || !original.brief || !repeat.brief
        || original.brief.briefId !== repeat.brief.briefId || original.points.length !== repeat.points.length) return { status: 'different_set' };
    // By the saved point's id, never its wording or place in the list.
    const repeated = new Map(repeat.points.flatMap(point => point.id ? [[point.id, point] as const] : []));
    const ids = new Set(original.points.map(point => point.id));
    if (repeated.size !== repeat.points.length || ids.size !== original.points.length || [...ids].some(id => !id || !repeated.has(id))) return { status: 'different_set' };
    const changes: PointChange[] = [];
    let before = 0, after = 0;
    for (const point of original.points) {
        const was = levelOf(point), is = levelOf(repeated.get(point.id ?? '') as SavedFocusPoint);
        if (!was || !is) return { status: 'not_checked' };
        if (was === 'made') before += 1;
        if (is === 'made') after += 1;
        if (was === 'made' && is === 'made') continue;
        const same = changes.find(change => change.before === was && change.after === is);
        if (same) same.labels.push(point.label);
        else changes.push({ before: was, after: is, labels: [point.label] });
    }
    return { status: 'compared', before, after, total: original.points.length, changes };
}

/**
 * `compareDelivery` is the caller's proof that the two takes were measured the same way (the linked pair resolved, and fillers were
 * counted one way). Without it no score is set beside the other. Rejects when a read fails: that says nothing about the takes.
 */
export async function loadRepeatTakeComparison(
    { originalSessionId, sessionId, ownerId, compareDelivery }: { originalSessionId: string; sessionId: string; ownerId: string; compareDelivery: boolean },
): Promise<RepeatTakeComparison> {
    const [score, original, repeat] = await Promise.all([
        compareDelivery
            ? Promise.all([loadSessionImprovement(originalSessionId, ownerId), loadSessionImprovement(sessionId, ownerId)]).then(takes => compareScores(...takes))
            : null,
        loadSavedFocusPointsCoverage(originalSessionId), loadSavedFocusPointsCoverage(sessionId),
    ]);
    if ([original, repeat].some(saved => saved.kind === 'error' || (saved.kind === 'coverage' && saved.briefReadFailed))) throw new Error('REPEAT_TAKE_COMPARISON_READ_FAILED');
    const points = comparePoints(original, repeat);
    return { score: points?.status === 'different_set' ? null : score, points };
}
