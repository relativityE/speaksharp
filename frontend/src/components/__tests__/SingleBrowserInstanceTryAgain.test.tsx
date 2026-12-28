import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownBrowserInstance } from '@/services/browserInstance';

const auth = vi.hoisted(() => ({ user: { id: 'account-a' } }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: auth.user }) }));
vi.mock('../AccountAppInstance', () => ({ AccountAppInstance: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const { SingleBrowserInstance } = await import('../SingleBrowserInstance');

const OCCUPIED = 'SpeakSharp is already open in another tab. Close that tab before continuing here.';

/**
 * Web Locks as the browser implements them: exclusive per name, with a FIFO queue. `ifAvailable` answers at once (null when
 * held); a plain request waits in the queue until granted or until its `signal` aborts (rejecting with AbortError).
 * `closeTabLater` models a closed tab: the browser releases that tab's lock a little AFTER the tab is gone.
 */
function browserLocks() {
    const holders = new Map<string, { release: () => void }>();
    const queues = new Map<string, Array<{ grant: () => void }>>();
    const request = vi.fn((name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) =>
        new Promise<void>((resolve, reject) => {
            const queue = queues.get(name) ?? [];
            queues.set(name, queue);
            const next = () => { holders.delete(name); queue.shift()?.grant(); };
            const run = () => {
                let done = false;
                const release = () => { if (!done) { done = true; next(); } };
                holders.set(name, { release });
                void Promise.resolve(callback({ name, mode: 'exclusive' })).then(() => { release(); resolve(); }, (e) => { release(); reject(e); });
            };
            if (!holders.has(name)) { run(); return; }
            if (options.ifAvailable) { void Promise.resolve(callback(null)).then(() => resolve(), reject); return; }
            const entry = { grant: run };
            queue.push(entry);
            options.signal?.addEventListener('abort', () => {
                const at = queue.indexOf(entry);
                if (at >= 0) { queue.splice(at, 1); reject(new DOMException('aborted', 'AbortError')); }
            });
        })) as unknown as LockManager['request'];
    return { request, closeTabLater: (ms: number) => { const h = holders.get(`speaksharp:app-instance:v1:account-a`); setTimeout(() => h?.release(), ms); } };
}

beforeEach(() => { auth.user = { id: 'account-a' }; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('"Try again" after the other tab closes succeeds on the first click', () => {
    it('admits this tab with one click even when the browser releases the closed tab\'s lock a moment late', async () => {
        vi.useFakeTimers();
        const locks = browserLocks();
        vi.stubGlobal('navigator', { ...navigator, locks });
        const otherTab = vi.fn();
        ownBrowserInstance(locks, 'account-a', otherTab);
        render(<SingleBrowserInstance><p>product</p></SingleBrowserInstance>);
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByText(OCCUPIED)).toBeTruthy();

        locks.closeTabLater(50); // the other tab is closed; its lock is freed 50 ms later
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(60); });

        expect(screen.getByText('product')).toBeTruthy();
        expect(screen.queryByText(OCCUPIED)).toBeNull();
    });

    it('negative control: if the other tab stays open, one click still ends refused, never admitted', async () => {
        vi.useFakeTimers();
        const locks = browserLocks();
        vi.stubGlobal('navigator', { ...navigator, locks });
        ownBrowserInstance(locks, 'account-a', vi.fn());
        render(<SingleBrowserInstance><p>product</p></SingleBrowserInstance>);
        await act(async () => { await Promise.resolve(); });
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(screen.getByText(OCCUPIED)).toBeTruthy();
        expect(screen.queryByText('product')).toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });

    /** Refused, then "Try again" pressed: this tab is now queued for account A's lock. */
    async function queuedRetry(locks: ReturnType<typeof browserLocks>) {
        vi.useFakeTimers();
        vi.stubGlobal('navigator', { ...navigator, locks });
        ownBrowserInstance(locks, 'account-a', vi.fn());
        const view = render(<SingleBrowserInstance><p>product</p></SingleBrowserInstance>);
        await act(async () => { await Promise.resolve(); });
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await act(async () => { await Promise.resolve(); });
        expect(vi.mocked(locks.request).mock.lastCall?.[1]).toHaveProperty('signal');
        return view;
    }
    /** Whether account A's lock is free right now, asked the way a new tab asks. */
    async function lockIsFree(locks: ReturnType<typeof browserLocks>) {
        const probe = vi.fn();
        const stop = ownBrowserInstance(locks, 'account-a', probe);
        await vi.advanceTimersByTimeAsync(0);
        stop();
        await vi.advanceTimersByTimeAsync(0); // let the probe's own lock go before anyone else asks
        return probe.mock.calls[0]?.[0] === 'active';
    }

    it('leaving the page while queued cancels the wait: the lock freed later is not taken', async () => {
        const locks = browserLocks();
        const view = await queuedRetry(locks);
        view.unmount();
        expect(vi.mocked(locks.request).mock.lastCall?.[1].signal?.aborted, 'the queued request is withdrawn').toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        locks.closeTabLater(50);
        await act(async () => { await vi.advanceTimersByTimeAsync(60); });
        expect(await lockIsFree(locks)).toBe(true);
    });

    it('switching account while queued cancels the wait, and the new account is checked at once', async () => {
        const locks = browserLocks();
        const view = await queuedRetry(locks);
        ownBrowserInstance(locks, 'account-b', vi.fn());
        auth.user = { id: 'account-b' };
        view.rerender(<SingleBrowserInstance><p>product</p></SingleBrowserInstance>);
        await act(async () => { await Promise.resolve(); });
        expect(vi.mocked(locks.request).mock.lastCall?.slice(0, 2)).toEqual(['speaksharp:app-instance:v1:account-b', { ifAvailable: true }]);
        expect(screen.getByText(OCCUPIED)).toBeTruthy();

        locks.closeTabLater(50); // account A's other tab closes: the canceled wait must not admit anyone
        await act(async () => { await vi.advanceTimersByTimeAsync(60); });
        expect(screen.queryByText('product')).toBeNull();
        expect(await lockIsFree(locks)).toBe(true);

        // Back on account A: a first check again, not the old retry.
        auth.user = { id: 'account-a' };
        view.rerender(<SingleBrowserInstance><p>product</p></SingleBrowserInstance>);
        await act(async () => { await Promise.resolve(); });
        expect(vi.mocked(locks.request).mock.lastCall?.[1]).toEqual({ ifAvailable: true });
        expect(screen.getByText('product')).toBeTruthy();
    });

    it.each([
        ['throws', () => { throw new Error('no locks'); }],
        ['rejects', () => Promise.reject(new Error('no locks'))],
    ])('a lock request that %s leaves no timer behind and says the browser could not check', async (_how, request) => {
        vi.useFakeTimers();
        const update = vi.fn();
        ownBrowserInstance({ request } as unknown as LockManager, 'account-a', update, 5_000);
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(update.mock.calls).toEqual([['unavailable']]);
    });

    it('the first check still answers at once: a held lock shows the refusal without waiting', async () => {
        const locks = browserLocks();
        ownBrowserInstance(locks, 'account-a', vi.fn());
        const update = vi.fn();
        ownBrowserInstance(locks, 'account-a', update);
        await Promise.resolve();
        expect(update.mock.calls).toEqual([['occupied']]);
        expect(vi.mocked(locks.request).mock.calls[1][1]).toEqual({ ifAvailable: true });
    });
});
