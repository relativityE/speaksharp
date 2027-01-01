import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { loadRepeatTakeComparison, type PointChange, type PointLevel } from '@/services/progress/repeatTakeComparison';
import { signedPoints } from '@/services/progress/sessionImprovementCopy';

const RANK: Record<PointLevel, number> = { missed: 0, partly: 1, made: 2 };
const BEFORE: Record<PointLevel, string> = { missed: 'Missed before', partly: 'Partly made before', made: 'Made before' };
const AFTER: Record<PointLevel, string> = { missed: 'missed this time', partly: 'partly made this time', made: 'made this time' };
const changeCopy = ({ before, after }: PointChange): string =>
    before === after ? (after === 'missed' ? 'Still missing' : 'Still partly made') : `${BEFORE[before]}, ${AFTER[after]}`;

/** PO 2027-01-01: on a repeat, what changed from the take it repeats: the score, and which Focus Points were made. */
export function RepeatTakeComparison({ sessionId, originalSessionId, ownerId, compareDelivery }: {
    sessionId: string; originalSessionId: string; ownerId: string; compareDelivery: boolean;
}) {
    const query = useQuery({
        // Under this take's own score key, so a score that settles later refreshes this too.
        queryKey: ['sessionImprovementV3', ownerId, sessionId, 'repeat-of', originalSessionId, compareDelivery],
        queryFn: () => loadRepeatTakeComparison({ sessionId, originalSessionId, ownerId, compareDelivery }),
        staleTime: 60_000,
        retry: false,
    });
    if (query.isError) return (
        <div role="alert" data-testid="repeat-take-comparison-error" className="flex flex-wrap items-center gap-2 text-sm text-foreground/80">
            <span>The two takes couldn’t be compared.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => { void query.refetch(); }}>Try again</Button>
        </div>
    );
    const { score, points } = query.data ?? {};
    if (!score && !points) return null;
    return (
        <div data-testid="repeat-take-comparison" className="space-y-1 border-b border-primary/20 pb-2 text-sm text-foreground">
            <h3 className="font-semibold">What changed</h3>
            {score && <p data-testid="repeat-score-comparison">{
                score.status === 'compared' ? <>Score: {score.before} → <strong>{score.after}</strong> out of {score.outOf} ({
                    score.after === score.before ? 'no change' : signedPoints(score.after - score.before)})</>
                    : score.status === 'different_total' ? 'Score: not compared, because the two takes have different totals.'
                        : 'Score: not available for both takes.'
            }</p>}
            {points && <p data-testid="repeat-points-comparison">{
                points.status === 'compared' ? <>Points made: {points.before} of {points.total} → <strong>{points.after} of {points.total}</strong></>
                    : 'Points: not compared, because they weren’t all checked in both takes.'
            }</p>}
            {points?.status === 'compared' && points.changes.length > 0 && <ul className="space-y-1">{points.changes.map(change => {
                const better = RANK[change.after] > RANK[change.before];
                const Icon = better ? CheckCircle2 : AlertTriangle;
                return (
                    <li key={`${change.before}-${change.after}`} data-testid="repeat-point-change" data-better={better} className="flex items-start gap-1.5">
                        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${better ? 'text-status' : 'text-state-error'}`} aria-hidden="true" />
                        <span>{changeCopy(change)}: {change.labels.map(label => `“${label}”`).join(', ')}</span>
                    </li>
                );
            })}</ul>}
        </div>
    );
}
