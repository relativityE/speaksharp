import { describe, expect, it, vi } from 'vitest';
import { calculateSessionImprovement, assessDelivery, readSessionImprovement, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

const vector = (filler: number, pace: number, pause: number) => ({ filler, pace, pause });
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const evalFor = (n: number, prev: number | null): ImprovementEvaluation => ({
    session_id: id(n), user_id: 'owner', eligible: true, cohort_key: 'private|v2|base.en|clarity_v1|freeform',
    duration_seconds: 60, word_count: 140, wpm: 140,
    previous_comparable_session_id: prev === null ? null : id(prev), baseline_session_id: prev === null ? null : id(1),
});
const sessionFor = (n: number): ImprovementSession => ({
    id: id(n), user_id: 'owner', created_at: `2026-12-0${n}T00:00:00Z`, status: 'completed', product: 'open_mic',
    pause_metrics: { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 },
    filler_counts: { um: n },
});

describe('Session improvement, v1', () => {
    it('shows the first qualifying take as baseline without fabricating 0%', () => {
        expect(calculateSessionImprovement([vector(80, 80, 80)])).toEqual({ status: 'baseline' });
    });
    it('combines smoothed inputs before calculating a signed relative change', () => {
        const result = calculateSessionImprovement([vector(20, 80, 80), vector(60, 80, 80)]);
        expect(result).toMatchObject({ status: 'comparison', before: 60, after: 200 / 3, percent: 11.1, latestTakes: 2, priorTakes: 1 });
    });
    it('uses trailing windows of four with a one-take shift and ignores older takes', () => {
        const result = calculateSessionImprovement([0, 80, 80, 80, 80, 64].map(v => vector(v,v,v)));
        // 2026-12-23: the window sizes reported are the ones averaged (latest 4; the 4 ending one take earlier).
        expect(result).toMatchObject({ status: 'comparison', before: 80, after: 76, percent: -5, latestTakes: 4, priorTakes: 4 });
    });
    it('does not report a percentage against zero or treat missing pause data as perfect', () => {
        expect(calculateSessionImprovement([vector(0, 0, 0), vector(100, 100, 100)])).toEqual({ status: 'unavailable' });
        expect(assessDelivery(evalFor(1, null), { ...sessionFor(1), pause_metrics: {} })).toBeNull();
    });
    it('does not average fast and slow pace into a perfect result or include clarity', () => {
        const s = sessionFor(1);
        const a = assessDelivery({ ...evalFor(1, null), wpm: 170 }, s)!;
        const b = assessDelivery({ ...evalFor(1, null), wpm: 110 }, { ...s, filler_counts: { um: 5 } })!;
        expect(a.pace).toBeCloseTo(66.7, 1);
        expect(b.pace).toBeCloseTo(a.pace, 8);
        expect(Object.keys(a)).toEqual(['filler', 'pace', 'pause']);
        expect(assessDelivery(evalFor(1, null), { ...s, filler_counts: {} })).toBeNull();
        expect(b.filler).toBeLessThan(a.filler);
    });
    it('reports individual comparable pace and pause trends without fabricating a zero-filler assessment', () => {
        const result = calculateSessionImprovement([{ filler: 10, pace: 60, pause: 50 }, { filler: null, pace: 80, pause: 70 }]);
        expect(result).toEqual({ status: 'partial', trends: [{ metric: 'pace', before: 60, after: 70 }, { metric: 'pause', before: 50, after: 60 }] });
        expect(calculateSessionImprovement([{ filler: 10, pace: null, pause: 50 }, { filler: null, pace: 80, pause: 70 }]))
            .toEqual({ status: 'partial', trends: [{ metric: 'pause', before: 50, after: 60 }] });
        expect(calculateSessionImprovement([{ filler: null, pace: 80, pause: 70 }])).toEqual({ status: 'unavailable' });
    });
    it('keeps the persisted comparable chain and does not skip a missing measurement', async () => {
        const rows = new Map([1, 2, 3].map(n => [id(n), { ...evalFor(n, n === 1 ? null : n - 1),
            wpm: n === 1 ? 170 : 140 }]));
        const evaluation = async (key: string) => rows.get(key) ?? null;
        const sessions = async () => [sessionFor(1), { ...sessionFor(2), filler_counts: { so: 4 } }, sessionFor(3)];
        const result = await readSessionImprovement(id(3), 'owner', { evaluation, sessions });
        expect(result.status).toBe('partial');
        if (result.status !== 'partial') throw new Error('Expected separate comparable trends');
        expect(result.trends.map(trend => trend.metric)).toEqual(['pace', 'pause']);
        expect(result.trends[0].before).toBeCloseTo(83.333, 2);
        expect(result.trends[0].after).toBeCloseTo(88.889, 2);
        for (const patch of [{ eligible: false }, { user_id: 'other-owner' }, { cohort_key: 'different' }]) {
            const invalid = async (key: string) => key === id(2) ? { ...rows.get(key)!, ...patch } : rows.get(key) ?? null;
            expect(await readSessionImprovement(id(3), 'owner', { evaluation: invalid, sessions })).toEqual({ status: 'unavailable' });
        }
    });
    describe('#1818: takes whose fillers were counted in different ways', () => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = async (key: string) => rows.get(key) ?? null;
        const measured = (n: number, extra: object, um: number): ImprovementSession => {
            const s = sessionFor(n);
            return { ...s, filler_counts: { um }, pause_metrics: { ...(s.pause_metrics as object), ...extra } };
        };
        const read = (marks: object[], um = [4, 4, 12]) => readSessionImprovement(id(3), 'owner', { evaluation, sessions: async () => marks.map((mark, i) => measured(i + 1, mark, um[i])) });
        const pass = { fillerPass: 1 };

        it.each([['only the newest used the filler pass', [{}, {}, pass]], ['only the newest fell back to the plain decode', [pass, pass, {}]],
            ['one in the middle fell back', [pass, {}, pass]], ['a mark is unknown', [pass, { fillerPass: 2 }, pass]]])('%s: pace and pauses only, and it says why', async (_name, marks) => {
            const result = await read(marks);
            expect(result).toMatchObject({ status: 'partial', fillerMethodDiffers: true });
            if (result.status !== 'partial') throw new Error('expected partial');
            expect(result.trends.map(t => t.metric)).toEqual(['pace', 'pause']);
        });

        it('control: takes counted the same way keep the full comparison', async () => {
            expect((await read([{}, {}, {}])).status).toBe('comparison');
            expect((await read([pass, pass, pass])).status).toBe('comparison');
        });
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
