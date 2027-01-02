import { SCORE_PAUSE_METHOD_DIFFERS_COPY } from '@/services/progress/pauseComparison';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { loadRepeatTakeComparison, type PartChange, type PointChange, type PointLevel, type RepeatTakeComparison as RepeatTakeComparisonResult } from '@/services/progress/repeatTakeComparison';
import { readUntilSettled } from '@/services/progress/settledRead';
import { SCORE_PART_COPY, signedPoints } from '@/services/progress/sessionImprovementCopy';

const RANK: Record<PointLevel, number> = { missed: 0, partly: 1, made: 2 };
const BEFORE: Record<PointLevel, string> = { missed: 'Missed before', partly: 'Partly made before', made: 'Made before' };
const AFTER: Record<PointLevel, string> = { missed: 'missed this time', partly: 'partly made this time', made: 'made this time' };
const changeCopy = ({ before, after }: PointChange): string =>
    before === after ? (after === 'missed' ? 'Still missing' : 'Still partly made') : `${BEFORE[before]}, ${AFTER[after]}`;

const moved = ({ before, after }: { before: number; after: number }): string => after === before ? 'no change' : signedPoints(after - before);
function Direction({ better }: { better: boolean }) {
    const Icon = better ? CheckCircle2 : AlertTriangle;
    return <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${better ? 'text-status' : 'text-state-error'}`} aria-hidden="true" />;
}
function Part({ part }: { part: PartChange }) {
    const changed = part.after !== part.before && !part.rounding;
    return (
        <li data-testid="repeat-score-part" data-part={part.metric} className="flex items-start gap-1.5">
            {changed ? <Direction better={part.after > part.before} /> : <span className="w-4 shrink-0" aria-hidden="true" />}
            <span>{SCORE_PART_COPY[part.metric].name}: {part.before} → {part.after} of {part.max} ({part.rounding ? 'rounding' : moved(part)})</span>
        </li>
    );
}

/** Nothing in the comparison can still be waiting for this take's own score or points. */
const settled = ({ score, points }: RepeatTakeComparisonResult): boolean =>
    score?.status !== 'not_scored' && points?.status !== 'not_checked' && points?.status !== 'different_set';

/** PO 2027-01-01: on a repeat, what changed from the take it repeats: the score, each part of it, and which Focus Points were made. */
export function RepeatTakeComparison({ sessionId, originalSessionId, ownerId, compareDelivery, justRecorded = false }: {
    sessionId: string; originalSessionId: string; ownerId: string; compareDelivery: boolean;
    /** The take was saved a moment ago: what is still being written is read again before anything is called missing. */
    justRecorded?: boolean;
}) {
    const query = useQuery({
        // Under this take's own score key, so a score that settles later refreshes this too.
        queryKey: ['sessionImprovementV3', ownerId, sessionId, 'repeat-of', originalSessionId, compareDelivery, ...(justRecorded ? ['after-take'] : [])],
        queryFn: ({ signal }) => {
            const read = () => loadRepeatTakeComparison({ sessionId, originalSessionId, ownerId, compareDelivery });
            return justRecorded ? readUntilSettled(read, settled, signal) : read();
        },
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
    // The saved session page says why elsewhere; right after recording, this card is the only place.
    if (!score && !points) return justRecorded && query.data ? <p data-testid="repeat-take-not-compared" className="text-sm text-foreground/80">The two takes couldn’t be compared.</p> : null;
    return (
        <div data-testid="repeat-take-comparison" className="space-y-1 border-b border-primary/20 pb-2 text-sm text-foreground">
            <h3 className="font-semibold">What changed</h3>
            {score && <p data-testid="repeat-score-comparison">{
                score.status === 'compared' ? <>Score: {score.before} → <strong>{score.after}</strong> out of {score.outOf} ({moved(score)})</>
                    : score.status === 'pauses_differ' ? SCORE_PAUSE_METHOD_DIFFERS_COPY
                    : score.status === 'different_total' ? 'Score: not compared, because the two takes have different totals.'
                        : 'Score: not available for both takes.'
            }</p>}
            {score?.status === 'compared' && <ul className="space-y-1">{score.parts.map(part => <Part key={part.metric} part={part} />)}</ul>}
            {points && <p data-testid="repeat-points-comparison">{
                points.status === 'compared' ? <>Points made: {points.before} of {points.total} → <strong>{points.after} of {points.total}</strong></>
                    : points.status === 'different_set' ? 'Score and points: not compared, because we couldn’t confirm both takes used the same Focus Points.'
                        : 'Points: not compared, because they weren’t all checked in both takes.'
            }</p>}
            {points?.status === 'compared' && points.changes.length > 0 && <ul className="space-y-1">{points.changes.map(change => {
                const better = RANK[change.after] > RANK[change.before];
                return (
                    <li key={`${change.before}-${change.after}`} data-testid="repeat-point-change" data-better={better} className="flex items-start gap-1.5">
                        <Direction better={better} />
                        <span>{changeCopy(change)}: {change.labels.map(label => `“${label}”`).join(', ')}</span>
                    </li>
                );
            })}</ul>}
        </div>
    );
}
