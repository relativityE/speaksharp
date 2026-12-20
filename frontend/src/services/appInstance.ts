export type AppInstanceStatus = 'checking' | 'compatible' | 'active' | 'reconnecting' | 'occupied' | 'unavailable';
type Operation = 'open_app_instance' | 'renew_app_instance' | 'close_app_instance';
export type InstanceRpc = (operation: Operation, instance: string, signal?: AbortSignal) => Promise<{ data: unknown; error: unknown }>;

/**
 * J5.c (Sam, Dec 7): the account's one admitted instance belongs to another document. The server cannot tell an instance
 * still open in another browser or on another device from a tab that was just closed: a closed tab's slot stays held until
 * its 90 s deadline (renewed every 15 s), and while its recording lease is live. So the copy names no place and gives
 * both truthful ways forward.
 * J1.e (#2119): a page refused on its first admission keeps asking on the heartbeat, so once a just-closed tab's slot
 * clears it opens by itself, with no wait or press. One that is still open elsewhere keeps it refused until it is closed
 * there, and Try again asks at once. A page displaced after it was admitted stops asking: the other one is open, so the
 * second sentence is the one that applies, and Try again starts a fresh request that keeps asking.
 */
export const APP_INSTANCE_OCCUPIED_MESSAGE =
    'SpeakSharp is open elsewhere on your account, or was just closed and hasn’t cleared yet. ' +
    'If it was just closed, this page opens by itself once it clears, usually within about 90 seconds. ' +
    'If it’s still open, close it there, then press Try again.';

const HEARTBEAT_MS = 15_000;
const LOCAL_DEADLINE_MS = 90_000;
const HEADER = 'x-speaksharp-app-instance';
let activeInstance: string | null = null;
/**
 * J6: the lease lifecycle that currently holds `activeInstance`, and the one lifecycle whose sign-out close the server
 * CONFIRMED inside the close's own bound. Only that exact lifecycle's `stop()` may skip its second close; a late, stale
 * or other-lifecycle confirmation never counts.
 */
let activeLifecycle: symbol | null = null;
let closeConfirmedFor: symbol | null = null;
let activeClaim: { instance: string; validUntil: number; renew: () => Promise<void> } | null = null;
const RECONNECT_BUDGET_MS = 2_000;
/** A first admission the server has not answered is asked again soon, a few times, instead of on the next heartbeat. */
const FIRST_RETRY_MS = 1_000;
const FIRST_RETRIES = 3;
const CONTINUATION_RPC = new Set([
    'heartbeat_recording_lease', 'heartbeat_session', 'create_session_and_update_usage', 'complete_session_v2',
    // J5.c: the live take's content-free checkpoint, and the reopened page's recovery of a closed tab's take.
    'checkpoint_session', 'settle_closed_tab_takes',
]);

// Only the real, configured Supabase client registers this transport. Injected clients keep their RPC path.
const exactCloseTransports = new WeakMap<object, (instance: string, bearer: string) => Promise<Response>>();

export function registerExactInstanceClose(
    client: object,
    projectUrl: string,
    apiKey: string,
    send: typeof fetch = globalThis.fetch.bind(globalThis),
): void {
    const project = new URL(projectUrl);
    const url = new URL(project.origin);
    // Set the path without resolving it as a relative URL: even a configured path starting
    // with // must not turn into a host and redirect the captured login to another origin.
    url.pathname = project.pathname.replace(/\/$/, '') + '/rest/v1/rpc/close_app_instance';
    exactCloseTransports.set(client, (instance, bearer) => send(url, {
        method: 'POST',
        keepalive: true,
        redirect: 'error',
        credentials: 'omit',
        headers: { apikey: apiKey, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_instance_id: instance }),
    }));
}

/** Release while Auth can still authenticate the request. Timeout leaves normal expiry as fallback. */
export async function closeActiveAppInstance(
    rpc: InstanceRpc,
    captured?: { client: object; bearer: string },
): Promise<void> {
    if (!activeInstance) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const directClose = captured ? exactCloseTransports.get(captured.client) : undefined;
        // Queue the exact close before the caller clears Auth and the next navigation can interrupt
        // the SDK's asynchronous session lookup. Only this single close uses the captured bearer.
        // J6: one close per sign-out when this close is CONFIRMED in time (the server answered `true`: it removed this row). Only
        // then does the unmount's lease stop skip its own release. A lost, failed or slow close leaves that release as the
        // fallback, so a queued-but-unconfirmed close can never lock the account out.
        const instance = activeInstance;
        const lifecycle = activeLifecycle;
        let inBound = true;
        const release = (captured && directClose
            ? directClose(instance, captured.bearer).then(async (response) => response.ok && (await response.json().catch(() => null)) === true)
            : rpc('close_app_instance', instance).then((result) => !result.error && result.data === true))
            .then((confirmed) => {
                // Counted only inside the bound, and only for the lifecycle that held this instance when sign-out began.
                if (confirmed && inBound && lifecycle !== null && activeLifecycle === lifecycle) closeConfirmedFor = lifecycle;
            });
        await Promise.race([
            release,
            new Promise<void>((resolve) => { timer = setTimeout(() => { inBound = false; resolve(); }, 1_000); }),
        ]);
        inBound = false;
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
        // A user may reload immediately after the app removes local auth. Keep only the exact,
        // caller-scoped logout request alive through that navigation; never attach an instance.
        if (url.origin === project.origin && method === 'POST' && url.pathname === `${base}/auth/v1/logout`
            && url.search === '?scope=local') {
            return send(input, { ...init, keepalive: true, redirect: 'error' });
        }
        const rest = url.pathname.startsWith(`${base}/rest/v1/`) && !['GET', 'HEAD', 'OPTIONS'].includes(method);
        const coaching = url.pathname === `${base}/functions/v1/get-ai-suggestions`;
        if (url.origin !== project.origin || (!rest && !coaching)) return send(input, init);
        const isClose = url.pathname === `${base}/rest/v1/rpc/close_app_instance`;
        if (!activeInstance) return send(input, isClose ? { ...init, keepalive: true } : init);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set(HEADER, activeInstance);
        const sendOriginal = () => send(input, { ...init, headers, ...(isClose ? { keepalive: true } : {}) });
        const claim = activeClaim;
        const continuation = rest && url.pathname.startsWith(`${base}/rest/v1/rpc/`)
            && CONTINUATION_RPC.has(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
        if (!continuation || !claim || claim.validUntil > Date.now()) return sendOriginal();
        // Renew only the original claim before sending an unsent write. Never replay a mutating request or borrow a new claim.
        return (async () => {
            let limit: ReturnType<typeof setTimeout> | undefined;
            try {
                await Promise.race([
                    claim.renew(),
                    new Promise<void>((resolve) => { limit = setTimeout(resolve, RECONNECT_BUDGET_MS); }),
                ]);
            } finally { clearTimeout(limit); }
            if (activeClaim?.instance !== claim.instance || activeClaim.validUntil <= Date.now()) {
                return new Response(JSON.stringify({
                    code: 'app_instance_unconfirmed',
                    message: 'Reconnect to SpeakSharp and try the save again.',
                }), { status: 503, headers: { 'Content-Type': 'application/json' } });
            }
            return sendOriginal();
        })();
    };
}

export function ownAppInstance(
    rpc: InstanceRpc,
    instance: string,
    update: (status: AppInstanceStatus) => void,
    closeOnHide?: () => boolean,
): { refresh: () => void; stop: (unloading?: boolean) => void } {
    let disposed = false;
    let held = false;
    let compatible = false;
    let inFlight: Promise<void> | undefined;
    let terminal = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const lifecycle = Symbol('app-instance-lease');
    const release = () => { void Promise.resolve().then(() => rpc('close_app_instance', instance)).catch(() => undefined); };
    const forget = () => {
        if (activeLifecycle === lifecycle) activeLifecycle = null;
        if (activeInstance === instance) activeInstance = null;
        if (activeClaim?.instance === instance) activeClaim = null;
    };
    // J1.e: a document refused on its FIRST admission (never held, never running the app) keeps asking on the heartbeat
    // while it shows "already open". The old document's close can land after this check, or the old slot can lapse; the
    // server still decides, so a live holder is never replaced. A document that was admitted and then refused was
    // displaced, and that stays final.
    let waiting = false;
    let firstRetries = 0;
    let firstRetry: ReturnType<typeof setTimeout> | undefined;
    const retryFirstSoon = () => {
        if (held || compatible || waiting || disposed || terminal || firstRetries >= FIRST_RETRIES) return;
        firstRetries += 1;
        clearTimeout(firstRetry);
        firstRetry = setTimeout(() => { void attempt(); }, FIRST_RETRY_MS);
    };
    const refuse = () => {
        forget();
        clearTimeout(deadline);
        update('occupied');
        if (!held && !compatible) { waiting = true; return; }
        terminal = true;
        clearInterval(timer);
    };
    const runAttempt = async () => {
        if (disposed || terminal) return;
        const started = Date.now();
        const controller = new AbortController();
        let limit: ReturnType<typeof setTimeout> | undefined;
        try {
            const request = rpc(held ? 'renew_app_instance' : 'open_app_instance', instance, controller.signal);
            // A test double or a server that already accepted the request can still finish after abort.
            // Ignore a late answer while this same generation can retry; release only if it is retired.
            void request.then(({ data, error }) => {
                if (controller.signal.aborted && (disposed || terminal) && !error && data === true) release();
            }, () => undefined);
            const result = await Promise.race([
                request,
                new Promise<null>((resolve) => {
                    limit = setTimeout(() => {
                        resolve(null);
                        controller.abort();
                    }, RECONNECT_BUDGET_MS);
                }),
            ]);
            if (!result) {
                if (!held && !compatible && !waiting && !disposed && !terminal) update('unavailable');
                retryFirstSoon();
                return;
            }
            const { data, error } = result;
            if (disposed || terminal) {
                // Clean up a successful grant whose response got back after the page stopped waiting.
                if (!error && data === true) release();
                return;
            }
            if (!error && data === null) {
                if (held) release();
                forget();
                held = false;
                waiting = false;
                compatible = true;
                clearTimeout(deadline);
                // The server confirmed rollout is OFF. This is not a lease, so it has no local expiry.
                // Keep polling for activation; the database still fences every write once enforcement turns on.
                update('compatible');
                return;
            }
            if (error || typeof data !== 'boolean') {
                if (!held && !compatible && !waiting) update('unavailable');
                retryFirstSoon();
                return;
            }
            if (!data) { refuse(); return; }
            compatible = false;
            waiting = false;
            held = true;
            activeInstance = instance;
            activeLifecycle = lifecycle;
            clearTimeout(deadline);
            // Uncertainty isn't revocation. Keep the generation (so the same take can recover), but don't
            // offer entry to the idle app until renewal succeeds. The server remains the authority on writes.
            const validUntil = started + LOCAL_DEADLINE_MS;
            activeClaim = { instance, validUntil, renew: attempt };
            const remaining = validUntil - Date.now();
            if (remaining <= 0) { update('reconnecting'); return; }
            deadline = setTimeout(() => update('reconnecting'), remaining);
            update('active');
        } catch {
            if (!held && !compatible && !waiting && !disposed && !terminal) update('unavailable');
            retryFirstSoon();
        } finally {
            clearTimeout(limit);
        }
    };
    const attempt = () => {
        inFlight ??= runAttempt().finally(() => { inFlight = undefined; });
        return inFlight;
    };
    const timer = setInterval(() => { void attempt(); }, HEARTBEAT_MS);
    deadline = setTimeout(() => update('unavailable'), HEARTBEAT_MS);
    void attempt();
    return {
        refresh: () => { void attempt(); },
        stop: (unloading = false) => {
            if (disposed) return;
            disposed = true;
            clearInterval(timer);
            clearTimeout(firstRetry);
            clearTimeout(deadline);
            // Read and spend this lifecycle's own confirmation before forgetting it.
            const closeConfirmed = closeConfirmedFor === lifecycle;
            if (closeConfirmed) closeConfirmedFor = null;
            forget();
            if (held && !closeConfirmed && !(unloading && closeOnHide?.())) release();
        },
    };
}
