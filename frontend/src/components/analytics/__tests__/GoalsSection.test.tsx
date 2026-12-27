import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GoalsSection } from '../GoalsSection';
import { readProgressGoals, writeProgressGoals } from '@/lib/progressGoals';
import type { GoalTake } from '@/services/progress/goalProgress';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';

const recent = vi.hoisted(() => ({ value: { data: [{ fix: 'Open with your main point.' }], isError: false } as { data?: { fix: string | null }[]; isError: boolean } }));
vi.mock('@/hooks/useRecentPracticeSummary', () => ({ useRecentPracticeSummary: () => recent.value }));
const OWNER = '11111111-1111-4111-8111-111111111111';
const take = (wpm: number): GoalTake => ({ product: 'open_mic', wpm, pausesPerMin: 10, silencePercent: 20, fillersPerMin: 3, measurements: null });
const show = (improvement?: SessionImprovement) => render(<GoalsSection ownerId={OWNER} takes={[take(118), take(100)]} improvement={improvement} />);

describe('Current Goals (PO 2026-12-27)', () => {
    beforeEach(() => { localStorage.clear(); recent.value = { data: [{ fix: 'Open with your main point.' }], isError: false }; });
    it('shows what was picked, in that order, with now and before; no weekly count anywhere', () => {
        show();
        expect(screen.getByTestId('goals-empty')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Set goals' }));
        fireEvent.click(screen.getByTestId('goal-option-ai_feedback'));
        fireEvent.click(screen.getByTestId('goal-option-pace'));
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(readProgressGoals(OWNER)).toEqual(['ai_feedback', 'pace']);
        expect(screen.getByTestId('goal-1')).toHaveTextContent('AI feedbackOpen with your main point.Work on this in your next session.');
        expect(screen.getByTestId('goal-2')).toHaveTextContent('118 words a minuteBefore: 100 words a minute (your session before that). Aim for 130\u2013150 words a minute.');
        expect(screen.getByTestId('goals-section')).not.toHaveTextContent(/week/i);
    });
    it('comes back with the kept picks; NC: no AI feedback, or a failed read, never invents any', () => {
        writeProgressGoals(OWNER, ['ai_feedback']);
        recent.value = { data: [{ fix: null }], isError: false };
        const { unmount } = show();
        expect(screen.getByTestId('goal-now-ai_feedback')).toHaveTextContent('Nothing yet.');
        unmount();
        recent.value = { isError: true };
        show();
        expect(screen.getByTestId('goal-now-ai_feedback')).toHaveTextContent('can\u2019t load right now');
    });
    it('keeps the Session improvement read-out', () => {
        show({ status: 'baseline', score: 71, outOf: 100, firstSession: true, current: { filler: 28, pace: 100, pause: 100 } });
        expect(screen.getByTestId('goals-improvement-value')).toHaveTextContent('71 / 100');
        expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent('baseline');
    });
});
