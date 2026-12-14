/**
 * J5.c (Sam, Dec 13): a failed read of the Interrupted list must never look like an empty one. History is the real page,
 * the real dashboard, the real list read and the real closed-tab settle; only the network answer is faked, at the
 * Supabase client. Before this fix a failed read came back as an empty list, so a take that ended before it was saved
 * silently disappeared from History.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React, { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '../../../tests/support/test-utils';
import { AnalyticsPage } from '../AnalyticsPage';
import * as AnalyticsHook from '../../hooks/useAnalytics';
import * as AuthProvider from '../../contexts/AuthProvider';
import { TEST_IDS } from '@/constants/testIds';

vi.mock('../../hooks/useAnalytics');
vi.mock('../../contexts/AuthProvider');
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => ({ data: { subscription_status: 'free' }, isLoading: false, error: null }) }));
// History's own neighbours, kept out as in the dashboard's tests: this file is about the Interrupted list only.
vi.mock('../../components/analytics/WeeklyActivityChart', () => ({ WeeklyActivityChart: () => <div data-testid="weekly-activity-chart" /> }));
vi.mock('../../components/analytics/GoalsSection', () => ({ GoalsSection: () => <div data-testid="goals-section" /> }));
vi.mock('../../components/analytics/TrendChart', () => ({ TrendChart: () => <div data-testid="trend-chart" /> }));
vi.mock('../../components/analytics/SavedPracticeLoopReview', () => ({ SavedPracticeLoopReview: () => <section data-testid="saved-review" /> }));
vi.mock('../../lib/pdfGenerator', () => ({ generateSessionPdf: vi.fn() }));
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    LineChart: () => <div data-testid="line-chart" />,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
}));

/** The server as History reads it. While `down`, the Interrupted list read fails the way supabase-js reports it. */
const server = vi.hoisted(() => ({ down: true, rows: [] as unknown[], reads: 0, settle: null as Promise<unknown> | null }));
vi.mock('@/lib/supabaseClient', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/supabaseClient')>();
    const answer = (table: string, columns: string) => {
        if (table === 'sessions' && columns === 'id, created_at, interrupted_metrics') {
            server.reads += 1;
            return server.down
                ? { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }
                : { data: server.rows, error: null };
        }
        return { data: [], error: null };
    };
    const from = (table: string) => {
        let columns = '';
        const builder: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'not', 'order', 'limit', 'or', 'range', 'gte', 'lte']) {
            builder[m] = (...args: unknown[]) => { if (m === 'select') columns = String(args[0]); return builder; };
        }
        builder.single = () => Promise.resolve({ data: null, error: null });
        builder.maybeSingle = () => Promise.resolve({ data: null, error: null });
        builder.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer(table, columns)).then(ok, bad);
        return builder;
    };
    const rpc = (name: string) => (name === 'settle_closed_tab_takes'
        ? server.settle ?? Promise.resolve({ data: { success: true, saved: [], pending: [], unsaved: [] }, error: null })
        : Promise.resolve({ data: null, error: null }));
    const client = { from, rpc, functions: { invoke: vi.fn() } };
    return { ...actual, getSupabaseClient: () => client };
});

/** The app's own query defaults (main.tsx): History waits out the same retries a person's browser does. */
const APP_DEFAULTS = { queries: { staleTime: 5 * 60 * 1000, retry: 2 } };
const LEFT_ROW = {
    id: 'take-left', created_at: '2026-12-13T20:00:00Z',
    interrupted_metrics: { duration_seconds: 42, total_words: 61, wpm: 87.4, clarity_score: 90, filler_counts: { um: 2 }, pause_metrics: {} },
};
const SAVED = [{
    id: 'take-next', user_id: 'owner-A', created_at: '2026-12-13T20:05:00Z', duration: 60, total_words: 120, filler_counts: { um: 1 },
    status: 'completed',
    next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
}];
const STATS = {
    totalSessions: 1, averageWPM: 120, avgFillerWordsPerMin: 1, totalPracticeTime: 1, totalPracticeTimeSeconds: 60,
    averageSessionLength: 1, averageSessionLengthSeconds: 60, avgClarity: 90, avgPausesPerMin: 2, chartData: [],
};
const SLOW = { timeout: 10_000 };

function openHistory() {
    const client = new QueryClient({ defaultOptions: APP_DEFAULTS });
    const AppQueries = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return render(<AnalyticsPage />, { route: '/progress', path: '/progress', wrapper: AppQueries });
}
const noticeFailed = () => screen.queryByTestId(TEST_IDS.INTERRUPTED_TAKE_READ_FAILED);
const list = () => screen.queryByTestId(TEST_IDS.INTERRUPTED_TAKE_LIST);

describe('J5.c History: a failed Interrupted read is shown as failed, with Retry, never as an empty list', () => {
    beforeEach(() => {
        Object.assign(server, { down: true, rows: [], reads: 0, settle: null });
        vi.mocked(AuthProvider.useAuthProvider).mockReturnValue({ user: { id: 'owner-A' }, loading: false } as unknown as AuthProvider.AuthContextType);
        vi.mocked(AnalyticsHook.useAnalytics).mockReturnValue({
            sessionHistory: SAVED, allTime: { status: 'complete', stats: STATS }, firstSessionAt: '2026-12-13T20:05:00Z', loading: false, error: null,
        } as unknown as ReturnType<typeof AnalyticsHook.useAnalytics>);
    });

    it('the read fails: History says the Interrupted list cannot load; Retry, once the network is back, shows the left take', async () => {
        server.rows = [LEFT_ROW];
        openHistory();
        const failed = await screen.findByTestId(TEST_IDS.INTERRUPTED_TAKE_READ_FAILED, {}, SLOW);
        expect(failed).toHaveTextContent('Interrupted takes can’t load right now');
        expect(server.reads).toBe(3); // the app's own two retries ran first
        expect(list()).toBeNull();

        server.down = false;
        fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
        const left = await screen.findByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`, {}, SLOW);
        expect(left).toHaveTextContent('Interrupted');
        expect(within(list()!).getAllByTestId(/^interrupted-take-item-/)).toHaveLength(1);
        expect(noticeFailed()).toBeNull();
        expect(server.reads).toBe(4);
    });

    it('Retry while the network is still down: it shows it is checking, then still says it cannot load, never an empty list', async () => {
        server.rows = [LEFT_ROW];
        openHistory();
        const failed = await screen.findByTestId(TEST_IDS.INTERRUPTED_TAKE_READ_FAILED, {}, SLOW);
        fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled(), SLOW);
        expect(noticeFailed()).toHaveTextContent('Interrupted takes can’t load right now');
        expect(list()).toBeNull();
        expect(server.reads).toBe(6);
    });

    it('a refresh after a recovery fails: History says it cannot load instead of keeping the older list', async () => {
        let recovered!: (answer: unknown) => void;
        server.settle = new Promise((resolve) => { recovered = resolve; });
        server.down = false;
        server.rows = [LEFT_ROW];
        openHistory();
        expect(await screen.findByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`)).toBeInTheDocument();
        // History's own settle recovers another left take, so the list must be read again; that read fails.
        server.down = true;
        recovered({ data: { success: true, saved: [{ session_id: 'take-other', duration_seconds: 17 }], pending: [], unsaved: [] }, error: null });
        expect(await screen.findByTestId(TEST_IDS.INTERRUPTED_TAKE_READ_FAILED, {}, SLOW)).toHaveTextContent('Interrupted takes can’t load right now');
        expect(list()).toBeNull();
        expect(server.reads).toBe(4);
    });

    it('CONTROL: a read that works and finds nothing shows no Interrupted section at all', async () => {
        server.down = false;
        openHistory();
        await waitFor(() => expect(server.reads).toBe(1));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(noticeFailed()).toBeNull();
        expect(list()).toBeNull();
    });

    it('CONTROL: a read that works shows the left take, with no failure notice', async () => {
        server.down = false;
        server.rows = [LEFT_ROW];
        openHistory();
        expect(await screen.findByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`)).toHaveTextContent('Interrupted');
        expect(noticeFailed()).toBeNull();
        expect(server.reads).toBe(1);
    });
});
