import { useQuery } from '@tanstack/react-query';
import { ScoreBreakdown } from './ScoreBreakdown';
import { loadSessionImprovement } from '@/services/progress/sessionImprovement';
import {
    BASELINE_ASSESSMENT_COPY, partialTotalNote, SESSION_IMPROVEMENT_FAILED_COPY, sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel, sessionImprovementWindowDetail,
} from '@/services/progress/sessionImprovementCopy';

const labels = { filler: 'Detected fillers', pace: 'Pace', pause: 'Pauses', content: 'Transcript' } as const;
const format = (n: number) => n.toFixed(1);
const RESTARTED_COPY = 'Comparison restarted for this recording setup.';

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
    const restarted = history === 'restarted';
    const settled = historyPending ? undefined : query.data;
    // A restarted comparison drops what sets this session beside earlier ones, never the session's own score.
    const scored = settled?.status === 'comparison' || settled?.status === 'baseline';
    const result = restarted && !scored ? undefined : settled;
    return (
        <div className="space-y-1 border-b border-primary/20 pb-3" data-testid="session-improvement" aria-live="polite">
            <h3 className="text-sm font-semibold text-foreground">Session improvement</h3>
            {result?.status === 'comparison' || result?.status === 'baseline' ? <>
                <p className="text-lg font-semibold text-foreground">
                    <ScoreBreakdown improvement={result}><span data-testid="session-improvement-value">{sessionImprovementScoreLabel(result)}</span></ScoreBreakdown>{' · '}<span className="text-sm font-normal" data-testid="session-improvement-change">{restarted ? RESTARTED_COPY : sessionImprovementChangeLabel(result)}</span>
                </p>
                {result.status === 'baseline' && <p className="text-xs text-foreground/80" data-testid="baseline-assessment-explainer">{BASELINE_ASSESSMENT_COPY}</p>}
                {partialTotalNote(result) && <p className="text-xs text-foreground/80" data-testid="score-partial-total">{partialTotalNote(result)}</p>}
                {result.status === 'comparison' && !restarted && <details className="text-xs text-foreground/80">
                    <summary>How this was measured</summary>
                    <p>Each measure is out of 100 here; hover or tap the score for the points each one earned. {sessionImprovementWindowDetail(result)}</p>
                    <p>Earlier average → this session:</p>
                    <dl>{(Object.keys(labels) as (keyof typeof labels)[]).filter(key => result.current[key] !== undefined).map(key => (
                        <div key={key}><dt className="inline">{labels[key]}: </dt><dd className="inline">{format(result.reference[key] ?? 0)} → {format(result.current[key] ?? 0)}</dd></div>
                    ))}</dl>
                </details>}
            </> : result?.status === 'partial' ? <>
                <p className="text-sm text-foreground/80" data-testid="session-improvement-reason">{sessionImprovementReason(result)}</p>
                <p className="text-xs text-foreground/80">Earlier average → this session. Each measure is out of 100.</p>
                <dl className="text-sm text-foreground/80">{result.trends.map(trend => (
                    <div key={trend.metric}><dt className="inline">{labels[trend.metric]}: </dt><dd className="inline">{format(trend.before)} → {format(trend.after)}</dd></div>
                ))}</dl>
            </> : <p className="text-sm text-foreground/80" data-testid="session-improvement-reason">{
                restarted ? RESTARTED_COPY
                    : query.isError ? SESSION_IMPROVEMENT_FAILED_COPY
                    : sessionImprovementReason(result)
            }</p>}
            {(result?.status === 'partial' || result?.status === 'unavailable') && <p className="text-xs text-foreground/80"><ScoreBreakdown improvement={result}>How the score works</ScoreBreakdown></p>}
        </div>
    );
}
