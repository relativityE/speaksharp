import { describe, expect, it, vi } from 'vitest';
import { calculateSessionImprovement, assessDelivery, readSessionImprovement, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

const vector = (filler: number, clarity: number, pace: number, pause: number) => ({ filler, clarity, pace, pause });
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const evalFor = (n: number, prev: number | null): ImprovementEvaluation => ({
    session_id: id(n), user_id: 'owner', eligible: true, cohort_key: 'private|v2|base.en|clarity_v1|freeform',
    duration_seconds: 60, word_count: 140, clarity_raw: 89, filler_count: n, error_marker_count: 1, wpm: 140,
    previous_comparable_session_id: prev === null ? null : id(prev), baseline_session_id: prev === null ? null : id(1),
});
const sessionFor = (n: number): ImprovementSession => ({
    id: id(n), user_id: 'owner', created_at: `2026-12-0${n}T00:00:00Z`, status: 'completed', product: 'open_mic',
    pause_metrics: { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 },
});

describe('Session improvement, v1', () => {
    it('shows the first qualifying take as baseline without fabricating 0%', () => {
        expect(calculateSessionImprovement([vector(80, 80, 80, 80)])).toEqual({ status: 'baseline' });
    });
    it('combines smoothed inputs before calculating a signed relative change', () => {
        const result = calculateSessionImprovement([vector(20, 80, 80, 80), vector(60, 80, 80, 80)]);
        expect(result).toMatchObject({ status: 'comparison', before: 65, after: 70, percent: 7.7 });
    });
    it('uses trailing windows of four with a one-take shift and ignores older takes', () => {
        const result = calculateSessionImprovement([0, 80, 80, 80, 80, 64].map(v => vector(v, v, v, v)));
        expect(result).toMatchObject({ status: 'comparison', before: 80, after: 76, percent: -5 });
    });
    it('does not report a percentage against zero or treat missing pause data as perfect', () => {
        expect(calculateSessionImprovement([vector(0, 0, 0, 0), vector(100, 100, 100, 100)])).toEqual({ status: 'unavailable' });
        expect(assessDelivery(evalFor(1, null), { ...sessionFor(1), pause_metrics: {} })).toBeNull();
    });
    it('does not average fast and slow pace into a perfect result or double-count clarity penalties', () => {
        const s = sessionFor(1);
        const a = assessDelivery({ ...evalFor(1, null), wpm: 170 }, s)!;
        const b = assessDelivery({ ...evalFor(1, null), filler_count: 5, clarity_raw: 40, wpm: 110 }, s)!;
        expect(a.pace).toBeCloseTo(66.7, 1);
        expect(b.pace).toBeCloseTo(a.pace, 8);
        expect(a.clarity).toBe(b.clarity);
        expect(b.filler).toBeLessThan(a.filler);
    });
    it('uses the saved predecessor, never a future, wrong-owner or different-mode session', async () => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = vi.fn(async (key: string) => rows.get(key) ?? null);
        const sessions = vi.fn(async () => [sessionFor(1), sessionFor(2)]);
        expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions })).toMatchObject({ status: 'comparison' });
        expect(evaluation.mock.calls).toEqual([[id(2)], [id(1)]]);
        for (const change of [{ user_id: 'other' }, { product: 'focus_points' }, { created_at: '2026-12-03T00:00:00Z' }]) {
            const wrong = async () => [{ ...sessionFor(1), ...change }, sessionFor(2)];
            expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions: wrong })).toEqual({ status: 'unavailable' });
        }
    });
    it('does not substitute another take for a missing stored reference', async () => {
        const evaluation = async (key: string) => key === id(2) ? evalFor(2, 1) : null;
        expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions: async () => [sessionFor(2)] })).toEqual({ status: 'unavailable' });
    });
});
