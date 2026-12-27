import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditGoalsDialog } from '../EditGoalsDialog';

const current = { pauses: '18% silence', fillers: '2.0 a minute', pace: '118 words a minute', ai_feedback: 'Open with your main point.' };
const open = (goals: Parameters<typeof EditGoalsDialog>[0]['goals'] = [], onSave = vi.fn(() => true)) => {
    render(<EditGoalsDialog goals={goals} current={current} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Set goals' }));
    return onSave;
};
const option = (name: RegExp) => screen.getByRole('checkbox', { name });
describe('What do you want to improve? (PO 2026-12-27)', () => {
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
