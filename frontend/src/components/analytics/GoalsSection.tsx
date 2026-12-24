import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Target, TrendingUp, Calendar } from 'lucide-react';

import { useAnalytics } from '@/hooks/useAnalytics';
import { useGoals } from '@/hooks/useGoals';
import { Skeleton } from '@/components/ui/skeleton';
import { EditGoalsDialog } from './EditGoalsDialog';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';
import { SESSION_IMPROVEMENT_COMPARISON_LABEL, sessionImprovementPercentLabel, sessionImprovementReason, sessionImprovementWindowDetail } from '@/services/progress/sessionImprovementCopy';

/**
 * #G4 chunk 3: goal bars rebuilt as **actual-fill + goal-tick**. The old bar filled to
 * progress-toward-goal % (100% = goal), which hid how far past the goal you'd gone and made "on track"
 * indistinguishable from "smashed it". This fills to the ACTUAL value on a fixed scale and marks the goal
 * with a tick, so the bar reads as "here's where you are; here's the line". Fill turns green once the
 * actual value reaches the goal.
 */
const ActualFillBar: React.FC<{ actual: number; goal: number; max: number }> = ({ actual, goal, max }) => {
    const safeMax = Math.max(max, 1);
    const fillPct = Math.min(100, Math.max(0, (actual / safeMax) * 100));
    const goalPct = Math.min(100, Math.max(0, (goal / safeMax) * 100));
    const met = actual >= goal;
    return (
        <div className="relative h-2.5 w-full rounded-full bg-muted/50" data-testid="goal-actual-fill-track">
            <div
                className={`h-full rounded-full transition-all ${met ? 'bg-success' : 'bg-primary'}`}
                style={{ width: `${fillPct}%` }}
                data-testid="goal-actual-fill"
            />
            {/* Goal tick — the line the fill is measured against. */}
            <div
                className="absolute top-1/2 h-3.5 w-[3px] -translate-y-1/2 rounded-full bg-foreground/70"
                style={{ left: `calc(${goalPct}% - 1.5px)` }}
                data-testid="goal-tick"
                aria-hidden="true"
            />
        </div>
    );
};

/**
 * PO 2026-12-23 (Progress): the goals card shows the weekly session goal and a Session improvement read-out (the newest
 * take against its previous comparable take, the same comparison as the stat card). There is no Clear delivery goal: it
 * is a limited legacy score, so it is not a target, and no copy praises it. A stored clarity_goal is left untouched.
 * `improvement` undefined = still loading.
 */
export const GoalsSection: React.FC<{ improvement?: SessionImprovement }> = ({ improvement }) => {
    const { weekly, loading, error } = useAnalytics();
    const { goals, setGoals, syncError, ownerId } = useGoals();

    if (loading) {
        return (
            <Card data-testid="goals-section">
                <CardHeader><CardTitle className="flex items-center gap-2"><Target className="h-5 w-5 text-signature-text" />Current Goals</CardTitle></CardHeader>
                <CardContent className="space-y-6">
                    <div className="space-y-2"><Skeleton className="h-4 w-full" /><Skeleton className="h-2 w-full" /></div>
                    <div className="space-y-2"><Skeleton className="h-4 w-full" /><Skeleton className="h-2 w-full" /></div>
                </CardContent>
            </Card>
        );
    }

    // #1472: a failed recent-history read must not hide a weekly goal the (complete) weekly aggregate can still answer.
    if (error && weekly.status !== 'complete') {
        return (
            <Card>
                <CardHeader><CardTitle className="flex items-center gap-2"><Target className="h-5 w-5 text-signature-text" />Current Goals</CardTitle></CardHeader>
                <CardContent>
                    <p className="text-destructive">Could not load goals.</p>
                </CardContent>
            </Card>
        );
    }

    // #1472: this week's count only when it is actually known (never a partial page presented as the real number).
    const weeklySessions = weekly.status === 'complete' ? weekly.count : null;
    const { weeklyGoal } = goals;
    const improvementPercent = sessionImprovementPercentLabel(improvement);
    const improvementReason = sessionImprovementReason(improvement);

    const getEncouragementMessage = () => {
        if (weeklySessions === null) return "Your weekly progress can't load right now.";
        if (weeklySessions >= weeklyGoal) return "You've reached your weekly goal. Nice work.";
        if (weeklySessions > 0) {
            const left = weeklyGoal - weeklySessions;
            return `${left} more ${left === 1 ? 'session' : 'sessions'} to reach your weekly goal.`;
        }
        return 'Start a session this week to work toward your goal.';
    };

    return (
        <Card
            data-testid="goals-section"
            className="rounded-xl p-6"
        >
            <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-2">
                    <div className="p-2 bg-primary/10 rounded-lg">
                        <Target className="h-5 w-5 text-signature-text" />
                    </div>
                    <CardTitle className="text-lg font-semibold text-foreground">Current Goals</CardTitle>
                </div>
                <EditGoalsDialog key={ownerId ?? 'anonymous'} goals={goals} onSave={setGoals} />
            </div>

            {Boolean(syncError) && (
                <p role="status" className="mb-4 text-sm text-muted-foreground">
                    Account goal sync is unavailable. Showing local goals or defaults.
                </p>
            )}

            <div className="space-y-6">
                <div className="space-y-3">
                    <div className="flex justify-between text-sm">
                        <span className="font-medium flex items-center gap-2 text-foreground">
                            <Calendar className="h-4 w-4 text-muted-foreground" />
                            Weekly Sessions
                        </span>
                        <span className="font-bold text-foreground" data-testid="weekly-sessions-value">{weeklySessions ?? '—'} <span className="text-muted-foreground font-normal">/ {weeklyGoal}</span></span>
                    </div>
                    {weeklySessions !== null && <ActualFillBar actual={weeklySessions} goal={weeklyGoal} max={Math.max(weeklyGoal * 1.5, weeklySessions, 1)} />}
                </div>

                <div className="space-y-1.5" data-testid="goals-improvement">
                    <div className="flex justify-between text-sm">
                        <span className="font-medium flex items-center gap-2 text-foreground">
                            <TrendingUp className="h-4 w-4 text-muted-foreground" />
                            Session improvement
                        </span>
                        <span className="font-bold text-foreground" data-testid="goals-improvement-value">{improvementPercent ?? '—'}</span>
                    </div>
                    <p className="text-xs text-muted-foreground" data-testid="goals-improvement-detail">
                        {improvementPercent !== null
                            ? `${SESSION_IMPROVEMENT_COMPARISON_LABEL}. ${sessionImprovementWindowDetail(improvement)}`
                            : improvementReason}
                    </p>
                </div>

                <div className="pt-4 mt-2 border-t border-border/50">
                    <p className={`text-sm text-center font-medium ${weeklySessions !== null && weeklySessions >= weeklyGoal ? 'text-success' : 'text-muted-foreground'}`}>
                        {getEncouragementMessage()}
                    </p>
                </div>
            </div>
        </Card>
    );
};
