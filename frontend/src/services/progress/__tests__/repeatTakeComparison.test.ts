import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedFocusPoint, SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';
import type { SessionImprovement } from '../sessionImprovement';

const loadScore = vi.fn();
vi.mock('../sessionImprovement', () => ({ loadSessionImprovement: (...a: unknown[]) => loadScore(...a) }));
const loadPoints = vi.fn();
vi.mock('@/services/objective/savedFocusPointsCoverage', () => ({ loadSavedFocusPointsCoverage: (...a: unknown[]) => loadPoints(...a) }));
import { comparePoints, compareScores, loadRepeatTakeComparison } from '../repeatTakeComparison';

const made: Partial<SavedFocusPoint> = { status: 'detected' };
const partly: Partial<SavedFocusPoint> = { status: 'detected', partial: true };
const missed: Partial<SavedFocusPoint> = { status: 'not_detected' };
const saved = (levels: Partial<SavedFocusPoint>[], briefId = 'brief-1', ids: (string | undefined)[] = ['a', 'b', 'c', 'd']): SavedFocusPointsCoverage => ({
    kind: 'coverage', detected: 0, total: levels.length, brief: { briefId, projectId: 'p', topic: 't' },
    points: levels.map((level, i) => ({ id: ids[i], label: ['A', 'B', 'C', 'D'][i], status: 'unavailable', detectedAtSeconds: null, meaningVerified: true, ...level })),
});
const score = (n: number, outOf = 100) => ({ status: 'baseline', score: n, outOf, firstSession: true, current: {} }) as unknown as SessionImprovement;

describe('points made, repeat beside the take it repeats', () => {
    it('names the point that was missed before and made this time', () => {
        expect(comparePoints(saved([made, made, missed, made]), saved([made, made, made, made])))
            .toEqual({ status: 'compared', before: 3, after: 4, total: 4, changes: [{ before: 'missed', after: 'made', labels: ['C'] }] });
    });

    it('follows each point by its id, whatever order the takes list them in', () => {
        expect(comparePoints(saved([made, missed]), saved([made, missed], 'brief-1', ['b', 'a'])))
            .toMatchObject({ before: 1, after: 1, changes: [{ before: 'made', after: 'missed', labels: ['A'] }, { before: 'missed', after: 'made', labels: ['B'] }] });
    });

    it('shows a loss and a point still missing as plainly as a gain, and never counts a partly made point as made', () => {
        expect(comparePoints(saved([made, missed, partly, made]), saved([missed, missed, made, partly])))
            .toEqual({ status: 'compared', before: 2, after: 1, total: 4, changes: [
                { before: 'made', after: 'missed', labels: ['A'] }, { before: 'missed', after: 'missed', labels: ['B'] },
                { before: 'partly', after: 'made', labels: ['C'] }, { before: 'made', after: 'partly', labels: ['D'] },
            ] });
    });

    it.each([
        ['not evaluated', { status: 'unavailable' as const }],
        ['decided without the meaning check', { status: 'not_detected' as const, meaningVerified: false }],
    ])('compares nothing when a point was %s, in either take', (_case, unknown) => {
        expect(comparePoints(saved([made, unknown]), saved([made, made]))).toEqual({ status: 'not_checked' });
        expect(comparePoints(saved([made, made]), saved([made, unknown]))).toEqual({ status: 'not_checked' });
    });

    it.each([
        ['another point set', saved([made, made], 'brief-2')],
        ['the same wording under another point id', saved([made, made], 'brief-1', ['a', 'x'])],
        ['a point without an id', saved([made, made], 'brief-1', ['a', undefined])],
        ['the same point twice', saved([made, made], 'brief-1', ['a', 'a'])],
        ['a different number of points', saved([made])],
        ['an unreadable set', { ...saved([made, made]), brief: null } as SavedFocusPointsCoverage],
        ['no Focus Points', { kind: 'none' } as SavedFocusPointsCoverage],
    ])('says nothing about points for %s', (_case, other) => {
        expect(comparePoints(saved([made, made]), other)).toBeNull();
        expect(comparePoints(other, saved([made, made]))).toBeNull();
    });
});

describe('score, repeat beside the take it repeats', () => {
    it('sets each take’s own score beside the other, up or down', () => {
        expect(compareScores(score(74), score(99))).toEqual({ status: 'compared', before: 74, after: 99, outOf: 100 });
        expect(compareScores(score(64, 80), score(50, 80))).toEqual({ status: 'compared', before: 64, after: 50, outOf: 80 });
    });
    it('never compares 80 with 100, or makes up a missing score', () => {
        expect(compareScores(score(64, 80), score(70))).toEqual({ status: 'different_total' });
        expect(compareScores({ status: 'unavailable' }, score(70))).toEqual({ status: 'not_scored' });
        expect(compareScores(score(70), { status: 'partial', trends: [] })).toEqual({ status: 'not_scored' });
    });
});

describe('loading the two takes', () => {
    const ask = (compareDelivery = true) => loadRepeatTakeComparison({ originalSessionId: 'one', sessionId: 'two', ownerId: 'me', compareDelivery });
    beforeEach(() => {
        loadScore.mockReset().mockImplementation(async (id: string) => score(id === 'one' ? 74 : 99));
        loadPoints.mockReset().mockImplementation(async (id: string) => saved(id === 'one' ? [made, missed] : [made, made]));
    });

    it('reads exactly the original and the repeat, for this owner', async () => {
        await expect(ask()).resolves.toMatchObject({ score: { before: 74, after: 99 }, points: { before: 1, after: 2, total: 2 } });
        expect(loadScore.mock.calls).toEqual([['one', 'me'], ['two', 'me']]);
        expect(loadPoints.mock.calls).toEqual([['one'], ['two']]);
    });
    it('reads no score when the takes were not measured the same way, and still compares the points', async () => {
        await expect(ask(false)).resolves.toMatchObject({ score: null, points: { before: 1, after: 2 } });
        expect(loadScore).not.toHaveBeenCalled();
    });
    it.each([['error', { kind: 'error' }], ['unread set', { ...saved([made, made]), brief: null, briefReadFailed: true }]])('a failed points read is a failure, never "nothing to compare": %s', async (_case, result) => {
        loadPoints.mockImplementation(async (id: string) => id === 'one' ? result : saved([made, made]));
        await expect(ask()).rejects.toThrow('REPEAT_TAKE_COMPARISON_READ_FAILED');
    });
    it('a failed score read is a failure', async () => {
        loadScore.mockRejectedValueOnce(new Error('SESSION_IMPROVEMENT_READ_FAILED'));
        await expect(ask()).rejects.toThrow('SESSION_IMPROVEMENT_READ_FAILED');
    });
});
