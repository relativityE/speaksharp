// @vitest-environment jsdom
/**
 * J1.e / J9: a server refusal of recording access refreshes this account's usage answer, and only a fresh answer can
 * lift it.
 *
 * The trial-ended screen and the Start gate read the cached `check_usage_limit` answer, which was refreshed only on
 * mount, focus, checkout or a successful save. After a mid-take paid lapse it still said "allowed". The controller now
 * records the refusal; this hook turns it into an immediate refresh for the SAME account, and clears it only when an
 * answer fetched after the refusal allows recording again (renewed access). A stale "allowed" never clears it.
 *
 * Real React Query client; only the Edge Function call is stubbed, as in useCachedUsageLimit.test.tsx.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ functions: { invoke } }) }));
vi.mock('@/contexts/AuthProvider', () => ({
    useAuthProvider: () => ({ user: { id: 'owner' }, session: { access_token: 't' } }),
}));
import { useUsageLimit } from '../useUsageLimit';
import { __resetAccessRefusalForTests, accessRefusalFor, noteAccessRefused } from '@/services/accessRefusal';

const wrap = (client: QueryClient) => ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const answer = (data: Record<string, unknown>) => ({ data, error: null });
const mount = async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(() => useUsageLimit(), { wrapper: wrap(client) });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    return { client, hook };
};

beforeEach(() => {
    __resetAccessRefusalForTests();
    invoke.mockReset();
});
afterEach(() => { __resetAccessRefusalForTests(); });

describe('a refusal refreshes this account\'s usage answer at once', () => {
    it('a refusal for the signed-in account asks the server again, without waiting for focus or a save', async () => {
        invoke.mockResolvedValue(answer({ can_start: true }));
        const { hook } = await mount();
        invoke.mockClear();
        invoke.mockResolvedValue(answer({ can_start: false, error: 'trial_expired' }));

        noteAccessRefused('owner', 'trial_expired');

        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(hook.result.current.data).toEqual({ can_start: false, error: 'trial_expired' }));
        expect(accessRefusalFor('owner'), 'a refusing answer keeps the refusal').not.toBeNull();
    });

    it('a refusal for another account does not touch this one', async () => {
        invoke.mockResolvedValue(answer({ can_start: true }));
        await mount();
        invoke.mockClear();
        noteAccessRefused('someone-else', 'trial_expired');
        await new Promise((r) => setTimeout(r, 30));
        expect(invoke).not.toHaveBeenCalled();
    });
});

describe('only a fresh answer lifts the refusal', () => {
    it('the cached "allowed" from before the refusal does not lift it', async () => {
        invoke.mockResolvedValue(answer({ can_start: true }));
        const { hook } = await mount();
        // The refresh is held, so the cache still reads the old "allowed" while the refusal stands.
        invoke.mockImplementation(() => new Promise(() => undefined));
        noteAccessRefused('owner', 'trial_expired');
        hook.rerender();
        await new Promise((r) => setTimeout(r, 30));
        expect(hook.result.current.data?.can_start).toBe(true);
        expect(accessRefusalFor('owner')).not.toBeNull();
    });

    it('never lifts a refusal from an initial request already in flight, and asks again', async () => {
        let resolveOld!: (value: ReturnType<typeof answer>) => void;
        let resolveFresh!: (value: ReturnType<typeof answer>) => void;
        invoke
            .mockImplementationOnce(() => new Promise<ReturnType<typeof answer>>(resolve => { resolveOld = resolve; }))
            .mockImplementationOnce(() => new Promise<ReturnType<typeof answer>>(resolve => { resolveFresh = resolve; }));
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const { result } = renderHook(() => useUsageLimit(), { wrapper: wrap(client) });
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
        noteAccessRefused('owner', 'trial_expired');
        await act(async () => {
            resolveOld(answer({ can_start: true, subscription_status: 'active' }));
        });

        expect(accessRefusalFor('owner'), 'old positive answer cannot clear the newer refusal').not.toBeNull();
        expect(result.current.data?.can_start, 'old positive answer cannot re-open the UI').not.toBe(true);
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
        await act(async () => { resolveFresh(answer({ can_start: false, error: 'trial_expired' })); });
        await waitFor(() => expect(result.current.data?.can_start).toBe(false));
        expect(accessRefusalFor('owner')).not.toBeNull();
    });

    it('coalesces observers and does not clear a second refusal with the first refresh', async () => {
        invoke.mockResolvedValue(answer({ can_start: true }));
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const hook = renderHook(() => [useUsageLimit(), useUsageLimit()], { wrapper: wrap(client) });
        await waitFor(() => expect(hook.result.current[0].data?.can_start).toBe(true));

        let resolveFirst!: (value: ReturnType<typeof answer>) => void;
        let resolveSecond!: (value: ReturnType<typeof answer>) => void;
        invoke.mockClear()
            .mockImplementationOnce(() => new Promise<ReturnType<typeof answer>>(resolve => { resolveFirst = resolve; }))
            .mockImplementationOnce(() => new Promise<ReturnType<typeof answer>>(resolve => { resolveSecond = resolve; }));

        noteAccessRefused('owner', 'trial_expired');
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

        noteAccessRefused('owner', 'trial_expired');
        const second = accessRefusalFor('owner');
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));

        await act(async () => { resolveFirst(answer({ can_start: true })); });
        expect(accessRefusalFor('owner')).toBe(second);
        await act(async () => { resolveSecond(answer({ can_start: true, subscription_status: 'active' })); });
        await waitFor(() => expect(hook.result.current[1].data?.subscription_status).toBe('active'));
        expect(accessRefusalFor('owner')).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(2);
    });

    it('renewed access: an answer fetched after the refusal that allows recording lifts it', async () => {
        invoke.mockResolvedValue(answer({ can_start: true }));
        const { client } = await mount();
        invoke.mockImplementation(() => new Promise(() => undefined));
        noteAccessRefused('owner', 'trial_expired');
        await new Promise((r) => setTimeout(r, 5));
        expect(accessRefusalFor('owner'), 'the refusal stands while no fresh answer exists').not.toBeNull();
        // Payment confirmed: the next answer allows recording.
        invoke.mockResolvedValue(answer({ can_start: true, subscription_status: 'active' }));
        await client.invalidateQueries({ queryKey: ['usageLimit'] });
        await waitFor(() => expect(accessRefusalFor('owner')).toBeNull());
    });
});
