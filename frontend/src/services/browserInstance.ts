export type BrowserInstanceStatus = 'checking' | 'active' | 'occupied' | 'unavailable';

/**
 * The browser arbitrates atomically for this origin/profile. Keep the lock for the entire signed-in
 * shell, not for a recording; a denied tab renders no product controls and cannot take over.
 * This does not replace the server's cross-device recording lease or claim a cross-device app lock.
 */
export function ownBrowserInstance(
    locks: Pick<LockManager, 'request'>,
    ownerId: string,
    update: (status: BrowserInstanceStatus) => void,
): () => void {
    let disposed = false;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const stop = () => { disposed = true; release?.(); };
    try {
        void locks.request(`speaksharp:app-instance:v1:${ownerId}`, { ifAvailable: true }, async (lock) => {
            if (disposed) return;
            if (!lock) { update('occupied'); return; }
            update('active');
            await held;
        }).catch(() => { if (!disposed) update('unavailable'); });
    } catch {
        if (!disposed) update('unavailable');
    }
    return stop;
}
