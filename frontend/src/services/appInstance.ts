export type AppInstanceStatus = 'checking' | 'compatible' | 'active' | 'reconnecting' | 'occupied' | 'unavailable';
type Operation = 'open_app_instance' | 'renew_app_instance' | 'close_app_instance';
export type InstanceRpc = (operation: Operation, instance: string) => Promise<{ data: unknown; error: unknown }>;

const HEARTBEAT_MS = 15_000;
const LOCAL_DEADLINE_MS = 90_000;
const HEADER = 'x-speaksharp-app-instance';
let activeInstance: string | null = null;

/** Release while Auth can still authenticate the request. Timeout leaves normal expiry as fallback. */
export async function closeActiveAppInstance(rpc: InstanceRpc): Promise<void> {
    if (!activeInstance) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            rpc('close_app_instance', activeInstance),
            new Promise<void>((resolve) => { timer = setTimeout(resolve, 1_000); }),
        ]);
    } catch { /* a lost connection falls back to expiry */ }
    finally { clearTimeout(timer); }
}

/** Carry the in-memory capability only to this configured project, never in auth storage, URLs or telemetry. */
export function appInstanceFetch(projectUrl: string, send: typeof fetch = globalThis.fetch.bind(globalThis)): typeof fetch {
    const project = new URL(projectUrl);
    const base = project.pathname.replace(/\/$/, '');
    return (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const rest = url.pathname.startsWith(`${base}/rest/v1/`) && !['GET', 'HEAD', 'OPTIONS'].includes(method);
        const coaching = url.pathname === `${base}/functions/v1/get-ai-suggestions`;
        if (url.origin !== project.origin || (!rest && !coaching)) return send(input, init);
        const isClose = url.pathname === `${base}/rest/v1/rpc/close_app_instance`;
        if (!activeInstance) return send(input, isClose ? { ...init, keepalive: true } : init);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set(HEADER, activeInstance);
        return send(input, { ...init, headers, ...(isClose ? { keepalive: true } : {}) });
    };
}

export function ownAppInstance(
    rpc: InstanceRpc,
    instance: string,
    update: (status: AppInstanceStatus) => void,
): { refresh: () => void; stop: () => void } {
    let disposed = false;
    let held = false;
    let compatible = false;
    let busy = false;
    let terminal = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const release = () => { void Promise.resolve().then(() => rpc('close_app_instance', instance)).catch(() => undefined); };
    const forget = () => { if (activeInstance === instance) activeInstance = null; };
    const refuse = () => {
        terminal = true;
        forget();
        clearInterval(timer);
        clearTimeout(deadline);
        update('occupied');
    };
    const attempt = async () => {
        if (disposed || terminal || busy) return;
        busy = true;
        const started = Date.now();
        try {
            const { data, error } = await rpc(held ? 'renew_app_instance' : 'open_app_instance', instance);
            if (disposed || terminal) {
                // Clean up a successful grant whose response got back after the page stopped waiting.
                if (!error && data === true) release();
                return;
            }
            if (!error && data === null) {
                if (held) release();
                forget();
                held = false;
                compatible = true;
                clearTimeout(deadline);
                // The server confirmed rollout is OFF. This is not a lease, so it has no local expiry.
                // Keep polling for activation; the database still fences every write once enforcement turns on.
                update('compatible');
                return;
            }
            if (error || typeof data !== 'boolean') {
                if (!held && !compatible) update('unavailable');
                return;
            }
            if (!data) { refuse(); return; }
            compatible = false;
            held = true;
            activeInstance = instance;
            clearTimeout(deadline);
            // Uncertainty isn't revocation. Keep the generation (so the same take can recover), but don't
            // offer entry to the idle app until renewal succeeds. The server remains the authority on writes.
            const remaining = started + LOCAL_DEADLINE_MS - Date.now();
            if (remaining <= 0) { update('reconnecting'); return; }
            deadline = setTimeout(() => update('reconnecting'), remaining);
            update('active');
        } catch {
            if (!held && !compatible && !disposed && !terminal) update('unavailable');
        } finally {
            busy = false;
        }
    };
    const timer = setInterval(() => { void attempt(); }, HEARTBEAT_MS);
    deadline = setTimeout(() => update('unavailable'), HEARTBEAT_MS);
    void attempt();
    return {
        refresh: () => { void attempt(); },
        stop: () => {
            if (disposed) return;
            disposed = true;
            clearInterval(timer);
            clearTimeout(deadline);
            forget();
            if (held) release();
        },
    };
}
