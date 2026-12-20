import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

let currentUser: { id: string } | null = { id: 'A' };
vi.mock('../../contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: currentUser }) }));

const getRecentReviewable = vi.fn();
vi.mock('@/services/domainServices', () => ({
    sessionService: { getRecentReviewable: (...args: unknown[]) => getRecentReviewable(...args) },
}));

import { useRecentPracticeSummary } from '../useRecentPracticeSummary';
import { AuthenticatedHome } from '@/components/practice/AuthenticatedHome';
import { currentLogin, publishConfirmedSave, setCurrentLogin } from '@/services/loginSessionLog';

const wrapper = (client: QueryClient) =>
    ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const row = (id: string) => ({ id, created_at: '2026-07-20T00:00:00.000Z', duration: 100, status: 'completed' });

describe('useRecentPracticeSummary (#1042 PR4)', () => {
    beforeEach(() => {
        getRecentReviewable.mockReset();
        currentUser = { id: 'A' };
        setCurrentLogin(null, null);
        setCurrentLogin('A', 1);
        document.documentElement.removeAttribute('data-session-persisted');
        document.documentElement.removeAttribute('data-session-persisted-id');
    });

    it('keys by user id and calls the narrow service with that id', async () => {
        getRecentReviewable.mockResolvedValue([row('s-A')]);
        const qc = newClient();
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        await waitFor(() => expect(result.current.data).toHaveLength(1));
        expect(getRecentReviewable).toHaveBeenCalledWith('A');
        expect(qc.getQueryData(['recentPracticeSummary', 'A'])).toBeTruthy();
    });

    it('account switch + late-response isolation: a slow user-A response never becomes user-B data', async () => {
        let resolveA: (v: unknown) => void = () => {};
        getRecentReviewable.mockImplementation((id: string) =>
            id === 'A' ? new Promise((res) => { resolveA = res; }) : Promise.resolve([row('s-B')]));
        const qc = newClient();
        const { result, rerender } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });

        // Switch to user B before A resolves.
        currentUser = { id: 'B' };
        rerender();
        await waitFor(() => expect((result.current.data as Array<{ id: string }> | undefined)?.[0]?.id).toBe('s-B'));

        // A's late response now arrives — it lands in A's cache entry, NOT B's; the hook (keyed to B) stays B.
        resolveA([row('s-A')]);
        await Promise.resolve();
        expect((result.current.data as Array<{ id: string }> | undefined)?.[0]?.id).toBe('s-B');
        expect((qc.getQueryData(['recentPracticeSummary', 'B']) as Array<{ id: string }>)[0].id).toBe('s-B');
    });

    it('is disabled with no user (never queries an unauthenticated session)', async () => {
        currentUser = null;
        const qc = newClient();
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
        expect(getRecentReviewable).not.toHaveBeenCalled();
    });

    it('post-persist freshness: refetches on mount despite a cached value (never serves a stale session)', async () => {
        const qc = newClient();
        // Pre-seed a prior result, as if cached from an earlier visit.
        qc.setQueryData(['recentPracticeSummary', 'A'], [row('s-old')]);
        publishConfirmedSave(currentLogin(), 's-new');
        getRecentReviewable.mockResolvedValue([row('s-new')]);
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        // The "session just persisted" flag forces a refetch on mount even though a cached value exists.
        await waitFor(() => expect(getRecentReviewable).toHaveBeenCalledWith('A'));
        await waitFor(() => expect((result.current.data as Array<{ id: string }> | undefined)?.[0]?.id).toBe('s-new'));
    });

    /**
     * PO (Dec 13): both coaching providers failed for take B, so B saved with NO lesson. The person goes Home. The cache still
     * holds the row read before B saved, with that older take's lesson. Showing it while B's row loads tells them an older
     * take's advice is their last session's lesson: stale advice, and a Review that opens the wrong take.
     */
    const lesson = (id: string, fix: string | null) => ({ ...row(id), fix });
    const markSaved = (id: string) => publishConfirmedSave(currentLogin(), id);
    const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

    it('after take B saves, the row read BEFORE the save is not reported as the last session while B is read', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [lesson('take-A', 'Take A: pause before the ask.')]);
        markSaved('take-B');
        const read = deferred<unknown>();
        getRecentReviewable.mockReturnValue(read.promise);
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect(result.current.data, 'the pre-save row is not the last session any more').toBeUndefined();
        expect(result.current.isLoading, 'Home says it is checking, not what an older take taught').toBe(true);
        await act(async () => { read.resolve([lesson('take-B', null)]); await read.promise; });
        await waitFor(() => expect((result.current.data as Array<{ id: string; fix: string | null }> | undefined)?.[0]).toMatchObject({ id: 'take-B', fix: null }));
        expect(result.current.isLoading).toBe(false);
    });

    it('Home after take B saved with failed coaching: never shows take A\'s lesson, then shows B with no lesson', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [lesson('take-A', 'Take A: pause before the ask.')]);
        markSaved('take-B');
        const read = deferred<unknown>();
        getRecentReviewable.mockReturnValue(read.promise);
        const Home = () => {
            const { data, isLoading, error } = useRecentPracticeSummary();
            return (
                <AuthenticatedHome lastSession={data && data.length > 0 ? data[0] : null} recentLoading={isLoading} recentFailed={Boolean(error)}
                    streak={null} streakLoading={false} onStartFreeform={() => {}} onStartObjective={() => {}}
                    onReviewLastSession={() => {}} onViewAnalytics={() => {}} />
            );
        };
        render(<QueryClientProvider client={qc}><Home /></QueryClientProvider>);
        expect(screen.queryByText('Take A: pause before the ask.'), 'take A\'s lesson is not B\'s').not.toBeInTheDocument();
        expect(screen.queryByTestId('home-resume-band'), 'no resume band until B is read').not.toBeInTheDocument();

        await act(async () => { read.resolve([lesson('take-B', null)]); await read.promise; });
        await waitFor(() => expect(screen.getByTestId('home-resume-band')).toBeInTheDocument());
        expect(screen.queryByText('Take A: pause before the ask.')).not.toBeInTheDocument();
        expect(screen.getByTestId('home-resume-headline'), 'B has no lesson to quote').toHaveTextContent('Your last run is ready to pick up.');
    });

    it('CONTROL: with no new save, the cached row is still shown at once (no needless loading flash on an ordinary return)', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [lesson('take-A', 'Take A: pause before the ask.')]);
        getRecentReviewable.mockResolvedValue([lesson('take-A', 'Take A: pause before the ask.')]);
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect((result.current.data as Array<{ id: string }> | undefined)?.[0]?.id).toBe('take-A');
        expect(result.current.isLoading).toBe(false);
    });

    it('ignores forged DOM signals without a confirmed application save', () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [row('cached-A')]);
        document.documentElement.setAttribute('data-session-persisted', 'true');
        document.documentElement.setAttribute('data-session-persisted-id', 'not-saved');
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect(result.current.data?.[0]?.id).toBe('cached-A');
        expect(result.current.isLoading).toBe(false);
        expect(getRecentReviewable).not.toHaveBeenCalled();
    });

    it('reacts to a real save while Home is mounted without a DOM signal', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [row('cached-A')]);
        const read = deferred<unknown>();
        getRecentReviewable.mockReturnValue(read.promise);
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect(result.current.data?.[0]?.id).toBe('cached-A');
        act(() => markSaved('new-A'));
        expect(document.documentElement.hasAttribute('data-session-persisted')).toBe(false);
        expect(result.current.data).toBeUndefined();
        expect(result.current.isLoading).toBe(true);
        await act(async () => { read.resolve([row('new-A')]); await read.promise; });
        await waitFor(() => expect(result.current.data?.[0]?.id).toBe('new-A'));
        expect(getRecentReviewable).toHaveBeenCalledTimes(1);
    });

    it('ignores previous-owner and previous-login saves across account switching', () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [row('cached-A')]);
        qc.setQueryData(['recentPracticeSummary', 'B'], [row('cached-B')]);
        const oldLogin = currentLogin();
        markSaved('new-A');
        currentUser = { id: 'B' };
        setCurrentLogin('B', 2);
        publishConfirmedSave(oldLogin, 'late-A');
        const { result, rerender } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect(result.current.data?.[0]?.id).toBe('cached-B');
        currentUser = { id: 'A' };
        act(() => {
            setCurrentLogin('A', 3);
            publishConfirmedSave(oldLogin, 'late-A-after-sign-in');
            rerender();
        });
        expect(result.current.data?.[0]?.id).toBe('cached-A');
        expect(getRecentReviewable).not.toHaveBeenCalled();
    });

    it('CONTROL: the save marker names the cached row itself (B was already read after it saved): B is shown at once', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [lesson('take-B', null)]);
        markSaved('take-B');
        const read = deferred<unknown>();
        getRecentReviewable.mockReturnValue(read.promise);
        const { result } = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect((result.current.data as Array<{ id: string }> | undefined)?.[0]?.id).toBe('take-B');
        await act(async () => { read.resolve([lesson('take-B', null)]); await read.promise; });
    });

    it('reads recovered coaching on return to Home while the saved take’s no-lesson cache is still fresh', async () => {
        const qc = newClient();
        markSaved('take-B');
        getRecentReviewable.mockResolvedValueOnce([lesson('take-B', null)]);
        const firstHome = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        await waitFor(() => expect(firstHome.result.current.data?.[0]).toMatchObject({ id: 'take-B', fix: null }));
        firstHome.unmount();

        // A successful coaching retry on the saved review updated take B, not Home's warm cache.
        const read = deferred<unknown>();
        getRecentReviewable.mockReturnValueOnce(read.promise);
        const returnedHome = renderHook(() => useRecentPracticeSummary(), { wrapper: wrapper(qc) });
        expect(returnedHome.result.current.data?.[0]).toMatchObject({ id: 'take-B', fix: null });
        expect(returnedHome.result.current.isLoading).toBe(false);
        expect(returnedHome.result.current.isFetching).toBe(true);
        await act(async () => { read.resolve([lesson('take-B', 'Pause before the ask.')]); await read.promise; });
        await waitFor(() => expect(returnedHome.result.current.data?.[0]).toMatchObject({ id: 'take-B', fix: 'Pause before the ask.' }));
        expect(getRecentReviewable).toHaveBeenCalledTimes(2);
    });

    it('after take B saves, a read that FAILS leaves Home in its failed state: still none of take A\'s lesson', async () => {
        const qc = newClient();
        qc.setQueryData(['recentPracticeSummary', 'A'], [lesson('take-A', 'Take A: pause before the ask.')]);
        markSaved('take-B');
        getRecentReviewable.mockRejectedValue(new Error('offline'));
        const Home = () => {
            const { data, isLoading, error } = useRecentPracticeSummary();
            return (
                <AuthenticatedHome lastSession={data && data.length > 0 ? data[0] : null} recentLoading={isLoading} recentFailed={Boolean(error)}
                    streak={null} streakLoading={false} onStartFreeform={() => {}} onStartObjective={() => {}}
                    onReviewLastSession={() => {}} onViewAnalytics={() => {}} />
            );
        };
        render(<QueryClientProvider client={qc}><Home /></QueryClientProvider>);
        expect(await screen.findByTestId('home-history-error')).toBeInTheDocument();
        expect(screen.queryByText('Take A: pause before the ask.')).not.toBeInTheDocument();
        expect(screen.queryByTestId('home-resume-band')).not.toBeInTheDocument();
    });
});
