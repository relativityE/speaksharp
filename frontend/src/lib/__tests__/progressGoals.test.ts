import { beforeEach, describe, expect, it } from 'vitest';
import { isKeptProgressGoalsRecord, progressGoalsKey, readProgressGoals, writeProgressGoals } from '../progressGoals';
import { clearLocalStorageExceptUnsettledStarts } from '@/services/recordingLease';
import { goalProgress, type GoalTake } from '@/services/progress/goalProgress';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
describe('ranked goals kept in this browser (PO 2026-12-27)', () => {
    beforeEach(() => localStorage.clear());
    it('keeps the order per account, names no account, and choosing nothing leaves no record', () => {
        expect(writeProgressGoals(A, ['pace', 'pauses'])).toBe(true);
        expect([readProgressGoals(A), readProgressGoals(B)]).toEqual([['pace', 'pauses'], []]);
        expect(progressGoalsKey(A)).not.toContain(A);
        expect(writeProgressGoals(A, [])).toBe(true);
        expect(localStorage.length).toBe(0);
    });
    it('sign-out keeps exactly this record and nothing else', () => {
        writeProgressGoals(A, ['fillers']);
        localStorage.setItem('speaksharp:user-goals:user:x', '{"weeklyGoal":5}');
        clearLocalStorageExceptUnsettledStarts();
        expect([localStorage.length, readProgressGoals(A)]).toEqual([1, ['fillers']]);
    });
    it.each(['[]', '["pace","pace"]', '["clarity"]', '["pace", "pauses"]', '{"pace":118}', 'x'])('NC: %s is never read and never kept', (value) => {
        localStorage.setItem(progressGoalsKey(A), value);
        expect(readProgressGoals(A)).toEqual([]);
        expect(isKeptProgressGoalsRecord(progressGoalsKey(A), value)).toBe(false);
    });
    it('NC: another key shape is never kept', () => expect(isKeptProgressGoalsRecord(`${progressGoalsKey(A)}x`, '["pace"]')).toBe(false));
});

const PAUSES = { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 20 };
const take = (over: Partial<GoalTake> = {}): GoalTake => ({ product: 'open_mic', wpm: 120, pausesPerMin: 10, silencePercent: 20, fillersPerMin: 3, measurements: PAUSES, ...over });
describe('where a goal stands now and before (PO 2026-12-27)', () => {
    it('now is the newest take, before is the average of up to four earlier ones of the same product', () => {
        const takes = [take({ wpm: 118 }), take({ wpm: 100 }), take({ wpm: 500, product: 'focus_points' }), take({ wpm: 110 }), take({ wpm: 90 }), take({ wpm: 104 }), take({ wpm: 999 })];
        expect(goalProgress('pace', takes)).toMatchObject({ now: '118 words a minute', before: '101 words a minute', earlier: 4 });
        expect(goalProgress('pauses', [take({ pausesPerMin: 13.3, silencePercent: 18.4 }), take()])).toMatchObject({ now: '18% silence, 13.3 pauses a minute', before: '20% silence, 10.0 pauses a minute', earlier: 1 });
    });
    it.each([['missing', null], ['incomplete', { silencePercentage: 20 }], ['an unheard take', { transitionPauses: 0, extendedPauses: 0, longestPause: 0, silencePercentage: 0 }]])(
        'criterion 6: a pause rate beside %s pause measurements is never part of a change', (_name, measurements) => {
            expect(goalProgress('pauses', [take(), take({ measurements })])).toMatchObject({ before: null, earlier: 0 });
            expect(goalProgress('pauses', [take({ measurements }), take(), take()])).toMatchObject({ earlier: 1 });
            expect(goalProgress('pace', [take(), take({ measurements: null })])).toMatchObject({ earlier: 1 });
        });
    it('no fillers says so as best effort, never as a measured zero', () => {
        expect(goalProgress('fillers', [take({ fillersPerMin: 0 }), take()])).toMatchObject({ now: '0 detected, best effort', before: '3.0 a minute' });
    });
    it('NC: an unmeasured take is skipped, and with none measured there is no number', () => {
        expect(goalProgress('fillers', [take({ fillersPerMin: null }), take({ fillersPerMin: 2 })])).toMatchObject({ now: '2.0 a minute', before: null, earlier: 0 });
        expect(goalProgress('pauses', [take({ silencePercent: null })])).toBeNull();
        expect(goalProgress('pace', [])).toBeNull();
    });
});
