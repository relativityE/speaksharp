import { useQuery } from '@tanstack/react-query';
import { loadSessionImprovement, SESSION_IMPROVEMENT_WINDOW } from '@/services/progress/sessionImprovement';
import {
    SESSION_IMPROVEMENT_COMPARISON_LABEL, sessionImprovementPercentLabel, sessionImprovementReason, sessionImprovementWindowDetail,
} from '@/services/progress/sessionImprovementCopy';

const labels = { filler: 'Detected fillers', pace: 'Pace', pause: 'Pauses' } as const;
const format = (n: number) => n.toFixed(1);

export function SessionImprovement({ sessionId, ownerId, history, historyPending }: {
    sessionId: string; ownerId: string | null; history: 'baseline' | 'previous' | 'restarted' | null; historyPending: boolean;
}) {
    const query = useQuery({
        queryKey: ['sessionImprovementV3', ownerId, sessionId],
        queryFn: () => loadSessionImprovement(sessionId, ownerId ?? ''),
        enabled: Boolean(ownerId && sessionId),
        staleTime: 60_000,
        retry: false,
    });
    if (!ownerId || !sessionId) return null;
    const result = historyPending || history === 'restarted' ? undefined : query.data;
    return (
        <div className="space-y-1 border-b border-primary/20 pb-3" data-testid="session-improvement" aria-live="polite">
            <h3 className="text-sm font-semibold text-foreground">Session improvement</h3>
            {result?.status === 'comparison' ? <>
                <p className="text-lg font-semibold text-foreground">
                    <span data-testid="session-improvement-value">{sessionImprovementPercentLabel(result)}</span> <span className="text-sm font-normal">{SESSION_IMPROVEMENT_COMPARISON_LABEL}</span>
                </p>
                <details className="text-xs text-foreground/80">
                    <summary>How this was measured</summary>
                    <p>Delivery assessment: {format(result.before)} → {format(result.after)} out of 100, averaged over up to {SESSION_IMPROVEMENT_WINDOW} comparable takes. {sessionImprovementWindowDetail(result)}</p>
                    <dl>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => (
                        <div key={key}><dt className="inline">{labels[key]}: </dt><dd className="inline">{format(result.reference[key])} → {format(result.current[key])}</dd></div>
                    ))}</dl>
                </details>
            </> : result?.status === 'partial' ? <>
                <p className="text-sm text-foreground/80" data-testid="session-improvement-reason">{sessionImprovementReason(result)}</p>
                <p className="text-xs text-foreground/80">Separate trends, averaged over the same comparable takes. Each measure is out of 100.</p>
                <dl className="text-sm text-foreground/80">{result.trends.map(trend => (
                    <div key={trend.metric}><dt className="inline">{labels[trend.metric]}: </dt><dd className="inline">{format(trend.before)} → {format(trend.after)}</dd></div>
                ))}</dl>
            </> : <p className="text-sm text-foreground/80" data-testid="session-improvement-reason">{
                history === 'restarted' ? 'Comparison restarted for this recording setup.'
                    : query.isError ? 'Session improvement couldn’t load. Refresh to try again.'
                    : sessionImprovementReason(result)
            }</p>}
        </div>
    );
}
