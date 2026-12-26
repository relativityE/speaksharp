/**
 * PO 2026-12-26: the cards an account picked for its Custom focus are still there after signing out and back in, for that
 * account only, and nothing in the browser names the account.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { clearLocalStorageExceptUnsettledStarts } from '@/services/recordingLease';
import { customPicksKey, isKeptCustomPicksRecord, readCustomPicks, writeCustomPicks } from '../progressCustomPicks';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'aaaaaaaa-0000-4000-8000-00000000000b';
const OLD_STATS = 'speaksharp_custom_stat_cards_v1';
const OLD_SLIDES = 'speaksharp_custom_analysis_slides_v1';
const everything = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((k) => `${k}=${localStorage.getItem(k)}`);
const mine = { stats: ['total_sessions', 'speaking_pace'], slides: ['weekly_activity'] };
const theirs = { stats: ['pause_rhythm'], slides: ['filler_words', 'pace_trend'] };

describe('Custom cards survive sign-out without naming the account', () => {
    beforeEach(() => localStorage.clear());

    it('CASUALTY: A → sign out → B → sign out → A: each account gets its own cards back', () => {
        writeCustomPicks(A, mine);
        clearLocalStorageExceptUnsettledStarts();
        expect(readCustomPicks(B)).toBeNull();
        writeCustomPicks(B, theirs);
        clearLocalStorageExceptUnsettledStarts();
        expect(readCustomPicks(A)).toEqual(mine);
        expect(readCustomPicks(B)).toEqual(theirs);
    });

    it('only card names are kept, under a key that does not hold the account id', () => {
        writeCustomPicks(A, mine);
        localStorage.setItem('sb-abcd-auth-token', `private ${A}`);
        clearLocalStorageExceptUnsettledStarts();
        expect(everything()).toEqual([`${customPicksKey(A)}=${JSON.stringify(mine)}`]);
        expect(everything().join()).not.toContain(A.slice(0, 8));
        expect(customPicksKey(A)).not.toBe(customPicksKey(B));
    });

    it('NEGATIVE CONTROL: anything but a list of known card names is removed at sign-out and never read', () => {
        for (const value of [A, '', '[]', '{}', JSON.stringify({ stats: [A], slides: ['pace_trend'] }), JSON.stringify({ ...mine, note: 'private' }),
            JSON.stringify({ stats: [], slides: ['pace_trend'] }), JSON.stringify({ stats: ['speaking_pace', 'speaking_pace'], slides: ['pace_trend'] }), ` ${JSON.stringify(mine)}`]) {
            localStorage.setItem(customPicksKey(A), value);
            expect(isKeptCustomPicksRecord(customPicksKey(A), value)).toBe(false);
            clearLocalStorageExceptUnsettledStarts();
            expect(everything()).toEqual([]);
        }
        expect(isKeptCustomPicksRecord(`${customPicksKey(A)}x`, JSON.stringify(mine))).toBe(false);
        expect(isKeptCustomPicksRecord(OLD_STATS, JSON.stringify(mine))).toBe(false);
    });

    it('CASUALTY (review of 3dc732d9): old shared records name no account, so no account ever gets them, with or without a sign-out', () => {
        localStorage.setItem(OLD_STATS, JSON.stringify(['total_sessions']));
        localStorage.setItem(OLD_SLIDES, JSON.stringify(['weekly_activity']));
        // The browser moves from A to B without A's sign-out clearing anything.
        expect(readCustomPicks(B)).toBeNull();
        expect(readCustomPicks(A)).toBeNull();
        writeCustomPicks(A, mine);
        expect(readCustomPicks(B)).toBeNull();
        expect(readCustomPicks(A)).toEqual(mine);
        clearLocalStorageExceptUnsettledStarts();
        expect(everything()).toEqual([`${customPicksKey(A)}=${JSON.stringify(mine)}`]);
    });
});
