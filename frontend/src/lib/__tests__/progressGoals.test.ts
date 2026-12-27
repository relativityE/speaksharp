import { beforeEach, describe, expect, it } from 'vitest';
import { isKeptProgressGoalsRecord, progressGoalsKey, readProgressGoals, writeProgressGoals } from '../progressGoals';
import { clearLocalStorageExceptUnsettledStarts } from '@/services/recordingLease';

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
