import { describe, expect, it, vi } from 'vitest';
import { readAssessmentTrend, readSessionImprovement, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const evaluation = (n: number, patch: Partial<ImprovementEvaluation> = {}): ImprovementEvaluation => ({
    session_id: id(n), user_id: 'owner', eligible: true, cohort_key: 'focus-setup', duration_seconds: 60, word_count: 140, wpm: 140,
    previous_comparable_session_id: n > 1 ? id(n - 1) : null, baseline_session_id: n > 1 ? id(1) : null, ...patch,
});
const session = (n: number, patch: Partial<ImprovementSession> = {}): ImprovementSession => ({
    id: id(n), user_id: 'owner', created_at: `2026-12-${String(n).padStart(2, '0')}T00:00:00Z`, status: 'completed', product: 'focus_points',
    pause_metrics: { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 }, filler_counts: { um: 2 }, ...patch,
});
const setup = (evaluations: ImprovementEvaluation[], sessions: ImprovementSession[], shares: Record<string, number | null> = {}) => {
    const pointsMade = vi.fn(async (key: string) => key in shares ? shares[key] : 50);
    const ports = {
        evaluation: async (key: string) => evaluations.find(r => r.session_id === key) ?? null,
        sessions: async (ids: string[]) => sessions.filter(r => ids.includes(r.id)), pointsMade,
    };
    const newestFirst = [...sessions].reverse().map(s => s.id);
    return { ports, pointsMade, newestFirst, read: () => readAssessmentTrend(newestFirst, 'owner', { evaluations, sessions }, ports) };
};

describe('the score and points trend across sessions', () => {
    it('lists the score each review shows and the points made, oldest first, reading each take\u2019s points once', async () => {
        const t = setup([1, 2, 3].map(n => evaluation(n)), [1, 2, 3].map(n => session(n)), { [id(1)]: 0, [id(2)]: 50, [id(3)]: 100 });
        const trend = await t.read();
        expect(t.pointsMade).toHaveBeenCalledTimes(3);
        for (const row of trend.scores) expect(await readSessionImprovement(row.sessionId, 'owner', t.ports)).toMatchObject({ score: row.score, outOf: 100 });
        expect(trend.scores.map(s => s.sessionId)).toEqual([id(1), id(2), id(3)]);
        expect(trend.scores[2].score - trend.scores[0].score).toBe(20);
        expect(trend).toMatchObject({ outOf: 100, scoresLeftOut: 0, hasFocusPoints: true,
            points: [{ sessionId: id(1), share: 0 }, { sessionId: id(2), share: 50 }, { sessionId: id(3), share: 100 }] });
    });
    it('never sets unlike scores side by side: another mode, recording setup, total or filler count', async () => {
        const open = { product: 'open_mic' };
        const judged = { transcript_points: undefined };
        const counted = { ...(session(1).pause_metrics as object), fillerPass: 1 };
        for (const [oldEvaluation, oldSession] of [
            [{}, { pause_metrics: { ...(session(1).pause_metrics as object), speechSpanSeconds: 50 } }], [{}, open], [{ cohort_key: 'older-setup' }, {}], [{}, { ...open, ...judged }], [{}, { pause_metrics: counted }],
        ] as const) {
            const alone = { previous_comparable_session_id: null, baseline_session_id: null };
            const t = setup([evaluation(1, { ...alone, ...oldEvaluation }), evaluation(2, alone)], [session(1, oldSession), session(2)]);
            expect(await t.read()).toMatchObject({ scores: [{ sessionId: id(2) }], scoresLeftOut: 1 });
        }
    });
    it('leaves an unmeasured session out instead of plotting a zero', async () => {
        const t = setup([1, 2].map(n => evaluation(n)), [session(1), session(2, { filler_counts: null })], { [id(1)]: null });
        const trend = await t.read();
        expect(trend.scores).toEqual([]);
        expect(trend.points).toEqual([{ sessionId: id(2), share: 50 }]);
    });
    it('an Open Mic history has no points trend and never asks for points', async () => {
        const t = setup([1, 2].map(n => evaluation(n)), [1, 2].map(n => session(n, { product: 'open_mic' })));
        expect(await t.read()).toMatchObject({ outOf: 80, hasFocusPoints: false, points: [] });
        expect(t.pointsMade).not.toHaveBeenCalled();
    });
    it('a failed read is a failure, never too few sessions; another owner\u2019s rows are never listed', async () => {
        const t = setup([evaluation(1)], [session(1)]);
        t.pointsMade.mockRejectedValue(new Error('SESSION_IMPROVEMENT_READ_FAILED'));
        await expect(t.read()).rejects.toThrow('SESSION_IMPROVEMENT_READ_FAILED');
        const other = setup([evaluation(1, { user_id: 'x' })], [session(1, { user_id: 'x' })]);
        expect(await other.read()).toMatchObject({ scores: [], points: [], outOf: null });
    });
});
