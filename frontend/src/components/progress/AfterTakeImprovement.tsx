import { useQuery } from '@tanstack/react-query';
import { loadSessionImprovement } from '@/services/progress/sessionImprovement';
import {
    SESSION_IMPROVEMENT_COMPARISON_LABEL, sessionImprovementPercentLabel, sessionImprovementReason,
} from '@/services/progress/sessionImprovementCopy';

/** The take's evaluation is written just after its save, so an early "unavailable" is read again before it is said. */
const REREAD_MS = 2_000;
const MAX_READS = 6;

async function readSettledImprovement(sessionId: string, ownerId: string, signal: AbortSignal) {
    for (let read = 1; ; read += 1) {
        const result = await loadSessionImprovement(sessionId, ownerId);
        if (result.status !== 'unavailable' || read >= MAX_READS) return result;
        await new Promise((resolve) => { setTimeout(resolve, REREAD_MS); });
        if (signal.aborted) return result; // another take or owner is on screen, or the user left
    }
}

/**
 * PO 2026-12-23 / 12-24 (#51): Session improvement on the after-recording screen. The SAME calculation, eligibility and wording
 * as Progress, for the confirmed saved take and its owner only; there is no second formula. No number appears until comparable
 * evidence exists: until then, and when there is none, the reason does.
 */
export function AfterTakeImprovement({ sessionId, ownerId }: { sessionId: string; ownerId: string }) {
    const query = useQuery({
        // Its own key: a take whose evaluation is still being written must never leave an "unavailable" in Progress's cache.
        queryKey: ['sessionImprovementV3', ownerId, sessionId, 'after-take'],
        queryFn: ({ signal }) => readSettledImprovement(sessionId, ownerId, signal),
        staleTime: 60_000,
        retry: false,
    });
    const percent = sessionImprovementPercentLabel(query.data);
    return (
        <section
            className="mt-3.5 rounded-[14px] border border-neutral-border-strong bg-white px-5 py-[18px]"
            aria-label="Session improvement" aria-live="polite" data-testid="after-take-improvement"
            data-state={percent !== null ? 'measured' : query.isPending ? 'checking' : 'unavailable'}
        >
            <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-[14px] font-bold text-neutral-secondary">Session improvement</h3>
                <span className="text-[24px] font-extrabold tracking-[-0.02em] text-neutral-heading [font-variant-numeric:tabular-nums]" data-testid="after-take-improvement-value">{percent ?? '—'}</span>
            </div>
            <p className="mt-1 text-[13px] text-neutral-secondary" data-testid="after-take-improvement-detail">
                {query.isError ? 'Session improvement couldn’t load. You can see it in Progress.'
                    : percent !== null ? `${SESSION_IMPROVEMENT_COMPARISON_LABEL}.` : sessionImprovementReason(query.data)}
            </p>
        </section>
    );
}
