import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccountAppInstance } from './AccountAppInstance';
import { useAuthProvider } from '@/contexts/AuthProvider';

import { ownBrowserInstance, TRY_AGAIN_WAIT_MS, type BrowserInstanceStatus } from '@/services/browserInstance';

export function SingleBrowserInstance({ children }: { children: ReactNode }) {
    const { user } = useAuthProvider();
    const owner = user?.id ?? null;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const [attempt, retry] = useState(0);
    // The account the next check was explicitly retried for; used once, so a later sign-in's first check answers at once.
    const retryFor = useRef<string | null>(null);
    const [result, setResult] = useState<{ owner: string; attempt: number; status: BrowserInstanceStatus } | null>(null);

    const tryAgain = (account: string | null) => { retryFor.current = account; retry((n) => n + 1); };

    useEffect(() => {
        const waitMs = owner && retryFor.current === owner ? TRY_AGAIN_WAIT_MS : 0;
        retryFor.current = null;
        if (!owner || !locks) return;
        const update = (status: BrowserInstanceStatus) => setResult({ owner, attempt, status });
        // The first check answers at once; a retry (Try again, or a restored page) waits briefly for a just-closed tab's lock.
        const stop = ownBrowserInstance(locks, owner, update, waitMs);
        // A frozen back/forward-cache page must not keep the lock or reuse a stale grant.
        const hide = (event: PageTransitionEvent) => {
            if (event.persisted) { stop(); update('checking'); }
        };
        const show = (event: PageTransitionEvent) => { if (event.persisted) tryAgain(owner); };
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
    if (status === 'active') return <AccountAppInstance key={owner}>{children}</AccountAppInstance>;
    return (
        <main className="mx-auto max-w-lg px-4 py-24" aria-live="polite">
            {status === 'checking' && <p>Checking if SpeakSharp is already open…</p>}
            {status === 'occupied' && <p>SpeakSharp is already open in another tab. Close that tab before continuing here.</p>}
            {status === 'unavailable' && <p>This browser could not check for another SpeakSharp tab. Try a supported browser.</p>}
            {status === 'occupied' && <button type="button" onClick={() => tryAgain(owner)}>Try again</button>}
        </main>
    );
}
