import { describe, expect, it, vi } from 'vitest';
import { sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel, sessionImprovementWindowDetail } from '../sessionImprovementCopy';
import { calculateSessionImprovement, assessDelivery, loadSessionImprovement, readSessionImprovement, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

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
    const same = (n: number) => vector(n, n, n);
    const shown = (scores: number[]) => {
        const result = calculateSessionImprovement(scores.map(same));
        return `${sessionImprovementScoreLabel(result)} · ${sessionImprovementChangeLabel(result)}`;
    };
    it('PO 2026-12-24: 40, 55, 50, 62 read as a score plus points against the average of the earlier sessions', () => {
        expect(shown([40])).toBe('40 / 100 · First session sets your baseline');
        expect(shown([40, 55])).toBe('55 / 100 · +15 pts vs. your first session (40)');
        expect(shown([40, 55, 50])).toBe('50 / 100 · +2 pts vs. your recent average (48)');
        expect(shown([40, 55, 50, 62])).toBe('62 / 100 · +14 pts vs. your recent average (48)');
    });
    it('writes a drop, a single point and no change plainly', () => {
        expect(shown([80, 65])).toBe('65 / 100 · \u221215 pts vs. your first session (80)');
        expect(shown([80, 81])).toBe('81 / 100 · +1 pt vs. your first session (80)');
        expect(shown([80, 80])).toBe('80 / 100 · 0 pts vs. your first session (80)');
    });
    it('averages only the four takes before this one, never this one or older ones', () => {
        const result = calculateSessionImprovement([0, 80, 80, 80, 80, 64].map(same));
        expect(result).toMatchObject({ status: 'comparison', score: 64, average: 80, points: -16, earlierTakes: 4 });
        expect(sessionImprovementWindowDetail(result)).toBe('Your recent average uses your 4 earlier matching sessions.');
    });
    it('the points are always the shown score minus the shown average', () => {
        for (const scores of [[40.4, 55.6], [33.3, 66.6, 50.5], [10.5, 20.5, 30.5, 40.5, 99.5]]) {
            const r = calculateSessionImprovement(scores.map(same));
            if (r.status !== 'comparison') throw new Error('expected a comparison');
            expect([r.score, r.average, r.points].every(Number.isInteger)).toBe(true);
            expect(r.points).toBe(r.score - r.average);
        }
    });
    it('a zero average still gives points (a percentage could not)', () => {
        expect(shown([0, 100])).toBe('100 / 100 · +100 pts vs. your first session (0)');
    });
    it('skips an earlier take that was not fully measured, and says so', () => {
        const result = calculateSessionImprovement([same(40), { filler: null, pace: 100, pause: 100 }, same(50)]);
        expect(result).toMatchObject({ status: 'comparison', score: 50, average: 40, points: 10, earlierTakes: 1, skipped: 1 });
        // It is no longer certain that the one left is the person's first session.
        expect(sessionImprovementChangeLabel(result)).toBe('+10 pts vs. your earlier session (40)');
        expect(sessionImprovementWindowDetail(result)).toBe('Compared with your 1 earlier matching session. Left out: 1 session that wasn\u2019t fully measured or counted fillers another way.');
    });
    it('with no earlier take left to compare, this one is the new baseline, never called the first', () => {
        const result = calculateSessionImprovement([{ filler: null, pace: 100, pause: 100 }, null, same(50)]);
        expect(result).toEqual({ status: 'baseline', score: 50, firstSession: false });
        expect(sessionImprovementChangeLabel(result)).toBe('This session sets your new baseline');
    });
    it('does not treat missing pause data as perfect', () => {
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
    it('a take without all three signals gets no score: its pace and pauses are set beside the earlier averages', () => {
        const result = calculateSessionImprovement([{ filler: 10, pace: 60, pause: 50 }, { filler: null, pace: 80, pause: 70 }]);
        expect(result).toEqual({ status: 'partial', trends: [{ metric: 'pace', before: 60, after: 80 }, { metric: 'pause', before: 50, after: 70 }] });
        expect(calculateSessionImprovement([{ filler: 10, pace: null, pause: 50 }, { filler: null, pace: 80, pause: 70 }]))
            .toEqual({ status: 'partial', trends: [{ metric: 'pause', before: 50, after: 70 }] });
        expect(calculateSessionImprovement([{ filler: null, pace: 80, pause: 70 }])).toEqual({ status: 'unavailable' });
        expect(calculateSessionImprovement([same(50), null])).toEqual({ status: 'unavailable' });
        expect(calculateSessionImprovement([])).toEqual({ status: 'unavailable' });
    });
    it('reads the saved chain: an unmeasured middle take is skipped, but a broken chain still gives nothing', async () => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = async (key: string) => rows.get(key) ?? null;
        const sessions = async () => [sessionFor(1), { ...sessionFor(2), filler_counts: { so: 4 } }, sessionFor(3)];
        // fillers 1 and 3 in 60 s with pace and pauses ideal: 97 and 90.
        expect(await readSessionImprovement(id(3), 'owner', { evaluation, sessions }))
            .toMatchObject({ status: 'comparison', score: 90, average: 97, points: -7, earlierTakes: 1, skipped: 1 });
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

        it('only takes counted the same way as the newest are averaged', async () => {
            expect(await read([pass, {}, pass])).toMatchObject({ status: 'comparison', score: 67, average: 87, points: -20, earlierTakes: 1, skipped: 1 });
            expect(await read([pass, { fillerPass: 2 }, pass])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 1 });
        });

        it.each([['only the newest used the filler pass', [{}, {}, pass], 67], ['only the newest fell back to the plain decode', [pass, pass, {}], 67]])(
            '%s: nothing earlier compares, so it is the new baseline', async (_name, marks, score) => {
                expect(await read(marks)).toEqual({ status: 'baseline', score, firstSession: false });
            });

        it('an unknown mark on the newest take gives it no score', async () => {
            expect((await read([pass, pass, { fillerPass: 2 }])).status).toBe('partial');
        });

        it('control: takes counted the same way keep the full comparison', async () => {
            expect((await read([{}, {}, {}])).status).toBe('comparison');
            expect((await read([pass, pass, pass])).status).toBe('comparison');
        });
    });
    it('uses the saved predecessor, never a future or wrong-owner session', async () => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = vi.fn(async (key: string) => rows.get(key) ?? null);
        const sessions = vi.fn(async () => [sessionFor(1), sessionFor(2)]);
        expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions })).toMatchObject({ status: 'comparison' });
        expect(evaluation.mock.calls).toEqual([[id(2)], [id(1)]]);
        for (const change of [{ user_id: 'other' }, { created_at: '2026-12-03T00:00:00Z' }]) {
            const wrong = async () => [{ ...sessionFor(1), ...change }, sessionFor(2)];
            expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions: wrong })).toEqual({ status: 'unavailable' });
        }
    });
    it.each([['the other product', 'focus_points'], ['no recorded product', null]])('an earlier take with %s is left out, and this take keeps its score', async (_name, product) => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = async (key: string) => rows.get(key) ?? null;
        const read = (odd: number[]) => readSessionImprovement(id(3), 'owner', { evaluation, sessions: async () => [1, 2, 3].map(n => (odd.includes(n) ? { ...sessionFor(n), product } : sessionFor(n))) });
        expect(await read([1])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 1 });
        expect(await read([2])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 1 });
        expect(await read([1, 2])).toMatchObject({ status: 'baseline', firstSession: false });
    });
    it.each([['was not read', undefined], ['is not one the app knows', 'other']])('NC: an earlier take whose product %s is never silently left out', async (_name, product) => {
        const rows = new Map([1, 2, 3].map(n => [id(n), evalFor(n, n === 1 ? null : n - 1)]));
        const evaluation = async (key: string) => rows.get(key) ?? null;
        const sessions = async () => [{ ...sessionFor(1), product } as unknown as ImprovementSession, sessionFor(2), sessionFor(3)];
        expect(await readSessionImprovement(id(3), 'owner', { evaluation, sessions })).toEqual({ status: 'unavailable' });
    });
    it('does not substitute another take for a missing stored reference', async () => {
        const evaluation = async (key: string) => key === id(2) ? evalFor(2, 1) : null;
        expect(await readSessionImprovement(id(2), 'owner', { evaluation, sessions: async () => [sessionFor(2)] })).toEqual({ status: 'unavailable' });
    });

    describe('CR-6: a read that failed is a failure, never "not enough takes"', () => {
        const reply = vi.hoisted(() => ({ evaluation: {} as { data?: unknown; error?: unknown }, sessions: {} as { data?: unknown; error?: unknown } }));
        vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from: (table: string) => {
            const answer = () => (table === 'sessions' ? reply.sessions : reply.evaluation);
            const chain: Record<string, unknown> = { then: (done: (v: unknown) => unknown) => Promise.resolve(answer()).then(done) };
            for (const step of ['select', 'eq', 'in', 'limit', 'order']) chain[step] = () => chain;
            for (const last of ['maybeSingle', 'single']) chain[last] = async () => answer();
            return chain;
        } }) }));
        const failure = { data: null, error: { code: '57014', message: 'timeout' } };
        it('a failed evaluation read or a failed session read rejects', async () => {
            reply.evaluation = failure;
            reply.sessions = { data: [sessionFor(1)], error: null };
            await expect(loadSessionImprovement(id(1), 'owner')).rejects.toThrow('SESSION_IMPROVEMENT_READ_FAILED');
            reply.evaluation = { data: evalFor(1, null), error: null };
            reply.sessions = failure;
            await expect(loadSessionImprovement(id(1), 'owner')).rejects.toThrow('SESSION_IMPROVEMENT_READ_FAILED');
        });
        it('CONTROL: a read that finds no evaluation is still "unavailable"', async () => {
            reply.evaluation = { data: null, error: null };
            await expect(loadSessionImprovement(id(1), 'owner')).resolves.toEqual({ status: 'unavailable' });
        });
        it('each state gives its own reason', () => {
            expect(sessionImprovementReason({ status: 'failed' })).toBe('Session improvement couldn’t load. Refresh to try again.');
            expect(sessionImprovementReason({ status: 'unavailable' })).toMatch(/^Needs a saved session with pace, pauses and fillers measured/);
        });
    });
});
