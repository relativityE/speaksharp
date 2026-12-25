/**
 * PO 2026-12-24 (finding #20): the Progress focus an account chose is still there after signing out and back in, and no
 * account id is left behind in the browser (Sam: an account-scoped opaque key, the three validated values only).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { clearLocalStorageExceptUnsettledStarts } from '@/services/recordingLease';
import { isKeptProgressFocusRecord, progressFocusKey, readProgressFocus, writeProgressFocus } from '../progressFocusPreference';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'aaaaaaaa-0000-4000-8000-00000000000b';
const RAW = 'speaksharp_analytics_tool_group_v1:';
const everything = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((k) => `${k}=${localStorage.getItem(k)}`);

describe('the Progress focus survives sign-out without naming the account', () => {
    beforeEach(() => localStorage.clear());

    it('CASUALTY: A → sign out → B → sign out → A: each account gets its own choice back', () => {
        writeProgressFocus(A, 'track_progress');
        clearLocalStorageExceptUnsettledStarts();
        expect(readProgressFocus(B)).toBeNull();
        writeProgressFocus(B, 'custom');
        clearLocalStorageExceptUnsettledStarts();
        expect(readProgressFocus(A)).toBe('track_progress');
        expect(readProgressFocus(B)).toBe('custom');
    });

    it('CASUALTY: after sign-out nothing else is left: no account id, sign-in, transcript, recovery or profile data', () => {
        writeProgressFocus(A, 'track_progress');
        for (const k of ['sb-abcd-auth-token', 'speaksharp_session_recovery_draft', 'transcript', 'profile', `${RAW}${B}`, 'speaksharp_custom_stat_cards_v1']) localStorage.setItem(k, `private ${A}`);
        clearLocalStorageExceptUnsettledStarts();
        expect(everything()).toEqual([`${progressFocusKey(A)}=track_progress`]);
        expect(everything().join()).not.toContain(A);
        expect(everything().join()).not.toContain(A.slice(0, 8));
    });

    it('a record at a focus key that is not exactly one of the three choices is removed at sign-out', () => {
        for (const value of [A, 'track_progress ', '{"focus":"custom"}', 'sound_confident', '']) {
            localStorage.setItem(progressFocusKey(A), value);
            clearLocalStorageExceptUnsettledStarts();
            expect(everything()).toEqual([]);
        }
        expect(isKeptProgressFocusRecord(`${RAW}${A}`, 'custom')).toBe(false);
        expect(isKeptProgressFocusRecord('speaksharp_analytics_tool_group_v1', 'custom')).toBe(false);
        expect(isKeptProgressFocusRecord(`${progressFocusKey(A)}x`, 'custom')).toBe(false);
    });

    it('a choice saved under the old key (which held the account id) moves to the new one, once; the new one wins', () => {
        localStorage.setItem(`${RAW}${A}`, 'track_progress');
        expect(readProgressFocus(A)).toBe('track_progress');
        expect(everything()).toEqual([`${progressFocusKey(A)}=track_progress`]);
        localStorage.setItem(`${RAW}${A}`, 'custom');
        expect(readProgressFocus(A)).toBe('track_progress');
        expect(localStorage.getItem(`${RAW}${A}`)).toBeNull();
    });

    it('accounts that differ by one character have different keys, and a key never contains the account id', () => {
        const keys = Array.from({ length: 5000 }, (_, i) => progressFocusKey(`aaaaaaaa-0000-4000-8000-${i.toString(16).padStart(12, '0')}`));
        expect(new Set(keys).size).toBe(keys.length);
        expect(progressFocusKey(A)).toBe(progressFocusKey(A));
        expect(progressFocusKey(A)).toMatch(/^speaksharp_analytics_tool_group_v1:acct-[0-9a-f]{16}$/);
    });
});
