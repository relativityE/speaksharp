import { describe, expect, it } from 'vitest';
import { LEASE_BUSY_MESSAGE, buildHolderLabel, interpretAcquireResult, isLeaseRevoked } from '../recordingLeasePolicy';

describe('interpretAcquireResult', () => {
    it('acquired → start (no take-over)', () => {
        expect(interpretAcquireResult({ acquired: true, took_over: false })).toEqual({ action: 'start', tookOver: false });
    });

    it('acquired via force → start with tookOver=true', () => {
        expect(interpretAcquireResult({ acquired: true, took_over: true })).toEqual({ action: 'start', tookOver: true });
    });

    it('held_by_other → blocked with neutral wait and retry copy that names no place (default = stay blocked)', () => {
        expect(interpretAcquireResult({ acquired: false, reason: 'held_by_other', holder_label: 'this browser on MacIntel', started_at: '2026-06-07T04:00:00Z' })).toEqual({
            action: 'blocked',
            holderLabel: 'this browser on MacIntel',
            startedAt: '2026-06-07T04:00:00Z',
            message: LEASE_BUSY_MESSAGE,
        });
    });

    it('held_by_other with no label → falls back to "another device"', () => {
        expect(interpretAcquireResult({ acquired: false, reason: 'held_by_other' })).toEqual({
            action: 'blocked',
            holderLabel: 'another device',
            startedAt: null,
            message: LEASE_BUSY_MESSAGE,
        });
    });

    it('J5.c: the busy copy is truthful for both cases the server cannot tell apart, and never offers a take-over', () => {
        // A take still recording elsewhere, and a tab closed within the lease's 15 s liveness window, both answer held_by_other.
        expect(LEASE_BUSY_MESSAGE).toBe(
            'A recording on your account is still running elsewhere, or was just closed and is still ending. '
            + 'If it\u2019s still running, stop it there. Otherwise wait about 15 seconds, then try again here.');
        // The holder's own label reads "this browser" wherever it is shown, so the copy must not repeat it.
        const labelled = interpretAcquireResult({ acquired: false, reason: 'held_by_other', holder_label: 'this browser on MacIntel' });
        expect(labelled.action === 'blocked' && labelled.message).not.toMatch(/this browser|MacIntel|another device/);
        expect(LEASE_BUSY_MESSAGE).not.toMatch(/take over|takeover/i);
    });

    it('unauthenticated and unknown reasons → error (never silently starts)', () => {
        expect(interpretAcquireResult({ acquired: false, reason: 'unauthenticated' }).action).toBe('error');
        expect(interpretAcquireResult({ acquired: false }).action).toBe('error');
        expect(interpretAcquireResult(null).action).toBe('error');
        expect(interpretAcquireResult(undefined).action).toBe('error');
    });
});

describe('isLeaseRevoked', () => {
    it('true only when the server says valid=false (revoked/released)', () => {
        expect(isLeaseRevoked({ valid: false, reason: 'revoked' })).toBe(true);
        expect(isLeaseRevoked({ valid: true })).toBe(false);
    });
    it('a missing/transient response is NOT a revocation (do not interrupt recording on a network blip)', () => {
        expect(isLeaseRevoked(null)).toBe(false);
        expect(isLeaseRevoked(undefined)).toBe(false);
    });
});

describe('buildHolderLabel', () => {
    it('includes the platform when known, else a generic label; never empty', () => {
        expect(buildHolderLabel('MacIntel')).toBe('this browser on MacIntel');
        expect(buildHolderLabel('')).toBe('this browser');
    });
});
