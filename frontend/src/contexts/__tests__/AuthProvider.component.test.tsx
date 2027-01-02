import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, waitFor, act } from '@testing-library/react';
import { AuthProvider, AuthContext } from '../AuthProvider';
import React, { useContext } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as supabaseClient from '../../lib/supabaseClient';
import { ownAppInstance } from '@/services/appInstance';
import { createClient } from '@supabase/supabase-js';
import { getRecoverableDraftForUser, saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';

// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
const noteAccount = vi.hoisted(() => vi.fn());
vi.mock('@/services/conversionOutcome', () => ({ noteAccount }));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

// Mock dependencies
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(),
}));


// Account-linked analytics identity (PostHog/Sentry) — assert the AuthProvider identifies by user.id.
// isIdentified() reports whether PostHog still holds a persisted (cross-boot) account-linked identity.
const analyticsMock = vi.hoisted(() => ({
    identify: vi.fn(),
    resetIdentity: vi.fn(),
    isIdentified: vi.fn(() => false),
    // #1259 — the double must carry every method the provider calls. Omitting one makes the identity
    // effect THROW before `identify`, and the whole provider stops resolving a session: four
    // unrelated assertions fail and none of them names the missing method.
    //
    // That happened TWICE — once for each setter — which is the drift Q-05 describes: a hand-written
    // double has no relationship to the interface it stands in for, so it silently falls behind and
    // reports the failure somewhere else entirely. The guard below closes the gap for good.
    setInternalTesterClaim: vi.fn(),
    setCanaryClaim: vi.fn(),
}));
vi.mock('@/services/AnalyticsBuffer', () => ({ analyticsBuffer: analyticsMock }));

// Test consumer component
const TestConsumer = () => {
    const context = useContext(AuthContext);
    if (!context) return <div>No Context</div>;

    if (context.loading) return <div>Loading...</div>;
    if (!context.session) return (
        <div>
            Unauthenticated
            <span data-testid="signed-out-by-user">{String(Boolean(context.signedOutByUser))}</span>
            <button onClick={() => context.setSession({ user: { id: 'user-456' } } as never)}>Sign Back In</button>
        </div>
    );
    return (
        <div>
            <div data-testid="user-id">{context.session.user.id}</div>
            <span data-testid="signed-out-by-user">{String(Boolean(context.signedOutByUser))}</span>
            <button onClick={() => { void context.signOut(); }}>Sign Out</button>
        </div>
    );
};

const queryClient = new QueryClient();

/**
 * Q-05 — the double must not drift from the interface again.
 *
 * Every method `AuthProvider` calls on `analyticsBuffer` has to exist here. Asserting that by hand is
 * how this broke twice, so it is checked against the REAL class: a method added to the buffer and
 * called by the provider now fails HERE, naming itself, instead of surfacing as four unrelated
 * assertion failures in tests that have nothing to do with it.
 */
describe('#1259 the analytics double covers the real interface', () => {
    it('implements every analyticsBuffer method the provider depends on', async () => {
        const actual = await vi.importActual<typeof import('@/services/AnalyticsBuffer')>('@/services/AnalyticsBuffer');
        const provider = readFileSync(
            resolve(import.meta.dirname, '..', 'AuthProvider.tsx'), 'utf8',
        );
        const realMethods = Object.getOwnPropertyNames(
            Object.getPrototypeOf(actual.analyticsBuffer),
        ).filter((name) => name !== 'constructor');

        const called = realMethods.filter((name) => provider.includes(`analyticsBuffer.${name}(`));
        expect(called.length).toBeGreaterThan(0);
        for (const name of called) {
            expect(analyticsMock, `double is missing analyticsBuffer.${name}`).toHaveProperty(name);
        }
    });
});

describe('AuthProvider', () => {
    let mockSupabase: {
        auth: { getSession: Mock; onAuthStateChange: Mock; signOut: Mock; admin: { signOut: Mock } };
        rpc: Mock;
        from: Mock;
        select: Mock;
        eq: Mock;
        single: Mock;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        // clearAllMocks clears call history but not implementations — restore the default so a prior
        // test's mockReturnValue(true) cannot leak a persisted-identity signal into the next test.
        analyticsMock.isIdentified.mockReturnValue(false);

        // Mock Supabase Client structure
        mockSupabase = {
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
                onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
                signOut: vi.fn().mockResolvedValue({ error: null }),
                admin: { signOut: vi.fn().mockResolvedValue({ error: null }) },
            },
            rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
            from: vi.fn().mockReturnThis(),
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({ data: null, error: null }),
        };

        (supabaseClient.getSupabaseClient as unknown as Mock).mockReturnValue(mockSupabase);
    });


    it('renders unauthenticated when no session exists', async () => {
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
    });

    it('renders authenticated user', async () => {
        const mockSession = { user: { id: 'user-123' } };

        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
    });

    it('handles sign out', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Sign Out')).toBeInTheDocument());

        screen.getByText('Sign Out').click();

        await waitFor(() => expect(mockSupabase.auth.signOut).toHaveBeenCalled());
    });

    it('signs out locally while the instance release is pending and retains only the owner’s content-free recovery', async () => {
        const owner = 'user-123';
        const token = 'test-user-access-token';
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: owner }, access_token: token } }, error: null });
        let settleRelease: () => void = () => undefined;
        const release = new Promise<{ data: boolean; error: null }>((resolve) => {
            settleRelease = () => resolve({ data: true, error: null });
        });
        const sent = vi.fn<typeof fetch>().mockImplementation(async () => {
            await release;
            return new Response('true', { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
        const realRpcClient = createClient('https://auth-release.test', 'anonymous-test-key', {
            accessToken: async () => localStorage.getItem('auth-release-test-token'),
            global: { fetch: sent },
        });
        mockSupabase.rpc.mockImplementation((operation: string, args: Record<string, unknown>) => realRpcClient.rpc(operation, args));
        const admitted = vi.fn();
        const lease = ownAppInstance(async () => ({ data: true, error: null }), 'test-instance', admitted);
        try {
            render(<QueryClientProvider client={queryClient}><AuthProvider><TestConsumer /></AuthProvider></QueryClientProvider>);
            await screen.findByText('Sign Out');
            expect(admitted).toHaveBeenCalledWith('active');
            localStorage.setItem('private-test-key', 'remove');
            localStorage.setItem('auth-release-test-token', token);
            const authKey = `sb-${new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
            localStorage.setItem(authKey, JSON.stringify({ access_token: token, user: { id: owner } }));
            sessionStorage.setItem('private-test-key', 'remove');
            saveSessionRecoveryDraft({ sessionId: 'test-take', userId: owner, durationSeconds: 7,
                recoveryState: 'active_interrupted', mode: 'unknown', metrics: { totalWords: 2 } });
            act(() => screen.getByText('Sign Out').click());
            expect(screen.getByText('Unauthenticated')).toBeInTheDocument();
            const clientCallback = mockSupabase.auth.onAuthStateChange.mock.calls[0]?.[0];
            act(() => { void clientCallback('TOKEN_REFRESHED', { user: { id: owner } }); });
            expect(screen.getByText('Unauthenticated')).toBeInTheDocument();
            expect(localStorage.getItem('private-test-key')).toBeNull();
            expect(sessionStorage.getItem('private-test-key')).toBeNull();
            expect(getRecoverableDraftForUser(owner)?.sessionId).toBe('test-take');
            expect(getRecoverableDraftForUser('other-owner')).toBeNull();
            expect(mockSupabase.auth.signOut).not.toHaveBeenCalled();
            expect(localStorage.getItem('auth-release-test-token')).toBeNull();
            await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
            expect(String(sent.mock.calls[0]?.[0])).toBe('https://auth-release.test/rest/v1/rpc/close_app_instance');
            expect(new Headers(sent.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer ' + token);
            expect(mockSupabase.auth.admin.signOut).toHaveBeenCalledWith(token, 'local');
            expect(localStorage.getItem(authKey)).toBeNull();
            const replacementLogin = JSON.stringify({ access_token: 'different-login-access-token', user: { id: owner } });
            localStorage.setItem(authKey, replacementLogin);
            act(() => { void clientCallback('SIGNED_IN', JSON.parse(replacementLogin)); });
            expect(screen.getByTestId('user-id')).toHaveTextContent(owner);
            act(() => { void clientCallback('TOKEN_REFRESHED', { user: { id: owner }, access_token: token }); });
            expect(screen.getByTestId('user-id')).toHaveTextContent(owner);
            await act(async () => { settleRelease(); });
            await waitFor(() => expect(mockSupabase.auth.admin.signOut).toHaveBeenCalledWith(token, 'local'));
            expect(mockSupabase.auth.signOut).not.toHaveBeenCalled();
            expect(localStorage.getItem(authKey)).toBe(replacementLogin);

        } finally {
            await act(async () => { settleRelease(); });
            lease.stop();
            localStorage.clear();
        }
    });

    it('#20: signing out before ever opening Progress keeps that account\'s older focus choice, and no account id', async () => {
        const raw = 'speaksharp_analytics_tool_group_v1:';
        const { progressFocusKey } = await import('@/lib/progressFocusPreference');
        const { readCustomPicks, writeCustomPicks } = await import('@/lib/progressCustomPicks');
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-123' } } }, error: null });
        localStorage.setItem(`${raw}user-123`, 'habit_progress');
        localStorage.setItem(`${raw}user-999`, 'custom');
        localStorage.setItem('speaksharp_custom_stat_cards_v1', JSON.stringify(['pause_rhythm']));
        writeCustomPicks('user-123', { stats: ['total_sessions'], slides: ['pace_trend'] });
        render(<QueryClientProvider client={queryClient}><AuthProvider><TestConsumer /></AuthProvider></QueryClientProvider>);
        await screen.findByText('Sign Out');
        await act(async () => { screen.getByText('Sign Out').click(); });
        await screen.findByText('Unauthenticated');
        expect(localStorage.getItem(progressFocusKey('user-123'))).toBe('track_progress');
        expect(localStorage.getItem(progressFocusKey('user-999')), 'only the account signing out').toBeNull();
        expect(readCustomPicks('user-123')?.stats, 'PO 2026-12-26: its own Custom cards too').toEqual(['total_sessions']);
        expect(localStorage.getItem('speaksharp_custom_stat_cards_v1'), 'the old shared record names no account and is not kept').toBeNull();
        const left = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
        expect(left.filter((k) => k?.startsWith(raw))).toEqual([progressFocusKey('user-123')]);
        expect(JSON.stringify(left)).not.toContain('user-');
        localStorage.clear();
    });

    it('clears only the sibling tab still holding the removed browser login', async () => {
        const user = { id: 'user-123' };
        const token = 'current-login-access-token';
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user, access_token: token } }, error: null });
        const key = `sb-${new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
        render(<QueryClientProvider client={queryClient}><AuthProvider><TestConsumer /></AuthProvider></QueryClientProvider>);
        await screen.findByText('Sign Out');
        const removed = (access_token: string) => new StorageEvent('storage', {
            key, storageArea: window.localStorage, oldValue: JSON.stringify({ user, access_token }), newValue: null,
        });
        await act(async () => { window.dispatchEvent(removed('different-login-access-token')); });
        expect(screen.getByText('Sign Out')).toBeInTheDocument();
        await act(async () => { window.dispatchEvent(removed(token)); });
        expect(screen.getByText('Unauthenticated')).toBeInTheDocument();
        expect(mockSupabase.auth.admin.signOut).not.toHaveBeenCalled();
    });

    it('marks a user-initiated sign-out until a session exists again (protected routes send them to /)', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Sign Out')).toBeInTheDocument());
        screen.getByText('Sign Out').click();
        await waitFor(() => expect(screen.getByTestId('signed-out-by-user')).toHaveTextContent('true'));

        screen.getByText('Sign Back In').click();
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-456'));
        await waitFor(() => expect(screen.getByTestId('signed-out-by-user')).toHaveTextContent('false'));
    });

    it('identifies the authenticated user to analytics by user.id ONLY (no email/PII)', async () => {
        const mockSession = { user: { id: 'user-123', email: 'tester@example.com' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(analyticsMock.identify).toHaveBeenCalledWith('user-123'));
        // The session has an email, but it must NOT be forwarded to analytics.
        expect(analyticsMock.identify).not.toHaveBeenCalledWith('user-123', expect.objectContaining({ email: expect.anything() }));
    });

    it('#1259 forwards the SERVER-issued internal-tester claim, and only from app_metadata', async () => {
        // `app_metadata` is service-role-only and rides the signed JWT. `user_metadata` is
        // USER-writable — honouring it would let any visitor label their own traffic internal and
        // vanish from the customer funnel.
        const mockSession = {
            user: {
                id: 'user-123',
                app_metadata: { internal_tester: true },
                user_metadata: { internal_tester: false },
            },
        };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(true));
    });

    it('#1259 a user_metadata claim grants NOTHING — it is user-writable', async () => {
        const mockSession = {
            user: { id: 'user-123', app_metadata: {}, user_metadata: { internal_tester: true } },
        };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));
    });

    it('#1259 SIGN-OUT clears the classification — a shared device must not inherit it', async () => {
        const testerSession = { user: { id: 'user-123', app_metadata: { internal_tester: true } } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: testerSession }, error: null });
        const first = render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(true));
        first.unmount();

        analyticsMock.setInternalTesterClaim.mockClear();
        analyticsMock.isIdentified.mockReturnValue(true);
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        // The claim belongs to the account that left. Carrying it into the anonymous session would
        // classify the next person on this device as internal.
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));
    });

    it('#1259 an ACCOUNT CHANGE re-derives the claim rather than inheriting it', async () => {
        const tester = { user: { id: 'user-123', app_metadata: { internal_tester: true } } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: tester }, error: null });
        const first = render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(true));
        first.unmount();

        analyticsMock.setInternalTesterClaim.mockClear();
        const customer = { user: { id: 'user-999', app_metadata: {} } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: customer }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));
    });

    it('#1259 a MISSING or MALFORMED claim defaults to a customer', async () => {
        for (const appMetadata of [undefined, {}, { internal_tester: 'true' }, { internal_tester: 1 }]) {
            analyticsMock.setInternalTesterClaim.mockClear();
            mockSupabase.auth.getSession.mockResolvedValue({
                data: { session: { user: { id: 'user-123', app_metadata: appMetadata } } }, error: null,
            });
            const view = render(
                <QueryClientProvider client={queryClient}>
                    <AuthProvider><TestConsumer /></AuthProvider>
                </QueryClientProvider>,
            );
            // Failing toward `user` over-counts our own traffic as real, which is visible and
            // correctable. Failing the other way HIDES a real customer, which is not.
            await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));
            view.unmount();
        }
    });

    it('#1259 NO account id and NO raw metadata reach analytics', async () => {
        const tester = {
            user: {
                id: 'user-123',
                email: 'tester@example.com',
                app_metadata: { internal_tester: true, provider: 'email', secret_note: 'do not ship' },
            },
        };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: tester }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>,
        );
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(true));
        // A BOOLEAN crosses the boundary — never the metadata object, the email, or anything else the
        // session happens to carry. `identify` still receives the id alone, as it always has.
        for (const call of analyticsMock.setInternalTesterClaim.mock.calls) {
            expect(typeof call[0]).toBe('boolean');
        }
        expect(analyticsMock.identify).toHaveBeenCalledWith('user-123');
        const everything = JSON.stringify(analyticsMock.setInternalTesterClaim.mock.calls);
        expect(everything).not.toContain('tester@example.com');
        expect(everything).not.toContain('do not ship');
    });

    it('hands a signed-in account to the conversion count only after it is identified, and clears it on sign out', async () => {
        const user = { id: 'user-123' };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user } }, error: null });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );
        await waitFor(() => expect(noteAccount).toHaveBeenCalledWith(user));
        const counted = noteAccount.mock.calls.findIndex(([account]) => account === user);
        expect(analyticsMock.identify.mock.invocationCallOrder[0]).toBeLessThan(noteAccount.mock.invocationCallOrder[counted]);
        screen.getByText('Sign Out').click();
        await waitFor(() => expect(noteAccount).toHaveBeenLastCalledWith(null));
    });

    it('resets analytics identity on sign out', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(analyticsMock.identify).toHaveBeenCalledWith('user-123'));
        screen.getByText('Sign Out').click();
        await waitFor(() => expect(analyticsMock.resetIdentity).toHaveBeenCalled());
    });

    it('clears a PERSISTED PostHog identity on an anonymous boot (shared device / expired session)', async () => {
        // No session this boot, but PostHog still carries a prior user's account-linked identity
        // persisted across page loads. The mount ref starts null, so the fix must rely on
        // isIdentified() to clear the stale identity — otherwise events/flags leak to the prior user.
        analyticsMock.isIdentified.mockReturnValue(true);
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
        await waitFor(() => expect(analyticsMock.resetIdentity).toHaveBeenCalled());
        expect(analyticsMock.identify).not.toHaveBeenCalled();
    });

    it('does NOT reset on a fresh anonymous boot with no persisted identity (no anonymous-id churn)', async () => {
        // No session and PostHog is already anonymous — resetting here would needlessly mint a new
        // anonymous distinct_id and fragment returning-anonymous-visitor analytics.
        analyticsMock.isIdentified.mockReturnValue(false);
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
        expect(analyticsMock.resetIdentity).not.toHaveBeenCalled();
        expect(analyticsMock.identify).not.toHaveBeenCalled();
    });

    it('does not re-identify the same user on token refresh / re-render (no duplicate identify)', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        let authStateCallback: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
            authStateCallback = callback;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(analyticsMock.identify).toHaveBeenCalledWith('user-123'));
        expect(analyticsMock.identify).toHaveBeenCalledTimes(1);

        // A token refresh for the SAME user id (new session object, identical user.id) must NOT
        // trigger a second identify — the ref-equality guard short-circuits the effect.
        act(() => {
            authStateCallback('TOKEN_REFRESHED', { user: { id: 'user-123' } });
        });

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
        expect(analyticsMock.identify).toHaveBeenCalledTimes(1);
        expect(analyticsMock.resetIdentity).not.toHaveBeenCalled();
    });

    describe('#1258 PR 4 (Browser PM 6050746477): the single-session cache never crosses accounts', () => {
        const seed = (client: QueryClient) => client.setQueryData(['session', 's-a1'], { id: 's-a1', user_id: 'user-a', transcript: 'A words' });

        it('CASUALTY: an identity change through an AUTH EVENT removes the previous account\'s session rows', async () => {
            const client = new QueryClient();
            mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-a' } } }, error: null });
            let emit!: (event: string, session: unknown) => void;
            mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
                emit = callback;
                return { data: { subscription: { unsubscribe: vi.fn() } } };
            });
            render(<QueryClientProvider client={client}><AuthProvider><TestConsumer /></AuthProvider></QueryClientProvider>);
            act(() => { emit('SIGNED_IN', { user: { id: 'user-a' } }); });
            await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
            seed(client);
            act(() => { emit('SIGNED_IN', { user: { id: 'user-b' } }); });
            await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-b'));
            expect(client.getQueryData(['session', 's-a1'])).toBeUndefined();
        });

        it('a token refresh for the SAME account keeps them (not an identity change)', async () => {
            const client = new QueryClient();
            mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-a' } } }, error: null });
            let emit!: (event: string, session: unknown) => void;
            mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
                emit = callback;
                return { data: { subscription: { unsubscribe: vi.fn() } } };
            });
            render(<QueryClientProvider client={client}><AuthProvider><TestConsumer /></AuthProvider></QueryClientProvider>);
            act(() => { emit('SIGNED_IN', { user: { id: 'user-a' } }); });
            await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
            seed(client);
            act(() => { emit('TOKEN_REFRESHED', { user: { id: 'user-a' } }); });
            expect(client.getQueryData(['session', 's-a1'])).toEqual({ id: 's-a1', user_id: 'user-a', transcript: 'A words' });
        });

        it('setSession to a different account removes them too', async () => {
            const client = new QueryClient();
            mockSupabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-a' } } }, error: null });
            let setSession!: (s: unknown) => void;
            const Grab = () => { const ctx = useContext(AuthContext); setSession = ctx!.setSession as (s: unknown) => void; return null; };
            render(<QueryClientProvider client={client}><AuthProvider><TestConsumer /><Grab /></AuthProvider></QueryClientProvider>);
            await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
            seed(client);
            act(() => { setSession({ user: { id: 'user-b' } }); });
            await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-b'));
            expect(client.getQueryData(['session', 's-a1'])).toBeUndefined();
        });
    });

    it('#1259 a claim CHANGE on the same account is applied on token refresh', async () => {
        // The operations contract says a claim takes effect on the next token refresh. The effect already
        // reran (the claims are dependencies) but the same-user early return exited before either setter,
        // so a classification assigned — or REMOVED — server-side stayed stale until a remount, and a
        // controlled run was counted as customer traffic in the meantime.
        const plain = { user: { id: 'user-123', app_metadata: {} } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: plain }, error: null });

        let authStateCallback: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
            authStateCallback = callback;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider><TestConsumer /></AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));
        analyticsMock.setInternalTesterClaim.mockClear();
        analyticsMock.setCanaryClaim.mockClear();

        // Same account, newly GRANTED tester claim.
        act(() => {
            authStateCallback('TOKEN_REFRESHED', { user: { id: 'user-123', app_metadata: { internal_tester: true } } });
        });
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(true));
        // ...and identity is not re-established: the account did not change.
        expect(analyticsMock.identify).toHaveBeenCalledTimes(1);

        analyticsMock.setInternalTesterClaim.mockClear();
        // Same account, claim REVOKED. Removal matters as much as assignment.
        act(() => {
            authStateCallback('TOKEN_REFRESHED', { user: { id: 'user-123', app_metadata: {} } });
        });
        await waitFor(() => expect(analyticsMock.setInternalTesterClaim).toHaveBeenCalledWith(false));

        analyticsMock.setInternalTesterClaim.mockClear();
        // An UNCHANGED refresh must stay silent — otherwise this becomes per-refresh noise.
        act(() => {
            authStateCallback('TOKEN_REFRESHED', { user: { id: 'user-123', app_metadata: {} } });
        });
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
        expect(analyticsMock.setInternalTesterClaim).not.toHaveBeenCalled();
    });

    it('handles getSession error gracefully', async () => {
        mockSupabase.auth.getSession.mockResolvedValue({
            data: { session: null },
            error: { message: 'Network error', status: 500 }
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        // Should complete loading and show unauthenticated state
        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
    });

    it('uses initialSession when provided', async () => {
        const injectedSession = { user: { id: 'injected-user' } };

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider initialSession={injectedSession as Parameters<typeof AuthProvider>[0]['initialSession']}>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        // Should immediately show the injected session without calling getSession
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('injected-user'));
    });

    it('handles session refresh via onAuthStateChange', async () => {
        // Start with no session
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        // Capture the auth state change callback
        let authStateCallback: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
            authStateCallback = callback;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        // Initially unauthenticated
        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());

        // Simulate token refresh event
        act(() => {
            authStateCallback('TOKEN_REFRESHED', { user: { id: 'refreshed-user' } });
        });

        // Should now show the refreshed user
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('refreshed-user'));
    });

    it('does not let INITIAL_SESSION(null) overwrite an existing session', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        let authStateCallback: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
            authStateCallback = callback;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));

        act(() => {
            authStateCallback('INITIAL_SESSION', null);
        });

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
    });

    it('ignores devBypass query parameters in the manual auth provider path', async () => {
        window.history.pushState({}, '', '/session?devBypass=true');
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
        expect(screen.queryByText('dev@example.test')).not.toBeInTheDocument();
    });

    it('ignores malformed stored sessions before they can pollute backend requests', async () => {
        const projectRef = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];
        window.localStorage.setItem(`sb-${projectRef}-auth-token`, JSON.stringify({
            access_token: 'dev-token',
            user: { id: '00000000-0000-0000-0000-000000000000', email: 'dev@example.test' },
        }));
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
        expect(screen.queryByText('dev@example.test')).not.toBeInTheDocument();
    });

    it('handles session expiry via onAuthStateChange', async () => {
        const mockSession = { user: { id: 'user-123' } };
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session: mockSession }, error: null });

        // Capture the auth state change callback
        let authStateCallback: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((callback: (event: string, session: unknown) => void) => {
            authStateCallback = callback;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );

        // Initially authenticated
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));

        // Simulate session expiry (SIGNED_OUT event)
        act(() => {
            authStateCallback('SIGNED_OUT', null);
        });

        // Should now show unauthenticated
        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
    });
    // #1416 — the feedback draft is erased where the dialog cannot erase it.
    //
    // `Navigation` renders Share Feedback only while a session exists, so a revoked session or a
    // failed refresh unmounts the dialog in the same render that clears the session. Nothing inside
    // the component can observe that transition; without this the previous account's free-form text
    // stays in the tab for up to 24 hours. The explicit signOut() path already wipes storage — this
    // covers the path that never calls it.
    const seedDraft = (ownerId: string) => {
        sessionStorage.setItem('feedback.draft', JSON.stringify({
            ownerId, type: 'broke', body: 'private text', severity: 'minor',
            savedAt: Date.now(), idempotencyKey: 'k1',
        }));
    };

    const renderWithCapturedAuthCallback = (session: unknown) => {
        mockSupabase.auth.getSession.mockResolvedValue({ data: { session }, error: null });
        let authStateCallback!: (event: string, session: unknown) => void;
        mockSupabase.auth.onAuthStateChange.mockImplementation((cb: (event: string, session: unknown) => void) => {
            authStateCallback = cb;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        });
        render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <TestConsumer />
                </AuthProvider>
            </QueryClientProvider>
        );
        return () => authStateCallback;
    };

    it('#1416 erases the feedback draft when the session is revoked without an explicit sign-out', async () => {
        const getCallback = renderWithCapturedAuthCallback({ user: { id: 'user-123' } });
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
        seedDraft('user-123');

        act(() => { getCallback()('SIGNED_OUT', null); });

        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());
        expect(sessionStorage.getItem('feedback.draft')).toBeNull();
    });

    it('#1416 erases the feedback draft when the signed-in account changes in the same tab', async () => {
        const getCallback = renderWithCapturedAuthCallback({ user: { id: 'user-123' } });
        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
        seedDraft('user-123');

        act(() => { getCallback()('TOKEN_REFRESHED', { user: { id: 'user-456' } }); });

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-456'));
        expect(sessionStorage.getItem('feedback.draft')).toBeNull();
    });

    it('#1416 keeps the draft when a page load hydrates the account that wrote it', async () => {
        // A reload is null -> A, not an identity change. `sessionStateRef` is still null when
        // INITIAL_SESSION arrives, so a purge keyed only on "prior differs from next" fires on every
        // boot and deletes the draft — destroying the one thing outliving the page is for.
        seedDraft('user-123');
        const getCallback = renderWithCapturedAuthCallback(null);
        await waitFor(() => expect(screen.getByText('Unauthenticated')).toBeInTheDocument());

        act(() => { getCallback()('INITIAL_SESSION', { user: { id: 'user-123' } }); });

        await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-123'));
        expect(sessionStorage.getItem('feedback.draft')).toContain('private text');
    });
});
