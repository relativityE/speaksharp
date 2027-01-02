import { fireEvent, render, screen, waitFor, within } from '../../../tests/support/test-utils';
import { progressFocusKey } from '@/lib/progressFocusPreference';
import { DEFAULT_CUSTOM_PICKS, writeCustomPicks } from '@/lib/progressCustomPicks';
import { clearLocalStorageExceptUnsettledStarts } from '@/services/recordingLease';
import { setCurrentLogin } from '@/services/loginSessionLog';
import { toast } from '@/lib/toast';
import { AnalyticsDashboard } from '../AnalyticsDashboard';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import React from 'react';
import type { UserProfile } from '@/types/user';
import { TEST_IDS } from '@/constants/testIds';
import { closedTabSavedNotice } from '@/lib/closedTabSavedNotice';
import { defaultFocusVerdict, readProgressOverviewInPage, visibleLabelOf } from '../../../../tests/live/helpers/rwtProgressOverview';

// Mock dependencies
vi.mock('../../lib/pdfGenerator', () => ({
    generateSessionPdf: vi.fn(),
}));

// Mock sub-components explicitly to ensure isolation.
// #1306: the STTAccuracyVsBenchmark / by-engine comparison component is REMOVED — no mock, no surface.
vi.mock('../analytics/WeeklyActivityChart', () => ({ WeeklyActivityChart: () => <div data-testid="weekly-activity-chart" /> }));
vi.mock('../analytics/GoalsSection', () => ({ GoalsSection: () => <div data-testid="goals-section" /> }));
vi.mock('../analytics/TrendChart', () => ({ TrendChart: ({ metric }: { metric: string }) => <div data-testid="trend-chart" data-metric={metric} /> }));
const pdfDownloaded = vi.fn();
// #1258 (RWT run 36955422629): a list PDF reads THIS session's detail row first. Default: no detail row (null).
const sessionDetailRead = vi.fn((_id: string): Promise<unknown> => Promise.resolve(null));
const olderHistoryRead = vi.fn((_owner: string, _options: unknown): Promise<unknown> => Promise.resolve([]));
vi.mock('@/lib/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/storage')>()),
    getSessionById: (id: string) => sessionDetailRead(id),
    getSessionHistory: (owner: string, options: unknown) => olderHistoryRead(owner, options),
}));
const focusPdfRead = vi.hoisted(() => vi.fn(async (_id: string): Promise<unknown> => ({ kind: 'none' })));
vi.mock('@/services/objective/savedFocusPointsCoverage', async (original) => ({
    ...(await original<typeof import('@/services/objective/savedFocusPointsCoverage')>()),
    loadSavedFocusPointsCoverage: (id: string) => focusPdfRead(id),
}));
const improvementRead = vi.hoisted(() => vi.fn(async (..._args: string[]): Promise<unknown> => ({ status: 'unavailable' })));
vi.mock('@/services/progress/sessionImprovement', async (original) => {
    const real = await original<typeof import('@/services/progress/sessionImprovement')>();
    return { ...real, loadLatestImprovement: (history: { id: string }[], owner: string) => real.loadLatestImprovement(history, owner, improvementRead as never, async (_ids, id) => key => improvementRead(key, id) as never) };
});
vi.mock('@/services/reviewSurfaceTelemetry', () => ({ trackSessionPdfDownloaded: (...args: unknown[]) => pdfDownloaded(...args) }));
// #1258 G20: the saved review has its own tests; here only its placement and ownership of the next action matter.
vi.mock('../analytics/SavedPracticeLoopReview', () => ({
    SavedPracticeLoopReview: ({ sessionId, sessionLabel, firstPartOnly, footerLink }: { sessionId: string; sessionLabel?: string | null; firstPartOnly?: boolean; footerLink?: { to: string; label: string } }) =>
        <section data-testid="saved-review" data-session={sessionId} data-label={sessionLabel ?? ''} data-first-part-only={String(firstPartOnly)} data-footer-to={footerLink?.to} data-footer-label={footerLink?.label} />,
}));

// Mock Recharts to avoid canvas/resize observer issues in JSDOM
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    LineChart: () => <div data-testid="line-chart" />,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
}));

// Define strict Mock Data matching Interfaces
// PO 2026-12-23 (A7): the saved focus is per account (key + ':' + owner id).
const FOCUS_KEY_TEST_USER = progressFocusKey('test-user');
/** What the test account picked for Custom before the page opens. */
const pickCustom = (stats: string[], slides: string[] = DEFAULT_CUSTOM_PICKS.slides) => { writeCustomPicks('test-user', { stats, slides }); };
/** Clear Delivery is a Custom-only legacy diagnostic: the person has to pick Custom and its card. */
const pickClearDelivery = () => {
    localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
    pickCustom(['clarity_score']);
};

const mockProfile: UserProfile = {
    id: 'test-user',
    email: 'test@example.com',
    subscription_status: 'free',
    created_at: '2023-01-01',
    usage_seconds: 0,
    usage_reset_date: '2023-01-01',
    // Optional fields omitted as per interface
};

// Matches local OverallStats type in AnalyticsDashboard.tsx
const mockStats = {
    totalSessions: 10,
    averageWPM: 120,
    avgFillerWordsPerMin: 5,
    totalPracticeTime: 300,
    totalPracticeTimeSeconds: 18000,
    averageSessionLength: 30,
    averageSessionLengthSeconds: 1800,
    avgClarity: 85,
    avgPausesPerMin: 8,
    chartData: [
        { date: '2023-01-01', 'FW/min': 5, clarity: 80 },
        { date: '2023-01-02', 'FW/min': 4, clarity: 85 },
    ],
};

const mockSessionHistory = [
    {
        id: 'session-1',
        user_id: 'test-user',
        created_at: '2023-01-01T10:00:00Z',
        duration: 600,
        total_words: 1200,
        filler_counts: { um: 5 },
        status: 'completed',
        next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
    },
];

describe('AnalyticsDashboard', () => {
    const defaultProps = {
        profile: mockProfile,
        sessionHistory: [],
        allTime: { status: 'complete' as const, stats: mockStats },
        loading: false,
        error: null,
        onUpgrade: vi.fn(),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    const renderComponent = (propsOverride = {}) => {
        const props = { ...defaultProps, ...propsOverride };
        return render(<AnalyticsDashboard {...props} />);
    };
    const dashboardElement = (propsOverride = {}) => <AnalyticsDashboard {...{ ...defaultProps, ...propsOverride }} />;

    describe('PO 2026-12-23: Pauses per minute reads the newest measured sessions on every history size', () => {
        const take = (i: number, pauses: boolean) => ({
            id: `long-${i}`, user_id: 'test-user', created_at: new Date(Date.UTC(2026, 11, 23) - i * 86_400_000).toISOString(),
            duration: 300, total_words: 600, filler_counts: { um: 1 }, status: 'completed',
            ...(pauses ? { pause_metrics: { silencePercentage: 10, transitionPauses: 8, extendedPauses: 2, longestPause: 2 } } : {}),
        });
        // A >20-session account: the all-time aggregate comes from the RPC, which has no pause rhythm (null).
        const rpcAllTime = { status: 'complete' as const, stats: { ...mockStats, totalSessions: 85, avgPausesPerMin: null } };

        it('criterion 6: the pace card stays \u201call sessions\u201d, and says how many count when some are left out', () => {
            const at = (stats: object) => { const view = renderComponent({ sessionHistory: [take(0, true)], allTime: { status: 'complete' as const, stats: { ...mockStats, totalSessions: 21, ...stats } } });
                const text = screen.getByTestId('stat-card-speaking_pace').textContent; view.unmount(); return text; };
            expect(at({ paceSessionCount: 21 })).toMatch(/^Speaking pace \u00b7 all sessions(?! \u00b7)/);
            expect(at({ paceSessionCount: 21 })).toContain('120');
            expect(at({ paceSessionCount: 18 })).toContain('Speaking pace \u00b7 all sessions \u00b7 18 with comparable pace');
            expect(at({ paceSessionCount: 0, averageWPM: null })).not.toContain('comparable pace');
        });

        it('criterion 6: the card never averages pauses measured in two ways; only the newest way counts', () => {
            // The newest take's pauses were measured over 200 s of speech: 10 pauses = 3.0/min. The older three were measured over the whole recording.
            const history = Array.from({ length: 4 }, (_, i) => take(i, true));
            Object.assign(history[0].pause_metrics as object, { speechSpanSeconds: 200 });
            renderComponent({ sessionHistory: history, allTime: rpcAllTime });
            expect(screen.getByTestId('stat-card-pause_rhythm')).toHaveTextContent('3.0');
            expect(screen.getByTestId('stat-card-pause_rhythm')).toHaveTextContent('1 with measured pauses');
        });

        it('>20 sessions: the card shows the newest measured takes\' rate, not the RPC\'s blank', () => {
            // Newest 4: three measured (10 pauses / 5 min each) and one unmeasured. 30 pauses / 15 measured min = 2.0/min.
            const history = Array.from({ length: 25 }, (_, i) => take(i, i !== 1));
            renderComponent({ sessionHistory: history, allTime: rpcAllTime });
            const card = screen.getByTestId('stat-card-pause_rhythm');
            expect(card).toHaveTextContent('Pauses per minute · last 4 sessions · 3 with measured pauses');
            expect(card).toHaveTextContent('2.0/min');
        });

        it('NEGATIVE CONTROL: newest 4 all unmeasured shows "—" with the reason, never 0 or an older take\'s rate', () => {
            const history = Array.from({ length: 25 }, (_, i) => take(i, i >= 4));
            renderComponent({ sessionHistory: history, allTime: rpcAllTime });
            const card = screen.getByTestId('stat-card-pause_rhythm');
            expect(card).toHaveTextContent('—');
            expect(card).toHaveTextContent('Pauses weren’t measured in your newest sessions, so there is no rate yet.');
            expect(card.textContent).not.toMatch(/\d\.\d\/min/);
        });
    });

    it('A7: account B\'s default preset never inherits account A\'s shared-browser Custom picks', () => {
        // A's Custom picks live on the existing shared-browser keys (unchanged, by design); B has no saved focus.
        pickCustom(['total_sessions', 'clarity_score']);
        localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
        renderComponent({ sessionHistory: mockSessionHistory, profile: { ...mockProfile, id: 'second-user' } });
        expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Speak Clearly');
        const shown = screen.getAllByTestId(/^stat-card-[a-z_]+$/).map(el => el.getAttribute('data-testid'));
        expect(shown).not.toContain('stat-card-clarity_score');
        expect(shown).toContain('stat-card-pause_rhythm');
    });

    it('PO 2026-12-26: Custom cards picked before signing out are shown again after signing back in, for that account only', () => {
        localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
        const { unmount } = renderComponent({ sessionHistory: mockSessionHistory });
        const toggle = (name: string) => {
            fireEvent.pointerDown(screen.getByTestId('choose-stat-cards-button'), { button: 0, ctrlKey: false });
            fireEvent.click(screen.getByRole('menuitemcheckbox', { name }));
        };
        expect(screen.queryByTestId('stat-card-total_sessions')).toBeNull();
        toggle('Pauses per minute');
        toggle('Total Sessions');
        expect(screen.getByTestId('stat-card-total_sessions')).toBeInTheDocument();
        unmount();
        clearLocalStorageExceptUnsettledStarts();
        const second = renderComponent({ sessionHistory: mockSessionHistory, profile: { ...mockProfile, id: 'second-user' } });
        fireEvent.pointerDown(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER), { button: 0, ctrlKey: false });
        fireEvent.click(screen.getByRole('menuitemradio', { name: /Custom/ }));
        expect(screen.queryByTestId('stat-card-total_sessions'), 'another account starts from the usual cards').toBeNull();
        second.unmount();
        clearLocalStorageExceptUnsettledStarts();
        renderComponent({ sessionHistory: mockSessionHistory });
        expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Custom');
        expect(screen.getByTestId('stat-card-total_sessions')).toBeInTheDocument();
        expect(screen.queryByTestId('stat-card-pause_rhythm')).toBeNull();
    });

    describe('PO 2026-12-23 (A7): the focus control names the choice, is kept per account, and resets', () => {
        const pick = (name: RegExp) => {
            fireEvent.pointerDown(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER), { button: 0, ctrlKey: false });
            fireEvent.click(screen.getByRole('menuitemradio', { name }));
        };

        it('nightly 51804393186: the nightly reads this button\'s visible label, and its screen-reader hint stays', () => {
            renderComponent({ sessionHistory: mockSessionHistory });
            const trigger = () => screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER);
            for (const [name, label] of [[/Speak Clearly/, 'Speak Clearly'], [/Track Progress/, 'Track Progress'], [/Custom/, 'Custom']] as const) {
                pick(name);
                expect(readProgressOverviewInPage(document).focusText).toBe(`Focus: ${label}`);
                expect(visibleLabelOf(trigger())).toBe(`Focus: ${label}`);
                expect(trigger()).toHaveTextContent("It doesn't change your goals.");
            }
            pick(/Speak Clearly/);
            expect(defaultFocusVerdict(readProgressOverviewInPage(document))).toMatchObject({ status: 'PASS' });
        });

        it('defaults to "Focus: Speak Clearly" with the goals hint, and a choice is saved for this account only', () => {
            renderComponent({ sessionHistory: mockSessionHistory });
            const trigger = screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER);
            expect(trigger).toHaveTextContent('Focus: Speak Clearly');
            expect(trigger).toHaveAccessibleDescription("Focus changes which cards and trends you see. It doesn't change your goals.");
            pick(/track progress/i);
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Track Progress');
            expect(localStorage.getItem(FOCUS_KEY_TEST_USER)).toBe('track_progress');
            // NEGATIVE CONTROL: nothing is written to the legacy unowned key.
            expect(localStorage.getItem('speaksharp_analytics_tool_group_v1')).toBeNull();
        });

        it('A → B → A in the same browser: B never inherits A\'s choice, and A gets its own back', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'track_progress');
            const { rerender } = renderComponent({ sessionHistory: mockSessionHistory });
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Track Progress');
            rerender(dashboardElement({ sessionHistory: mockSessionHistory, profile: { ...mockProfile, id: 'second-user' } }));
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Speak Clearly');
            rerender(dashboardElement({ sessionHistory: mockSessionHistory, profile: mockProfile }));
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Track Progress');
            // Switching accounts wrote nothing for the second account.
            expect(localStorage.getItem(progressFocusKey('second-user'))).toBeNull();
        });

        it('NEGATIVE CONTROL: a legacy unowned saved focus is ignored; an invalid saved value falls back to the default', () => {
            localStorage.setItem('speaksharp_analytics_tool_group_v1', 'track_progress');
            const { unmount } = renderComponent({ sessionHistory: mockSessionHistory });
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Speak Clearly');
            unmount();
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'not_a_focus');
            renderComponent({ sessionHistory: mockSessionHistory });
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Speak Clearly');
        });

        it('an intentionally saved Custom is kept, and "Reset to default" returns to Speak Clearly', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
            renderComponent({ sessionHistory: mockSessionHistory });
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Custom');
            fireEvent.pointerDown(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER), { button: 0, ctrlKey: false });
            fireEvent.click(screen.getByTestId('analytics-focus-reset'));
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveTextContent('Focus: Speak Clearly');
            expect(localStorage.getItem(FOCUS_KEY_TEST_USER)).toBe('speak_clearly');
        });
    });

    describe('#1472: the overview never presents a partial page as all-time', () => {
        it('unavailable all-time: no "You\'ve done" count, an explicit notice, empty all-time cards, recent history kept', () => {
            renderComponent({ sessionHistory: mockSessionHistory, allTime: { status: 'unavailable', reason: 'summary_failed' }, firstSessionAt: '2026-09-01T10:00:00Z' });
            expect(screen.queryByText(/You've done \d+ sessions/)).toBeNull();
            // No header count line of any kind ("first session" included) is derived from the loaded page.
            expect(screen.queryByTestId('progress-header-line')).toBeNull();
            expect(screen.getByTestId('progress-alltime-unavailable')).toHaveTextContent('Your all-time totals can’t load right now');
            // No all-time card may show the fixture's all-time numbers (10 sessions, 120 wpm) while unavailable.
            const allTimeCards = ['stat-card-total_sessions', 'stat-card-speaking_pace'].map((id) => screen.queryByTestId(id)?.textContent ?? '');
            expect(allTimeCards.join(' | ')).not.toMatch(/\b(10|120)\b/);
            // Totals that failed to load are not "practise more": the pace card says what really happened.
            const paceReason = screen.getByTestId('stat-card-speaking_pace-detail');
            expect(paceReason).toHaveTextContent('Your all-time numbers can’t load right now. Reload the page to try again.');
            expect(paceReason).not.toHaveTextContent('A couple more sessions');
            expect(screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-session-1`)).toBeInTheDocument();
        });

        it('loading all-time: no count claim and no unavailable notice', () => {
            renderComponent({ sessionHistory: mockSessionHistory, allTime: { status: 'loading' }, firstSessionAt: '2026-09-01T10:00:00Z' });
            expect(screen.queryByText(/You've done \d+ sessions/)).toBeNull();
            expect(screen.queryByTestId('progress-header-line')).toBeNull();
            expect(screen.queryByTestId('progress-alltime-unavailable')).toBeNull();
        });

        it('a failed recent history does not hide a complete all-time summary: totals render, no empty state, no error page', () => {
            renderComponent({ sessionHistory: [], error: new Error('history failed'), allTime: { status: 'complete', stats: { ...mockStats, totalSessions: 21 } }, firstSessionAt: '2026-09-01T10:00:00Z' });
            expect(screen.getByTestId('analytics-recent-history-unavailable')).toHaveTextContent('Your recent sessions can’t load right now');
            expect(screen.getByTestId('stat-card-total_sessions')).toHaveTextContent('21');
            expect(screen.getByTestId('progress-header-line')).toHaveTextContent(/You've done 21 sessions since/);
            expect(screen.queryByTestId(TEST_IDS.ANALYTICS_EMPTY_STATE)).toBeNull();
        });

        it('CONTROL a failed history with no complete aggregate still shows the error, not invented totals', () => {
            renderComponent({ sessionHistory: [], error: new Error('history failed'), allTime: { status: 'unavailable', reason: 'history_failed' } });
            expect(screen.queryByTestId('analytics-recent-history-unavailable')).toBeNull();
            expect(screen.queryByTestId('stat-card-total_sessions')).toBeNull();
        });

        it('CONTROL complete all-time: the header states the real count', () => {
            renderComponent({ allTime: { status: 'complete', stats: { ...mockStats, totalSessions: 21 } }, firstSessionAt: '2026-09-01T10:00:00Z' });
            expect(screen.getByTestId('progress-header-line')).toHaveTextContent(/You've done 21 sessions since/);
            expect(screen.queryByTestId('progress-alltime-unavailable')).toBeNull();
        });
    });

    it('should render loading skeleton when loading', () => {
        renderComponent({ loading: true });
        expect(screen.getByTestId('analytics-dashboard-skeleton')).toBeInTheDocument();
    });

    it('#1258 D9: a Recent sessions row — date/time title, product tag, units in labels, ink Open, yellow PDF', () => {
        const [base] = mockSessionHistory;
        renderComponent({ sessionHistory: [{ ...base, product: 'focus_points' }, { ...base, id: 'legacy-1', product: null }] });
        const row = screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-session-1`);
        const text = row.textContent ?? '';
        // Units live in the labels; the values are bare and uncoloured.
        // PO 2026-12-23: the row shows pace, pauses/min and fillers/min; Clear delivery is no longer on the row.
        for (const label of ['Pace (wpm)', 'Pauses (/min)', 'Fillers (/min)']) expect(text).toContain(label);
        expect(text).not.toContain('Clear delivery');
        // session-1: 5 measured fillers over 10 min = 0.5/min; no pause snapshot, so pauses are "—" with the reason.
        expect(within(row).getByText('Fillers (/min)').nextElementSibling).toHaveTextContent('0.5');
        const notMeasured = within(row).getAllByTestId('row-metric-not-measured');
        expect(notMeasured.map((el) => el.getAttribute('aria-label'))).toContain('Pauses weren’t measured for this take');
        // the reason is also VISIBLE on the row (hover alone fails on touch).
        expect(screen.getByTestId('session-row-missing-session-1')).toHaveTextContent('Pauses weren’t measured for this take.');
        expect(row.querySelectorAll('.text-success, .text-signature-text')).toHaveLength(0);
        // Removed: the WPM unit, the old labels, the clock/duration line, the timestamp title and the bullet.
        expect(text).not.toMatch(/WPM|Detected filler words|Speaking Pace|duration|•|Practice Session/);
        expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
        expect(screen.getByTestId('session-detail-link-session-1').textContent).toMatch(/^\d{1,2} [A-Z][a-z]{2,3}( \d{4})?, \d{1,2}:\d{2}/);
        expect(text).toMatch(/10:00/); // mm:ss duration (600 s)
        // The product comes from the persisted field only; a legacy row with no product shows no tag.
        expect(within(row).getByTestId('session-product-tag')).toHaveTextContent('Focus Points');
        expect(within(screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-legacy-1`)).queryByTestId('session-product-tag')).toBeNull();
        expect(screen.getByTestId('open-session-detail-session-1')).toHaveClass('bg-ink');
        expect(screen.getByTestId('download-pdf-btn-session-1')).toHaveClass('bg-signature');
        // One responsive row: the separate mobile block is gone.
        expect(screen.queryByTestId('download-pdf-btn-mobile-session-1')).toBeNull();
    });

    it('Recent sessions row: a zero among measured pauses shows 0.0; a take with no recorded length says so, not "not measured"', () => {
        const [base] = mockSessionHistory;
        const zero = { ...base, id: 'zero', filler_counts: { um: 0 }, pause_metrics: { silencePercentage: 1, transitionPauses: 0, extendedPauses: 0, longestPause: 0.5 } };
        const noLength = { ...base, id: 'no-length', duration: 0 };
        renderComponent({ sessionHistory: [zero, noLength] });
        const zeroRow = screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-zero`);
        expect(within(zeroRow).getByText('Pauses (/min)').nextElementSibling).toHaveTextContent('0.0');
        // NEGATIVE CONTROL: a measured zero is not shown as missing.
        expect(within(zeroRow).queryByText('Pauses (/min)')?.nextElementSibling?.textContent).not.toBe('—');
        expect(screen.getByTestId('session-row-missing-no-length')).toHaveTextContent('No recorded length for this take, so no filler rate');
    });

    it('Recent sessions row: each measure carries the shown value, or its reason, on the element', () => {
        const [base] = mockSessionHistory;
        renderComponent({ sessionHistory: [{ ...base, id: 'marked', duration: 60, filler_counts: { um: 2, so: 5 }, pause_metrics: {} }] });
        const fillers = screen.getByTestId('session-row-fillers-marked');
        expect(fillers).toHaveAttribute('data-state', 'measured');
        expect(fillers).toHaveAttribute('data-value', '2.0');
        expect(fillers).toHaveTextContent('2.0');
        const pauses = screen.getByTestId('session-row-pauses-marked');
        expect(pauses).toHaveAttribute('data-state', 'unavailable');
        expect(pauses).not.toHaveAttribute('data-value');
        expect(pauses).toHaveAttribute('data-reason', 'Pauses weren’t measured for this take');
        expect(pauses).toHaveTextContent('—');
        expect(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER)).toHaveAttribute('data-selected');
    });

    it('Recent sessions row: a take saved with all-zero pauses shows "—" and why, never 0.0 a minute', () => {
        const [base] = mockSessionHistory;
        // A6: exactly what is saved when no audio reached the pause detector.
        const allZero = { ...base, id: 'all-zero', pause_metrics: { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 } };
        renderComponent({ sessionHistory: [allZero] });
        const allZeroRow = screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-all-zero`);
        expect(within(allZeroRow).getByText('Pauses (/min)').nextElementSibling).toHaveTextContent('—');
        expect(screen.getByTestId('session-row-missing-all-zero')).toHaveTextContent('No pauses were saved for this take, so its pause rate isn’t known');
    });

    it('#1258 D7: Trends lists every selected tool as a collapsed row; a chart mounts only when its row opens', () => {
        renderComponent({ sessionHistory: mockSessionHistory });
        // The carousel stays retired: no swipe arrows, no indicator dots.
        expect(screen.queryByRole('button', { name: 'Previous slide' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Go to slide/i })).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Trends' })).toBeInTheDocument();
        expect(screen.queryByText(/Sound Confident Tools|Each chart answers part of the same coaching question/)).toBeNull();
        // PO 2026-12-23: default focus Speak Clearly — pace, pauses, fillers — all collapsed, no chart mounted.
        for (const id of ['pace_trend', 'pause_trend', 'filler_words']) {
            expect(screen.getByTestId(`trend-row-${id}`)).toHaveAttribute('aria-expanded', 'false');
        }
        // NEGATIVE CONTROL: the legacy Clear delivery trend lives only under Custom.
        expect(screen.queryByTestId('trend-row-clarity_trend')).toBeNull();
        expect(screen.queryAllByTestId('trend-chart')).toHaveLength(0);
        fireEvent.click(screen.getByTestId('trend-row-pause_trend'));
        expect(screen.getByTestId('trend-chart')).toHaveAttribute('data-metric', 'pauses');
    });

    it('#1258 D8 CASUALTY (flat 0/min pause line): sessions without pause evidence are left out, never averaged as 0', () => {
        const at = (n: number, pause_metrics?: Record<string, number>) => ({
            ...mockSessionHistory[0], id: `p${n}`, created_at: `2026-10-0${n}T10:00:00Z`, wpm: 120, pause_metrics,
        });
        const valid = { silencePercentage: 10, transitionPauses: 3, extendedPauses: 0, longestPause: 1.1 };
        // Newest first: three sessions with no pause evidence, one with it.
        renderComponent({ sessionHistory: [at(4), at(3), at(2, {}), at(1, valid)] });
        expect(screen.getByTestId('trend-row-pause_trend').textContent).toContain('After 2 more sessions');
        expect(screen.getByTestId('trend-row-pause_trend').textContent).not.toMatch(/Avg 0\.0/);
        expect(screen.getByTestId('trend-row-pace_trend').textContent).toContain('Avg 120 wpm');
    });

    it('should render error display when error occurs', () => {
        // #1472: a history error with no complete aggregate (the ≤ 20 path reports history_failed) shows the error.
        renderComponent({ error: new Error('Test error'), allTime: { status: 'unavailable', reason: 'history_failed' } });
        expect(screen.getByText(/Test error/i)).toBeInTheDocument();
    });

    it('should render empty state when no sessions', () => {
        renderComponent({ sessionHistory: [] });
        expect(screen.getByTestId('analytics-dashboard-empty-state')).toBeInTheDocument();
    });

    it('hides the upgrade prompt when effective entitlement is Pro even if the profile has not hydrated it yet', () => {
        renderComponent({
            sessionHistory: [],
            isProUser: true,
            profile: { ...mockProfile, subscription_status: 'free' },
        });

        expect(screen.getByTestId('analytics-dashboard-empty-state')).toBeInTheDocument();
        expect(screen.queryByTestId('analytics-upgrade-button')).not.toBeInTheDocument();
        expect(screen.queryByText(/Want unlimited sessions/i)).not.toBeInTheDocument();
    });

    it('should render dashboard content when data exists', () => {
        renderComponent({ sessionHistory: mockSessionHistory });

        expect(screen.getByTestId('analytics-dashboard')).toBeInTheDocument();
        // #1258 D5: the ink header leads — "Your progress" owns the h1 and names the focus in its latest line.
        expect(screen.getByTestId('progress-header')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Your progress' })).toHaveAttribute('data-testid', 'dashboard-heading');
        // PO 2026-12-23: the first visit opens on Speak Clearly.
        expect(screen.getByTestId('progress-header-latest')).toHaveTextContent('Working on Speak Clearly');
        // The white WORKING ON card and the "What that's based on / Across your last 6 sessions" heading are retired.
        expect(screen.queryByText('Working on', { exact: true })).not.toBeInTheDocument();
        expect(screen.queryByText(/SpeakSharp Score/i)).not.toBeInTheDocument();
        // #G4: the explanation boxes + "selected together" subtitle are gone; the section leads with a
        // position-based heading instead of a sentence.
        expect(screen.queryByText('Why these tools are here')).not.toBeInTheDocument();
        expect(screen.queryByText(/These cards are selected together/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/that.s based on/i)).not.toBeInTheDocument();
        expect(screen.queryByText('Across your last 6 sessions')).not.toBeInTheDocument(); // the heading (exact text)
        expect(screen.getByTestId('stat-card-session_improvement')).toBeInTheDocument();
        // NEGATIVE CONTROL (PO 2026-12-23): Clear delivery is not a default card.
        expect(screen.queryByTestId('stat-card-clarity_score')).toBeNull();
        expect(screen.queryByText('Delivery Control')).not.toBeInTheDocument();
        expect(screen.queryByText('Message Clarity')).not.toBeInTheDocument();
        expect(screen.queryByText('Habit Progress')).not.toBeInTheDocument();
        expect(screen.queryByText('Session Proof')).not.toBeInTheDocument();
        expect(screen.queryByText('Transcript Quality')).not.toBeInTheDocument();

        // Verify session list is rendered
        const sessionItems = screen.getAllByTestId(/session-history-item-/);
        expect(sessionItems.length).toBeGreaterThan(0);
    });

    it('CR-6: a failed improvement read says it could not load; only a real lack of evidence asks for a measured session', async () => {
        const saved = (id: string) => mockSessionHistory.map(({ next_action_signal: _signal, ...s }) => ({ ...s, id, status: 'completed' as const }));
        improvementRead.mockRejectedValueOnce(new Error('offline'));
        const { unmount } = render(<AnalyticsDashboard {...defaultProps} sessionHistory={saved('session-1')} />);
        const card = () => screen.getByTestId('stat-card-session_improvement');
        await waitFor(() => expect(card()).toHaveTextContent('Session improvement couldn’t load. Refresh to try again.'));
        expect(card()).not.toHaveTextContent(/no score for this session/i);
        unmount();
        render(<AnalyticsDashboard {...defaultProps} sessionHistory={saved('session-2')} />);
        await waitFor(() => expect(card()).toHaveTextContent('No score for this session. A score needs at least 30 seconds and 75 words'));
    });

    it('PO 2026-12-24: the improvement card shows the score out of 100 and its points, never a percentage', async () => {
        const saved = (id: string) => mockSessionHistory.map(({ next_action_signal: _signal, ...s }) => ({ ...s, id, status: 'completed' as const }));
        const card = () => screen.getByTestId('stat-card-session_improvement');
        const measures = { filler: 50, pace: 50, pause: 50 };
        improvementRead.mockResolvedValueOnce({ status: 'comparison', score: 50, outOf: 100, average: 55, points: -5, earlierTakes: 2, skipped: 0, firstSession: false, reference: measures, current: measures });
        const { unmount } = render(<AnalyticsDashboard {...defaultProps} sessionHistory={saved('session-3')} />);
        await waitFor(() => expect(screen.getByTestId('stat-card-session_improvement-interpretation')).toHaveTextContent(/^50\s*\/ 100$/));
        expect(card()).toHaveTextContent('\u22125 pts vs. your recent average (55). Your recent average uses your 2 earlier matching sessions.');
        expect(card()).toHaveAttribute('data-status', 'watch');
        expect(card()).not.toHaveTextContent('%');
        unmount();
        improvementRead.mockResolvedValueOnce({ status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } });
        render(<AnalyticsDashboard {...defaultProps} sessionHistory={saved('session-4')} />);
        await waitFor(() => expect(card()).toHaveTextContent('First session sets your baseline'));
        expect(screen.getByTestId('stat-card-session_improvement-interpretation')).toHaveTextContent(/^40\s*\/ 100$/);
    });

    it('PO 2026-12-27: without transcript points the card says out of 80, as the take\'s own review does', async () => {
        const history = mockSessionHistory.map(({ next_action_signal: _signal, ...s }) => ({ ...s, id: 'session-80', status: 'completed' as const }));
        improvementRead.mockResolvedValueOnce({ status: 'baseline', score: 48, outOf: 80, firstSession: true, current: { filler: 60, pace: 60, pause: 60 } });
        render(<AnalyticsDashboard {...defaultProps} sessionHistory={history} />);
        await waitFor(() => expect(screen.getByTestId('stat-card-session_improvement-interpretation')).toHaveTextContent(/^48\s*\/ 80$/));
        expect(screen.getByTestId('session-improvement-scored-take'), 'the card names the session it scores').toHaveAttribute('data-session-id', 'session-80');
    });

    // PO 2026-12-24 (#32): the menu itself says which cards each choice shows.
    it('the focus menu names the four cards of Speak Clearly and of Track Progress', async () => {
        renderComponent({ sessionHistory: mockSessionHistory });
        fireEvent.pointerDown(screen.getByTestId(TEST_IDS.ANALYTICS_FOCUS_TRIGGER), { button: 0, ctrlKey: false });
        const [speak, track] = await screen.findAllByRole('menuitemradio');
        for (const card of ['speaking pace', 'pauses per minute', 'fillers per minute', 'session improvement']) expect(speak).toHaveTextContent(card);
        for (const card of ['total sessions', 'total practice time', 'average session length', 'session improvement']) expect(track).toHaveTextContent(card);
    });

    // PO 2026-12-23: three focus options — Speak Clearly (default), Track Progress, Custom. Each preset shows exactly
    // its measured cards, and none shows the legacy Clear delivery score.
    it.each([
        {
            id: 'speak_clearly',
            label: 'Speak Clearly',
            statCards: ['stat-card-speaking_pace', 'stat-card-pause_rhythm', 'stat-card-filler_words_per_min', 'stat-card-session_improvement'],
        },
        {
            id: 'track_progress',
            label: 'Track Progress',
            statCards: ['stat-card-total_sessions', 'stat-card-total_practice_time', 'stat-card-avg_session_length', 'stat-card-session_improvement'],
        },
    ])('renders the $label analytics focus as a coherent user story', ({ id, label, statCards }) => {
        localStorage.setItem(FOCUS_KEY_TEST_USER, id);

        renderComponent({ sessionHistory: mockSessionHistory });

        // #1258 D5: the focus is named on the ink header's latest line.
        expect(screen.getByTestId('progress-header-latest')).toHaveTextContent(`Working on ${label}`);
        const shown = screen.getAllByTestId(/^stat-card-[a-z_]+$/).map(el => el.getAttribute('data-testid'));
        expect([...shown].sort()).toEqual([...statCards].sort());
        // NEGATIVE CONTROL: no preset carries Clear delivery.
        expect(screen.queryByTestId('stat-card-clarity_score')).toBeNull();
        // No preset shows an empty card: every card has a value or the reason it has none.
        for (const testId of statCards) {
            const card = screen.getByTestId(testId);
            const detail = card.querySelector(`[data-testid="${testId}-detail"]`)?.textContent ?? card.textContent ?? '';
            expect(detail.trim().length).toBeGreaterThan(0);
        }
        // #1306: the customer STT-accuracy / by-engine comparison surface no longer exists anywhere.
        expect(screen.queryByTestId('accuracy-comparison')).not.toBeInTheDocument();
    });

    describe('#1258 D5 rule card and stat cards (Rev 2 §5.5–5.6; PO 2026-10-07: newest 4 sessions)', () => {
        const PAUSES = { silencePercentage: 12, transitionPauses: 6, extendedPauses: 2, longestPause: 1.4 };
        const row = (n: number, wpm: number, filler_counts: unknown, duration = 600) => ({
            id: `w${n}`, user_id: 'test-user', created_at: `2026-10-0${n}T10:00:00Z`, duration, total_words: wpm * duration / 60,
            wpm, clarity_score: 95, pause_metrics: PAUSES, filler_counts, status: 'completed', product: 'open_mic',
            next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
        });
        // Newest first. The OLDEST session (outside the window) is fast with many fillers: averaged over all five the
        // pace would read "over", so "under" proves the card reads only the newest four.
        const history = [row(5, 100, { um: 2 }), row(4, 100, { um: 1 }), row(3, 100, {}), row(2, 100, null), row(1, 900, { um: 50 })];

        it('CASUALTY (window): the rule card states the newest-4 pace with its real count and one Practise action', () => {
            renderComponent({ sessionHistory: history });
            const card = screen.getByTestId('try-this-next');
            expect(within(card).getByTestId('rule-card-window')).toHaveTextContent('From your last 4 sessions');
            expect(screen.getByTestId('try-this-next-action')).toHaveTextContent('Your pace averaged 100 words a minute, under the 130–150 target.');
            // PO 2026-12-23 (#27): the recommendation is labelled as one; NEGATIVE CONTROL: it never reads like the chosen focus.
            expect(within(card).getByTestId('rule-card-chip').textContent).toBe('Recommended focus: pace');
            expect(within(card).getByTestId('rule-card-chip').textContent).not.toMatch(/^Focus:/);
            expect(within(card).getByRole('link', { name: 'Practice pace' })).toHaveAttribute('href', '/session');
            expect(within(card).getByText('How we worked this out')).toBeInTheDocument();
            // Retired: the ◎ "Do this next" eyebrow, the imperative headline, the WHAT TO TRY list and the yellow button.
            expect(card.textContent).not.toMatch(/Do this next|What to try|Practi[sc]e this now|Pick up the pace on familiar points/i);
            expect(card.querySelector('.bg-signature')).toBeNull();
        });

        it('stat cards: no chips, uncoloured numbers, a metric dot, pace target in the sentence, fillers per minute', () => {
            renderComponent({ sessionHistory: history });
            for (const id of ['speaking_pace', 'pause_rhythm', 'filler_words_per_min']) {
                expect(screen.queryByTestId(`stat-card-${id}-chip`)).toBeNull();
                expect(screen.getByTestId(`stat-card-${id}-interpretation`)).toHaveClass('text-neutral-heading');
                expect(screen.getByTestId(`stat-card-${id}-dot`)).toBeInTheDocument();
            }
            expect(screen.queryByText(/FIX THIS|ON TRACK|NEED 2 MORE|leave this alone/)).toBeNull();
            // mockStats (all sessions): 120 wpm → Slow.
            expect(screen.getByTestId('stat-card-speaking_pace-detail')).toHaveTextContent('Slow · target 130–150');
            // PO 2026-12-23: a true per-minute rate. Newest 4 only; the measured counts (2 + 1) over their measured 20 minutes.
            // The unobservable `{}` (#1472) and the unmeasured (null) takes are left out, never counted as zero.
            const filler = screen.getByTestId('stat-card-filler_words_per_min');
            expect(filler).toHaveTextContent('Fillers per minute · last 4 sessions · 2 with measured fillers');
            expect(screen.getByTestId('stat-card-speaking_pace')).toHaveTextContent('Speaking pace · all sessions');
            expect(screen.getByTestId('stat-card-filler_words_per_min-interpretation')).toHaveTextContent(/^0\.\d\/min$/);
            expect(filler.textContent).not.toMatch(/per session/);
        });

        // #1573 Codex P1 4230859591: the card shows the TRUE-filler count per session, so its judgment and the rule card's
        // driver must come from the same true-filler basis and window — never the legacy all-keys per-minute rate, which
        // still counts default-excluded discourse markers such as "so" and "like".
        // #1472 (Browser PM 6102458581): discourse markers the true-filler tier excludes are not a true-filler zero either —
        // the card withholds the number and the grade (no "0.0", no "Low"), as the session review withholds that zero.
        it('CASUALTY: discourse markers only → no true-filler number or grade (never High, never a clean "0.0 … Low"), never the rule card\'s focus', () => {
            const markersOnly = [5, 4, 3, 2].map((n) => row(n, 140, { so: 40, like: 40 }));   // legacy rate 8/min → "High"
            renderComponent({ sessionHistory: markersOnly });
            expect(screen.getByTestId('stat-card-filler_words_per_min-interpretation')).toHaveTextContent(/^—$/);
            const detail = screen.getByTestId('stat-card-filler_words_per_min-detail').textContent ?? '';
            expect(detail).not.toMatch(/High|Noticeable|Low|\d/);
            const card = screen.queryByTestId('try-this-next');
            const chip = card ? (within(card).queryByTestId('rule-card-chip')?.textContent ?? '') : '';
            expect(chip).not.toMatch(/filler/i);
        });

        it('CONTROL: real true fillers still read High and can drive the rule card', () => {
            const fillerHeavy = [5, 4, 3, 2].map((n) => row(n, 140, { um: 40, uh: 40 }));     // 80 per 10 min = 8/min
            renderComponent({ sessionHistory: fillerHeavy });
            expect(screen.getByTestId('stat-card-filler_words_per_min-detail')).toHaveTextContent(/High/);
            expect(within(screen.getByTestId('try-this-next')).getByTestId('rule-card-chip')).toHaveTextContent(/filler/i);
        });

        // #1573 Codex P1 4232318053 + PO 2026-10-09: the headline is the per-session count; the grade states the per-minute
        // rate it judges, so short and long takes are graded fairly and the grade never judges a number the user can't see.
        it('CASUALTY: short takes — "7.0" per session is graded on its rate: "High · about 7 a minute, target under 3"', () => {
            const shortTakes = [5, 4, 3, 2].map((n) => row(n, 140, { um: 7 }, 60));      // 7 fillers in 1 minute each
            renderComponent({ sessionHistory: shortTakes });
            expect(screen.getByTestId('stat-card-filler_words_per_min-interpretation')).toHaveTextContent(/^7\.0\/min$/);
            expect(screen.getByTestId('stat-card-filler_words_per_min-detail')).toHaveTextContent(/^High · target under 3$/);
            expect(within(screen.getByTestId('try-this-next')).getByTestId('try-this-next-action'))
                .toHaveTextContent(/^You averaged 7\.0 filler words per session, about 7 a minute\.$/);
        });

        it('PO human test 2026-12-27: one measured session out of four is not called an average of four', () => {
            renderComponent({ sessionHistory: [row(5, 140, null, 67), row(4, 140, null, 67), row(3, 140, null, 67), row(2, 140, { um: 8 }, 67)] });
            const card = screen.getByTestId('try-this-next');
            expect(within(card).getByTestId('rule-card-window').textContent).toBe('From your last 4 sessions · 1 with measured fillers');
            expect(screen.getByTestId('try-this-next-action').textContent).toBe('You used 8 filler words in your one measured session, about 7 a minute.');
            expect(screen.getByTestId('stat-card-filler_words_per_min')).toHaveTextContent('last 4 sessions · 1 with measured fillers');
        });

        it('CONTROL: long takes — a higher count at a low rate reads "Low · under 1 a minute" and is never the focus', () => {
            const longTakes = [5, 4, 3, 2].map((n) => row(n, 140, { um: 5 }, 600));     // 5 fillers in 10 minutes each
            renderComponent({ sessionHistory: longTakes });
            // 5 fillers in 10 minutes = 0.5 a minute, read on the rate itself.
            expect(screen.getByTestId('stat-card-filler_words_per_min-interpretation')).toHaveTextContent(/^0\.5\/min$/);
            expect(screen.getByTestId('stat-card-filler_words_per_min-detail')).toHaveTextContent(/^Low · target under 3$/);
            const card = screen.queryByTestId('try-this-next');
            const chip = card ? (within(card).queryByTestId('rule-card-chip')?.textContent ?? '') : '';
            expect(chip).not.toMatch(/filler/i);
        });

        it('PO 2026-12-23: Clear delivery (Custom) scores only the newest sessions with measured fillers and says how many', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
            pickCustom(['clarity_score']);
            renderComponent({ sessionHistory: history });
            const card = screen.getByTestId('stat-card-clarity_score');
            // Newest 4: two measured ({um:2}, {um:1}); the `{}` and null takes are left out.
            expect(card).toHaveTextContent('Clear Delivery (legacy diagnostic) · last 4 sessions · 2 with measured fillers');
            expect(screen.getByTestId('stat-card-clarity_score-interpretation')).not.toHaveTextContent('—');
            expect(screen.getByTestId('stat-card-clarity_score-detail')).toHaveTextContent('Limited legacy score, not a fluency assessment.');
        });

        it('NEGATIVE CONTROL: no measured-filler session → Clear delivery shows "—" with the reason, never the inflated score', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
            pickCustom(['clarity_score']);
            const unmeasured = [5, 4, 3, 2].map((n) => row(n, 140, {}));    // clarity_score 95 each, fillers never counted
            renderComponent({ sessionHistory: unmeasured });
            expect(screen.getByTestId('stat-card-clarity_score-interpretation')).toHaveTextContent(/^—$/);
            expect(screen.getByTestId('stat-card-clarity_score-detail')).toHaveTextContent('Filler counts aren’t verified for these sessions, so Clear delivery can’t be scored.');
            expect(screen.getByTestId('stat-card-clarity_score')).not.toHaveTextContent('95');
        });

        it('criterion 6: Clear delivery never joins scores whose pace was measured in two ways, in the trend or the average, and says so', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
            pickCustom(['clarity_score'], ['clarity_trend']);
            const pauses = { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 2 };
            const scored = (n: number, clarity_score: number, span?: number) => ({ ...row(n, 140, { um: 1 }), clarity_score, pause_metrics: span ? { ...pauses, speechSpanSeconds: span } : pauses });
            const shown = (sessions: unknown[]) => {
                const view = renderComponent({ sessionHistory: sessions });
                const trend = screen.getByTestId('trend-row-clarity_trend');
                fireEvent.click(trend);
                const read = { trend: trend.textContent, average: screen.getByTestId('stat-card-clarity_score').textContent, note: screen.queryByTestId('clarity-pace-method-note')?.textContent ?? null };
                view.unmount();
                return read;
            };
            const LEFT_OUT = 'Left out: sessions whose pace and pauses were measured in a different way from your newest one.';
            const mixed = shown([scored(5, 80, 30), scored(4, 80, 30), scored(3, 80, 30), scored(2, 97)]);
            expect(mixed.trend).toContain('Steady at 80%');
            expect(mixed.average).toContain('80.0%');
            expect(mixed.average).toContain(LEFT_OUT);
            expect(mixed.note).toBe(LEFT_OUT);
            // CONTROL: all four measured one way are all counted, and nothing is said to be left out.
            const oneWay = shown([scored(5, 80), scored(4, 80), scored(3, 80), scored(2, 97)]);
            expect(oneWay.trend).toContain('Avg 84%');
            expect(oneWay.average).not.toContain('Left out');
            expect(oneWay.note).toBeNull();
        });

        it('fewer than two sessions: no rule card', () => {
            renderComponent({ sessionHistory: [history[0]] });
            expect(screen.queryByTestId('try-this-next')).toBeNull();
        });

        it('CASUALTY (CLI PM 6048239789): newest sessions with no measurable signal show no rule card, never "all on target"', () => {
            const unmeasured = [5, 4, 3].map((n) => ({
                id: `u${n}`, user_id: 'test-user', created_at: `2026-10-0${n}T10:00:00Z`, duration: 600,
                filler_counts: null, status: 'completed', product: 'open_mic',
                next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
            }));
            renderComponent({ sessionHistory: unmeasured });
            expect(screen.queryByTestId('try-this-next')).toBeNull();
            expect(screen.queryByText('Pace, fillers and clarity are all on target.')).toBeNull();
        });

        it('CASUALTY #1472: empty filler maps never yield "Pace, fillers and clarity are all on target"', () => {
            const smooth = { silencePercentage: 12, transitionPauses: 60, extendedPauses: 20, longestPause: 1.4 };
            const unverified = [row(5, 140, {}), row(4, 140, {}), row(3, 140, {})].map((r) => ({ ...r, pause_metrics: smooth }));
            renderComponent({ sessionHistory: unverified });
            expect(screen.queryByText('Pace, fillers and clarity are all on target.')).toBeNull();
        });

        it('every signal on target: the on-target sentence, no chip and no Practise button', () => {
            // 80 meaningful pauses in 10 minutes = 8 a minute (Smooth); 140 wpm; few OBSERVED fillers (#1472); clarity 95.
            const smooth = { silencePercentage: 12, transitionPauses: 60, extendedPauses: 20, longestPause: 1.4 };
            const steady = [row(5, 140, { um: 1 }), row(4, 140, { um: 1 }), row(3, 140, { um: 1 })].map((r) => ({ ...r, pause_metrics: smooth }));
            renderComponent({ sessionHistory: steady });
            const card = screen.getByTestId('try-this-next');
            expect(within(card).getByTestId('rule-card-window')).toHaveTextContent('From your last 3 sessions');
            expect(screen.getByTestId('try-this-next-action')).toHaveTextContent('Pace and fillers are on target.');
            // PO 2026-12-23: Clear delivery is not a recommendation signal, so the sentence never names it.
            expect(screen.getByTestId('try-this-next-action')).not.toHaveTextContent(/clarity|clear delivery/i);
            expect(within(card).queryByTestId('rule-card-chip')).toBeNull();
            expect(within(card).queryByRole('link', { name: /Practi[sc]e/ })).toBeNull();
        });
    });

    it.each([
        ['delivery_control', 'Speak Clearly'],
        // PO 2026-12-23: the retired Sound Confident choice resolves to Speak Clearly.
        ['sound_confident', 'Speak Clearly'],
        ['message_clarity', 'Speak Clearly'],
        ['habit_progress', 'Track Progress'],
        ['session_proof', 'Track Progress'],
        ['transcript_quality', 'Speak Clearly'],
        ['custom_toolkit', 'Custom'],
    ])('maps legacy analytics focus %s to %s without showing old primary labels', (legacyFocus, expectedLabel) => {
        localStorage.setItem(FOCUS_KEY_TEST_USER, legacyFocus);

        renderComponent({ sessionHistory: mockSessionHistory });

        expect(screen.getByTestId('progress-header-latest')).toHaveTextContent(`Working on ${expectedLabel}`);
        expect(screen.queryByRole('heading', { name: 'Delivery Control' })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Message Clarity' })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Habit Progress' })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Session Proof' })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Transcript Quality' })).not.toBeInTheDocument();
    });

    it('supports custom measurement when users want specific tools outside predefined groups', () => {
        localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
        pickCustom(['total_sessions', 'clarity_score'], ['clarity_trend', 'filler_words']);

        renderComponent({ sessionHistory: mockSessionHistory });

        expect(screen.getByTestId('progress-header-latest')).toHaveTextContent('Working on Custom');
        // #G4: the focus explanation boxes + "interpreted independently" subtitle are deleted.
        expect(screen.getByRole('button', { name: /choose stat cards/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /choose analysis tools/i })).toBeInTheDocument();
        // PO 2026-12-23 (#41): both choosers are raised outline buttons in one style; NEGATIVE CONTROL: not the old ghost style.
        for (const id of ['choose-stat-cards-button', 'choose-analysis-tools-button']) {
            expect(screen.getByTestId(id).className).toMatch(/shadow-md/);
            expect(screen.getByTestId(id).className).not.toMatch(/hover:bg-primary\/10/);
        }
        expect(screen.getByTestId('choose-analysis-tools-button')).toHaveAccessibleName('Choose Analysis Tools');
        expect(screen.getByTestId('stat-card-total_sessions')).toBeInTheDocument();
        expect(screen.getByTestId('stat-card-clarity_score')).toBeInTheDocument();
        expect(screen.queryByTestId('stat-card-speaking_pace')).not.toBeInTheDocument();
        // #1306: no customer STT-accuracy / by-engine comparison surface exists to select.
        expect(screen.queryByTestId('accuracy-comparison')).not.toBeInTheDocument();
    });

    it('#45: Compare shows the rows’ own pace, pauses/min and fillers/min; an unmeasured one says so, and Clarity is gone', () => {
        renderComponent({
            sessionHistory: [
                {
                    id: 'session-1',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    wpm: 111,
                    clarity_score: 77,
                    filler_counts: { um: 2 },
                    // #1306: persisted measurements are present, so the comparison legitimately shows real
                    // numbers (an absent metric would correctly gate to N/A).
                },
                {
                    id: 'session-2',
                    user_id: 'test-user',
                    created_at: '2023-01-02T10:00:00Z',
                    duration: 60,
                    total_words: 140,
                    wpm: 123,
                    clarity_score: 88,
                    filler_counts: { um: 1 },
                },
            ],
        });

        fireEvent.click(screen.getByRole('button', { name: 'Compare sessions' }));

        expect(screen.getByText('Session Comparison')).toBeInTheDocument();
        expect(screen.getAllByText('111').length).toBeGreaterThan(0);
        expect(screen.getAllByText('123').length).toBeGreaterThan(0);
        const dialog = within(screen.getByText('Session Comparison').closest('[role="dialog"]') as HTMLElement);
        expect(dialog.getByText('2.0')).toBeInTheDocument();
        expect(dialog.getAllByText('1.0')).toHaveLength(2); // its value and its change row
        expect(dialog.getAllByText('Not measured')).toHaveLength(3); // no pause evidence in either take, so no change either
        expect(dialog.queryByText(/clarity|77%|88%/i)).toBeNull();
    });

    it('Compare is one visible press, with no boxes to tick, and reads from the older take to the newer one', () => {
        const take = (id: string, day: string, wpm: number, um: number) => ({
            id, user_id: 'test-user', created_at: `2023-01-${day}T10:00:00Z`, duration: 60, total_words: wpm, wpm, clarity_score: 80, filler_counts: { um },
        });
        // Recent sessions lists the newest take first.
        renderComponent({ sessionHistory: [take('newer', '02', 123, 1), take('older', '01', 111, 4)] });
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(screen.getByTestId('compare-sessions')).toHaveTextContent('Pace 111 \u2192 123');
        expect(screen.getByTestId('compare-sessions')).toHaveTextContent('Fillers 4.0 \u2192 1.0 a minute');
        fireEvent.click(screen.getByRole('button', { name: 'Compare sessions' }));
        const shown = (screen.getByText('Session Comparison').closest('[role="dialog"]') as HTMLElement).textContent ?? '';
        expect(shown).toMatch(/Session 1.*111.*Session 2.*123/);
        expect(shown).toMatch(/1 Jan.*2 Jan/);
        // The change runs older to newer: 4 fillers a minute down to 1 is a fall, drawn as an improvement.
        const changes = screen.getAllByTestId('improvement-indicator');
        const fillers = changes[changes.length - 1];
        expect(fillers.querySelector('.lucide-arrow-down')).not.toBeNull();
        expect(fillers.className).toContain('text-status');
        expect(fillers).toHaveTextContent('75.0%');
    });

    it('PO 2026-12-27: Compare picks the newest session and the one before it in the same product; one session offers nothing', () => {
        const take = (id: string, day: string, wpm: number, product: string) => ({
            id, user_id: 'test-user', created_at: `2023-01-${day}T10:00:00Z`, duration: 60, total_words: wpm, wpm, clarity_score: 80, filler_counts: { um: 1 }, product,
        });
        const history = [take('n', '03', 123, 'focus_points'), take('m', '02', 90, 'open_mic'), take('o', '01', 111, 'focus_points')] as never;
        const { unmount } = render(<AnalyticsDashboard {...defaultProps} sessionHistory={history} />);
        expect(screen.getByTestId('compare-sessions')).toHaveTextContent('Pace 111 \u2192 123');
        fireEvent.click(screen.getByRole('button', { name: 'Compare sessions' }));
        expect(screen.getByTestId('compare-column-1')).toHaveTextContent(/Focus Points.*1 Jan/);
        expect(screen.getByTestId('compare-column-2')).toHaveTextContent(/Focus Points.*3 Jan/);
        unmount();
        render(<AnalyticsDashboard {...defaultProps} sessionHistory={[history[0]]} />);
        expect(screen.queryByTestId('compare-sessions')).toBeNull();
    });

    it('PO 2026-12-27: a finished count that found none says so as best effort; NC: a missing count claims neither', () => {
        const [base] = mockSessionHistory;
        const view = renderComponent({ sessionHistory: [{ ...base, filler_counts: { um: 0, uh: 0, ah: 0, you_know: 0 } }] });
        expect(screen.getByTestId('session-row-missing-session-1')).toHaveTextContent('0 fillers detected, best effort');
        expect(screen.getByTestId('session-row-fillers-session-1')).toHaveAttribute('data-state', 'measured');
        expect(Number(screen.getByTestId('session-row-fillers-session-1').getAttribute('data-value'))).toBe(0);
        view.unmount();
        for (const filler_counts of [null, {}]) {
            const missing = renderComponent({ sessionHistory: [{ ...base, filler_counts }] });
            expect(screen.getByTestId('session-row-missing-session-1')).toHaveTextContent('Filler count not verified for this take');
            expect(screen.getByTestId('session-row-missing-session-1')).not.toHaveTextContent(/0 fillers|fillers weren’t measured/i);
            expect(screen.getByTestId('session-row-fillers-session-1')).toHaveAttribute('data-state', 'unavailable');
            missing.unmount();
        }
    });

    it('does not double-count synthetic total filler rows in session detail metrics', () => {
        renderComponent({
            sessionId: 'session-1',
            sessionHistory: [
                {
                    id: 'session-1',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    wpm: 120,
                    clarity_score: 90,
                    filler_counts: { um: 2, like: 3 },
                },
            ],
        });

        // #1231/#1306: the headline is the TRUE-filler tier — um(2); "like"(3) is a discourse marker, excluded
        // by default. The flat filler_counts carries no synthetic `total`, so there is nothing to double-count.
        expect(screen.getByTestId('filler-count-value')).toHaveTextContent('2');
    });

    it('#1306: shows the stored filler count (no transcript exists to inflate it from)', () => {
        // The stored flat filler_counts is authoritative — there is no transcript to recount, so the headline
        // is exactly the stored true-filler count.
        renderComponent({
            sessionId: 'session-1',
            sessionHistory: [
                {
                    id: 'session-1',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    wpm: 120,
                    clarity_score: 90,
                    filler_counts: { um: 2 },
                },
            ],
        });

        expect(screen.getByTestId('filler-count-value')).toHaveTextContent('2');
    });

    describe('PO/Sam 2026-12-24: Clear Delivery on a saved session is a Custom-only legacy diagnostic', () => {
        const saved = [{
            id: 'session-1', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
            duration: 60, total_words: 120, wpm: 120, clarity_score: 90, filler_counts: { um: 2 },
        }];
        it.each([null, 'speak_clearly', 'track_progress'])('CASUALTY: focus %s shows pace and fillers, never Clear Delivery', (focus) => {
            if (focus) localStorage.setItem(FOCUS_KEY_TEST_USER, focus);
            renderComponent({ sessionId: 'session-1', sessionHistory: saved });
            expect(screen.getByTestId('stat-card-speaking_pace')).toBeInTheDocument();
            expect(screen.getByTestId('filler-count-value')).toHaveTextContent('2');
            expect(screen.queryByTestId('clarity-score-value')).toBeNull();
            expect(document.body.textContent ?? '').not.toMatch(/Clear Delivery/i);
        });
        it('Custom with the card picked shows it, labelled as a legacy diagnostic', () => {
            pickClearDelivery();
            renderComponent({ sessionId: 'session-1', sessionHistory: saved });
            expect(screen.getByTestId('clarity-score-value')).toHaveTextContent('Clear Delivery (legacy diagnostic)');
            expect(screen.getByTestId('clarity-score-value')).toHaveTextContent('90');
        });
        it('NEGATIVE CONTROL: Custom without the card picked does not show it', () => {
            localStorage.setItem(FOCUS_KEY_TEST_USER, 'custom');
            pickCustom(['speaking_pace']);
            renderComponent({ sessionId: 'session-1', sessionHistory: saved });
            expect(screen.queryByTestId('clarity-score-value')).toBeNull();
        });
    });

    it('PO 2026-12-26: only the page that shows a long transcript says coaching read its first part; the overview reads no transcript and says nothing', () => {
        const long = { ...mockSessionHistory[0], id: 'session-1', transcript_state: 'available', transcript: 'w'.repeat(8001) };
        const { unmount } = renderComponent({ sessionId: 'session-1', sessionHistory: [long] });
        expect(screen.getByTestId('saved-review')).toHaveAttribute('data-first-part-only', 'true');
        unmount();
        renderComponent({ sessionHistory: [long] });
        expect(screen.getByTestId('saved-review')).toHaveAttribute('data-first-part-only', 'undefined');
    });

    it('explains session detail metrics so users can understand the numbers', () => {
        pickClearDelivery();
        renderComponent({
            sessionId: 'session-1',
            sessionHistory: [
                {
                    id: 'session-1',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 30,
                    total_words: 60,
                    wpm: 120,
                    clarity_score: 93,
                    filler_counts: { um: 2 },
                },
            ],
        });

        expect(screen.getByTestId('stat-card-speaking_pace-explanation')).toHaveTextContent(/a little relaxed/i);
        expect(screen.getByTestId('clarity-score-value-explanation')).toHaveTextContent(/filler/i);
        expect(screen.getByTestId('filler-count-value-explanation')).toHaveTextContent(/captured words/i);
    });

    it('does not show a fake perfect clarity score when a saved session has no transcript or words', () => {
        pickClearDelivery();
        renderComponent({
            sessionId: 'empty-session',
            sessionHistory: [
                {
                    id: 'empty-session',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 30,
                    total_words: 0,
                    wpm: 0,
                    clarity_score: 100,
                    filler_counts: {},
                },
            ],
        });

        // #1045: unified vocabulary — the unscorable session says "Not enough data", not a bare "--".
        expect(screen.getByTestId('clarity-score-value')).toHaveTextContent(/not enough data/i);
        expect(screen.getByTestId('clarity-score-value-explanation')).toHaveTextContent(/cannot be scored/i);
    });

    it('#1306: a session with persisted clarity + words shows BOTH the value AND its explanation (metric-presence)', () => {
        pickClearDelivery();
        // There is no transcript_state to "withhold" an explanation on — a persisted metric renders its value
        // and its explanation together.
        renderComponent({
            sessionId: 'measured-session',
            sessionHistory: [
                {
                    id: 'measured-session',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    wpm: 120,
                    clarity_score: 88,
                    filler_counts: { um: 2 },
                    status: 'completed',
                    next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
                },
            ],
        });

        expect(screen.getByTestId('clarity-score-value')).toHaveTextContent(/88/);
        expect(screen.getByTestId('clarity-score-value-explanation')).toBeInTheDocument();
        expect(screen.getByTestId('filler-count-value')).toHaveTextContent('2');
    });

    it('shows saved recording mode metadata in the session detail view', () => {
        renderComponent({
            sessionId: 'session-1',
            sessionHistory: [
                {
                    id: 'session-1',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    engine: 'private',
                    engine_version: 'transformers-js-2.17',
                    model_name: 'whisper-tiny.en',
                    device_type: 'cpu',
                },
            ],
        });

        // item-8: user-facing copy shows ONLY the friendly mode (no model names); the exact
        // technical identity is preserved on data-* attributes for tests/telemetry.
        const engineMetadata = screen.getByTestId('session-engine-metadata');
        expect(engineMetadata).toHaveTextContent('Private');
        expect(engineMetadata).not.toHaveTextContent('whisper-tiny.en');
        expect(engineMetadata).toHaveAttribute('data-model', 'whisper-tiny.en');
        expect(engineMetadata).toHaveAttribute('data-engine-version', 'transformers-js-2.17');
        expect(engineMetadata).toHaveAttribute('data-device-type', 'cpu');
    });

    it('normalizes native metadata and hides placeholder details in detail view', () => {
        renderComponent({
            sessionId: 'native-session',
            sessionHistory: [
                {
                    id: 'native-session',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    engine: 'native',
                    engine_version: 'unknown',
                    model_name: 'unknown',
                    device_type: 'unknown',
                },
            ],
        });

        expect(screen.getByTestId('session-engine-metadata')).toHaveTextContent('Legacy recording');
    });

    it('#1306: session detail renders NO transcript pane and NO transcript-quality caveat — and the saved review leads', () => {
        renderComponent({
            sessionId: 'native-session',
            sessionHistory: [
                {
                    id: 'native-session', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
                    duration: 60, total_words: 6, engine: 'native', clarity_score: 80,
                    filler_counts: { um: 1 }, status: 'completed',
                    next_action_signal: { reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1' },
                },
            ],
        });

        // #1306 Step 3: this row carries NO transcript_state, so it fails closed to not_captured — the
        // superseded "no transcript is ever stored" contract is gone, but a stateless row still shows
        // no text. The quality caveat remains retired.
        expect(screen.queryByTestId('session-detail-transcript')).not.toBeInTheDocument();
        // A row carrying NO transcript_state is unknown, not proven empty — so the honest surface is
        // "could not be loaded", never "no transcript was captured".
        expect(screen.getByTestId('session-detail-transcript-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('session-detail-transcript-not_captured')).not.toBeInTheDocument();
        expect(screen.queryByTestId('session-detail-quality-caveat')).not.toBeInTheDocument();
        // #1258 G20: the saved review is the FIRST block and owns the one next action; the signal's generic copy is
        // no longer shown beside it. Metrics still render.
        const review = screen.getByTestId('saved-review');
        expect(review).toHaveAttribute('data-session', 'native-session');
        // #1535 Codex P2 r4112111970: no ordinal on the detail route (the prop holds only this session) — the date alone.
        expect(review.getAttribute('data-label')).not.toMatch(/Session \d/);
        const detail = review.parentElement!;
        expect(detail.firstElementChild).toBe(review);
        expect(screen.queryByTestId('session-detail-next-action')).not.toBeInTheDocument();
        expect(screen.queryByTestId('session-next-action-title')).not.toBeInTheDocument();
        expect(screen.getByTestId('filler-count-value')).toHaveTextContent('1');
    });

    it('#1306: an incomplete/empty session renders no transcript panel and no caveat (nothing to leak)', () => {
        renderComponent({
            sessionId: 'placeholder-session',
            sessionHistory: [
                {
                    id: 'placeholder-session', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
                    duration: 5, total_words: 0, engine: 'native', status: 'failed',
                },
            ],
        });

        expect(screen.queryByTestId('session-detail-transcript')).not.toBeInTheDocument();
        expect(screen.queryByTestId('session-detail-quality-caveat')).not.toBeInTheDocument();
    });

    it('shows PDF export in saved session detail without script upload controls', () => {
        renderComponent({
            sessionId: 'free-session',
            profile: { ...mockProfile, subscription_status: 'free' },
            sessionHistory: [
                {
                    id: 'free-session',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    wpm: 120,
                    clarity_score: 90,
                    filler_counts: { um: 1 },
                },
            ],
        });

        expect(screen.getByRole('button', { name: /export pdf/i })).toBeInTheDocument();
        expect(screen.queryByTestId('upload-ground-truth-btn')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /upload script|update script/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/reference script/i)).not.toBeInTheDocument();
    });

    it('does not clutter Recent-session rows with a per-row engine/PRIVATE badge (#G4 chunk 3)', () => {
        renderComponent({
            sessionHistory: [
                {
                    id: 'cloud-session',
                    user_id: 'test-user',
                    created_at: '2023-01-01T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    engine: 'cloud',
                },
                {
                    id: 'native-session',
                    user_id: 'test-user',
                    created_at: '2023-01-02T10:00:00Z',
                    duration: 60,
                    total_words: 120,
                    engine: 'native',
                },
            ],
        });

        // #G4 chunk 3: the per-row engine/PRIVATE badge is gone (the section footer carries the privacy
        // promise). Recording mode still lives on the session detail view.
        expect(screen.queryByTestId('session-engine-badge-cloud-session')).toBeNull();
        expect(screen.queryByTestId('session-engine-badge-native-session')).toBeNull();
    });

    describe('older saved sessions', () => {
        const history = Array.from({ length: 20 }, (_, index) => ({ ...mockSessionHistory[0], id: `older-${index}`, created_at: new Date(Date.UTC(2026, 11, 29 - index)).toISOString() }));
        it('keeps the two most recent by default and exposes older loaded rows and their actual links', async () => {
            renderComponent({ sessionHistory: history, allTime: { status: 'complete', stats: { ...mockStats, totalSessions: 20 } } });
            const toggle = screen.getByTestId('show-older-sessions');
            expect(toggle).toHaveAttribute('aria-expanded', 'false');
            expect(screen.queryByTestId('older-session-history-list')).not.toBeInTheDocument();
            expect(within(screen.getByTestId(TEST_IDS.SESSION_HISTORY_LIST)).getAllByText('Open')).toHaveLength(2);
            fireEvent.click(toggle);
            const olderList = screen.getByTestId('older-session-history-list');
            expect(within(olderList).getAllByText('Open')).toHaveLength(18);
            expect(within(olderList).getByTestId('open-session-detail-older-19')).toHaveAttribute('href', '/progress/older-19');
            expect(olderHistoryRead).not.toHaveBeenCalled();
            fireEvent.click(toggle);
            expect(screen.queryByTestId('older-session-history-list')).not.toBeInTheDocument();
        });
        it('reads the next bounded owner page only when requested and exposes its linked rows', async () => {
            olderHistoryRead.mockReset().mockResolvedValue([{ ...history[0], id: 'page-two' }]);
            renderComponent({ sessionHistory: history, allTime: { status: 'complete', stats: { ...mockStats, totalSessions: 21 } } });
            fireEvent.click(screen.getByTestId('show-older-sessions'));
            fireEvent.click(screen.getByRole('button', { name: 'More older sessions' }));
            expect(await screen.findByTestId('open-session-detail-page-two')).toHaveAttribute('href', '/progress/page-two');
            expect(olderHistoryRead).toHaveBeenCalledWith('test-user', { limit: 20, offset: 20 });
            expect(screen.queryByRole('button', { name: 'More older sessions' })).not.toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Newer sessions' }));
            expect(screen.getByTestId('open-session-detail-older-19')).toBeInTheDocument();
        });
        it('does not display a foreign row or pretend a failed read is an empty history', async () => {
            olderHistoryRead.mockReset().mockResolvedValue([{ ...history[0], id: 'foreign', user_id: 'other-owner' }]);
            renderComponent({ sessionHistory: history, allTime: { status: 'complete', stats: { ...mockStats, totalSessions: 21 } } });
            fireEvent.click(screen.getByTestId('show-older-sessions'));
            fireEvent.click(screen.getByRole('button', { name: 'More older sessions' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load older sessions');
            expect(screen.queryByTestId('open-session-detail-foreign')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        });
    });

    it('shows an explicit open-session link on each history item so testers can verify saved sessions', () => {
        renderComponent({ sessionHistory: mockSessionHistory });

        const openLink = screen.getByTestId('open-session-detail-session-1');
        expect(openLink).toHaveTextContent('Open');

        expect(openLink).toHaveAttribute('href', '/progress/session-1');
    });

    it('#1548: the overview\'s latest review links "Open this session" to the canonical /progress route of that same session', () => {
        renderComponent({ sessionHistory: mockSessionHistory });

        const review = screen.getByTestId('saved-review');
        const sessionId = review.getAttribute('data-session');
        expect(sessionId).toBeTruthy();
        expect(review).toHaveAttribute('data-footer-label', 'Open this session');
        expect(review).toHaveAttribute('data-footer-to', `/progress/${sessionId}`);
    });

    // #1306 metrics-only: there is NO transcript pane and NO transcript_state to honor. The session detail
    // renders persisted measurements and exactly one durable next action; nothing recomputes from text.
    describe('#1306 session-detail is metrics-only (no transcript surface)', () => {
        // #1573: a PDF is bound to the signed-in owner (AuthProvider applies it before any authenticated surface renders).
        beforeEach(() => {
            setCurrentLogin('test-user', 1_790_000_000_000);
            sessionDetailRead.mockReset().mockResolvedValue(detailSession({})[0]);
        });
        afterEach(() => setCurrentLogin(null, null));

        const completedSignal = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
        const detailSession = (over: Record<string, unknown>) => ([{
            id: 'sx', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
            duration: 600, total_words: 1200, wpm: 120, clarity_score: 85,
            filler_counts: { um: 5 }, status: 'completed', next_action_signal: completedSignal, ...over,
        }]);

        it('renders persisted measurements and never a transcript pane or an AI/text action', () => {
            renderComponent({ sessionId: 'sx', sessionHistory: detailSession({}) });
            expect(screen.queryByTestId('session-detail-transcript')).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: /Get Suggestions/i })).not.toBeInTheDocument();
            // Measurements remain visible.
            expect(screen.getAllByText('Speaking Pace').length).toBeGreaterThan(0);
            expect(screen.getByTestId('filler-count-value')).toHaveTextContent('5');
        });

        // #1258 (PM RETURN, #1535 cycle 1): `session_pdf_downloaded` names a SUCCESS. It is sent only after the PDF was
        // actually handed to the browser (the generator resolves true) — never before generation, never on a failed
        // generation (resolves false; the toast already tells the person) and never on a rejection. Exactly one event,
        // carrying only its closed-enum surface.
        // #1258 D9: one responsive row replaced the separate mobile block, so the list has ONE surface (`history_list`).
        type Surface = 'history_list' | 'session_detail';
        const press: Record<Surface, () => void> = {
            history_list: () => fireEvent.click(screen.getByTestId('download-pdf-btn-sx')),
            session_detail: () => fireEvent.click(screen.getByRole('button', { name: /Export PDF/i })),
        };
        const renderFor = (surface: Surface) => surface === 'session_detail'
            ? renderComponent({ sessionId: 'sx', sessionHistory: detailSession({}) })
            : renderComponent({ sessionHistory: detailSession({}) });
        const outcomes = [
            ['saved (resolves true)', () => Promise.resolve(true), 1],
            ['failed inside the generator (resolves false)', () => Promise.resolve(false), 0],
            ['rejected', () => Promise.reject(new Error('boom')), 0],
        ] as const;

        for (const surface of ['history_list', 'session_detail'] as const) {
            for (const [label, result, events] of outcomes) {
                it(`#1258: PDF from ${surface}, ${label} → ${events} session_pdf_downloaded`, async () => {
                    const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                    let settle!: () => void;
                    const gate = new Promise<void>((resolve) => { settle = resolve; });
                    vi.mocked(generateSessionPdf).mockReset().mockImplementation(() => gate.then(result) as Promise<boolean>);
                    pdfDownloaded.mockReset();
                    renderFor(surface);
                    press[surface]();
                    await vi.waitFor(() => expect(generateSessionPdf).toHaveBeenCalledTimes(1));
                    // Nothing is reported while the PDF is still being generated.
                    expect(pdfDownloaded).not.toHaveBeenCalled();
                    settle();
                    await vi.waitFor(() => expect(vi.mocked(generateSessionPdf).mock.results[0]).toBeDefined());
                    await new Promise((resolve) => setTimeout(resolve, 0));
                    // Exactly `events` success events, each carrying only its closed-enum surface.
                    expect(pdfDownloaded.mock.calls).toEqual(Array.from({ length: events }, () => [surface]));
                });
            }
        }

        // #1258 (RWT run 36955422629): the list row is the metrics-only LIST select and never carries `transcript`, so a
        // PDF downloaded from the list had no transcript page. A list download builds the PDF from THIS session's detail
        // row; a failed detail read reports an error and produces no incomplete PDF; the detail surface reads nothing.
        for (const surface of ['history_list'] as const) {
            it(`#1258: a PDF from ${surface} is built from this session's detail row, which carries the transcript`, async () => {
                const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                const detail = { ...detailSession({})[0], transcript_state: 'available', transcript: 'the saved words' };
                sessionDetailRead.mockReset().mockResolvedValue(detail);
                renderFor(surface);
                press[surface]();
                await vi.waitFor(() => expect(generateSessionPdf).toHaveBeenCalledTimes(1));
                expect(sessionDetailRead.mock.calls).toEqual([['sx']]);
                expect(vi.mocked(generateSessionPdf).mock.calls[0][0]).toBe(detail);
            });

            it.each(['reject', 'missing', 'wrong-session'] as const)(`#1258: a %s detail read on ${surface} reports an error and does not download`, async (outcome) => {
                const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                pdfDownloaded.mockReset();
                const errorToast = vi.spyOn(toast, 'error');
                try {
                    if (outcome === 'reject') sessionDetailRead.mockReset().mockRejectedValue(new Error('Unable to load this session.'));
                    else sessionDetailRead.mockReset().mockResolvedValue(outcome === 'missing' ? null : detailSession({ id: 'other-session' })[0]);
                    renderFor(surface);
                    press[surface]();
                    await vi.waitFor(() => expect(errorToast).toHaveBeenCalledWith('Unable to load this session report. Please try again.'));
                    expect(generateSessionPdf).not.toHaveBeenCalled();
                    expect(pdfDownloaded).not.toHaveBeenCalled();
                } finally { errorToast.mockRestore(); }
            });
        }

        it('reads the exact Focus take coverage for the export, including a deliberate not-saved result', async () => {
            const { generateSessionPdf } = await import('../../lib/pdfGenerator');
            vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
            const detail = detailSession({ product: 'focus_points' })[0];
            sessionDetailRead.mockReset().mockResolvedValue(detail);
            const coverage = { kind: 'none' };
            focusPdfRead.mockReset().mockResolvedValue(coverage);
            renderFor('history_list');
            press.history_list();
            await vi.waitFor(() => expect(generateSessionPdf).toHaveBeenCalledTimes(1));
            expect(focusPdfRead).toHaveBeenCalledWith('sx');
            expect(vi.mocked(generateSessionPdf).mock.calls[0][5]).toBe(coverage);
        });
        it('refuses a Focus export if its saved coverage cannot be read', async () => {
            const { generateSessionPdf } = await import('../../lib/pdfGenerator');
            vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
            sessionDetailRead.mockReset().mockResolvedValue(detailSession({ product: 'focus_points' })[0]);
            focusPdfRead.mockReset().mockResolvedValue({ kind: 'error' });
            const errorToast = vi.spyOn(toast, 'error');
            try {
                renderFor('history_list');
                press.history_list();
                await vi.waitFor(() => expect(errorToast).toHaveBeenCalledWith('Unable to load this session report. Please try again.'));
                expect(generateSessionPdf).not.toHaveBeenCalled();
            } finally { errorToast.mockRestore(); }
        });

        // #1573 Codex P1 (review 5460913397): a list PDF is bound to the login that started it. Its detail read can finish
        // after a sign-out or account switch; then nothing is generated (no old-account transcript or metrics PDF) and
        // nothing is reported — whether the read resolved or failed.
        describe('#1573: a list PDF never completes for a login other than the one that started it', () => {
            afterEach(() => setCurrentLogin(null, null));
            const startDeferred = async (outcome: 'resolve' | 'reject', after: () => void) => {
                const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                pdfDownloaded.mockReset();
                const row = detailSession({})[0];
                // The starting login owns the row, exactly as in the app (the list is RLS-scoped to the signed-in user).
                setCurrentLogin(String(row.user_id ?? 'owner-a'), 1_790_000_000_000);
                let settle!: () => void;
                const detail = { ...row, transcript_state: 'available', transcript: 'account A words' };
                sessionDetailRead.mockReset().mockReturnValue(new Promise((resolve, reject) => {
                    settle = () => (outcome === 'resolve' ? resolve(detail) : reject(new Error('read failed')));
                }));
                renderFor('history_list');
                press.history_list();
                await vi.waitFor(() => expect(sessionDetailRead).toHaveBeenCalledTimes(1));
                after();     // the identity changes while the read is in flight
                settle();
                await new Promise((resolve) => setTimeout(resolve, 0));
                await new Promise((resolve) => setTimeout(resolve, 0));
                return generateSessionPdf;
            };
            for (const outcome of ['resolve', 'reject'] as const) {
                it(`CASUALTY: an account switch during the detail read (${outcome}) generates and reports nothing`, async () => {
                    const generate = await startDeferred(outcome, () => setCurrentLogin('owner-b', 1_790_000_000_500));
                    expect(generate).not.toHaveBeenCalled();
                    expect(pdfDownloaded).not.toHaveBeenCalled();
                });
                it(`CASUALTY: a sign-out during the detail read (${outcome}) generates and reports nothing`, async () => {
                    const generate = await startDeferred(outcome, () => setCurrentLogin(null, null));
                    expect(generate).not.toHaveBeenCalled();
                    expect(pdfDownloaded).not.toHaveBeenCalled();
                });
            }
            // Codex P1 4223017340 (Browser PM 6067207123): an owner whose session has no valid `last_sign_in_at` still binds
            // — a sign-out OR an account switch during the deferred detail read (resolved or rejected) yields no PDF, no event.
            for (const outcome of ['resolve', 'reject'] as const) {
                for (const [change, apply] of [
                    ['sign-out', () => setCurrentLogin(null, null)],
                    ['account switch', () => setCurrentLogin('other-user', null)],
                ] as const) {
                    it(`CASUALTY: no sign-in time, ${change} during the detail read (${outcome}) → no PDF, no event`, async () => {
                        const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                        vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                        pdfDownloaded.mockReset();
                        const row = detailSession({})[0];
                        setCurrentLogin(String(row.user_id), null);          // last_sign_in_at absent: owner known, no LoginIdentity
                        let settle!: () => void;
                        sessionDetailRead.mockReset().mockReturnValue(new Promise((resolve, reject) => {
                            settle = () => (outcome === 'resolve' ? resolve({ ...row, transcript: 'account A words' }) : reject(new Error('read failed')));
                        }));
                        renderFor('history_list');
                        press.history_list();
                        await vi.waitFor(() => expect(sessionDetailRead).toHaveBeenCalledTimes(1));
                        apply();
                        settle();
                        await new Promise((resolve) => setTimeout(resolve, 0));
                        await new Promise((resolve) => setTimeout(resolve, 0));
                        expect(generateSessionPdf).not.toHaveBeenCalled();
                        expect(pdfDownloaded).not.toHaveBeenCalled();
                    });
                }
            }
            it('CONTROL: an owner without a sign-in time and no identity change still downloads', async () => {
                const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                const row = detailSession({})[0];
                setCurrentLogin(String(row.user_id), null);
                sessionDetailRead.mockReset().mockResolvedValue({ ...row, transcript: 'the saved words' });
                renderFor('history_list');
                press.history_list();
                await vi.waitFor(() => expect(generateSessionPdf).toHaveBeenCalledTimes(1));
            });
            it('CASUALTY: with no signed-in owner at the start, nothing is read or generated (fail closed)', async () => {
                const { generateSessionPdf } = await import('../../lib/pdfGenerator');
                vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
                sessionDetailRead.mockReset().mockResolvedValue(null);
                renderFor('history_list');
                setCurrentLogin(null, null);
                press.history_list();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(sessionDetailRead).not.toHaveBeenCalled();
                expect(generateSessionPdf).not.toHaveBeenCalled();
            });
            it('CONTROL: the same login still downloads, with a guard bound to that login', async () => {
                const generate = await startDeferred('resolve', () => undefined);
                expect(generate).toHaveBeenCalledTimes(1);
                const guard = vi.mocked(generate).mock.calls[0][4] as (() => boolean) | undefined;
                expect(guard?.()).toBe(true);
                setCurrentLogin('owner-b', 1_790_000_000_500);
                expect(guard?.()).toBe(false);
            });
        });

        it('#1258: a PDF from the session detail uses the detail row it already holds — no second read', async () => {
            const { generateSessionPdf } = await import('../../lib/pdfGenerator');
            vi.mocked(generateSessionPdf).mockReset().mockResolvedValue(true);
            sessionDetailRead.mockReset();
            renderFor('session_detail');
            press.session_detail();
            await vi.waitFor(() => expect(generateSessionPdf).toHaveBeenCalledTimes(1));
            expect(sessionDetailRead).not.toHaveBeenCalled();
        });

        it('CASUALTY (#1535 Codex P2 r4112111970): a LATER saved session opened on its detail never reads "Session 1" — the exact label is its date', () => {
            // useAnalytics passes ONLY the opened session on /analytics/:id, so its index is always 0.
            renderComponent({ sessionId: 'sx', sessionHistory: detailSession({ created_at: '2026-09-24T10:00:00Z' }) });
            const label = screen.getByTestId('saved-review').getAttribute('data-label');
            const date = new Date('2026-09-24T10:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
            expect(label).toBe(date); // e.g. "24 Sept" — the date alone
            expect(label).not.toMatch(/Session \d/);
        });

        it('a completed session with a valid next action: the saved review owns it, and no integrity error shows', () => {
            renderComponent({ sessionId: 'sx', sessionHistory: detailSession({}) });
            expect(screen.getAllByTestId('saved-review')).toHaveLength(1);
            expect(screen.queryByTestId('session-next-action-title')).not.toBeInTheDocument();
            expect(screen.queryByTestId('session-next-action-integrity-error')).not.toBeInTheDocument();
            expect(screen.queryByTestId('session-next-action-none')).not.toBeInTheDocument();
        });

        it('a completed session MISSING its next action renders a data-integrity failure, not a friendly empty state', () => {
            renderComponent({ sessionId: 'sx', sessionHistory: detailSession({ next_action_signal: undefined }) });
            expect(screen.getByTestId('session-next-action-integrity-error')).toBeInTheDocument();
            expect(screen.queryByTestId('session-next-action-none')).not.toBeInTheDocument();
            expect(screen.queryByTestId('session-next-action-title')).not.toBeInTheDocument();
        });

        it('a measured-zero session ({} filler, no words) shows Not enough data, never a sentinel zero', () => {
            renderComponent({
                sessionId: 'sx',
                sessionHistory: [{
                    id: 'sx', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
                    duration: 600, total_words: 0, filler_counts: {},
                }],
            });
            // The Speaking Pace tile reads "Not enough data", not a sentinel zero.
            expect(screen.getAllByText(/Not enough data/i).length).toBeGreaterThan(0);
            const paceCard = screen.getByTestId(TEST_IDS.STAT_CARD_SPEAKING_PACE);
            expect(paceCard.textContent).toContain('Not enough data');
            expect(paceCard.textContent).not.toMatch(/\b0\s*WPM\b/);
        });
    });

    it('#1306 a history item with unmeasured pace (NULL total_words) shows a dash, never a sentinel zero', () => {
        renderComponent({
            sessionHistory: [{
                id: 'nc-1', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
                duration: 600, total_words: 0, filler_counts: {},
            }],
        });
        const row = screen.getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-nc-1`);
        // #1258 D9: unmeasured reads "—" beside its label; a measured zero would read "0".
        expect(row.textContent).toContain('Pace (wpm)—');
        expect(row.textContent).not.toMatch(/Pace \(wpm\)0|\b0\s*WPM\b/);
    });

    // ---------------------------------------------------------------------------------------------
    // #1306 Step 3 subtask C — the review surface renders from the SERVER's transcript_state.
    // All three honest states, plus malformed contradictions that must fail closed.
    // ---------------------------------------------------------------------------------------------
    describe('session detail transcript states', () => {
        const MARKER = 'DASHBOARD-TRANSCRIPT-CANARY-4b7e19';
        const detailRow = (over: Record<string, unknown>) => ({
            id: 'detail-session', user_id: 'test-user', created_at: '2023-01-01T10:00:00Z',
            duration: 60, total_words: 6, engine: 'private', clarity_score: 80,
            filler_counts: { um: 1 }, status: 'completed',
            next_action_signal: { reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1' },
            ...over,
        });
        const renderDetail = (over: Record<string, unknown>) =>
            renderComponent({ sessionId: 'detail-session', sessionHistory: [detailRow(over)] });

        it('available WITH text renders the transcript', () => {
            renderDetail({ transcript_state: 'available', transcript: `spoken ${MARKER} words` });
            expect(screen.getByTestId('session-detail-transcript')).toHaveTextContent(MARKER);
        });

        it('available WITHOUT usable text shows an honest gap, never a blank transcript pane', () => {
            renderDetail({ transcript_state: 'available', transcript: '   ' });
            expect(screen.queryByTestId('session-detail-transcript')).not.toBeInTheDocument();
            expect(screen.getByTestId('session-detail-transcript-unavailable')).toBeInTheDocument();
        });

        it('expired shows the retention explanation and keeps metrics visible', () => {
            renderDetail({ transcript_state: 'expired', transcript: null });
            expect(screen.getByTestId('session-detail-transcript-expired')).toBeInTheDocument();
            // Metrics survive expiry — that is the whole point of newest-one retention.
            expect(screen.getByTestId('filler-count-value')).toHaveTextContent('1');
        });

        it('not_captured is distinct from expired — different states, different copy', () => {
            renderDetail({ transcript_state: 'not_captured', transcript: null });
            expect(screen.getByTestId('session-detail-transcript-not_captured')).toBeInTheDocument();
            expect(screen.queryByTestId('session-detail-transcript-expired')).not.toBeInTheDocument();
        });

        it.each([
            ['expired', 'expired'],
            ['not_captured', 'not_captured'],
        ])('MALFORMED: %s while still carrying text suppresses the text', (_l, state) => {
            // A contradictory row must not leak content past its retention window.
            renderDetail({ transcript_state: state, transcript: `spoken ${MARKER} words` });
            expect(screen.queryByTestId('session-detail-transcript')).not.toBeInTheDocument();
            expect(document.body.textContent ?? '').not.toContain(MARKER);
        });

        it('MALFORMED: an unknown state suppresses text and reports it as unavailable', () => {
            renderDetail({ transcript_state: 'something_new', transcript: `spoken ${MARKER} words` });
            expect(document.body.textContent ?? '').not.toContain(MARKER);
            expect(screen.getByTestId('session-detail-transcript-unavailable')).toBeInTheDocument();
            // Never claim "not captured" on a state we do not recognise.
            expect(screen.queryByTestId('session-detail-transcript-not_captured')).not.toBeInTheDocument();
        });

        it('never infers availability from text presence alone', () => {
            // Decisive: identical text, no state → no render.
            renderDetail({ transcript: `spoken ${MARKER} words` });
            expect(document.body.textContent ?? '').not.toContain(MARKER);
            expect(screen.getByTestId('session-detail-transcript-unavailable')).toBeInTheDocument();
        });

        it('copy is position-neutral — never claims the metrics are "below"', () => {
            renderDetail({ transcript_state: 'expired', transcript: null });
            const panel = screen.getByTestId('session-detail-transcript-expired');
            expect(panel).toHaveTextContent('session metrics are unaffected');
            expect(panel.textContent ?? '').not.toContain('below');
        });
    });

    describe('J5.c (PO, Dec 7 22:59Z): a take saved after its tab closed is in History as interrupted, never in Progress', () => {
        const interruptedTakes = [{
            id: 'take-left', created_at: '2026-12-07T22:00:00Z',
            metrics: { duration_seconds: 42, total_words: 61, wpm: 87.4, clarity_score: 90, filler_counts: { um: 2 }, pause_metrics: {} },
        }];

        it('shows under Recent sessions, labelled, with its partial numbers and nothing to open, compare, download or coach', () => {
            renderComponent({ sessionHistory: mockSessionHistory, interruptedTakes });
            const row = screen.getByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`);
            expect(within(screen.getByTestId(TEST_IDS.INTERRUPTED_TAKE_LIST)).getAllByTestId(/^interrupted-take-item-/)).toHaveLength(1);
            expect(row).toHaveTextContent('Interrupted');
            expect(row).toHaveTextContent('0:42');
            expect(row).toHaveTextContent('61 words · 87 wpm');
            expect(row).toHaveTextContent('doesn’t count toward Progress, comparisons or coaching');
            // Sam, Dec 8: say it was recovered only through its last checkpoint, with no transcript.
            expect(row).toHaveTextContent('recovered only through its last checkpoint, with no transcript');
            expect(row.textContent ?? '').not.toMatch(/last few seconds|saved in full|complete/i);
            expect(within(row).queryAllByRole('button')).toHaveLength(0);
            expect(within(row).queryAllByRole('checkbox')).toHaveLength(0);
            expect(within(row).queryAllByRole('link')).toHaveLength(0);
            const recent = screen.getByTestId(TEST_IDS.SESSION_HISTORY_LIST);
            expect(within(recent).queryByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`)).toBeNull();
            expect(within(recent).getByTestId(`${TEST_IDS.SESSION_HISTORY_ITEM}-session-1`)).toBeInTheDocument();
        });

        it('changes nothing in Progress: header, totals and cards read the same with or without it', () => {
            const props = { sessionHistory: mockSessionHistory, firstSessionAt: '2026-09-01T10:00:00Z' };
            const without = renderComponent(props);
            const progress = () => [screen.queryByTestId('progress-header-line')?.textContent ?? '',
                ...screen.queryAllByTestId(/^stat-card-/).map((el) => el.textContent ?? '')];
            const before = progress();
            without.unmount();
            renderComponent({ ...props, interruptedTakes });
            expect(progress()).toEqual(before);
        });

        it('with no saved session yet, trends still wait for one, and the interrupted take is still listed', () => {
            renderComponent({ sessionHistory: [], interruptedTakes });
            expect(screen.getByTestId(TEST_IDS.ANALYTICS_EMPTY_STATE)).toHaveTextContent('Your trends start after one saved session');
            expect(screen.getByTestId(`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-take-left`)).toBeInTheDocument();
        });

        it('the reopened page\'s notice says it was recovered only through its last checkpoint, with no transcript', () => {
            expect(closedTabSavedNotice({ count: 1, durationSeconds: 42 })).toBe(
                'Your last take ended before it was saved, so we recovered it only through its last checkpoint (0:42), with no transcript. '
                + 'It’s in History as interrupted and doesn’t count toward Progress, comparisons or coaching.');
            expect(closedTabSavedNotice({ count: 3, durationSeconds: 42 })).toBe(
                '3 takes ended before they were saved, so we recovered each only through its last checkpoint, with no transcript. '
                + 'They’re in History as interrupted and don’t count toward Progress, comparisons or coaching.');
        });

        it('none: no interrupted section at all', () => {
            renderComponent({ sessionHistory: mockSessionHistory });
            expect(screen.queryByTestId(TEST_IDS.INTERRUPTED_TAKE_LIST)).toBeNull();
        });
    });
});
