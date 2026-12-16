import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownBrowserInstance } from '@/services/browserInstance';

vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: 'account-a' } }) }));
vi.mock('../AccountAppInstance', () => ({ AccountAppInstance: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const { SingleBrowserInstance } = await import('../SingleBrowserInstance');

const OCCUPIED = 'SpeakSharp is already open in another tab. Close that tab before continuing here.';

/**
 * Web Locks as the browser implements them: exclusive, with a FIFO queue. `ifAvailable` answers at once (null when
 * held); a plain request waits in the queue until granted or until its `signal` aborts (rejecting with AbortError).
 * `closeTabLater` models a closed tab: the browser releases that tab's lock a little AFTER the tab is gone.
 */
function browserLocks() {
    let holder: { release: () => void } | null = null;
    const queue: Array<{ grant: () => void }> = [];
    const next = () => { holder = null; queue.shift()?.grant(); };
    const request = vi.fn((name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) =>
        new Promise<void>((resolve, reject) => {
            const run = () => {
                let done = false;
                const release = () => { if (!done) { done = true; next(); } };
                holder = { release };
                void Promise.resolve(callback({ name, mode: 'exclusive' })).then(() => { release(); resolve(); }, (e) => { release(); reject(e); });
            };
            if (!holder) { run(); return; }
            if (options.ifAvailable) { void Promise.resolve(callback(null)).then(() => resolve(), reject); return; }
            const entry = { grant: run };
            queue.push(entry);
            options.signal?.addEventListener('abort', () => {
                const at = queue.indexOf(entry);
                if (at >= 0) { queue.splice(at, 1); reject(new DOMException('aborted', 'AbortError')); }
            });
        })) as unknown as LockManager['request'];
    return { request, closeTabLater: (ms: number) => { const h = holder; setTimeout(() => h?.release(), ms); } };
}

afterEach(() => { vi.useRealTimers(); });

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
        vi.unstubAllGlobals();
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
        vi.unstubAllGlobals();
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
