import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useContext } from 'react';
import { AuthContext, AuthProvider } from '../AuthProvider';
import * as supabaseClient from '../../lib/supabaseClient';
import { ownAppInstance, type AppInstanceStatus } from '@/services/appInstance';
import { __resetTakeLeaseForTests, acquireTakeLease, releaseTakeLease } from '@/services/recordingLease';
import { useSessionStore } from '@/stores/useSessionStore';

// Keeps the speech engine's asset files out of this test: the evidence run refuses to load them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('../../lib/supabaseClient', () => ({ getSupabaseClient: vi.fn() }));
vi.mock('@/services/AnalyticsBuffer', () => ({
    analyticsBuffer: {
        identify: vi.fn(), resetIdentity: vi.fn(), isIdentified: vi.fn(() => false),
        setInternalTesterClaim: vi.fn(), setCanaryClaim: vi.fn(),
    },
}));

/**
 * J1.e ordering 3: the user signs out while the take that crossed the trial's end is still ending through its Stop path
 * (save resolving, recorder being confirmed off, lease release pending). The server refuses to close the app slot while
 * that take's lease is live, and a fresh sign-in is refused while the slot stands, so the fresh sign-in missed the trial
 * wall for the slot's whole 90 s deadline.
 *
 * The fix waits, bounded, for the EXISTING Stop path to settle before the slot is closed. Sign-out itself releases,
 * saves and takes over nothing.
 */
const OWNER = 'j1e-owner';
const TOKEN = 'j1e-old-login-token';

function strictServer() {
    let slot: { instance: string; deadline: number } | null = null;
    let lease: { id: string; heartbeatAt: number } | null = null;
    const leaseLive = () => lease !== null && Date.now() - lease.heartbeatAt < 15_000;
    const log: string[] = [];
    const answer = (fn: string, args: Record<string, unknown>): { data: unknown; error: null } => {
        const now = Date.now();
        if (fn === 'open_app_instance') {
            const id = String(args.p_instance_id);
            const ok = !slot || slot.instance === id || (slot.deadline <= now && !leaseLive());
            if (ok) slot = { instance: id, deadline: now + 90_000 };
            log.push(`open:${ok ? 'accepted' : 'refused'}`);
            return { data: ok, error: null };
        }
        if (fn === 'renew_app_instance') return { data: slot?.instance === args.p_instance_id, error: null };
        if (fn === 'close_app_instance') {
            const ok = slot?.instance === args.p_instance_id && !leaseLive();
            if (ok) slot = null;
            log.push(`close:${ok ? 'accepted' : 'refused'}`);
            return { data: ok, error: null };
        }
        if (fn === 'acquire_recording_lease') {
            lease = { id: String(args.p_lease_id), heartbeatAt: now };
            return { data: { acquired: true }, error: null };
        }
        if (fn === 'heartbeat_recording_lease') {
            if (lease && lease.id === args.p_lease_id) lease.heartbeatAt = now;
            return { data: { valid: lease?.id === args.p_lease_id }, error: null };
        }
        if (fn === 'release_recording_lease') {
            const ok = lease?.id === args.p_lease_id;
            if (ok) lease = null;
            log.push(`release:${ok ? 'released' : 'none'}`);
            return { data: { released: ok }, error: null };
        }
        log.push(`other:${fn}`);
        return { data: null, error: null };
    };
    return { answer, log, holder: () => slot?.instance ?? null };
}

const Consumer = () => {
    const context = useContext(AuthContext);
    if (!context || context.loading) return <div>Loading</div>;
    if (!context.session) return <div>Signed out</div>;
    return <button type="button" onClick={() => { void context.signOut(); }}>Sign Out</button>;
};

describe('J1.e: sign-out while the crossed take is still ending', () => {
    let server: ReturnType<typeof strictServer>;

    beforeEach(() => {
        __resetTakeLeaseForTests();
        server = strictServer();
        const rpc = vi.fn((fn: string, args: Record<string, unknown>) => {
            const result = Promise.resolve().then(() => server.answer(fn, args));
            return Object.assign(result, { setHeader: () => result });
        });
        (supabaseClient.getSupabaseClient as unknown as Mock).mockReturnValue({
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: OWNER }, access_token: TOKEN } }, error: null }),
                onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
                signOut: vi.fn().mockResolvedValue({ error: null }),
                admin: { signOut: vi.fn().mockResolvedValue({ error: null }) },
            },
            rpc,
            from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({ data: null, error: null }),
        });
    });

    afterEach(() => {
        __resetTakeLeaseForTests();
        useSessionStore.setState({ runtimeState: 'IDLE', engineSelectionLocked: false, pendingResolutionKind: null, isListening: false });
        localStorage.clear();
    });

    it('closes the old slot only after the Stop path released the take, so the fresh sign-in is admitted at once', async () => {
        const oldStatus: AppInstanceStatus[] = [];
        const oldDoc = ownAppInstance(async (op, id) => server.answer(op, { p_instance_id: id }), 'old-doc', (s) => { oldStatus.push(s); });
        const fresh: AppInstanceStatus[] = [];
        let freshDoc: ReturnType<typeof ownAppInstance> | undefined;
        try {
            await waitFor(() => expect(oldStatus).toContain('active'));
            expect((await acquireTakeLease()).action).toBe('start');
            // Stop pressed: the take is saving and its lease is still held.
            act(() => { useSessionStore.setState({ runtimeState: 'STOPPING', engineSelectionLocked: true, isListening: false }); });

            render(<QueryClientProvider client={new QueryClient()}><AuthProvider><Consumer /></AuthProvider></QueryClientProvider>);
            const button = await screen.findByText('Sign Out');
            act(() => button.click());

            // The existing Stop path finishes 300 ms later: save resolved, then its own lease release.
            await act(async () => { await new Promise((r) => { setTimeout(r, 300); }); });
            act(() => { useSessionStore.setState({ runtimeState: 'IDLE', engineSelectionLocked: false }); });
            await act(async () => { await releaseTakeLease(); });

            await screen.findByText('Signed out');
            await waitFor(() => expect(server.log).toContain('close:accepted'));
            expect(server.log.indexOf('release:released')).toBeLessThan(server.log.indexOf('close:accepted'));
            expect(server.log.filter((e) => e.startsWith('release:'))).toEqual(['release:released']); // sign-out released nothing itself
            expect(server.log.some((e) => e.startsWith('other:'))).toBe(false); // no save, discard or other write from sign-out
            expect(server.holder()).toBeNull();

            freshDoc = ownAppInstance(async (op, id) => server.answer(op, { p_instance_id: id }), 'fresh-doc', (s) => { fresh.push(s); });
            await waitFor(() => expect(fresh).toContain('active'));
            expect(fresh).not.toContain('occupied');
        } finally { freshDoc?.stop(); oldDoc.stop(); }
    });

    it('a live recording is not waited on, and sign-out never releases its lease or takes over', async () => {
        const oldStatus: AppInstanceStatus[] = [];
        const oldDoc = ownAppInstance(async (op, id) => server.answer(op, { p_instance_id: id }), 'old-doc', (s) => { oldStatus.push(s); });
        try {
            await waitFor(() => expect(oldStatus).toContain('active'));
            expect((await acquireTakeLease()).action).toBe('start');
            act(() => { useSessionStore.setState({ runtimeState: 'RECORDING', isListening: true, engineSelectionLocked: true }); });
            render(<QueryClientProvider client={new QueryClient()}><AuthProvider><Consumer /></AuthProvider></QueryClientProvider>);
            const button = await screen.findByText('Sign Out');
            act(() => button.click());
            await screen.findByText('Signed out');
            await waitFor(() => expect(server.log).toContain('close:refused'));
            expect(server.log.some((e) => e.startsWith('release:'))).toBe(false);
            expect(server.holder()).toBe('old-doc');
        } finally { oldDoc.stop(); }
    });
});
