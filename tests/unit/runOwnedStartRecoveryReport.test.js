// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    buildRunOwnedStartRecoveryReport,
    collectRunOwnedStartRecovery,
    runOwnedAccountDigest,
} from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

// J7.c recovery adapter: two linked facts (the exact committed receipt AND an independent Auth not-found for the same account)
// or no CLEARED report. Already-absent, swapped target, lost response, holds and Auth doubt never clear.
const target = { key: '2026-12-16-run-49809044924/J7.c', runId: '49809044924', attempt: 1, leg: 'J7.c' };
const userId = '3f1c2a9e-5b7d-4e2a-9c1b-0a2b3c4d5e6f';
const pin = runOwnedAccountDigest({ ...target, userId });
const receipt = { status: 'CLEARED', target: target.key, runId: target.runId, attempt: 1, leg: 'J7.c', pinned: true,
    found: 1, deleted: 1, remaining: 0, completedAt: '2026-12-17T02:00:00.000Z' };
const report = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: target.runId, attempt: 1, leg: 'J7.c' };
const gone = { status: 'not_found' };

describe('runOwnedAccountDigest', () => {
    it('is legAccountDigest v1 over run, attempt, leg and the lowercase account id', () => {
        expect(pin).toMatch(/^[0-9a-f]{64}$/);
        expect(runOwnedAccountDigest({ ...target, userId: userId.toUpperCase() })).toBe(pin);
        for (const other of [{ attempt: 2 }, { leg: 'J7.b' }, { runId: '49809044925' }])
            expect(runOwnedAccountDigest({ ...target, userId, ...other })).not.toBe(pin);
    });
});

describe('buildRunOwnedStartRecoveryReport', () => {
    it('clears only with the exact committed receipt AND an independent not-found', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt, account: gone })).toEqual({ cleared: true, report });
        // A repeat or a lost-response read carries the same committed receipt.
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, repeated: true }, account: gone }))
            .toEqual({ cleared: true, report });
    });

    it('already absent (NOTHING_FOUND) never clears, whatever Auth says', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { status: 'NOTHING_FOUND', found: 0 }, account: gone }))
            .toEqual({ cleared: false, reason: 'nothing-found' });
    });

    it('a swapped target, run, attempt or leg never clears', () => {
        for (const swap of [{ target: '2026-12-16-run-1/J7.c' }, { runId: '1' }, { attempt: 2 }, { leg: 'J7.b' }])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, ...swap }, account: gone }))
                .toEqual({ cleared: false, reason: 'receipt-target-mismatch' });
        expect(buildRunOwnedStartRecoveryReport({ target: { ...target, leg: 'J7.b' }, receipt, account: gone }))
            .toEqual({ cleared: false, reason: 'receipt-target-mismatch' });
    });

    it('holds, unrecovered and malformed receipts never clear', () => {
        for (const [status, reason] of [['HOLD_SHAPE', 'hold-shape'], ['HOLD_IDENTITY_MISMATCH', 'hold-identity-mismatch'],
            ['HOLD_IDENTITY_UNPINNED', 'hold-identity-unpinned'], ['NOT_RECOVERED', 'not-recovered'], ['OK', 'receipt-status-unknown']])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, status }, account: gone })).toEqual({ cleared: false, reason });
        for (const bad of [{ found: 0 }, { deleted: 0 }, { remaining: 1 }, { pinned: false }, { found: '1' }])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, ...bad }, account: gone }))
                .toEqual({ cleared: false, reason: 'receipt-counts-invalid' });
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, completedAt: null }, account: gone }))
            .toEqual({ cleared: false, reason: 'receipt-uncommitted' });
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: null, account: gone })).toEqual({ cleared: false, reason: 'receipt-absent' });
    });

    it('the receipt alone never clears: Auth must say not found for the same account', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt, account: { status: 'found' } }))
            .toEqual({ cleared: false, reason: 'account-still-present' });
        for (const account of [{ status: 'error' }, undefined, {}])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt, account })).toEqual({ cleared: false, reason: 'account-unverified' });
    });

    it('never puts the pin in its answer', () => {
        const all = [buildRunOwnedStartRecoveryReport({ target, receipt, account: gone }),
            buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, status: 'HOLD_SHAPE' }, account: gone })];
        expect(JSON.stringify(all)).not.toContain(pin);
    });
});

describe('collectRunOwnedStartRecovery', () => {
    const calls = [];
    const rpcWith = (answers) => async (name, args) => {
        calls.push({ name, args });
        const answer = answers[name];
        if (answer instanceof Error) throw answer;
        return answer;
    };
    const auth = (status) => async () => ({ status });

    it('calls the recovery once with the pin, then the independent Auth read, and clears', async () => {
        calls.length = 0;
        const result = await collectRunOwnedStartRecovery({ target, userId, pin,
            rpc: rpcWith({ recover_run_owned_interrupted_start_v1: receipt }), getUserById: auth('not_found') });
        expect(result).toEqual({ cleared: true, report });
        expect(calls).toEqual([{ name: 'recover_run_owned_interrupted_start_v1', args: { p_target: target.key, p_owner_digest: pin } }]);
    });

    it('lost response: resumes by reading the committed receipt, never by calling the recovery again', async () => {
        calls.length = 0;
        const result = await collectRunOwnedStartRecovery({ target, userId, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ recover_run_owned_interrupted_start_v1: new Error('socket hang up'), read_run_owned_start_recovery_v1: receipt }) });
        expect(result).toEqual({ cleared: true, report });
        expect(calls.map(({ name }) => name)).toEqual(['recover_run_owned_interrupted_start_v1', 'read_run_owned_start_recovery_v1']);
        expect(calls[1].args).toEqual({ p_target: target.key });
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, userId, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ recover_run_owned_interrupted_start_v1: new Error('lost'), read_run_owned_start_recovery_v1: new Error('lost') }) }))
            .toEqual({ cleared: false, reason: 'receipt-unreadable' });
    });

    it('a pin that is not this account\'s digest for this exact target calls nothing', async () => {
        calls.length = 0;
        const rpc = rpcWith({ recover_run_owned_interrupted_start_v1: receipt });
        for (const [input, reason] of [
            [{ pin: runOwnedAccountDigest({ ...target, leg: 'J7.b', userId }) }, 'identity-input-mismatch'],
            [{ userId: '3f1c2a9e-5b7d-4e2a-9c1b-0a2b3c4d5e60' }, 'identity-input-mismatch'],
            [{ pin: 'not-a-digest' }, 'identity-input-invalid'],
            [{ userId: 'not-a-uuid' }, 'identity-input-invalid'],
        ]) expect(await collectRunOwnedStartRecovery({ target, userId, pin, rpc, getUserById: auth('not_found'), ...input })).toEqual({ cleared: false, reason });
        expect(calls).toEqual([]);
    });

    it('an Auth error or a still-present account never clears', async () => {
        const rpc = rpcWith({ recover_run_owned_interrupted_start_v1: receipt });
        expect(await collectRunOwnedStartRecovery({ target, userId, pin, rpc, getUserById: async () => { throw new Error('503'); } }))
            .toEqual({ cleared: false, reason: 'account-unverified' });
        expect(await collectRunOwnedStartRecovery({ target, userId, pin, rpc, getUserById: auth('found') }))
            .toEqual({ cleared: false, reason: 'account-still-present' });
    });
});
