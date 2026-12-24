import React, { useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { type UserGoals } from '@/types/goals';
import type { GoalSaveResult } from '@/hooks/useGoals';

interface EditGoalsDialogProps {
    goals: UserGoals;
    /** Only the weekly target is editable (PO 2026-12-23); the legacy clarity goal is never sent, so its stored value is untouched. */
    onSave: (goals: Pick<UserGoals, 'weeklyGoal'>) => Promise<GoalSaveResult>;
}

export const EditGoalsDialog: React.FC<EditGoalsDialogProps> = ({ goals, onSave }) => {
    const [open, setOpen] = useState(false);
    const [weeklyGoal, setWeeklyGoal] = useState(goals.weeklyGoal);

    const [isSaving, setIsSaving] = useState(false);
    const [showSuccess, setShowSuccess] = useState(false);
    const [saveMessage, setSaveMessage] = useState<string | null>(null);

    const handleSave = async () => {
        // Validate and clamp values
        const validWeekly = Math.min(Math.max(1, weeklyGoal), 20);

        setIsSaving(true);
        setShowSuccess(false);
        setSaveMessage(null);
        try {
            const result = await onSave({ weeklyGoal: validWeekly });
            if (result.status !== 'synced') {
                setSaveMessage(result.syncError
                    ? 'Saved on this device only. Account sync is unavailable.'
                    : 'Saved on this device only.');
                return;
            }
            setShowSuccess(true);
        } catch {
            setSaveMessage('Goals could not be saved. Please try again.');
            return;
        } finally {
            setIsSaving(false);
        }

        // Auto-close after success indicator is seen
        setTimeout(() => {
            setShowSuccess(false);
            setOpen(false);
        }, 1500);
    };

    const handleOpenChange = (isOpen: boolean) => {
        setOpen(isOpen);
        if (isOpen) {
            setShowSuccess(false);
            setSaveMessage(null);
            // Reset to current goals when opening
            setWeeklyGoal(goals.weeklyGoal);
        }
    };

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>
                <Button
                    variant="outline"
                    size="sm"
                    className="shadow-md"
                    data-testid="edit-goals-button"
                >
                    Set goals
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[425px]" data-testid="edit-goals-dialog">
                <DialogHeader>
                    <DialogTitle>Set your goals</DialogTitle>
                    <DialogDescription>
                        Choose how many practice sessions you aim for each week.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                    <div className="grid grid-cols-4 items-center gap-4">
                        <Label htmlFor="weekly-goal" className="text-right">
                            Weekly Sessions
                        </Label>
                        <Input
                            id="weekly-goal"
                            type="number"
                            min={1}
                            max={20}
                            value={weeklyGoal}
                            onChange={(e) => setWeeklyGoal(parseInt(e.target.value) || 1)}
                            className="col-span-3"
                            data-testid="weekly-goal-input"
                        />
                    </div>
                </div>
                {saveMessage && <p role="status" className="text-sm text-muted-foreground">{saveMessage}</p>}
                <DialogFooter className="flex items-center justify-between sm:justify-between">
                    {showSuccess ? (
                        <span className="text-sm text-success font-medium" data-testid="goals-save-success">
                            ✓ Goals saved!
                        </span>
                    ) : <span />}
                    <Button
                        type="submit"
                        onClick={() => { void handleSave(); }}
                        disabled={isSaving}
                        data-testid="save-goals-button"
                    >
                        {isSaving ? 'Saving...' : 'Save Goals'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
