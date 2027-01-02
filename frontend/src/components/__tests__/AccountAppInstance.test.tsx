import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountAppInstance } from '../AccountAppInstance';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { STOPPED_TAKE_NOTICE } from '@/contracts/stoppedTakeNotice';
import { clearSessionRecoveryDraft, saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';
import { forgetStoppedTake, noteStoppedTake } from '@/services/stoppedTakeHint';
import { useSessionStore } from '@/stores/useSessionStore';
import { APP_INSTANCE_OCCUPIED_MESSAGE, appInstanceFetch, closeActiveAppInstance, ownAppInstance, registerExactInstanceClose } from '@/services/appInstance';

vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: vi.fn() }));
const stubClient = (rpc: ReturnType<typeof vi.fn>) => {
    vi.mocked(getSupabaseClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof getSupabaseClient>);
};

afterEach(() => { cleanup(); useSessionStore.setState({ engineSelectionLocked: false }); vi.useRealTimers(); vi.clearAllMocks(); });

describe('account-wide app admission', () => {
    it.each(["none", "same-login", "changed-login"] as const)("recovers only the same sign-in document (auth event=%s)", async (sessionRefresh) => {
        const abandoned = "80b0c134-491b-4c65-af77-bce4668a4bae";
        const session = { access_token: "test-access-token", user: { id: "test-user" } };
        sessionStorage.setItem("speaksharp:abandoned-signin-open", JSON.stringify({
            owner: session.user.id, instance: abandoned, expires: Date.now() + 5_000,
        }));
        let opens = 0;
        let refreshAuth: ((event: string, value: typeof session) => void) | undefined;
        const rpc = vi.fn(async (operation: string) => {
            if (sessionRefresh !== "none") refreshAuth?.("SIGNED_IN", {
                ...session,
                access_token: sessionRefresh === "changed-login" ? "different-test-token" : session.access_token,
                user: { ...session.user },
            });
            // J6: the successor releases its own predecessor and takes the slot in one step; nothing is closed.
            if (operation === "release_app_instance" || operation === "handoff_app_instance") return { data: true, error: null };
            return { data: operation === "close_app_instance" || ++opens === 2, error: null };
        });
        vi.mocked(getSupabaseClient).mockReturnValue({
            rpc,
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
                onAuthStateChange: vi.fn((cb: typeof refreshAuth) => {
                    refreshAuth = cb;
                    return { data: { subscription: { unsubscribe: vi.fn() } } };
                }),
            },
        } as unknown as ReturnType<typeof getSupabaseClient>);
        try {
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            const shouldRecover = sessionRefresh !== "changed-login";
            await screen.findByText(shouldRecover ? "Start recording" : APP_INSTANCE_OCCUPIED_MESSAGE);
            const calls = rpc.mock.calls as unknown as [string, { p_instance_id?: string; p_from_instance_id?: string }][];
            const expectedOps = shouldRecover
                ? ["open_app_instance", "release_app_instance", "handoff_app_instance"]
                : ["open_app_instance"];
            expect(calls.map(([operation]) => operation)).toEqual(expectedOps);
            const beginningId = calls[0][1].p_instance_id;
            expect(beginningId).not.toBe(abandoned);
            expect(calls.map(([, params]) => params.p_instance_id ?? params.p_from_instance_id))
                .toEqual(shouldRecover ? [beginningId, abandoned, abandoned] : [beginningId]);
            expect(sessionStorage.getItem("speaksharp:abandoned-signin-open") === null).toBe(shouldRecover);
        } finally {
            sessionStorage.removeItem("speaksharp:abandoned-signin-open");
        }
    });

    // Reload/reopen (12-14): a full document load in the same tab must not wait out the old document's 90 s slot when
    // its keepalive close never lands. The server model below has the real rules: one holder, close only the exact holder.
    const serverModel = () => {
        let holder: string | null = null;
        // J6: the predecessor whose pagehide release landed; only it can be handed off, in one step, and never freed between.
        let released: string | null = null;
        type Args = { p_instance_id?: string; p_from_instance_id?: string; p_to_instance_id?: string };
        return {
            holder: () => holder,
            release: (id: string) => { if (holder === id) released = id; },
            rpc: (lost: () => boolean) => vi.fn(async (operation: string, args: Args) => {
                if (operation === 'release_app_instance') {
                    if (holder !== null && holder === args.p_instance_id) { released = holder; return { data: true, error: null }; }
                    return { data: false, error: null };
                }
                if (operation === 'handoff_app_instance') {
                    if (holder !== null && holder === args.p_from_instance_id && released === holder && args.p_to_instance_id) {
                        holder = args.p_to_instance_id;
                        released = null;
                        return { data: true, error: null };
                    }
                    return { data: false, error: null };
                }
                const id = args.p_instance_id;
                if (operation === 'close_app_instance' && lost()) return new Promise<never>(() => undefined);
                if (operation === 'open_app_instance') {
                    if (holder === null || holder === id) { holder = id ?? null; released = null; return { data: true, error: null }; }
                    return { data: false, error: null };
                }
                if (operation === 'renew_app_instance') return { data: holder === id, error: null };
                if (holder === id) { holder = null; released = null; return { data: true, error: null }; }
                return { data: false, error: null };
            }),
        };
    };
    const documentClient = (rpc: ReturnType<typeof vi.fn>, userId = 'test-user') => ({
        rpc,
        auth: {
            getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'test-access-token', user: { id: userId } } }, error: null }),
            onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
        },
    }) as unknown as ReturnType<typeof getSupabaseClient>;
    const ids = (rpc: ReturnType<typeof vi.fn>) => (rpc.mock.calls as unknown as [string, { p_instance_id?: string; p_from_instance_id?: string }][])
        .map(([operation, args]) => [operation, args.p_instance_id ?? args.p_from_instance_id] as const);

    it('reopens a reloaded document at once when the old document\'s close never lands', async () => {
        const key = 'speaksharp:abandoned-signin-open';
        const server = serverModel();
        let oldDocumentGone = false;
        const oldRpc = server.rpc(() => oldDocumentGone);
        const fetchStub = vi.fn(() => new Promise<Response>(() => undefined));
        vi.stubGlobal('fetch', fetchStub);
        try {
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(oldRpc));
            const before = render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const oldId = ids(oldRpc)[0][1];
            expect(server.holder()).toBe(oldId);
            // The browser unloads the old document; none of its closes reach the server.
            oldDocumentGone = true;
            const e = new Event('pagehide');
            Object.defineProperty(e, 'persisted', { value: false });
            window.dispatchEvent(e);
            before.unmount();
            expect(server.holder()).toBe(oldId);
            const note = JSON.parse(sessionStorage.getItem(key) ?? 'null');
            expect(note).toEqual({ owner: 'test-user', instance: oldId, expires: expect.any(Number) });
            expect(JSON.stringify(note)).not.toContain('test-access-token');

            const newRpc = server.rpc(() => false);
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(newRpc));
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const calls = ids(newRpc);
            const newId = calls[0][1];
            expect(newId).not.toBe(oldId);
            // The pagehide release never landed: this document releases its own predecessor, then takes the slot in one step.
            // Nothing is ever closed, so the slot is never free.
            expect(calls).toEqual([['open_app_instance', newId], ['release_app_instance', oldId], ['handoff_app_instance', oldId]]);
            expect(server.holder()).toBe(newId);
            expect(sessionStorage.getItem(key)).toBeNull();
        } finally {
            vi.unstubAllGlobals();
            sessionStorage.removeItem(key);
        }
    });

    // J6: only a positively missing release RPC (old schema, PostgREST PGRST202) falls back to #2207's close-then-open. Any other
    // refusal or error from release/handoff leaves the slot where it is and this document refused.
    it.each([
        ['release RPC missing (old schema)', 'release', { code: 'PGRST202', message: 'not found' }, true],
        // A successful release proves the new schema: a missing handoff still never closes.
        ['handoff RPC missing after a successful release', 'handoff', { code: 'PGRST202', message: 'not found' }, false],
        ['release refused (stale predecessor)', 'release', null, false],
        ['handoff refused (late or wrong predecessor)', 'handoff', null, false],
        // Not an answer: still refused and nothing is closed, but the page says it could not confirm, and asks again.
        ['handoff transport error', 'handoff', { code: 'PGRST301', message: 'timeout' }, false, /couldn’t confirm this is your only open instance/],
    ] as const)('successor with a %s', async (_label, step, failure, legacy, refusal: string | RegExp = APP_INSTANCE_OCCUPIED_MESSAGE) => {
        const key = 'speaksharp:abandoned-signin-open';
        const server = serverModel();
        let oldDocumentGone = false;
        const oldRpc = server.rpc(() => oldDocumentGone);
        vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
        try {
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(oldRpc));
            const before = render(<AccountAppInstance><span>old document</span></AccountAppInstance>);
            await screen.findByText('old document');
            const oldId = ids(oldRpc)[0][1];
            oldDocumentGone = true;
            const e = new Event('pagehide');
            Object.defineProperty(e, 'persisted', { value: false });
            window.dispatchEvent(e);
            before.unmount();
            const base = server.rpc(() => false);
            const op = `${step}_app_instance`;
            const newRpc = vi.fn(async (operation: string, args: Record<string, string>) => (operation === op
                ? { data: failure ? null : false, error: failure }
                : base(operation, args as { p_instance_id: string })));
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(newRpc));
            render(<AccountAppInstance><span>reloaded document</span></AccountAppInstance>);
            await screen.findByText(legacy ? 'reloaded document' : refusal);
            const operations = newRpc.mock.calls.map(([operation]) => operation);
            // Legacy: #2207's close then one retry of this open, and this document holds the slot. Otherwise: nothing is
            // closed, the old instance still holds the slot, and this document stays refused.
            expect(operations.includes('close_app_instance')).toBe(legacy);
            expect(operations.slice(-2)).toEqual(legacy ? ['close_app_instance', 'open_app_instance'] : operations.slice(-2));
            expect(server.holder() === oldId).toBe(!legacy);
            expect(screen.queryByText('reloaded document') !== null).toBe(legacy);
        } finally {
            vi.unstubAllGlobals();
            sessionStorage.removeItem(key);
        }
    });

    // J6 (nightly 49570277411): with the pagehide release landed, the reloaded document takes the slot in ONE server step.
    // A device left waiting asks before, during and after the reload and is refused every time; nothing is ever closed.
    it('hands a released predecessor\'s slot to the reloaded document in one step while a waiting device stays refused', async () => {
        const key = 'speaksharp:abandoned-signin-open';
        const server = serverModel();
        const oldRpc = server.rpc(() => false);
        const device = server.rpc(() => false);
        const deviceId = '70000000-0000-4000-8000-000000000001';
        vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
        try {
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(oldRpc));
            const before = render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const oldId = ids(oldRpc)[0][1]!;
            expect(await device('open_app_instance', { p_instance_id: deviceId })).toEqual({ data: false, error: null });
            const e = new Event('pagehide');
            Object.defineProperty(e, 'persisted', { value: false });
            window.dispatchEvent(e);
            before.unmount();
            server.release(oldId); // the keepalive release lands: same slot, marked released, short deadline
            expect(await device('open_app_instance', { p_instance_id: deviceId })).toEqual({ data: false, error: null });
            expect(server.holder()).toBe(oldId);

            const newRpc = server.rpc(() => false);
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(newRpc));
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const calls = ids(newRpc);
            const newId = calls[0][1];
            expect(calls).toEqual([['open_app_instance', newId], ['release_app_instance', oldId], ['handoff_app_instance', oldId]]);
            expect(newRpc.mock.calls[2]?.[1]).toEqual({ p_from_instance_id: oldId, p_to_instance_id: newId });
            // The old document's pagehide release arrives late: it names only the old instance and changes nothing.
            expect(await oldRpc('release_app_instance', { p_instance_id: oldId })).toEqual({ data: false, error: null });
            expect(server.holder()).toBe(newId);
            expect(calls.some(([operation]) => operation === 'close_app_instance')).toBe(false);
            expect(server.holder()).toBe(newId);
            expect(await device('open_app_instance', { p_instance_id: deviceId })).toEqual({ data: false, error: null });
            expect(sessionStorage.getItem(key)).toBeNull();
        } finally {
            vi.unstubAllGlobals();
            sessionStorage.removeItem(key);
        }
    });

    it.each(['copied note while another document holds', 'expired note', 'note whose first attempts ran out', 'refused close (fresh recording)'] as const)(
        'leaves the current holder untouched with a %s',
        async (kind) => {
            const key = 'speaksharp:abandoned-signin-open';
            const departed = '80b0c134-491b-4c65-af77-bce4668a4bae';
            const liveHolder = 'a1b2c3d4-0000-4000-8000-000000000001';
            const server = serverModel();
            // Seed the holder through the model's own rules.
            await server.rpc(() => false)('open_app_instance', { p_instance_id: kind === 'refused close (fresh recording)' ? departed : liveHolder });
            const holderBefore = server.holder();
            sessionStorage.setItem(key, JSON.stringify({
                owner: 'test-user', instance: departed, expires: Date.now() + (kind === 'expired note' ? -1 : 5_000),
            }));
            const refuseClose = kind === 'refused close (fresh recording)';
            const base = server.rpc(() => false);
            // A fresh recording refuses every server step that could free or move the slot.
            // The note is for the first attempts only: an open that fails, then is refused 13 s later, no longer uses it.
            const ranOut = kind === 'note whose first attempts ran out';
            const startedAt = Date.now();
            const clock = vi.spyOn(Date, 'now');
            const rpc = vi.fn(async (operation: string, args: { p_instance_id: string }) => {
                if (ranOut && rpc.mock.calls.length === 1) {
                    clock.mockReturnValue(startedAt + 13_000);
                    return { data: null, error: { code: 'PGRST301' } };
                }
                return refuseClose && ['close_app_instance', 'release_app_instance', 'handoff_app_instance'].includes(operation)
                    ? { data: false, error: null } : base(operation, args);
            });
            try {
                vi.mocked(getSupabaseClient).mockReturnValue(documentClient(rpc));
                render(<AccountAppInstance><span>reloaded document</span></AccountAppInstance>);
                await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE, {}, { timeout: 2_500 });
                expect(screen.queryByText('reloaded document')).toBeNull();
                expect(server.holder()).toBe(holderBefore);
                // J6: on the new schema nothing is ever closed; the note's instance is only asked to release, and a
                // refusal there leaves the holder exactly as it was (no handoff, no close, no second open).
                const steps = ids(rpc).filter(([operation]) => operation !== 'open_app_instance' && operation !== 'renew_app_instance');
                expect(steps).toEqual(kind === 'expired note' || ranOut ? [] : [['release_app_instance', departed]]);
                expect(sessionStorage.getItem(key)).toBeNull();
            } finally {
                clock.mockRestore();
                sessionStorage.removeItem(key);
            }
        },
    );

    // U20: the practice page's own "your take stopped" notice sits behind this screen for most of a minute after a refresh.
    describe('a take stopped by leaving the page', () => {
        const draft = (sessionId: string, userId = 'test-user') => saveSessionRecoveryDraft({
            sessionId, userId, recoveryState: 'active_interrupted', durationSeconds: 12, mode: 'private', metrics: { totalWords: 23 },
        });
        const waiting = async (userId = 'test-user') => {
            const server = { admit: false };
            const rpc = vi.fn(async (operation: string) => ({ data: operation === 'open_app_instance' && server.admit, error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(rpc, userId));
            const page = render(<AccountAppInstance><span>practice page</span></AccountAppInstance>);
            await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE);
            return { server, page };
        };
        const told = () => screen.queryByText(STOPPED_TAKE_NOTICE) !== null;
        afterEach(() => { forgetStoppedTake(); clearSessionRecoveryDraft(); });

        it('is said at once, again after every further refresh, and no more once the page opens', async () => {
            draft('s-1');
            noteStoppedTake({ owner: 'test-user', sessionId: 's-1' });
            for (let refresh = 0; refresh < 2; refresh += 1) {
                const { page } = await waiting();
                expect(told()).toBe(true);
                page.unmount();
            }
            const { server, page } = await waiting();
            expect(told()).toBe(true);
            // The admission screen's own text stays whole.
            expect(screen.getByTestId('app-instance-admission').textContent).toBe(`${APP_INSTANCE_OCCUPIED_MESSAGE}Try again`);
            server.admit = true;
            fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
            await screen.findByText('practice page');
            expect(told()).toBe(false);
            page.unmount();
            await waiting();
            expect(told()).toBe(false);
        });

        it.each([
            ['a second tab beside a take that is still recording', null, 's-1', 'test-user'],
            ['this tab stopped an older take, and another is recording now', { owner: 'test-user', sessionId: 's-old' }, 's-1', 'test-user'],
            ['the account changed', { owner: 'test-user', sessionId: 's-1' }, 's-1', 'other-user'],
            ['the take was already settled', { owner: 'test-user', sessionId: 's-1' }, null, 'test-user'],
        ] as const)('is not said for %s', async (_label, hint, stored, signedIn) => {
            if (stored) draft(stored);
            if (hint) noteStoppedTake(hint);
            const { page } = await waiting(signedIn);
            expect(told()).toBe(false);
            page.unmount();
            // A hint that did not match is gone for good: it cannot come back for a later draft.
            draft(hint?.sessionId ?? 's-1');
            await waiting();
            expect(told()).toBe(false);
        });

        it('goes away while waiting when another tab settles the take', async () => {
            draft('s-1');
            noteStoppedTake({ owner: 'test-user', sessionId: 's-1' });
            await waiting();
            expect(told()).toBe(true);
            clearSessionRecoveryDraft('s-1');
            act(() => { window.dispatchEvent(new StorageEvent('storage')); });
            expect(told()).toBe(false);
        });
    });

    it('keeps a second document refused while the first is still open, even with a copied tab session', async () => {
        const key = 'speaksharp:abandoned-signin-open';
        const server = serverModel();
        const firstRpc = server.rpc(() => false);
        try {
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(firstRpc));
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const firstId = ids(firstRpc)[0][1];
            // A duplicated tab inherits sessionStorage, but the first document has not left, so there is no note to use.
            expect(sessionStorage.getItem(key)).toBeNull();
            const secondRpc = server.rpc(() => false);
            vi.mocked(getSupabaseClient).mockReturnValue(documentClient(secondRpc));
            render(<AccountAppInstance><span>second document</span></AccountAppInstance>);
            await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE);
            expect(screen.queryByText('second document')).toBeNull();
            expect(ids(secondRpc).filter(([operation]) => operation === 'close_app_instance')).toEqual([]);
            expect(server.holder()).toBe(firstId);
        } finally {
            sessionStorage.removeItem(key);
        }
    });

    it.each(['missing', 'expired', 'different user', 'unrelated live holder'] as const)(
        'keeps strict refusal when the departure note is %s',
        async (kind) => {
            const key = 'speaksharp:abandoned-signin-open';
            const owner = 'test-user';
            const abandoned = '80b0c134-491b-4c65-af77-bce4668a4bae';
            if (kind !== 'missing') sessionStorage.setItem(key, JSON.stringify({
                owner: kind === 'different user' ? 'other-user' : owner,
                instance: abandoned,
                expires: Date.now() + (kind === 'expired' ? -1 : 5_000),
            }));
            const rpc = vi.fn(async () => ({ data: false, error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue({
                rpc,
                auth: {
                    getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'test-token', user: { id: owner } } } }),
                    onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
                },
            } as unknown as ReturnType<typeof getSupabaseClient>);
            try {
                render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
                await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE);
                expect(screen.queryByText('Start recording')).toBeNull();
                const calls = rpc.mock.calls as unknown as [string, { p_instance_id: string }][];
                const closeIds = calls.filter(([operation]) => operation === 'close_app_instance')
                    .map(([, args]) => args.p_instance_id);
                const expectedCloseIds: string[] = [];
                expect(closeIds).toEqual(expectedCloseIds);
                // J6: a note naming an instance this session does not hold is refused at the release; nothing is closed,
                // no handoff is attempted, and this document stays refused.
                expect(calls.map(([operation]) => operation)).toEqual(kind === 'unrelated live holder'
                    ? ['open_app_instance', 'release_app_instance']
                    : ['open_app_instance']);
                expect(sessionStorage.getItem(key)).toBeNull();
            } finally {
                sessionStorage.removeItem(key);
            }
        },
    );

    it.each([true, false])('only a real pending sign-in departure writes a note (persisted=%s)', async (persisted) => {
        const key = 'speaksharp:abandoned-signin-open';
        const owner = 'test-user';
        const session = { access_token: 'must-not-be-stored', user: { id: owner } };
        const perf = vi.spyOn(performance, 'getEntriesByType').mockReturnValue(
            [{ name: window.location.origin + '/auth/signin' }] as PerformanceEntry[],
        );
        const rpc = vi.fn(() => new Promise(() => undefined));
        vi.mocked(getSupabaseClient).mockReturnValue({
            rpc,
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session } }),
                onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
            },
        } as unknown as ReturnType<typeof getSupabaseClient>);
        try {
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
            const e = new Event('pagehide');
            Object.defineProperty(e, 'persisted', { value: persisted });
            window.dispatchEvent(e);
            const note = sessionStorage.getItem(key);
            const [, args] = (rpc.mock.calls as unknown as [string, { p_instance_id: string }][])[0];
            const expires = expect.any(Number);
            const expected = persisted ? null : { owner, instance: args.p_instance_id, expires };
            expect(note === null ? null : JSON.parse(note)).toEqual(expected);
            expect(note ?? '').not.toContain(session.access_token);
        } finally {
            perf.mockRestore();
            sessionStorage.removeItem(key);
        }
    });

    it.each(['/tenant/', '//lookalike.invalid/'])('queues the sign-out close on the configured origin for path %s', async (path) => {
        const rpc = vi.fn(async () => ({ data: true, error: null }));
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('true', { status: 200 }));
        const client = {};
        const instance = '80b0c134-491b-4c65-af77-bce4668a4bae';
        registerExactInstanceClose(client, 'https://project.test' + path, 'test-apikey', send);
        const lease = ownAppInstance(rpc, instance, vi.fn());
        try {
            await waitFor(() => expect(rpc).toHaveBeenCalledWith('open_app_instance', instance, expect.any(AbortSignal)));
            await lease.refresh();
            const fallback = vi.fn(async () => ({ data: true, error: null }));
            const release = closeActiveAppInstance(fallback, { client, bearer: 'captured-login-token' });
            expect(send).toHaveBeenCalledTimes(1);
            const [url, options] = send.mock.calls[0]!;
            expect(new URL(String(url)).origin).toBe('https://project.test');
            expect(new URL(String(url)).pathname).toBe(path + 'rest/v1/rpc/close_app_instance');
            expect(options).toMatchObject({ method: 'POST', keepalive: true, redirect: 'error' });
            expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer captured-login-token');
            expect(JSON.parse(String(options?.body))).toEqual({ p_instance_id: instance });
            expect(fallback).not.toHaveBeenCalled();
            await release;
            await closeActiveAppInstance(fallback, { client: {}, bearer: 'test-injected-bearer' });
            expect(fallback).toHaveBeenCalledWith('close_app_instance', instance);
            expect(send).toHaveBeenCalledTimes(1);
        } finally {
            lease.stop();
        }
    });

    it('keeps only the configured project’s local logout alive through navigation', async () => {
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
        const request = appInstanceFetch('https://project.test', send);
        await request('https://project.test/auth/v1/logout?scope=local', { method: 'POST' });
        await request('https://project.test/auth/v1/logout?scope=global', { method: 'POST' });
        await request('https://other.test/auth/v1/logout?scope=local', { method: 'POST' });
        expect(send.mock.calls[0]?.[1]).toEqual({ method: 'POST', keepalive: true, redirect: 'error' });
        expect(send.mock.calls[1]?.[1]).toEqual({ method: 'POST' });
        expect(send.mock.calls[2]?.[1]).toEqual({ method: 'POST' });
    });

    // J6 (nightly 49570277411): pagehide sends the short-grace release, never the immediate close, so a waiting device
    // cannot take the slot between this document's leaving and the same tab's reloaded document opening.
    it('sends a keepalive release synchronously on pagehide even when the client RPC would stall', async () => {
        const endpoint = 'http://127.0.0.1:54321';
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('true'));
        const rpc = vi.fn((operation: string) => operation === 'close_app_instance'
            ? new Promise(() => undefined)
            : Promise.resolve({ data: true, error: null }));
        const session = { access_token: 'test-access-token', user: { id: 'test-user' } };
        vi.stubEnv('VITE_SUPABASE_URL', endpoint);
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-anon-key');
        vi.stubGlobal('fetch', send);
        vi.mocked(getSupabaseClient).mockReturnValue({
            rpc,
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
                onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
            },
        } as unknown as ReturnType<typeof getSupabaseClient>);
        try {
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            const first = rpc.mock.calls[0] as unknown as [string, { p_instance_id: string }];
            window.dispatchEvent(new Event('pagehide'));
            expect(send).toHaveBeenCalledTimes(1);
            const [url, init] = send.mock.calls[0]!;
            expect(String(url)).toBe(endpoint + '/rest/v1/rpc/release_app_instance');
            expect(send.mock.calls.some(([sent]) => String(sent).endsWith('/rpc/close_app_instance'))).toBe(false);
            expect(rpc.mock.calls.some(([operation]) => operation === 'close_app_instance')).toBe(false);
            expect(init?.keepalive).toBe(true);
            expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-access-token');
            expect(JSON.parse(String(init?.body))).toEqual({ p_instance_id: first[1].p_instance_id });
        } finally {
            cleanup();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it('keeps an injected client’s pagehide on its own RPC transport', async () => {
        const session = { access_token: 'test-access-token', user: { id: 'test-user' } };
        const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
        const client = {
            rpc,
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
                onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
            },
        } as unknown as ReturnType<typeof getSupabaseClient>;
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('true'));
        vi.stubGlobal('fetch', send);
        vi.stubEnv('VITE_SUPABASE_URL', 'https://project.test');
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-anon-key');
        window.supabase = client;
        vi.mocked(getSupabaseClient).mockReturnValue(client);
        try {
            render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
            await screen.findByText('Start recording');
            window.dispatchEvent(new Event('pagehide'));
            await waitFor(() => expect(rpc).toHaveBeenCalledWith('close_app_instance', expect.any(Object)));
            expect(send).not.toHaveBeenCalled();
        } finally {
            cleanup();
            delete window.supabase;
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it('blocks product controls until the server admits this browser, including a restored login', async () => {
        const rpc = vi.fn().mockResolvedValueOnce({ data: false, error: null }).mockResolvedValue({ data: true, error: null });
        stubClient(rpc);
        const { unmount } = render(<AccountAppInstance><button type="button">Start recording</button></AccountAppInstance>);
        expect(screen.queryByText('Start recording')).toBeNull();
        expect(await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE)).toBeTruthy();
        expect(screen.queryByText('Start recording')).toBeNull();
        const original = rpc.mock.calls[0]?.[1].p_instance_id;
        fireEvent.click(screen.getByText('Try again'));
        expect(await screen.findByText('Start recording')).toBeTruthy();
        expect(rpc.mock.calls[1]?.[1].p_instance_id).not.toBe(original);
        unmount();
        await waitFor(() => expect(rpc.mock.calls[2]?.[0]).toBe('close_app_instance'));
    });

    it('keeps the app available when the server explicitly reports compatibility, then requires admission on activation', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: null })
            .mockResolvedValueOnce({ data: true, error: null });
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(report.mock.lastCall).toEqual(['compatible']);
            await vi.advanceTimersByTimeAsync(15_000);
            expect(report.mock.lastCall).toEqual(['active']);
            expect(rpc.mock.calls.map(([op]) => op)).toEqual(['open_app_instance', 'open_app_instance']);
        } finally { lease.stop(); }
    });

    it('tolerates a transient interruption and never tries to acquire again from a stale heartbeat', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null })
            .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: true, error: null })
            .mockResolvedValue({ data: false, error: null });
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(report.mock.lastCall).toEqual(['active']);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(report.mock.lastCall).toEqual(['active']);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(report.mock.lastCall).toEqual(['occupied']);
        expect(rpc.mock.calls.map(([op]) => op))
            .toEqual(['open_app_instance', 'renew_app_instance', 'renew_app_instance', 'renew_app_instance']);
        lease.stop();
    });

    it('does not take down an explicitly compatible app during a long outage, and still honors server refusal', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: null })
            .mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        try {
            await vi.advanceTimersByTimeAsync(105_000);
            expect(report.mock.lastCall).toEqual(['compatible']);
            rpc.mockResolvedValue({ data: false, error: null });
            await vi.advanceTimersByTimeAsync(15_000);
            expect(report.mock.lastCall).toEqual(['occupied']);
        } finally { lease.stop(); }
    });

    it('keeps cold start closed on an unknown response but automatically recovers without a reload', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } })
            .mockResolvedValue({ data: true, error: null });
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(report.mock.lastCall).toEqual(['unavailable']);
            await vi.advanceTimersByTimeAsync(15_000);
            expect(report.mock.lastCall).toEqual(['active']);
        } finally { lease.stop(); }

        // A server that never answers: asked again soon but a bounded number of times, never two at once, and never after
        // the page is left (sign-out and an account change unmount this per-owner component, which stops the lease).
        let open = 0;
        let most = 0;
        const silent = vi.fn((_op: string, _id: string, signal?: AbortSignal) => {
            open += 1;
            most = Math.max(most, open);
            signal?.addEventListener('abort', () => { open -= 1; });
            return new Promise<never>(() => undefined);
        });
        const waiting = ownAppInstance(silent, 'B', vi.fn());
        await vi.advanceTimersByTimeAsync(14_000);
        expect([silent.mock.calls.length, most]).toEqual([4, 1]);
        waiting.stop();
        const left = ownAppInstance(silent, 'C', vi.fn());
        await vi.advanceTimersByTimeAsync(2_500);
        left.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect([silent.mock.calls.length, most]).toEqual([5, 1]);
    });

    it('renews the same generation after a long enforced outage and never reacquires following refusal', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null })
            .mockRejectedValue(new Error('offline'));
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        try {
            await vi.advanceTimersByTimeAsync(105_000);
            expect(report.mock.lastCall).toEqual(['reconnecting']);
            rpc.mockResolvedValue({ data: true, error: null });
            await vi.advanceTimersByTimeAsync(15_000);
            expect(report.mock.lastCall).toEqual(['active']);
            rpc.mockResolvedValue({ data: false, error: null });
            await vi.advanceTimersByTimeAsync(30_000);
            expect(report.mock.lastCall).toEqual(['occupied']);
            expect(rpc.mock.calls.slice(1).every(([op]) => op === 'renew_app_instance')).toBe(true);
        } finally { lease.stop(); }
    });

    it('keeps the same mounted recording and Stop control while a lease is unconfirmed', async () => {
        vi.useFakeTimers();
        useSessionStore.setState({ engineSelectionLocked: true });
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null })
            .mockRejectedValue(new Error('offline'));
        stubClient(rpc);
        render(<AccountAppInstance><button type="button">Stop recording</button></AccountAppInstance>);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        const stop = screen.getByRole('button', { name: 'Stop recording' });
        await act(async () => { await vi.advanceTimersByTimeAsync(105_000); });
        expect(screen.getByRole('status').textContent).toMatch(/Reconnecting/);
        expect(screen.getByRole('button', { name: 'Stop recording' })).toBe(stop);

        // A definitive refusal is not a disconnect. Stop exposing product controls once the server refuses renewal.
        rpc.mockResolvedValue({ data: false, error: null });
        await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
        expect(screen.queryByRole('button', { name: 'Stop recording' })).toBeNull();
        expect(screen.getByText(APP_INSTANCE_OCCUPIED_MESSAGE)).toBeTruthy();
    });

    it('renews one stale generation before concurrent heartbeat and save, without ever reopening it', async () => {
        vi.useFakeTimers();
        const order: string[] = [];
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null }).mockRejectedValue(new Error('offline'));
        const lease = ownAppInstance(rpc, 'A', vi.fn());
        const send = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
            expect(new Headers(init?.headers).get('x-speaksharp-app-instance')).toBe('A');
            const path = String(input);
            order.push(path.slice(path.lastIndexOf('/') + 1));
            return new Response(null, { status: 200 });
        });
        try {
            await vi.advanceTimersByTimeAsync(105_000);
            rpc.mockImplementation(async (op, id) => {
                expect([op, id]).toEqual(['renew_app_instance', 'A']);
                order.push(op);
                return { data: true, error: null };
            });
            const transport = appInstanceFetch('https://project.test', send);
            await Promise.all(['heartbeat_recording_lease', 'complete_session_v2'].map(name =>
                transport('https://project.test/rest/v1/rpc/' + name, { method: 'POST' })));
            expect(order).toEqual(['renew_app_instance', 'heartbeat_recording_lease', 'complete_session_v2']);
        } finally { lease.stop(); }
    });

    it('does not send a stale save if renewing the same generation is refused', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null }).mockRejectedValue(new Error('offline'));
        const lease = ownAppInstance(rpc, 'A', vi.fn());
        try {
            await vi.advanceTimersByTimeAsync(105_000);
            rpc.mockResolvedValue({ data: false, error: null });
            const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
            const reply = await appInstanceFetch('https://project.test', send)(
                'https://project.test/rest/v1/rpc/create_session_and_update_usage', { method: 'POST' });
            expect(reply.status).toBe(503);
            expect(send).not.toHaveBeenCalled();
            expect(rpc.mock.lastCall?.slice(0, 2)).toEqual(['renew_app_instance', 'A']);
        } finally { lease.stop(); }
    });

    it('bounds the wait for a stalled renewal and never sends the unsent save later', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null }).mockRejectedValue(new Error('offline'));
        const lease = ownAppInstance(rpc, 'A', vi.fn());
        try {
            await vi.advanceTimersByTimeAsync(105_000);
            let finish!: (result: { data: boolean; error: null }) => void;
            rpc.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
            const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
            const pending = appInstanceFetch('https://project.test', send)(
                'https://project.test/rest/v1/rpc/complete_session_v2', { method: 'POST' });
            await vi.advanceTimersByTimeAsync(2_000);
            expect((await pending).status).toBe(503);
            finish({ data: true, error: null });
            await vi.advanceTimersByTimeAsync(0);
            expect(send).not.toHaveBeenCalled();
        } finally { lease.stop(); }
    });

    it('aborts a stalled renewal and retries the same generation without accepting a late refusal', async () => {
        vi.useFakeTimers();
        let finishStale!: (value: { data: boolean; error: null }) => void;
        let stalledSignal: AbortSignal | undefined;
        const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null })
            .mockImplementationOnce((_op, _id, signal: AbortSignal) => {
                stalledSignal = signal;
                return new Promise(resolve => { finishStale = resolve; });
            })
            .mockResolvedValue({ data: true, error: null });
        const report = vi.fn();
        const lease = ownAppInstance(rpc, 'A', report);
        try {
            await vi.advanceTimersByTimeAsync(17_000);
            expect(stalledSignal?.aborted).toBe(true);
            lease.refresh();
            await vi.advanceTimersByTimeAsync(0);
            expect(rpc.mock.calls.map(([op, id]) => [op, id])).toEqual([
                ['open_app_instance', 'A'], ['renew_app_instance', 'A'], ['renew_app_instance', 'A'],
            ]);
            const calls = report.mock.calls.length;
            finishStale({ data: false, error: null });
            await vi.advanceTimersByTimeAsync(0);
            expect(report.mock.calls).toHaveLength(calls);
            expect(report.mock.lastCall).toEqual(['active']);
        } finally { lease.stop(); }
    });

    it('sends the opaque capability only to the configured project product requests', async () => {
        const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
        const onStatus = vi.fn();
        const lease = ownAppInstance(rpc, 'A', onStatus);
        try {
            await waitFor(() => expect(onStatus).toHaveBeenCalledWith('active'));
            const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
            const transport = appInstanceFetch('https://project.test', send);
            await transport('https://project.test/rest/v1/rpc/create_session_and_update_usage', { method: 'POST' });
            await transport('https://project.test/functions/v1/get-ai-suggestions');
            await transport('https://project.test/auth/v1/token');
            await transport('https://other.test/rest/v1/rpc/create_session_and_update_usage');
            await transport('https://project.test/rest/v1/sessions');
            expect(new Headers(send.mock.calls[0]?.[1]?.headers).get('x-speaksharp-app-instance')).toBe('A');
            expect(new Headers(send.mock.calls[1]?.[1]?.headers).get('x-speaksharp-app-instance')).toBe('A');
            expect(send.mock.calls[2]?.[1]).toBeUndefined();
            expect(send.mock.calls[3]?.[1]).toBeUndefined();
            expect(send.mock.calls[4]?.[1]).toBeUndefined();
        } finally { lease.stop(); }
    });
});
