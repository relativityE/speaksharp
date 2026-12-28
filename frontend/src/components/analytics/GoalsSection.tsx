import React, { useState } from 'react';
import { Card, CardTitle } from '@/components/ui/card';
import { Target, TrendingUp } from 'lucide-react';

import { useRecentPracticeSummary } from '@/hooks/useRecentPracticeSummary';
import { GOAL_LABEL, PROGRESS_GOALS, readProgressGoals, writeProgressGoals, type ProgressGoal } from '@/lib/progressGoals';
import { goalProgress, type GoalTake } from '@/services/progress/goalProgress';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';
import { sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel, sessionImprovementWindowDetail } from '@/services/progress/sessionImprovementCopy';
import { EditGoalsDialog } from './EditGoalsDialog';

const NOT_MEASURED = 'Not measured yet.';
const NO_FEEDBACK = 'Nothing yet. It appears here once a session gets AI feedback.';
const NO_STEP = 'Your latest session has AI feedback, but no single step to work on. Open that session to read it.';

/**
 * PO 2026-12-27: goals are what the person chose to improve, in their order, each with where it stands now against before. AI feedback is
 * the latest session's own "what to improve": something to practise, never a score. The weekly session count is gone.
 * `improvement` undefined = still loading. `takes`: newest first.
 */
export const GoalsSection: React.FC<{ ownerId: string; takes: readonly GoalTake[]; improvement?: SessionImprovement }> = ({ ownerId, takes, improvement }) => {
    const [goals, setGoals] = useState(() => readProgressGoals(ownerId));
    const { data: recent, isError } = useRecentPracticeSummary();
    const advice = recent?.[0]?.fix ?? null;
    const noFix = recent?.[0]?.noFix;
    const noAdvice = isError || noFix === 'unreadable' ? 'Your latest AI feedback can\u2019t load right now.' : noFix ? NO_STEP : NO_FEEDBACK;
    const progress = (goal: ProgressGoal) => goal === 'ai_feedback' ? null : goalProgress(goal, takes);
    const current = Object.fromEntries(PROGRESS_GOALS.map(goal => [goal,
        goal === 'ai_feedback' ? advice ?? noAdvice : progress(goal)?.now ?? NOT_MEASURED])) as Record<ProgressGoal, string>;
    const improvementChange = sessionImprovementChangeLabel(improvement);

    return (
        <Card data-testid="goals-section" className="rounded-xl p-6">
            <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-2">
                    <div className="p-2 bg-primary/10 rounded-lg"><Target className="h-5 w-5 text-signature-text" /></div>
                    <CardTitle className="text-lg font-semibold text-foreground">Current Goals</CardTitle>
                </div>
                <EditGoalsDialog goals={goals} current={current} onSave={(next) => {
                    const kept = writeProgressGoals(ownerId, next);
                    if (kept) setGoals(next);
                    return kept;
                }} />
            </div>

            <div className="space-y-6">
                {goals.length === 0
                    ? <p className="text-sm text-muted-foreground" data-testid="goals-empty">Pick what you want to improve and see it change from session to session.</p>
                    : <ol className="space-y-4">{goals.map((goal, i) => {
                        const p = progress(goal);
                        return (
                            <li key={goal} className="flex gap-3 text-sm" data-testid={`goal-${i + 1}`} data-goal={goal}>
                                <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-signature text-xs font-bold text-ink">{i + 1}</span>
                                <div className="space-y-0.5">
                                    <p className="font-medium text-foreground">{GOAL_LABEL[goal]}</p>
                                    <p className="font-bold text-foreground" data-testid={`goal-now-${goal}`}>{current[goal]}</p>
                                    {p && <p className="text-xs text-muted-foreground" data-testid={`goal-before-${goal}`}>
                                        {p.before === null ? 'Your next session will show the change.' : `Before: ${p.before} (${p.earlier === 1 ? 'your session' : `average of ${p.earlier} sessions`} before that).`} {p.aim}
                                    </p>}
                                    {goal === 'ai_feedback' && advice && <p className="text-xs text-muted-foreground">Work on this in your next session.</p>}
                                </div>
                            </li>
                        );
                    })}</ol>}

                <div className="space-y-1.5 border-t border-border/50 pt-4" data-testid="goals-improvement">
                    <div className="flex justify-between text-sm">
                        <span className="font-medium flex items-center gap-2 text-foreground">
                            <TrendingUp className="h-4 w-4 text-muted-foreground" />
                            Session improvement
                        </span>
                        <span className="font-bold text-foreground" data-testid="goals-improvement-value">{sessionImprovementScoreLabel(improvement) ?? '—'}</span>
                    </div>
                    <p className="text-xs text-muted-foreground" data-testid="goals-improvement-detail">
                        {improvementChange !== null
                            ? [improvementChange, sessionImprovementWindowDetail(improvement)].filter(Boolean).join('. ')
                            : sessionImprovementReason(improvement)}
                    </p>
                </div>
            </div>
        </Card>
    );
};
