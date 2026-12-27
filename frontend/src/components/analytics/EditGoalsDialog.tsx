import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { GOAL_LABEL, PROGRESS_GOALS, type ProgressGoal } from '@/lib/progressGoals';

interface EditGoalsDialogProps {
    goals: readonly ProgressGoal[];
    /** What each choice stands at now, in a few words. */
    current: Readonly<Record<ProgressGoal, string>>;
    /** False when the choice could not be kept. */
    onSave: (goals: ProgressGoal[]) => boolean;
}

/** PO 2026-12-27: four choices, pick any or none; the order of the clicks is the priority. */
export const EditGoalsDialog: React.FC<EditGoalsDialogProps> = ({ goals, current, onSave }) => {
    const [open, setOpen] = useState(false);
    const [picked, setPicked] = useState<ProgressGoal[]>([...goals]);
    const [failed, setFailed] = useState(false);
    const change = (isOpen: boolean) => {
        setOpen(isOpen);
        if (isOpen) { setPicked([...goals]); setFailed(false); }
    };
    const toggle = (goal: ProgressGoal) => setPicked(p => p.includes(goal) ? p.filter(g => g !== goal) : [...p, goal]);
    const save = () => { if (onSave(picked)) setOpen(false); else setFailed(true); };
    return (
        <Dialog open={open} onOpenChange={change}>
            <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="shadow-md" data-testid="edit-goals-button">Set goals</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[460px]" data-testid="edit-goals-dialog">
                <DialogHeader>
                    <DialogTitle>What do you want to improve?</DialogTitle>
                    <DialogDescription>Pick any, all or none. The order you click is your priority.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-2 py-2">
                    {PROGRESS_GOALS.map(goal => {
                        const rank = picked.indexOf(goal) + 1;
                        return (
                            <button key={goal} type="button" role="checkbox" aria-checked={rank > 0} data-testid={`goal-option-${goal}`}
                                aria-label={rank > 0 ? `${GOAL_LABEL[goal]}, priority ${rank}` : GOAL_LABEL[goal]}
                                onClick={() => toggle(goal)}
                                className={`flex items-center gap-3 rounded-lg border-2 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${rank > 0 ? 'border-signature bg-signature-ground' : 'border-border'}`}>
                                <span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold ${rank > 0 ? 'border-signature bg-signature text-ink' : 'border-border'}`}>{rank || ''}</span>
                                <span>
                                    <span className="block font-semibold">{GOAL_LABEL[goal]}</span>
                                    <span className="block text-xs text-muted-foreground">{current[goal]}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
                {failed && <p role="alert" className="text-sm text-destructive">Your browser didn’t keep your choice. Try again.</p>}
                <DialogFooter><Button onClick={save} data-testid="save-goals-button">Save</Button></DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
