export type BrowserInstanceStatus = 'checking' | 'active' | 'occupied' | 'unavailable';

/**
 * The browser arbitrates atomically for this origin/profile. Keep the lock for the entire signed-in
 * shell, not for a recording; a denied tab renders no product controls and cannot take over.
 * This does not replace the server's cross-device recording lease or claim a cross-device app lock.
 */
/**
 * How long "Try again" waits for the lock. A browser frees a closed tab's lock a moment AFTER the tab is gone, so an
 * instant check right after closing the other tab could still answer "occupied". The first check stays instant; only a
 * user's explicit retry queues for the lock, up to this bound, then shows the refusal again if the other tab is still open.
 */
export const TRY_AGAIN_WAIT_MS = 5_000;

export function ownBrowserInstance(
    locks: Pick<LockManager, 'request'>,
    ownerId: string,
    update: (status: BrowserInstanceStatus) => void,
    waitMs = 0,
): () => void {
    let disposed = false;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const waiting = waitMs > 0 ? new AbortController() : null;
    const timer = waiting ? setTimeout(() => waiting.abort(), waitMs) : undefined;
    const stop = () => { disposed = true; clearTimeout(timer); waiting?.abort(); release?.(); };
    try {
        const options: LockOptions = waiting ? { signal: waiting.signal } : { ifAvailable: true };
        void locks.request(`speaksharp:app-instance:v1:${ownerId}`, options, async (lock) => {
            clearTimeout(timer);
            if (disposed) return;
            if (!lock) { update('occupied'); return; }
            update('active');
            await held;
        }).catch(() => {
            clearTimeout(timer);
            if (disposed) return;
            // The bounded wait ran out with the other tab still open: that is a refusal, not a browser failure.
            update(waiting?.signal.aborted ? 'occupied' : 'unavailable');
        });
    } catch {
        clearTimeout(timer);
        if (!disposed) update('unavailable');
    }
    return stop;
}
