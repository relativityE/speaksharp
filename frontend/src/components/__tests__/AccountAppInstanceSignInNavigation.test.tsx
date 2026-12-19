import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountAppInstance } from '../AccountAppInstance';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { APP_INSTANCE_OCCUPIED_MESSAGE } from '@/services/appInstance';

/**
 * Offline reproduction of the credential-document -> full /practice navigation in one tab (candidate cause for the nightly
 * 49809044924 J1.e and J6 refusals; not established for those hosted runs) against the J6 server rules
 * (one holder per account; release keeps the slot for the same login session's handoff; handoff moves only a released holder):
 *   document A = the sign-in document (navigation entry /auth/signin), admitted or with its open still in flight at pagehide;
 *   document B = the /practice document in the same tab, which must be admitted at once through the departure note.
 */
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: vi.fn() }));
const NOTE = 'speaksharp:abandoned-signin-open';
const USER = 'test-user';
const SESSION = { access_token: 'test-access-token', user: { id: USER } };

type Args = { p_instance_id?: string; p_from_instance_id?: string; p_to_instance_id?: string };
function server() {
    let holder: string | null = null;
    let released: string | null = null;
    const apply = (operation: string, args: Args) => {
        const id = args.p_instance_id;
        if (operation === 'open_app_instance' || operation === 'renew_app_instance') {
            if (holder === null || holder === id) { holder = id ?? null; released = null; return true; }
            return false;
        }
        if (operation === 'release_app_instance') { if (holder !== null && holder === id) { released = id; return true; } return false; }
        if (operation === 'handoff_app_instance') {
            if (holder !== null && holder === args.p_from_instance_id && released === holder && args.p_to_instance_id) {
                holder = args.p_to_instance_id; released = null; return true;
            }
            return false;
        }
        if (operation === 'close_app_instance') { if (holder === id) { holder = null; released = null; return true; } return false; }
        return false;
    };
    return { holder: () => holder, apply };
}
const client = (rpc: ReturnType<typeof vi.fn>) => ({
    rpc,
    auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: SESSION }, error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
}) as unknown as ReturnType<typeof getSupabaseClient>;
const enteredAt = (pathname: string) => vi.spyOn(performance, 'getEntriesByType')
    .mockReturnValue([{ name: window.location.origin + pathname }] as PerformanceEntry[]);
const leave = () => { const e = new Event('pagehide'); Object.defineProperty(e, 'persisted', { value: false }); window.dispatchEvent(e); };

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); sessionStorage.removeItem(NOTE); });

describe('J1.e: sign-in document -> full /practice navigation (offline reproduction)', () => {
    it.each(['release landed before B opens', 'release still pending when B opens'] as const)(
        'admitted sign-in document, %s: B is admitted through the note in one handoff',
        async (ordering) => {
            const s = server();
            const perf = enteredAt('/auth/signin');
            const aRpc = vi.fn(async (op: string, args: Args) => ({ data: s.apply(op, args), error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(aRpc));
            const a = render(<AccountAppInstance><span>signed-in landing</span></AccountAppInstance>);
            await screen.findByText('signed-in landing');
            const aId = (aRpc.mock.calls[0] as [string, Args])[1].p_instance_id!;
            // The pagehide keepalive release (window.supabase is unset, so a raw fetch is attempted): model it explicitly.
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('true'));
            act(() => leave());
            a.unmount();
            perf.mockRestore();
            expect(JSON.parse(sessionStorage.getItem(NOTE) ?? 'null')).toMatchObject({ owner: USER, instance: aId });
            if (ordering === 'release landed before B opens') s.apply('release_app_instance', { p_instance_id: aId });
            fetchSpy.mockRestore();
            enteredAt('/practice');
            const bRpc = vi.fn(async (op: string, args: Args) => ({ data: s.apply(op, args), error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(bRpc));
            render(<AccountAppInstance><span>practice</span></AccountAppInstance>);
            await screen.findByText('practice');
            const bId = (bRpc.mock.calls[0] as [string, Args])[1].p_instance_id!;
            expect(s.holder()).toBe(bId);
            expect(bRpc.mock.calls.map(([op]) => op)).toEqual(['open_app_instance', 'release_app_instance', 'handoff_app_instance']);
        },
    );

    it.each([
        ['lands before B opens', 'none', ['open', 'release', 'handoff']],
        ['lands after B opens', 'none', ['open']],
        // One 2 s budget covers B's whole first attempt. Whichever step runs past it, the attempt settled nothing: the
        // retry still uses the note. A handoff that lands late has already moved the slot, so the retry is simply admitted.
        ['lands before B opens', 'open', ['open', 'open', 'release', 'handoff']],
        ['lands before B opens', 'release', ['open', 'release', 'open', 'release', 'handoff']],
        ['lands before B opens', 'handoff', ['open', 'release', 'handoff', 'open']],
    ] as const)(
        'sign-in document still opening at pagehide, its open %s, B\'s slow step %s: B is admitted and the late open never displaces it',
        async (ordering, slowStep, steps) => {
            const s = server();
            const perf = enteredAt('/auth/signin');
            let landA: (() => void) | undefined;
            const aRpc = vi.fn((op: string, args: Args) => new Promise<{ data: boolean; error: null }>((resolve) => {
                landA = () => resolve({ data: s.apply(op, args), error: null });
            }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(aRpc));
            const a = render(<AccountAppInstance><span>signed-in landing</span></AccountAppInstance>);
            await vi.waitFor(() => expect(aRpc).toHaveBeenCalledTimes(1));
            const aId = (aRpc.mock.calls[0] as [string, Args])[1].p_instance_id!;
            act(() => leave());
            a.unmount();
            perf.mockRestore();
            // A pending sign-in leaves its note even though its answer never reached the page.
            expect(JSON.parse(sessionStorage.getItem(NOTE) ?? 'null')).toMatchObject({ owner: USER, instance: aId });
            if (ordering === 'lands before B opens') landA!();
            await act(async () => { await Promise.resolve(); });
            // The retired document's late answer admits nothing and leaves the note for its successor.
            expect(JSON.parse(sessionStorage.getItem(NOTE) ?? 'null')).toMatchObject({ owner: USER, instance: aId });
            enteredAt('/practice');
            let slow: string | null = `${slowStep}_app_instance`;
            const bRpc = vi.fn((op: string, args: Args) => {
                // Answered at 2.5 s: after this page gave up on the attempt, before it asks again.
                if (op === slow) {
                    slow = null;
                    return new Promise<{ data: boolean; error: null }>((r) => { setTimeout(() => r({ data: s.apply(op, args), error: null }), 2_500); });
                }
                return Promise.resolve({ data: s.apply(op, args), error: null });
            });
            vi.mocked(getSupabaseClient).mockReturnValue(client(bRpc));
            render(<AccountAppInstance><span>practice</span></AccountAppInstance>);
            // A slow step costs the 2 s budget and the 1 s retry, never the predecessor's 90 s slot.
            await screen.findByText('practice', {}, { timeout: 4_500 });
            // The note is spent only once an attempt has settled.
            expect(bRpc.mock.calls.map(([op]) => op)).toEqual(steps.map((step) => `${step}_app_instance`));
            expect(sessionStorage.getItem(NOTE)).toBeNull();
            const bId = (bRpc.mock.calls[0] as [string, Args])[1].p_instance_id!;
            if (ordering === 'lands after B opens') landA!();
            await act(async () => { await Promise.resolve(); });
            expect(s.holder()).toBe(bId);
        },
    );

    it.each(['/auth/signin', '/auth/signup', '/signup'] as const)(
        'J6/J1.e repro: a %s document whose first open is still in flight at pagehide, then a full /practice navigation',
        async (entry) => {
            const s = server();
            const perf = enteredAt(entry);
            let landA: (() => void) | undefined;
            const aRpc = vi.fn((op: string, args: Args) => new Promise<{ data: boolean; error: null }>((resolve) => {
                landA = () => resolve({ data: s.apply(op, args), error: null });
            }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(aRpc));
            const a = render(<AccountAppInstance><span>signed-in landing</span></AccountAppInstance>);
            await vi.waitFor(() => expect(aRpc).toHaveBeenCalledTimes(1));
            act(() => leave());
            a.unmount();
            perf.mockRestore();
            landA!(); // the in-flight open lands server-side before the successor opens
            enteredAt('/practice');
            const bRpc = vi.fn(async (op: string, args: Args) => ({ data: s.apply(op, args), error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(bRpc));
            render(<AccountAppInstance><span>practice</span></AccountAppInstance>);
            // Expected for BOTH entries: the successor in the same tab is admitted at once.
            await screen.findByText('practice');
        },
    );

    it.each(['/auth/reset', '/practice', '/auth/signin/x'] as const)(
        'control: a %s document whose open is in flight at pagehide leaves no note (only credential documents do)',
        async (entry) => {
            const perf = enteredAt(entry);
            const aRpc = vi.fn(() => new Promise<never>(() => undefined));
            vi.mocked(getSupabaseClient).mockReturnValue(client(aRpc));
            const a = render(<AccountAppInstance><span>landing</span></AccountAppInstance>);
            await vi.waitFor(() => expect(aRpc).toHaveBeenCalledTimes(1));
            act(() => leave());
            a.unmount();
            perf.mockRestore();
            expect(sessionStorage.getItem(NOTE)).toBeNull();
        },
    );

    it.each(['no note', 'stale note', 'another live tab holds the slot'] as const)(
        'stays strictly refused with %s (the occupied screen, never the product)',
        async (kind) => {
            const s = server();
            const other = 'a1b2c3d4-0000-4000-8000-000000000001';
            const departed = '80b0c134-491b-4c65-af77-bce4668a4bae';
            s.apply('open_app_instance', { p_instance_id: kind === 'another live tab holds the slot' ? other : departed });
            if (kind === 'stale note') sessionStorage.setItem(NOTE, JSON.stringify({ owner: USER, instance: departed, expires: Date.now() - 1 }));
            if (kind === 'another live tab holds the slot') sessionStorage.setItem(NOTE, JSON.stringify({ owner: USER, instance: departed, expires: Date.now() + 5_000 }));
            enteredAt('/practice');
            const bRpc = vi.fn(async (op: string, args: Args) => ({ data: s.apply(op, args), error: null }));
            vi.mocked(getSupabaseClient).mockReturnValue(client(bRpc));
            render(<AccountAppInstance><span>practice</span></AccountAppInstance>);
            await screen.findByText(APP_INSTANCE_OCCUPIED_MESSAGE);
            expect(screen.queryByText('practice')).toBeNull();
            expect(s.holder()).toBe(kind === 'another live tab holds the slot' ? other : departed);
        },
    );
});
