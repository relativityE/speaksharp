import { useQuery } from '@tanstack/react-query';
import { ScoreBreakdown } from './ScoreBreakdown';
import { loadSessionImprovement, type SessionImprovement } from '@/services/progress/sessionImprovement';
import {
    sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel,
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
 */
export function AfterTakeImprovement({ sessionId, ownerId }: { sessionId: string; ownerId: string }) {
    const query = useQuery({
        // Its own key: a take whose evaluation is still being written must never leave an "unavailable" in Progress's cache.
        queryKey: ['sessionImprovementV3', ownerId, sessionId, 'after-take'],
        queryFn: ({ signal }) => readSettledImprovement(sessionId, ownerId, signal),
        staleTime: 60_000,
        retry: false,
    });
    const score = sessionImprovementScoreLabel(query.data);
    return (
        <section
            className="mt-3.5 rounded-[14px] border border-neutral-border-strong bg-white px-5 py-[18px]"
            aria-label="Session improvement" aria-live="polite" data-testid="after-take-improvement"
            data-state={score !== null ? 'measured' : query.isPending ? 'checking' : 'unavailable'}
        >
            <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-[14px] font-bold text-neutral-secondary">Session improvement</h3>
                <ScoreBreakdown improvement={query.data}><span className="text-[24px] font-extrabold tracking-[-0.02em] text-neutral-heading [font-variant-numeric:tabular-nums]" data-testid="after-take-improvement-value">{score ?? '—'}</span></ScoreBreakdown>
            </div>
            <p className="mt-1 text-[13px] text-neutral-secondary" data-testid="after-take-improvement-detail">
                {query.isError ? 'Session improvement couldn’t load. You can see it in Progress.'
                    : sessionImprovementChangeLabel(query.data) ?? sessionImprovementReason(query.data)}
            </p>
        </section>
    );
}
