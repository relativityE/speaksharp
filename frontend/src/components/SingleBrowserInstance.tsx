import { useEffect, useState, type ReactNode } from 'react';
import { useAuthProvider } from '@/contexts/AuthProvider';

type Status = 'checking' | 'active' | 'occupied' | 'unavailable';

/**
 * The browser arbitrates atomically for this origin/profile. Keep the lock for the entire signed-in
 * shell, not for a recording; a denied tab renders no product controls and cannot take over.
 * This does not replace the server's cross-device recording lease or claim a cross-device app lock.
 */
export function ownBrowserInstance(
    locks: Pick<LockManager, 'request'>,
    ownerId: string,
    update: (status: Status) => void,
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

export function SingleBrowserInstance({ children }: { children: ReactNode }) {
    const { user } = useAuthProvider();
    const owner = user?.id ?? null;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const [attempt, retry] = useState(0);
    const [result, setResult] = useState<{ owner: string; attempt: number; status: Status } | null>(null);

    useEffect(() => {
        if (!owner || !locks) return;
        const update = (status: Status) => setResult({ owner, attempt, status });
        const stop = ownBrowserInstance(locks, owner, update);
        // A frozen back/forward-cache page must not keep the lock or reuse a stale grant.
        const hide = (event: PageTransitionEvent) => {
            if (event.persisted) { stop(); update('checking'); }
        };
        const show = (event: PageTransitionEvent) => { if (event.persisted) retry((n) => n + 1); };
        window.addEventListener('pagehide', hide);
        window.addEventListener('pageshow', show);
        return () => {
            window.removeEventListener('pagehide', hide);
            window.removeEventListener('pageshow', show);
            stop();
        };
    }, [owner, locks, attempt]);

    if (!owner || (!locks && !import.meta.env.PROD)) return <>{children}</>;
    const status = !locks ? 'unavailable' : result?.owner === owner && result.attempt === attempt ? result.status : 'checking';
    if (status === 'active') return <>{children}</>;
    return (
        <main className="mx-auto max-w-lg px-4 py-24" aria-live="polite">
            {status === 'checking' && <p>Checking if SpeakSharp is already open…</p>}
            {status === 'occupied' && <p>SpeakSharp is already open in another tab. Close that tab before continuing here.</p>}
            {status === 'unavailable' && <p>This browser could not check for another SpeakSharp tab. Try a supported browser.</p>}
            {status === 'occupied' && <button type="button" onClick={() => retry((n) => n + 1)}>Try again</button>}
        </main>
    );
}
