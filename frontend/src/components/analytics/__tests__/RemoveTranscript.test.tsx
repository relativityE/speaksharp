import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ rpc }) }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
const loadRepeatOrigin = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin }));
const getRecentReviewable = vi.hoisted(() => vi.fn());
vi.mock('@/services/domainServices', () => ({ sessionService: { getRecentReviewable } }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: 'u' } }) }));
import { writeProgressGoals } from '@/lib/progressGoals';
import { GoalsSection } from '../GoalsSection';
import { useRepeatOrigin } from '@/components/progress/useRepeatOrigin';
import { RemoveTranscript } from '../RemoveTranscript';

const setup = (client = new QueryClient()) => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const onRemoved = vi.fn();
    render(<QueryClientProvider client={client}><RemoveTranscript sessionId="take-1" onRemoved={onRemoved} /></QueryClientProvider>);
    fireEvent.click(screen.getByTestId('remove-transcript'));
    return { invalidate, onRemoved };
};
beforeEach(() => { rpc.mockReset(); toast.success.mockReset(); });

describe('Remove transcript', () => {
    it('asks first, saying what goes, what stays and what can\u2019t be taken back; Keep it removes nothing', () => {
        const { onRemoved } = setup();
        const dialog = screen.getByTestId('remove-transcript-dialog');
        for (const words of ['the AI review written from them', 'can\u2019t be undone', 'score and Focus Points results stay', 'doesn\u2019t take back what was sent']) expect(dialog).toHaveTextContent(words);
        fireEvent.click(screen.getByText('Keep it'));
        expect(screen.queryByTestId('remove-transcript-dialog')).toBeNull();
        expect(rpc).not.toHaveBeenCalled();
        expect(onRemoved).not.toHaveBeenCalled();
    });
    it('removes this session only, then drops every cached copy', async () => {
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: true }, error: null });
        const { invalidate, onRemoved } = setup();
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        expect(rpc.mock.calls).toEqual([['remove_saved_transcript_v1', { p_session_id: 'take-1' }]]);
        expect(invalidate.mock.calls.map(([q]) => (q as { queryKey: string[] }).queryKey[0])).toEqual(expect.arrayContaining(['session', 'sessionHistory', 'olderSessionHistory']));
        expect(toast.success).toHaveBeenCalledWith('Transcript removed.');
    });
    it.each([
        ['a refusal', () => Promise.resolve({ data: null, error: { code: '42501' } })],
        ['no answer', () => Promise.reject(new Error('offline'))],
        ['an answer about another session', () => Promise.resolve({ data: { session_id: 'take-2', removed: true }, error: null })],
    ])('%s is never shown as removed, and it can be tried again', async (_name, answer) => {
        rpc.mockImplementationOnce(answer);
        const { onRemoved } = setup();
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        expect(await screen.findByRole('alert')).toHaveTextContent('couldn\u2019t confirm');
        expect(onRemoved).not.toHaveBeenCalled();
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: false }, error: null });
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        // The first try may have worked without saying so: this answer says there was nothing left, never that it removed it now.
        expect(toast.success.mock.calls).toEqual([['This transcript was already removed.']]);
    });
    it('every cached copy is gone at once, even when the refresh fails or an older read is still under way', async () => {
        const WORDS = 'the words I said';
        const row = (id: string) => ({ id, transcript: WORDS, transcript_state: 'available', ai_suggestions: { tip: WORDS }, wpm: 140 });
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const offline = vi.fn(() => Promise.reject(new Error('offline')));
        let finishOldRead!: (value: unknown) => void;
        const rows: [unknown[], unknown][] = [[['session', 'take-1'], row('take-1')], [['sessionHistory', 'u', {}], [row('take-1'), row('take-2')]],
            [['olderSessionHistory', 'u', 'take-9', 20], { pages: [[row('take-1')]], pageParams: [0] }]];
        for (const [key, data] of rows) client.setQueryData(key, data);
        const observers = [
            new QueryObserver(client, { queryKey: ['session', 'take-1'], queryFn: offline, staleTime: Infinity }),
            new QueryObserver(client, { queryKey: ['sessionHistory', 'u', {}], staleTime: 0,
                queryFn: vi.fn(offline).mockImplementationOnce(() => new Promise((resolve) => { finishOldRead = resolve; }) as never) }),
        ].map((observer) => observer.subscribe(() => undefined));
        expect(finishOldRead).toBeTypeOf('function');
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: true }, error: null });
        const { onRemoved } = setup(client);
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        finishOldRead([row('take-1'), row('take-2')]);
        await waitFor(() => expect(offline).toHaveBeenCalled());
        await waitFor(() => expect(client.isFetching()).toBe(0));
        const gone = { id: 'take-1', transcript: null, transcript_state: 'expired', ai_suggestions: null, wpm: 140 };
        expect(client.getQueryData(['session', 'take-1'])).toEqual(gone);
        // Another session keeps its own.
        expect(client.getQueryData(['sessionHistory', 'u', {}])).toEqual([gone, row('take-2')]);
        expect(client.getQueryData(['olderSessionHistory', 'u', 'take-9', 20])).toEqual({ pages: [[gone]], pageParams: [0] });
        observers.forEach((stop) => stop());
    });

    it('a repeat of this session loses only the tip it kept, offline too; its link, its measurements and every other repeat stay', async () => {
        const TIP = { status: 'saved', text: 'a tip written from the words I said' };
        const repeat = (originalSessionId: string, tip: unknown = TIP) => ({ status: 'repeat', originalSessionId, lifecycle: 'completed', outcome: 'met', tip,
            target: { metric: 'pace', direction: 'increase', targetValue: 130, units: 'wpm' }, comparisons: { pace: { before: 110, after: 135 } } });
        loadRepeatOrigin.mockImplementation((id: string) => Promise.resolve({ sessionId: id, ...repeat(id === 'take-2' ? 'take-1' : 'take-7') }));
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
        const mine = renderHook(() => useRepeatOrigin('take-2', 'u'), { wrapper });
        const other = renderHook(() => useRepeatOrigin('take-8', 'u'), { wrapper });
        await waitFor(() => expect(mine.result.current.data).toMatchObject({ tip: TIP }));
        await waitFor(() => expect(other.result.current.data).toMatchObject({ tip: TIP }));
        // A re-read that began before the removal is still under way, and every later one fails.
        let finishOldRead!: (value: unknown) => void;
        loadRepeatOrigin.mockReset().mockImplementationOnce(() => new Promise((resolve) => { finishOldRead = resolve; }))
            .mockImplementation((id: string) => Promise.resolve({ status: 'error', sessionId: id }));
        act(() => { void mine.result.current.refetch(); });
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: true }, error: null });
        const { onRemoved } = setup(client);
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        await act(async () => { finishOldRead({ sessionId: 'take-2', ...repeat('take-1') }); await Promise.resolve(); });
        await waitFor(() => expect(loadRepeatOrigin.mock.calls.length).toBeGreaterThan(2));
        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(mine.result.current.data).toEqual({ sessionId: 'take-2', ...repeat('take-1', { status: 'not_saved' }) });
        expect(other.result.current.data).toEqual({ sessionId: 'take-8', ...repeat('take-7') });
    });

    it('Progress stops showing the coaching step taken from this session, while the refresh is under way and after it fails', async () => {
        const STEP = 'Say the budget figure first';
        const summary = (more: object) => ({ id: 'take-1', created_at: '2027-01-02T10:00:00Z', duration: 60, status: 'completed', ...more });
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        getRecentReviewable.mockReset().mockResolvedValueOnce([summary({ fix: STEP })]);
        writeProgressGoals('u', ['ai_feedback']);
        render(<QueryClientProvider client={client}><GoalsSection ownerId="u" takes={[]} /></QueryClientProvider>);
        expect(await screen.findByText(STEP)).toBeInTheDocument();
        let failRefresh!: (error: Error) => void;
        getRecentReviewable.mockImplementationOnce(() => new Promise((_resolve, reject) => { failRefresh = reject; }));
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: true }, error: null });
        const { onRemoved } = setup(client);
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(getRecentReviewable).toHaveBeenCalledTimes(2));
        expect(screen.queryByText(STEP)).toBeNull();
        await act(async () => { failRefresh(new Error('offline')); await Promise.resolve(); });
        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(screen.queryByText(STEP)).toBeNull();
        expect(client.getQueryData(['recentPracticeSummary', 'u'])).toEqual([summary({ fix: null })]);
    });
    it('the newest-session summary ends as the server now answers it: no step, and no claim that AI feedback is there; another session keeps its step', async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const cached = [{ id: 'take-1', status: 'completed', fix: null, noFix: 'no_step' }, { id: 'take-2', status: 'completed', fix: 'Slow down' }];
        client.setQueryData(['recentPracticeSummary', 'u'], cached);
        rpc.mockResolvedValue({ data: { session_id: 'take-1', removed: true }, error: null });
        const { onRemoved } = setup(client);
        fireEvent.click(screen.getByTestId('remove-transcript-confirm'));
        await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
        expect(client.getQueryData(['recentPracticeSummary', 'u'])).toEqual([{ id: 'take-1', status: 'completed', fix: null }, cached[1]]);
    });
});
