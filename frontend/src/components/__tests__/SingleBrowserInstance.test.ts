import { describe, expect, it, vi } from 'vitest';
import { ownBrowserInstance } from '@/services/browserInstance';

function atomicLocks() {
    const held = new Set<string>();
    return {
        request: vi.fn(async (key: string, options: LockOptions, grant: (lock: Lock | null) => Promise<void>) => {
            expect(options.ifAvailable).toBe(true);
            if (held.has(key)) return grant(null);
            held.add(key);
            try { await grant({ name: key, mode: 'exclusive' }); }
            finally { held.delete(key); }
        }) as unknown as LockManager['request'],
    };
}

describe('single browser app instance', () => {
    it('refuses the other tab before any product operation, and admits it only when retried after release', async () => {
        const locks = atomicLocks();
        const first = vi.fn();
        const second = vi.fn();
        const close = ownBrowserInstance(locks, 'account-a', first);
        ownBrowserInstance(locks, 'account-a', second);
        expect(first.mock.calls).toEqual([['active']]);
        expect(second.mock.calls).toEqual([['occupied']]);
        expect(vi.mocked(locks.request).mock.calls[0][0]).toBe(vi.mocked(locks.request).mock.calls[1][0]);
        close();
        await vi.mocked(locks.request).mock.results[0].value;
        const closeSecond = ownBrowserInstance(locks, 'account-a', second);
        expect(second.mock.calls).toEqual([['occupied'], ['active']]);
        closeSecond();
    });

    it('does not render a stale active tab if the browser reports an acquisition error', async () => {
        const locks = { request: vi.fn().mockRejectedValue(new Error('unavailable')) } as Pick<LockManager, 'request'>;
        const update = vi.fn();
        ownBrowserInstance(locks, 'account-a', update);
        await Promise.resolve();
        expect(update.mock.calls).toEqual([['unavailable']]);
    });
});
