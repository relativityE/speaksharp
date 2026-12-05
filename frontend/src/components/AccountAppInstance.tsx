import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { useSessionStore } from '@/stores/useSessionStore';
import { ownAppInstance, type AppInstanceStatus } from '@/services/appInstance';

export function AccountAppInstance({ children }: { children: ReactNode }) {
    const [attempt, retry] = useState(0);
    const [result, setResult] = useState<{ attempt: number; status: AppInstanceStatus } | null>(null);
    // The engine has the authoritative lock for Start, recording, and unfinished save/recovery.
    const hasUnfinishedTake = useSessionStore((state) => state.engineSelectionLocked);
    const refresh = useRef<(() => void) | null>(null);
    useEffect(() => {
        const update = (status: AppInstanceStatus) => setResult({ attempt, status });
        let lease: ReturnType<typeof ownAppInstance>;
        try {
            const client = getSupabaseClient();
            lease = ownAppInstance(async (operation, instance, signal) => {
                const request = client.rpc(operation, { p_instance_id: instance });
                const { data, error } = await (signal && typeof request.abortSignal === 'function'
                    ? request.abortSignal(signal)
                    : request);
                return { data, error };
            }, crypto.randomUUID(), update);
        } catch {
            update('unavailable');
            return;
        }

        refresh.current = lease.refresh;
        const hide = (event: PageTransitionEvent) => {
            if (!event.persisted) lease.stop();
        };
        const show = () => lease.refresh();
        const visible = () => { if (document.visibilityState === 'visible') lease.refresh(); };
        window.addEventListener('pagehide', hide);
        window.addEventListener('pageshow', show);
        window.addEventListener('online', show);
        document.addEventListener('visibilitychange', visible);
        return () => {
            window.removeEventListener('pagehide', hide);
            window.removeEventListener('pageshow', show);
            window.removeEventListener('online', show);
            document.removeEventListener('visibilitychange', visible);
            refresh.current = null;
            lease.stop();
        };
    }, [attempt]);

    const status = result?.attempt === attempt ? result.status : 'checking';
    if (status === 'active' || status === 'compatible' || (status === 'reconnecting' && hasUnfinishedTake)) {
        return <>
            {status === 'reconnecting' && <p role="status">Reconnecting to SpeakSharp. Keep this page open while we recover your session.</p>}
            {children}
        </>;
    }
    return (
        <main className="mx-auto max-w-lg px-4 py-24" aria-live="polite" data-testid="app-instance-admission">
            {status === 'checking' && <p>Checking if SpeakSharp is already open…</p>}
            {status === 'occupied' && <p>SpeakSharp is already open on another device. Close it there, then try again here.</p>}
            {(status === 'unavailable' || status === 'reconnecting') && <p>SpeakSharp couldn’t confirm this is your only open instance. Check your connection and try again.</p>}
            {status !== 'checking' && <button type="button" onClick={() => {
                if (status !== 'occupied' && refresh.current) refresh.current();
                else retry((n) => n + 1);
            }}>Try again</button>}
        </main>
    );
}
