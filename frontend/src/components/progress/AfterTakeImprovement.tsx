import { useEffect, useRef } from 'react';
import { CloudOff } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScoreBreakdown } from './ScoreBreakdown';
import { loadSessionImprovement, type SessionImprovement } from '@/services/progress/sessionImprovement';
import {
    BASELINE_ASSESSMENT_COPY, partialTotalNote, sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel,
} from '@/services/progress/sessionImprovementCopy';

/** The take's evaluation is written just after its save, and a Focus Points take's points may land after that, so an early "unavailable" or "partial", or a read that failed, is read again before it is said. */
const REREAD_MS = 2_000;
const MAX_READS = 6;

async function readSettledImprovement(sessionId: string, ownerId: string, signal: AbortSignal) {
    for (let read = 1; ; read += 1) {
        let result: SessionImprovement | null = null;
        try {
            result = await loadSessionImprovement(sessionId, ownerId);
        } catch (cause) {
            if (read >= MAX_READS || signal.aborted) throw cause;
        }
        if (result && ((result.status !== 'unavailable' && result.status !== 'partial') || (result.status === 'unavailable' && result.tooShort) || read >= MAX_READS)) return result;
        await new Promise((resolve) => { setTimeout(resolve, REREAD_MS); });
        // Another take or owner is on screen, or the user left: nobody reads this answer.
        if (signal.aborted) return result ?? ({ status: 'failed' } as const);
    }
}

/**
 * PO 2026-12-23 / 12-24 (#51): Session improvement on the after-recording screen. The SAME calculation, eligibility and wording
 * as Progress, for the confirmed saved take and its owner only; there is no second formula. No number appears until this
 * take has a score: until then, and when it can have none, the reason does.
 * PO 2026-12-27: `reviewed` = this take's coaching is on screen, so an Open Mic score out of 80 is read again for its transcript points.
 */
export function AfterTakeImprovement({ sessionId, ownerId, reviewed = false, coachingUnavailable = false }: {
    sessionId: string; ownerId: string; reviewed?: boolean; coachingUnavailable?: boolean;
}) {
    const client = useQueryClient();
    // A take that was already reviewed when it appeared is read once, with everything in it.
    const readAfterReview = useRef(reviewed ? sessionId : null);
    const query = useQuery({
        // Its own key: a take whose evaluation is still being written must never leave an "unavailable" in Progress's cache.
        queryKey: ['sessionImprovementV3', ownerId, sessionId, 'after-take'],
        queryFn: ({ signal }) => readSettledImprovement(sessionId, ownerId, signal),
        staleTime: 60_000,
        retry: false,
    });
    useEffect(() => {
        if (!reviewed || readAfterReview.current === sessionId) return;
        readAfterReview.current = sessionId;
        // Every reader of this take's score, Progress included. A read already on its way may predate the points, so it is dropped first.
        const queryKey = ['sessionImprovementV3', ownerId, sessionId];
        void client.cancelQueries({ queryKey }).then(() => client.invalidateQueries({ queryKey }));
    }, [reviewed, sessionId, ownerId, client]);
    const score = sessionImprovementScoreLabel(query.data);
    const note = partialTotalNote(query.data, coachingUnavailable);
    return (
        <section
            className="mt-3.5 rounded-[14px] border border-neutral-border-strong bg-white px-5 py-[18px]"
            aria-label="Session improvement" aria-live="polite" aria-busy={query.isFetching} data-testid="after-take-improvement"
            data-state={score !== null ? 'measured' : query.isPending ? 'checking' : 'unavailable'}
        >
            <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-[14px] font-bold text-neutral-secondary">Session improvement</h3>
                <ScoreBreakdown improvement={query.data}><span className="text-[24px] font-extrabold tracking-[-0.02em] text-neutral-heading [font-variant-numeric:tabular-nums]" data-testid="after-take-improvement-value">{score ?? '—'}</span></ScoreBreakdown>
            </div>
            <p className="mt-1 text-[13px] text-neutral-secondary" data-testid="after-take-improvement-detail">
                {query.isError && score === null ? 'Session improvement couldn’t load. You can see it in Progress.'
                    : sessionImprovementChangeLabel(query.data) ?? sessionImprovementReason(query.data)}
            </p>
            {query.data?.status === 'baseline' && <p className="mt-1 text-[13px] text-neutral-secondary" data-testid="baseline-assessment-explainer">{BASELINE_ASSESSMENT_COPY}</p>}
            {note && <p className="mt-1 text-[13px] text-neutral-secondary" data-testid="score-partial-total">
                {coachingUnavailable && <CloudOff className="mr-1.5 inline-block h-4 w-4 align-[-3px] text-state-error" aria-hidden="true" />}{note}
            </p>}
        </section>
    );
}
