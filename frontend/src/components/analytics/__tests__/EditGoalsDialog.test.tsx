import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {EditGoalsDialog} from '../EditGoalsDialog';
const goals={weeklyGoal:5,clarityGoal:90};
describe('goal save acknowledgment',()=>{
    it('a local-only result never shows the account-save success acknowledgment',async()=>{
        const save=vi.fn().mockResolvedValue({status:'local-only',goals,syncError:true});
        render(<EditGoalsDialog goals={goals} onSave={save} />);
        fireEvent.click(screen.getByRole('button',{name:'Set goals'}));
        fireEvent.click(screen.getByRole('button',{name:'Save Goals'}));
        await waitFor(()=>expect(save).toHaveBeenCalled());
        await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('Saved on this device only. Account sync is unavailable.'));
        expect(screen.queryByTestId('goals-save-success')).toBeNull();
    });
    it('a verified account result earns the account-save acknowledgment',async()=>{
        const save=vi.fn().mockResolvedValue({status:'synced',goals,syncError:false});
        render(<EditGoalsDialog goals={goals} onSave={save} />);
        fireEvent.click(screen.getByRole('button',{name:'Set goals'}));
        fireEvent.click(screen.getByRole('button',{name:'Save Goals'}));
        await waitFor(()=>expect(screen.getByTestId('goals-save-success')).toHaveTextContent('Goals saved!'));
    });
    it('a rejected save leaves an actionable dialog and never exposes backend prose',async()=>{
        const save=vi.fn().mockRejectedValue(new Error('private diagnostic text'));
        render(<EditGoalsDialog goals={goals} onSave={save} />);
        fireEvent.click(screen.getByRole('button',{name:'Set goals'}));
        fireEvent.click(screen.getByRole('button',{name:'Save Goals'}));
        await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('Goals could not be saved. Please try again.'));
        expect(screen.getByRole('button',{name:'Save Goals'})).toBeEnabled();
        expect(screen.queryByText(/private diagnostic text/)).toBeNull();
        expect(screen.queryByTestId('goals-save-success')).toBeNull();
    });
    it('PO 2026-12-23: a raised "Set goals" button opens a weekly-only editor that never sends the legacy clarity goal',async()=>{
        const save=vi.fn().mockResolvedValue({status:'synced',goals,syncError:false});
        render(<EditGoalsDialog goals={goals} onSave={save} />);
        const trigger=screen.getByRole('button',{name:'Set goals'});
        expect(trigger).toHaveTextContent('Set goals');
        fireEvent.click(trigger);
        expect(screen.getByTestId('weekly-goal-input')).toBeInTheDocument();
        // NC: no clarity control and no Clear Delivery wording in the editor.
        expect(screen.queryByTestId('clarity-goal-input')).toBeNull();
        expect(screen.getByTestId('edit-goals-dialog')).not.toHaveTextContent(/clarity|clear delivery/i);
        fireEvent.change(screen.getByTestId('weekly-goal-input'),{target:{value:'3'}});
        fireEvent.click(screen.getByRole('button',{name:'Save Goals'}));
        await waitFor(()=>expect(save).toHaveBeenCalledWith({weeklyGoal:3}));
    });
});
