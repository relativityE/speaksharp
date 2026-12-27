import { describe, expect, it, vi } from 'vitest';
import { sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel, sessionImprovementWindowDetail } from '../sessionImprovementCopy';
import { calculateSessionImprovement, assessDelivery, loadLatestImprovement, loadSessionImprovement, pointsMade, readSessionImprovement as readWithPoints, SCORE_POINTS, scoreParts, type ImprovementEvaluation, type ImprovementSession, type SessionImprovement } from '../sessionImprovement';

type ReadPorts = Parameters<typeof readWithPoints>[2];
/** Open Mic takes never ask for points. */
const readSessionImprovement = (sessionId: string, owner: string, ports: Omit<ReadPorts, 'pointsMade'> & Partial<ReadPorts>) =>
    readWithPoints(sessionId, owner, { pointsMade: async () => { throw new Error('asked an Open Mic take for points'); }, ...ports });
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
        expect(result).toEqual({ status: 'baseline', score: 50, firstSession: false, current: same(50) });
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
        // PO 2026-12-27: a saved count that found none gets full marks; NC: a missing or malformed count still gives no score.
        expect(assessDelivery(evalFor(1, null), { ...s, filler_counts: {} })?.filler).toBe(100);
        for (const filler_counts of [null, { um: '2' }, { erm: 1 }]) expect(assessDelivery(evalFor(1, null), { ...s, filler_counts })).toBeNull();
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
        const sessions = async () => [sessionFor(1), { ...sessionFor(2), filler_counts: null }, sessionFor(3)];
        // fillers 1 and 3 in 60 s with pace and pauses ideal: 36 and 28 of the 40 filler points.
        expect(await readSessionImprovement(id(3), 'owner', { evaluation, sessions }))
            .toMatchObject({ status: 'comparison', score: 88, average: 96, points: -8, earlierTakes: 1, skipped: 1 });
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
            expect(await read([pass, {}, pass])).toMatchObject({ status: 'comparison', score: 60, average: 84, points: -24, earlierTakes: 1, skipped: 1 });
            expect(await read([pass, { fillerPass: 2 }, pass])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 1 });
        });

        it.each([['only the newest used the filler pass', [{}, {}, pass], 60], ['only the newest fell back to the plain decode', [pass, pass, {}], 60]])(
            '%s: nothing earlier compares, so it is the new baseline', async (_name, marks, score) => {
                expect(await read(marks)).toMatchObject({ status: 'baseline', score, firstSession: false });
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

    describe('PO 2026-12-27: points per part', () => {
        it('each product adds up to 100, and the shown parts always add up to the shown score', () => {
            for (const points of Object.values(SCORE_POINTS)) expect(Object.values(points).reduce((a, b) => a + b, 0)).toBe(100);
            for (const take of [vector(28, 80, 100), vector(33.4, 66.6, 50.5), { ...vector(91.3, 47.7, 12.2), content: 62.5 }, { ...vector(100, 100, 100), content: 100 }]) {
                const result = calculateSessionImprovement([take]);
                if (result.status !== 'baseline') throw new Error('expected a score');
                expect(scoreParts(result.current).reduce((sum, p) => sum + p.earned, 0)).toBe(result.score);
            }
            expect(scoreParts(vector(28, 80, 100))).toEqual([{ metric: 'filler', earned: 11, max: 40 }, { metric: 'pause', earned: 30, max: 30 }, { metric: 'pace', earned: 24, max: 30 }]);
        });
        const point = (status: 'detected' | 'not_detected' | 'unavailable', partial = false, meaningVerified = true) => ({ label: 'p', status, detectedAtSeconds: null, partial, meaningVerified });
        it('points made: 2 made, 1 partly and 1 missed of 4 is 62.5; NC: a point nobody decided gives nothing', () => {
            expect(pointsMade([point('detected'), point('detected'), point('detected', true), point('not_detected')])).toBe(62.5);
            for (const bad of [[], [point('detected'), point('unavailable')], [point('detected'), point('detected', false, false)]]) expect(pointsMade(bad)).toBeNull();
        });
        const focus = (n: number) => ({ ...sessionFor(n), product: 'focus_points' });
        const rows = new Map([1, 2].map(n => [id(n), evalFor(n, n === 1 ? null : 1)]));
        const ports = { evaluation: async (key: string) => rows.get(key) ?? null, sessions: async () => [focus(1), focus(2)] };
        it('a Focus Points take earns up to 20 of its 100 for its points', async () => {
            // Pace and pauses ideal; 1 and 2 fillers a minute = 90 and 80 out of 100.
            const result = await readSessionImprovement(id(2), 'owner', { ...ports, pointsMade: async (key) => (key === id(2) ? 50 : 100) });
            expect(result).toMatchObject({ status: 'comparison', score: 84, average: 97, points: -13, reference: { content: 100 }, current: { content: 50 } });
        });
        it('without its points it has no score; an earlier take without them is only left out; a failed newest read fails', async () => {
            expect((await readSessionImprovement(id(2), 'owner', { ...ports, pointsMade: async (key) => (key === id(2) ? null : 100) })).status).toBe('partial');
            expect(await readSessionImprovement(id(2), 'owner', { ...ports, pointsMade: async (key) => { if (key === id(1)) throw new Error('x'); return 100; } }))
                .toMatchObject({ status: 'baseline', firstSession: false });
            await expect(readSessionImprovement(id(2), 'owner', { ...ports, pointsMade: async () => { throw new Error('x'); } })).rejects.toThrow();
        });
    });
    describe('PO 2026-12-27: a short newest take', () => {
        const tooShort = { status: 'unavailable', tooShort: { words: 62, seconds: 35 } } as const;
        const scored: SessionImprovement = { status: 'baseline', score: 70, firstSession: true, current: same(70) };
        it('says what it lacks, from its own saved numbers', async () => {
            const evaluation = async () => ({ ...evalFor(1, null), eligible: false, cohort_key: null, word_count: 62, duration_seconds: 35 });
            expect(await readSessionImprovement(id(1), 'owner', { evaluation, sessions: async () => [] })).toEqual(tooShort);
            // NC: another account's row, or a long enough take excluded for another reason, never gets that explanation.
            expect(await readSessionImprovement(id(1), 'someone-else', { evaluation, sessions: async () => [] })).toEqual({ status: 'unavailable' });
            expect(await readSessionImprovement(id(1), 'owner', { evaluation: async () => ({ ...evalFor(1, null), eligible: false }), sessions: async () => [] })).toEqual({ status: 'unavailable' });
        });
        it('the latest scored session is shown, bound to its own id, with the newest one\u2019s reason', async () => {
            const load = vi.fn(async (key: string): Promise<SessionImprovement> => key === 'new' ? tooShort : key === 'mid' ? { status: 'unavailable' } : scored);
            const history = [{ id: 'new', duration: 35 }, { id: 'tiny', duration: 5 }, { id: 'mid', duration: 60 }, { id: 'old', duration: 60 }, { id: 'older', duration: 60 }];
            expect(await loadLatestImprovement(history, 'owner', load)).toEqual({ sessionId: 'old', improvement: scored, newest: tooShort });
            expect(load.mock.calls.map(([key]) => key)).toEqual(['new', 'mid', 'old']);
        });
        it('a scored newest session is the answer; with none scored the newest reason stays; the search is bounded', async () => {
            const one = vi.fn(async () => scored);
            expect(await loadLatestImprovement([{ id: 'a', duration: 60 }, { id: 'b', duration: 60 }], 'owner', one)).toEqual({ sessionId: 'a', improvement: scored, newest: null });
            expect(one).toHaveBeenCalledTimes(1);
            const none = vi.fn(async () => tooShort);
            expect(await loadLatestImprovement(Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, duration: 60 })), 'owner', none)).toEqual({ sessionId: '0', improvement: tooShort, newest: null });
            expect(none).toHaveBeenCalledTimes(5);
            expect(await loadLatestImprovement([], 'owner', none)).toBeNull();
        });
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
            expect(sessionImprovementReason({ status: 'unavailable' })).toBe('No score for this session. A score needs at least 30 seconds and 75 words, with pace, pauses and fillers measured. Your first scored session sets your baseline.');
            expect(sessionImprovementReason({ status: 'unavailable', tooShort: { words: 62, seconds: 35 } })).toBe('No score for this session: 62 words, needs 75. Your first scored session sets your baseline.');
            expect(sessionImprovementReason({ status: 'unavailable', tooShort: { words: 1, seconds: 12.7 } })).toContain('1 word, needs 75 and 12 seconds, needs 30.');
        });
    });
});
