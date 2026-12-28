import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditGoalsDialog } from '../EditGoalsDialog';
import { GoalsSection } from '../GoalsSection';
import { readProgressGoals, writeProgressGoals } from '@/lib/progressGoals';
import type { GoalTake } from '@/services/progress/goalProgress';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';

const recent = vi.hoisted(() => ({ value: { data: [{ fix: 'Open with your main point.' }], isError: false } as { data?: { fix: string | null; noFix?: string }[]; isError: boolean } }));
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
    it.each([['no_step', 'Your latest session has AI feedback, but no single step to work on.'], ['unreadable', 'can\u2019t load right now']])(
        'a latest session that HAS feedback is never told it has none: %s', (noFix, message) => {
            writeProgressGoals(OWNER, ['ai_feedback']);
            recent.value = { data: [{ fix: null, noFix }], isError: false };
            show();
            expect(screen.getByTestId('goal-now-ai_feedback')).toHaveTextContent(message);
            expect(screen.getByTestId('goal-1')).not.toHaveTextContent(/Nothing yet|Work on this/);
        });
    it('keeps the Session improvement read-out', () => {
        show({ status: 'baseline', score: 71, outOf: 100, firstSession: true, current: { filler: 28, pace: 100, pause: 100 } });
        expect(screen.getByTestId('goals-improvement-value')).toHaveTextContent('71 / 100');
        expect(screen.getByTestId('goals-improvement-detail')).toHaveTextContent('baseline');
    });
});

describe('What do you want to improve? (PO 2026-12-27)', () => {
    const current = { pauses: '18% silence', fillers: '2.0 a minute', pace: '118 words a minute', ai_feedback: 'Open with your main point.' };
    const open = (goals: Parameters<typeof EditGoalsDialog>[0]['goals'] = [], onSave = vi.fn(() => true)) => {
        render(<EditGoalsDialog goals={goals} current={current} onSave={onSave} />);
        fireEvent.click(screen.getByRole('button', { name: 'Set goals' }));
        return onSave;
    };
    const option = (name: RegExp) => screen.getByRole('checkbox', { name });
    it('offers the four choices with where each stands, none picked for the person', () => {
        open();
        expect(screen.getByRole('heading', { name: 'What do you want to improve?' })).toBeInTheDocument();
        expect(screen.getAllByRole('checkbox').map(o => o.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false']);
        expect(option(/AI feedback/)).toHaveTextContent('Open with your main point.');
        expect(screen.queryByRole('spinbutton')).toBeNull();
    });
    it('the click order is the rank; unticking closes the gap; Save hands over exactly that order', () => {
        const onSave = open();
        fireEvent.click(option(/Pace/)); fireEvent.click(option(/Filler/)); fireEvent.click(option(/Pauses/));
        expect(option(/Pauses, priority 3/)).toBeInTheDocument();
        fireEvent.click(option(/Filler/));
        expect(option(/Pauses, priority 2/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(onSave).toHaveBeenCalledWith(['pace', 'pauses']);
        expect(screen.queryByTestId('edit-goals-dialog')).toBeNull();
    });
    it('none is allowed; NC: a choice the browser did not keep stays open and says so', () => {
        const onSave = open(['pace'], vi.fn(() => false));
        fireEvent.click(option(/Pace, priority 1/));
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(onSave).toHaveBeenCalledWith([]);
        expect(screen.getByRole('alert')).toHaveTextContent('didn\u2019t keep your choice');
    });
});
