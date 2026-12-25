/**
 * #1472 — Goals never present a partial page or a failed summary as this week's count or the all-time clarity average.
 */
import { render, screen } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { GoalsSection } from '../GoalsSection';
import { useAnalytics } from '@/hooks/useAnalytics';
import { useGoals } from '@/hooks/useGoals';

vi.mock('@/hooks/useAnalytics', () => ({ useAnalytics: vi.fn() }));
vi.mock('@/hooks/useGoals', () => ({ useGoals: vi.fn() }));

const stats = {
    totalSessions: 21, totalPracticeTime: 30, totalPracticeTimeSeconds: 1800, averageSessionLength: null,
    averageSessionLengthSeconds: null, averageWPM: 120, avgFillerWordsPerMin: null, avgClarity: 88, avgPausesPerMin: null, chartData: [],
};

describe('GoalsSection (#1472 availability)', () => {
    beforeEach(() => {
        (useGoals as Mock).mockReturnValue({ goals: { weeklyGoal: 5, clarityGoal: 80 }, setGoals: vi.fn() });
    });

    it('shows a safe goal-sync warning rather than masking the permission error', () => {
        (useGoals as Mock).mockReturnValue({ goals: { weeklyGoal: 5, clarityGoal: 80 }, setGoals: vi.fn(),
            syncError: new Error('permission denied: private diagnostic text') });
        (useAnalytics as Mock).mockReturnValue({
            weekly: { status: 'complete', count: 6, activity: [] }, allTime: { status: 'complete', stats }, loading: false, error: null,
        });
        render(<GoalsSection />);
        expect(screen.getByRole('status')).toHaveTextContent('Account goal sync is unavailable. Showing local goals or defaults.');
        expect(screen.queryByText(/private diagnostic text/)).toBeNull();
    });

    it('unavailable week: em dash, no bar, no 0 sessions, and an honest message', () => {
        (useAnalytics as Mock).mockReturnValue({
            weekly: { status: 'unavailable' }, allTime: { status: 'unavailable', reason: 'summary_failed' }, loading: false, error: null,
        });
        render(<GoalsSection />);
        expect(screen.getByTestId('weekly-sessions-value').textContent).toMatch(/^—/);
        expect(screen.getByTestId('goals-section').textContent).not.toMatch(/^0 /);
        expect(screen.getByText("Your weekly progress can't load right now.")).toBeInTheDocument();
        expect(screen.queryAllByTestId('goal-actual-fill-track')).toHaveLength(0);
    });

    it('a failed recent history does not hide the weekly goal the complete weekly aggregate can answer', () => {
        (useAnalytics as Mock).mockReturnValue({
            weekly: { status: 'complete', count: 6, activity: [] }, allTime: { status: 'complete', stats }, loading: false, error: new Error('history failed'),
        });
        render(<GoalsSection />);
        expect(screen.queryByText('Could not load goals.')).toBeNull();
        expect(screen.getByTestId('weekly-sessions-value').textContent).toMatch(/^6/);
    });

    describe('PO 2026-12-23: weekly goal + Session improvement, no Clear delivery goal', () => {
        const complete = (count: number) => (useAnalytics as Mock).mockReturnValue({
            weekly: { status: 'complete', count, activity: [] }, allTime: { status: 'complete', stats }, loading: false, error: null,
        });

        it('shows the real weekly count, the session score and its points', () => {
            complete(6);
            render(<GoalsSection improvement={{ status: 'comparison', score: 50, average: 48, points: 2, earlierTakes: 2, skipped: 0, firstSession: false } as never} />);
            expect(screen.getByTestId('weekly-sessions-value').textContent).toMatch(/^6/);
            expect(screen.getByText("You've reached your weekly goal. Nice work.")).toBeInTheDocument();
            expect(screen.getByTestId('goals-improvement-value')).toHaveTextContent('50 / 100');
            // the read-out names what the score is set against and how many sessions that average uses.
            expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent(
                '+2 pts vs. your recent average (48). Your recent average uses your 2 earlier matching sessions.');
            // NEGATIVE CONTROL: points, never a percentage.
            expect(screen.getByTestId('goals-improvement').textContent).not.toMatch(/%/);
        });

        it('#49: the bar is full exactly at the goal, with no unexplained marker', () => {
            for (const [count, width] of [[2, '40%'], [5, '100%'], [6, '100%']] as const) {
                complete(count);
                const { unmount } = render(<GoalsSection improvement={{ status: 'baseline', score: 40, firstSession: true }} />);
                expect(screen.getByTestId('goal-actual-fill')).toHaveStyle({ width });
                // `bg-success` is not one of the app's colours, so a met goal used to draw an invisible bar.
                expect(screen.getByTestId('goal-actual-fill')).toHaveClass(width === '100%' ? 'bg-state-success' : 'bg-primary');
                expect(screen.queryByTestId('goal-tick')).toBeNull();
                unmount();
            }
        });

        it('NEGATIVE CONTROL: no Clear delivery goal, bar or praise, even with a stored clarity goal and an 88% average', () => {
            complete(2);
            render(<GoalsSection improvement={{ status: 'baseline', score: 40, firstSession: true }} />);
            const text = screen.getByTestId('goals-section').textContent ?? '';
            expect(screen.queryByTestId('clarity-avg-value')).toBeNull();
            expect(text).not.toMatch(/Clear Delivery|clarity|88%|outstanding/i);
            expect(screen.queryAllByTestId('goal-actual-fill-track')).toHaveLength(1); // the weekly bar only
            expect(screen.getByText('3 more sessions to reach your weekly goal.')).toBeInTheDocument();
        });

        it('a baseline shows its score; no score: "—" with the reason (unavailable, loading), never 0', () => {
            complete(0);
            const { rerender } = render(<GoalsSection improvement={{ status: 'baseline', score: 40, firstSession: true }} />);
            expect(screen.getByTestId('goals-improvement-value')).toHaveTextContent('40 / 100');
            expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent(/^First session sets your baseline$/);
            rerender(<GoalsSection improvement={{ status: 'unavailable' }} />);
            expect(screen.getByTestId('goals-improvement-value')).toHaveTextContent(/^—$/);
            expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent('Needs a saved session with pace, pauses and fillers measured (at least 30 seconds and 75 words).');
            rerender(<GoalsSection />);
            expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent('Checking your newest session…');
            expect(screen.getByTestId('goals-section').textContent).not.toMatch(/\b0(\.0)?%/);
            expect(screen.getByText('Start a session this week to work toward your goal.')).toBeInTheDocument();
        });
    });
});
