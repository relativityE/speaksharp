import { describe, expect, it } from 'vitest';
import { calculateOverallStats } from '@/lib/analyticsUtils';
import type { PracticeSession } from '@/types/session';
import { signalsFromSession } from '@/utils/aggregateProgress';
import { goalProgress, type GoalTake } from '../goalProgress';
import { pausesShareMethod, scoresSharePauseMethod } from '../pauseComparison';
import { compareScores } from '../repeatTakeComparison';
import { readSessionImprovement, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

const PAUSES = { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 };
const old = PAUSES;
const fresh = { ...PAUSES, speechSpanSeconds: 50 };
/** More than 5 s longer than the 60 s take it is saved with. */
const tooLong = { ...PAUSES, speechSpanSeconds: 66 };
const unreadable = { ...PAUSES, speechSpanSeconds: 'x' };
const silent = { transitionPauses: 0, extendedPauses: 0, longestPause: 0, silencePercentage: 0 };
const take = (pause_metrics: unknown) => ({ pause_metrics, duration: 60 });

describe('criterion 6: pauses and whole scores are compared only between takes measured the same way', () => {
    it.each([
        ['old and old', old, old, true, true], ['new and new', fresh, fresh, true, true],
        ['old and new', old, fresh, false, false], ['new and old', fresh, old, false, false],
        ['a speech length the take cannot have', fresh, tooLong, false, false], ['that take with itself', tooLong, tooLong, false, false],
        ['an unreadable mark', unreadable, unreadable, false, false],
        ['a take nobody was heard in', old, silent, false, true],
    ])('%s', (_name, a, b, pauses, scores) => {
        expect(pausesShareMethod(take(a), take(b))).toBe(pauses);
        expect(scoresSharePauseMethod(take(a), take(b))).toBe(scores);
    });

    const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const read = (marks: unknown[]) => {
        const evaluations = marks.map((_, i): ImprovementEvaluation => ({ session_id: id(i + 1), user_id: 'owner', eligible: true, cohort_key: 'c',
            duration_seconds: 60, word_count: 140, wpm: 140, previous_comparable_session_id: i ? id(i) : null, baseline_session_id: i ? id(1) : null }));
        const sessions = marks.map((pause_metrics, i): ImprovementSession => ({ id: id(i + 1), user_id: 'owner', status: 'completed', product: 'open_mic',
            created_at: `2026-12-0${i + 1}T00:00:00Z`, pause_metrics, filler_counts: { um: 1 } }));
        return readSessionImprovement(id(marks.length), 'owner', { evaluation: async key => evaluations.find(e => e.session_id === key) ?? null,
            sessions: async () => sessions, pointsMade: async () => null });
    };
    it('the session score: the other way is left out of the average, never turned into a change', async () => {
        expect(await read([old, old])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 0 });
        expect(await read([fresh, fresh])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 0 });
        expect(await read([old, fresh])).toMatchObject({ status: 'baseline', firstSession: false });
        expect(await read([fresh, old, fresh])).toMatchObject({ status: 'comparison', earlierTakes: 1, skipped: 1 });
    });
    it('a take whose speech length cannot be right has no score, so it shows no change either way', async () => {
        for (const marks of [[fresh, tooLong], [old, unreadable]]) expect(['partial', 'unavailable']).toContain((await read(marks)).status);
        expect(await read([tooLong, fresh])).toMatchObject({ status: 'baseline' });
    });
    it('the pause rate is divided by the speech the pauses were measured over', async () => {
        expect(await read([fresh])).toMatchObject({ measured: { pausesPerMin: 60 * 3 / 50, pauseMethod: 'speech_span' } });
        expect(await read([old])).toMatchObject({ measured: { pausesPerMin: 3, pauseMethod: 'whole_recording' } });
    });
    it('a linked repeat says why its two scores are not compared', async () => {
        const [before, after] = [await read([old]), await read([fresh])];
        expect(compareScores(before, after)).toEqual({ status: 'pauses_differ' });
        expect(compareScores(after, after)).toMatchObject({ status: 'compared' });
        expect(compareScores(before, before)).toMatchObject({ status: 'compared' });
    });
    it('the pace and pauses goals leave the other way out, and the fillers goal does not', () => {
        const goalTake = (measurements: unknown): GoalTake => ({ product: 'open_mic', wpm: 140, pausesPerMin: 3, silencePercent: 10, fillersPerMin: 1, measurements });
        expect(goalProgress('pauses', [goalTake(fresh), goalTake(old)])).toMatchObject({ before: null, earlier: 0 });
        expect(goalProgress('pauses', [goalTake(fresh), goalTake(old), goalTake(fresh)])).toMatchObject({ earlier: 1 });
        expect(goalProgress('pace', [goalTake(fresh), goalTake(old)])).toMatchObject({ before: null, earlier: 0 });
        expect(goalProgress('pace', [goalTake(old), goalTake(old)])).toMatchObject({ earlier: 1 });
        expect(goalProgress('fillers', [goalTake(fresh), goalTake(old)])).toMatchObject({ earlier: 1 });
    });
    it('the average pace never mixes the two ways, and an unmeasured pace is never worked out again', () => {
        const session = ([pause_metrics, wpm]: [unknown, number | null]) => ({ id: 's', user_id: 'u', created_at: '2026-12-01T00:00:00Z', duration: 60, total_words: 120, wpm, pause_metrics }) as PracticeSession;
        const stats = (...takes: [unknown, number | null][]) => calculateOverallStats(takes.map(session));
        expect(stats([fresh, 144], [old, 120])).toMatchObject({ averageWPM: 144, paceSessionCount: 1 });
        expect(stats([old, 120], [fresh, 144])).toMatchObject({ averageWPM: 120, paceSessionCount: 1 });
        expect(stats([fresh, 144], [fresh, 144])).toMatchObject({ averageWPM: 144, paceSessionCount: 2 });
        expect(stats([null, null], [old, 120])).toMatchObject({ averageWPM: 120, paceSessionCount: 1 });
        expect(stats([null, null])).toMatchObject({ averageWPM: null, paceSessionCount: 0 });
        expect(signalsFromSession(session([null, null])).wpm).toBeNull();
    });
    it('the average Clear delivery never mixes the two ways either, because pace is part of that score', () => {
        const session = ([pause_metrics, clarity_score]: [unknown, number]) => ({ id: 's', user_id: 'u', created_at: '2026-12-01T00:00:00Z', duration: 60,
            total_words: 120, wpm: 120, clarity_score, filler_counts: { um: 1 }, pause_metrics, transcript_state: 'available' }) as unknown as PracticeSession;
        const stats = (...takes: [unknown, number][]) => calculateOverallStats(takes.map(session));
        expect(stats([fresh, 80], [old, 97])).toMatchObject({ avgClarity: '80.0', clarityPaceLeftOut: 1 });
        expect(stats([old, 97], [fresh, 80])).toMatchObject({ avgClarity: '97.0', clarityPaceLeftOut: 1 });
        expect(stats([fresh, 80], [fresh, 90])).toMatchObject({ avgClarity: '85.0', clarityPaceLeftOut: 0 });
        expect(stats([old, 80], [old, 90])).toMatchObject({ avgClarity: '85.0', clarityPaceLeftOut: 0 });
    });
    it('the average pause rate never mixes the two ways', () => {
        const session = (pause_metrics: unknown) => ({ id: 's', user_id: 'u', created_at: '2026-12-01T00:00:00Z', duration: 60, pause_metrics }) as PracticeSession;
        const rate = (...marks: unknown[]) => calculateOverallStats(marks.map(session)).avgPausesPerMin;
        expect(rate(fresh, old)).toBe('3.6');
        expect(rate(old, fresh)).toBe('3.0');
        expect(rate(tooLong, old)).toBe('3.0');
        expect(rate(tooLong)).toBeNull();
    });
});
