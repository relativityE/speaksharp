import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownAppInstance, type AppInstanceStatus, type InstanceRpc } from '@/services/appInstance';

/**
 * J1.e regression: the sign-out handoff between the old document and a fresh sign-in.
 *
 * Two sandbox runs with enforcement ON saved the crossed take, then the fresh sign-in never reached the trial wall. The
 * run that passed logged the old app slot's close as accepted BEFORE the fresh document's first admission check. These
 * tests force the other orderings deterministically against a model of the server's strict one-instance rule
 * (20261203180000_strict_app_instance.sql): one row per account; a different document is admitted only when that row is
 * gone, or its 90 s deadline has passed with no recording lease heartbeating in the last 15 s.
 *
 * The J1.e assertion is the admission behind the trial wall: the wall renders only once the fresh document is `active`
 * (AccountAppInstance renders its children for `active`). The spec waits 30 s for the wall.
 */
type Row = { session: string; instance: string; deadline: number };

function strictServer() {
    let row: Row | null = null;
    let leaseHeartbeatAt = -Infinity;
    const leaseLive = () => Date.now() - leaseHeartbeatAt < 15_000;
    const as = (session: string): InstanceRpc => async (operation, instance) => {
        const now = Date.now();
        if (operation === 'open_app_instance') {
            const same = row?.instance === instance && row.session === session;
            if (!row || same || (row.deadline <= now && !leaseLive())) {
                row = { session, instance, deadline: now + 90_000 };
                return { data: true, error: null };
            }
            return { data: false, error: null };
        }
        if (operation === 'renew_app_instance') {
            if (row?.instance !== instance || row.session !== session) return { data: false, error: null };
            row.deadline = now + 90_000;
            return { data: true, error: null };
        }
        if (row?.instance === instance && row.session === session && !leaseLive()) {
            row = null;
            return { data: true, error: null };
        }
        return { data: false, error: null };
    };
    return {
        as,
        holder: () => row?.instance ?? null,
        heartbeatLease: () => { leaseHeartbeatAt = Date.now(); },
    };
}

function document(rpc: InstanceRpc, instance: string) {
    const seen: AppInstanceStatus[] = [];
    const lease = ownAppInstance(rpc, instance, (status) => { seen.push(status); });
    return { lease, status: () => seen[seen.length - 1], seen };
}

afterEach(() => { vi.useRealTimers(); });

describe('J1.e: fresh sign-in after the old document signs out', () => {
    it('control: the old close lands first, so the fresh sign-in is admitted at once', async () => {
        vi.useFakeTimers();
        const server = strictServer();
        const old = document(server.as('old-login'), 'old-doc');
        await vi.advanceTimersByTimeAsync(0);
        expect(old.status()).toBe('active');
        old.lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(server.holder()).toBeNull();
        const fresh = document(server.as('fresh-login'), 'fresh-doc');
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(fresh.status()).toBe('active');
        } finally { fresh.lease.stop(); }
    });

    it('the old close lands AFTER the fresh admission check: the fresh sign-in is admitted within the 30 s wall wait', async () => {
        vi.useFakeTimers();
        const server = strictServer();
        const oldRpc = server.as('old-login');
        let releaseClose: (() => void) | undefined;
        const delayedClose: InstanceRpc = (operation, instance, signal) => operation === 'close_app_instance'
            ? new Promise((resolve) => { releaseClose = () => { void oldRpc(operation, instance, signal).then(resolve); }; })
            : oldRpc(operation, instance, signal);
        const old = document(delayedClose, 'old-doc');
        await vi.advanceTimersByTimeAsync(0);
        expect(old.status()).toBe('active');
        old.lease.stop(); // sign-out queues the close; it has not reached the server yet
        await vi.advanceTimersByTimeAsync(2_000);
        const fresh = document(server.as('fresh-login'), 'fresh-doc');
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(fresh.status()).toBe('occupied'); // the failing order: refused while the old row is still there
            releaseClose?.();
            await vi.advanceTimersByTimeAsync(0);
            expect(server.holder()).toBeNull(); // the old slot is closed now
            await vi.advanceTimersByTimeAsync(30_000);
            expect(fresh.status()).toBe('active');
            expect(server.holder()).toBe('fresh-doc');
        } finally { fresh.lease.stop(); }
    });

    it('the old close is refused under a still-heartbeating take lease: the fresh sign-in is admitted once the old slot lapses', async () => {
        vi.useFakeTimers();
        const server = strictServer();
        const old = document(server.as('old-login'), 'old-doc');
        await vi.advanceTimersByTimeAsync(0);
        server.heartbeatLease(); // Stop saved the take; the lease's last heartbeat is still inside 15 s
        old.lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(server.holder()).toBe('old-doc'); // close refused; the row waits for its deadline
        const fresh = document(server.as('fresh-login'), 'fresh-doc');
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(fresh.status()).toBe('occupied');
            await vi.advanceTimersByTimeAsync(90_000 + 15_000);
            expect(fresh.status()).toBe('active');
            expect(server.holder()).toBe('fresh-doc');
        } finally { fresh.lease.stop(); }
    });

    it('still one instance: a fresh document is never admitted while the old one stays open and renewing', async () => {
        vi.useFakeTimers();
        const server = strictServer();
        const old = document(server.as('old-login'), 'old-doc');
        await vi.advanceTimersByTimeAsync(0);
        const fresh = document(server.as('fresh-login'), 'fresh-doc');
        try {
            await vi.advanceTimersByTimeAsync(5 * 60_000);
            expect(old.status()).toBe('active');
            expect(fresh.status()).toBe('occupied');
            expect(fresh.seen).not.toContain('active');
            expect(server.holder()).toBe('old-doc');
        } finally { fresh.lease.stop(); old.lease.stop(); }
    });

    it('a document that WAS admitted and then refused stays refused (displacement is final)', async () => {
        vi.useFakeTimers();
        const server = strictServer();
        const rpc = server.as('login-a');
        const calls: string[] = [];
        let displaced = false;
        const a = document((op, id, signal) => {
            calls.push(op);
            return displaced && op !== 'close_app_instance' ? Promise.resolve({ data: false, error: null }) : rpc(op, id, signal);
        }, 'doc-a');
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(a.status()).toBe('active');
            displaced = true;
            await vi.advanceTimersByTimeAsync(15_000);
            expect(a.status()).toBe('occupied');
            displaced = false;
            await vi.advanceTimersByTimeAsync(120_000);
            expect(a.status()).toBe('occupied');
            expect(calls.filter((op) => op === 'open_app_instance')).toHaveLength(1);
        } finally { a.lease.stop(); }
    });
});
