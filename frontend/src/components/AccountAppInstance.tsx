import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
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
        let unsubscribe: (() => void) | undefined;
        try {
            const client = getSupabaseClient();
            const instanceId = crypto.randomUUID();
            let current: Session | null = null;
            let admitted: Session | null = null;
            let authRevision = 0;
            const initial = authRevision;
            const auth = client.auth;
            let initialAuth: Promise<void> = Promise.resolve();
            if (auth) {
                const { data } = auth.onAuthStateChange((_event, session) => {
                    authRevision += 1;
                    if (current?.user.id !== session?.user.id || current?.access_token !== session?.access_token) {
                        admitted = null;
                    }
                    current = session;
                });
                unsubscribe = () => data.subscription.unsubscribe();
                initialAuth = auth.getSession().then(({ data: { session }, error }) => {
                    if (!error && authRevision === initial) current = session;
                }).catch(() => undefined);
            }
            lease = ownAppInstance(async (operation, instance, signal) => {
                await initialAuth;
                if (signal?.aborted) return { data: null, error: signal.reason };
                const requestAuth = current;
                const request = client.rpc(operation, { p_instance_id: instance });
                const bound = requestAuth && typeof request.setHeader === 'function'
                    ? request.setHeader('Authorization', 'Bearer ' + requestAuth.access_token)
                    : request;
                const { data, error } = await (signal && typeof bound.abortSignal === 'function'
                    ? bound.abortSignal(signal)
                    : bound);
                if (operation !== 'close_app_instance' && !error && data === true && requestAuth
                    && requestAuth.user.id === current?.user.id && requestAuth.access_token === current?.access_token) {
                    admitted = requestAuth;
                }
                return { data, error };
            }, instanceId, update, () => {
                // Test-injected clients own their transport; never send a raw request around it.
                if (window.supabase) return false;
                const token = admitted?.access_token;
                const base = import.meta.env.VITE_SUPABASE_URL;
                const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
                if (!token || !base || !apiKey || token !== current?.access_token || admitted?.user.id !== current?.user.id) return false;
                try {
                    const url = base.replace(/\/$/, '') + '/rest/v1/rpc/close_app_instance';
                    void fetch(url, {
                        method: 'POST',
                        keepalive: true,
                        redirect: 'error',
                        headers: { apikey: apiKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ p_instance_id: instanceId }),
                    }).catch(() => undefined);
                    admitted = null;
                    return true;
                } catch {
                    return false;
                }
            });
        } catch {
            unsubscribe?.();
            update('unavailable');
            return;
        }

        refresh.current = lease.refresh;
        const hide = (event: PageTransitionEvent) => {
            if (!event.persisted) lease.stop(true);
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
            unsubscribe?.();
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
