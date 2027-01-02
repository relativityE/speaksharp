import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { useSessionStore } from '@/stores/useSessionStore';
import { forgetStoppedTake, ownTakeStopped } from '@/services/stoppedTakeHint';
import { STOPPED_TAKE_NOTICE } from '@/contracts/stoppedTakeNotice';
import { APP_INSTANCE_OCCUPIED_MESSAGE, ownAppInstance, type AppInstanceStatus } from '@/services/appInstance';

const ABANDONED_SIGN_IN_OPEN = 'speaksharp:abandoned-signin-open';
const ABANDONED_SIGN_IN_TTL_MS = 10_000;
const INSTANCE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * Documents where the user submits credentials and so acquire a fresh login session; a brand-new account's first document is
 * the signup form. Reproduced offline (AccountAppInstanceSignInNavigation.test.tsx): when a signup document's first open is
 * still in flight at pagehide, a sign-in-only check leaves no departure note, and the same tab's successor is refused until the
 * 90 s deadline. This is a candidate cause for the nightly J6 refusal, not an established fact about that hosted run.
 * `/signup` redirects inside the SPA, so its navigation entry keeps that path.
 */
const CREDENTIAL_DOCUMENTS = new Set(['/auth/signin', '/auth/signup', '/signup']);

function enteredThroughSignIn(): boolean {
    const navigation = window.performance.getEntriesByType('navigation')[0];
    if (!navigation?.name) return false;
    try {
        const url = new URL(navigation.name);
        return url.origin === window.location.origin && CREDENTIAL_DOCUMENTS.has(url.pathname);
    } catch { return false; }
}

function sameRequestSession(requested: Session | null, current: Session | null): requested is Session {
    return Boolean(requested?.access_token && requested.user.id === current?.user.id
        && requested.access_token === current.access_token);
}

/** Local continuity hint only: the server remains the authority for every ownership RPC. */
function loginSessionId(session: Session): string | null {
    try {
        const parts = session.access_token.split('.');
        if (parts.length !== 3) return null;
        const claims: { sub?: unknown; session_id?: unknown } = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        return claims.sub === session.user.id && typeof claims.session_id === 'string' && INSTANCE_ID.test(claims.session_id)
            ? claims.session_id : null;
    } catch { return null; }
}

function sameLoginRefresh(previous: Session | null, next: Session | null): next is Session {
    if (!previous || !next || previous.user.id !== next.user.id) return false;
    const login = loginSessionId(previous);
    return login !== null && loginSessionId(next) === login;
}

/** How long initial attempts may use a fresh note before any definite server reply. */
const FIRST_ADMISSION_MS = 12_000;
// A just-saved take's release can be cut off by a full navigation. The server's recording heartbeat
// is fresh for 15 s; allow the next two 15 s app heartbeats plus their 2 s request budget to settle
// that exact predecessor. This is only a local retry bound, not an extension of either server lease.
const DEFERRED_RELEASE_MS = 32_000;

/**
 * A departure note names a previous document to close, never the successor's ID or login token. Its age is judged when this
 * document first asks; it stays stored until the server answers, so a document replaced before then still leaves it behind.
 */
function readAbandonedSignInOpen(owner: string, currentInstance: string): string | null {
    try {
        const raw = sessionStorage.getItem(ABANDONED_SIGN_IN_OPEN);
        if (!raw) return null;
        const note = JSON.parse(raw);
        const now = Date.now();
        return note?.owner === owner && typeof note.instance === 'string' && INSTANCE_ID.test(note.instance)
            && note.instance !== currentInstance && typeof note.expires === 'number'
            && note.expires > now && note.expires <= now + ABANDONED_SIGN_IN_TTL_MS ? note.instance : null;
    } catch { return null; }
}

function forgetAbandonedSignInOpen(): void {
    try { sessionStorage.removeItem(ABANDONED_SIGN_IN_OPEN); } catch { /* storage unavailable: nothing was read either */ }
}

export function AccountAppInstance({ children }: { children: ReactNode }) {
    const [attempt, retry] = useState(0);
    const [result, setResult] = useState<{ attempt: number; status: AppInstanceStatus } | null>(null);
    // U20: a refresh mid-take can wait here for most of a minute while the old page's recording lease clears. The practice
    // page's own notice is behind this screen, so say here at once that the take stopped and its words are gone.
    const [takeStopped, setTakeStopped] = useState(false);
    // The engine has the authoritative lock for Start, recording, and unfinished save/recovery.
    const hasUnfinishedTake = useSessionStore((state) => state.engineSelectionLocked);
    const refresh = useRef<(() => void) | null>(null);
    const retryDeferred = useRef<(() => boolean) | null>(null);
    useEffect(() => {
        const update = (status: AppInstanceStatus) => {
            setResult({ attempt, status });
            if (status !== 'active' && status !== 'compatible') return;
            forgetStoppedTake(); // the page itself reports it now
            setTakeStopped(false);
        };
        let lease: ReturnType<typeof ownAppInstance>;
        let unsubscribe: (() => void) | undefined;
        let leavePendingSignInOpen: (() => void) | undefined;
        let retired = false;
        let checkStoppedTake: (() => void) | undefined;
        try {
            const client = getSupabaseClient();
            const instanceId = crypto.randomUUID();
            let current: Session | null = null;
            let admitted: Session | null = null;
            // The first admission lasts until the server has ANSWERED the whole attempt (open, then any takeover of this tab's
            // predecessor). One that timed out or failed is not an answer: the retry must still be able to use the departure
            // note, or this tab waits out its own predecessor's 90 s slot.
            let firstOpen = true;
            let departureRead = false;
            let departed: { auth: Session; instance: string | null; startedAt: number; until: number; releaseRefused: boolean } | undefined;
            let pendingSignInOwner: string | undefined;
            // Reload/reopen (12-14): the owner this document was last admitted for. A full document load in the same tab
            // (reload, typed URL) must not wait out this document's 90 s slot when its keepalive close never lands, so an
            // admitted document leaves the same tab-scoped departure note as a pending sign-in. The note names only this
            // document's instance; the successor closes exactly that instance with its own login session, and the server
            // still refuses a live holder elsewhere, a different login session, and a fresh recording.
            let heldOwner: string | undefined;
            const signInDocument = enteredThroughSignIn();
            leavePendingSignInOpen = () => {
                const owner = pendingSignInOwner ?? heldOwner;
                if (!owner || owner !== current?.user.id) return;
                try {
                    sessionStorage.setItem(ABANDONED_SIGN_IN_OPEN, JSON.stringify({
                        owner, instance: instanceId, expires: Date.now() + ABANDONED_SIGN_IN_TTL_MS,
                    }));
                } catch { /* storage unavailable: preserve normal strict refusal */ }
            };
            // Re-read when another tab settles or replaces the draft, so the notice never outlives the take it names.
            checkStoppedTake = () => {
                if (!retired) setTakeStopped(current !== null && ownTakeStopped(current.user.id));
            };
            let authRevision = 0;
            const initial = authRevision;
            const auth = client.auth;
            let initialAuth: Promise<void> = Promise.resolve();
            if (auth) {
                const { data } = auth.onAuthStateChange((event, session) => {
                    authRevision += 1;
                    const ownerChanged = current?.user.id !== session?.user.id;
                    if (current?.user.id !== session?.user.id || current?.access_token !== session?.access_token) {
                        admitted = null;
                    }
                    if (departed && !sameRequestSession(departed.auth, session)) {
                        // A verified same-login refresh changes the request bearer, not the bounded local intent.
                        // In-flight replies still use their original exact-bearer guard; the server rechecks ownership.
                        if (event === 'TOKEN_REFRESHED' && sameRequestSession(departed.auth, current)
                            && sameLoginRefresh(current, session)) {
                            departed.auth = session;
                        } else {
                            departed = undefined;
                            pendingSignInOwner = undefined;
                        }
                    }
                    current = session;
                    if (ownerChanged) checkStoppedTake?.();
                });
                unsubscribe = () => data.subscription.unsubscribe();
                initialAuth = auth.getSession().then(({ data: { session }, error }) => {
                    if (!error && authRevision === initial) current = session;
                }).catch(() => undefined);
            }
            lease = ownAppInstance(async (operation, instance, signal) => {
                await initialAuth;
                if ((retired && operation !== 'close_app_instance') || signal?.aborted) return { data: null, error: signal?.reason ?? new Error('document retired') };
                const requestAuth = current;
                const firstAdmission = operation === 'open_app_instance' && firstOpen;
                if (firstAdmission && requestAuth && !departureRead) {
                    departureRead = true;
                    if (signInDocument) pendingSignInOwner = requestAuth.user.id;
                    const startedAt = Date.now();
                    departed = { auth: requestAuth, instance: readAbandonedSignInOpen(requestAuth.user.id, instance),
                        startedAt, until: startedAt + FIRST_ADMISSION_MS, releaseRefused: false };
                    checkStoppedTake?.();
                }
                const send = async (op: string, args: Record<string, string>) => {
                    const request = client.rpc(op, args);
                    const bound = requestAuth && typeof request.setHeader === 'function'
                        ? request.setHeader('Authorization', 'Bearer ' + requestAuth.access_token)
                        : request;
                    return await (signal && typeof bound.abortSignal === 'function' ? bound.abortSignal(signal) : bound);
                };
                const call = (op: typeof operation, id: string) => send(op, { p_instance_id: id });
                let { data, error } = await call(operation, instance);
                // Nothing is settled by an answer that came after this document gave up on the attempt, was left, or changed login.
                const live = () => sameRequestSession(requestAuth, current) && !retired && !signal?.aborted;
                if (firstAdmission && live()) {
                    const predecessor = departed && sameRequestSession(departed.auth, requestAuth) && Date.now() < departed.until
                        ? departed : undefined;
                    let retryRelease = false;
                    if (!error && data === false && predecessor?.instance) {
                        const abandoned = predecessor.instance;
                        // J6: the slot is never freed. This document first releases exactly its own tab's predecessor (the
                        // same checks close used: same login session, exact instance, no live recording; an already landed
                        // pagehide release is simply repeated), then ONE atomic server step moves the slot to it. A waiting
                        // device is refused throughout. A refusal (stale or wrong predecessor, live recording, another
                        // holder) leaves everything as it was: this document stays refused and nothing is deleted.
                        const missing = (result: { error: unknown }) => (result.error as { code?: unknown } | null)?.code === 'PGRST202';
                        // Match the snapshot, not just the current bearer: switching away and back during a call
                        // invalidates the cached departure, even if the same bearer is current when it answers.
                        const canContinue = () => departed === predecessor && Date.now() < predecessor.until && live();
                        const released = await send('release_app_instance', { p_instance_id: abandoned });
                        const moved = !released.error && released.data === true && canContinue()
                            ? await send('handoff_app_instance', { p_from_instance_id: abandoned, p_to_instance_id: instance })
                            : null;
                        // The lease owns disposal: preserve a confirmed reply solely for its retired/aborted request
                        // cleanup, without updating local admission or owner state. The lease never renders a retired reply.
                        if (moved && !moved.error && moved.data === true && (retired || signal?.aborted)) {
                            return moved;
                        }
                        if (moved && !moved.error && moved.data === true && canContinue()) {
                            ({ data, error } = moved);
                        } else if (missing(released) && !predecessor.releaseRefused && canContinue()) {
                            // Old schema only (the release RPC itself does not exist): the #2207 close-then-open handoff. A
                            // successful release proves the new schema, so nothing after it ever closes. The server checks
                            // the old instance AND Auth session; never replace a live holder. Retry this new instance once.
                            const closed = await call('close_app_instance', abandoned);
                            if (closed.error) error = closed.error;
                            else if (typeof closed.data === 'boolean' && live()) ({ data, error } = await call(operation, instance));
                        } else {
                            // A step that failed is not a refusal: report it, so the attempt is made again with the note. (A
                            // handoff RPC that does not exist is a definite answer: the open's own refusal stands.)
                            error = released.error ?? (moved && !missing(moved) ? moved.error : null);
                            // False can mean a fresh recording heartbeat, including a release interrupted during navigation.
                            // Keep only the already-read intent in this document; both RPCs still require the exact predecessor
                            // and login, and neither can move a fresh recording. Refusals cannot extend this fixed deadline.
                            if (!error && released.data === false && canContinue()) {
                                predecessor.releaseRefused = true;
                                predecessor.until = predecessor.startedAt + DEFERRED_RELEASE_MS;
                                retryRelease = Date.now() < predecessor.until;
                            }
                        }
                    }
                    // Consume the tab note once the server answers. A deferral retains the validated intent in memory only.
                    if (live() && !error && (data === null || typeof data === 'boolean')) {
                        firstOpen = retryRelease;
                        pendingSignInOwner = undefined;
                        forgetAbandonedSignInOpen();
                        if (!retryRelease) departed = undefined;
                    }
                }
                if (operation !== 'close_app_instance' && !error && data === true && requestAuth
                    && requestAuth.user.id === current?.user.id && requestAuth.access_token === current?.access_token) {
                    admitted = requestAuth;
                }
                if (operation !== 'close_app_instance' && !error && typeof data === 'boolean') {
                    // Refusal or displacement means this document no longer holds the slot: it leaves no note.
                    heldOwner = data && requestAuth ? requestAuth.user.id : undefined;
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
                    // J6 (nightly 49570277411): pagehide RELEASES rather than closes. A close freed the slot at once, so a
                    // device left waiting could take it before this same tab's reloaded document opened. Release keeps the
                    // slot for at most 10 s: this tab's successor hands off through the departure note above, and a real
                    // close still frees the account within about 10 s. Sign-out keeps the immediate close.
                    const url = base.replace(/\/$/, '') + '/rest/v1/rpc/release_app_instance';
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
            // An occupied first admission can be waiting for this same document's bounded recovery.
            // Keep the existing attempt; a button press must not recreate it or extend its deadline.
            retryDeferred.current = () => {
                if (retired || !departed?.releaseRefused || Date.now() >= departed.until
                    || !sameRequestSession(departed.auth, current)) return false;
                lease.refresh();
                return true;
            };
        } catch {
            retryDeferred.current = null;
            unsubscribe?.();
            update('unavailable');
            return;
        }

        refresh.current = lease.refresh;
        const hide = (event: PageTransitionEvent) => {
            if (!event.persisted) {
                leavePendingSignInOpen?.();
                retired = true;
                lease.stop(true);
            }
        };
        const show = () => lease.refresh();
        const visible = () => { if (document.visibilityState === 'visible') lease.refresh(); };
        const draftChanged = () => checkStoppedTake?.();
        window.addEventListener('storage', draftChanged);
        window.addEventListener('pagehide', hide);
        window.addEventListener('pageshow', show);
        window.addEventListener('online', show);
        document.addEventListener('visibilitychange', visible);
        return () => {
            window.removeEventListener('storage', draftChanged);
            window.removeEventListener('pagehide', hide);
            window.removeEventListener('pageshow', show);
            window.removeEventListener('online', show);
            document.removeEventListener('visibilitychange', visible);
            refresh.current = null;
            retryDeferred.current = null;
            retired = true;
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
    return (<>
        {takeStopped && <div className="mx-auto max-w-lg px-4 pt-24">
            <p role="status" data-testid="session-interrupted-checking"
                className="rounded-md border border-neutral-border bg-neutral-band p-3 text-sm font-medium text-foreground/80 shadow-sm">{STOPPED_TAKE_NOTICE}</p>
        </div>}
        <main className={`mx-auto max-w-lg px-4 pb-24 ${takeStopped ? 'pt-6' : 'pt-24'}`} aria-live="polite" data-testid="app-instance-admission">
            {status === 'checking' && <p>Checking if SpeakSharp is already open…</p>}
            {status === 'occupied' && <p>{APP_INSTANCE_OCCUPIED_MESSAGE}</p>}
            {(status === 'unavailable' || status === 'reconnecting') && <p>SpeakSharp couldn’t confirm this is your only open instance. Check your connection and try again.</p>}
            {status !== 'checking' && <button type="button" onClick={() => {
                if (status === 'occupied' && retryDeferred.current?.()) return;
                if (status !== 'occupied' && refresh.current) refresh.current();
                else retry((n) => n + 1);
            }}>Try again</button>}
        </main>
    </>);
}
