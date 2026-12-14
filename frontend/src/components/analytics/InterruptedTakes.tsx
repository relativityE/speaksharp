import React from 'react';
import type { InterruptedTake } from '@/lib/storage';
import { TEST_IDS } from '@/constants/testIds';
import { Button } from '@/components/ui/button';
import { mmss, plural, shortDate, shortTime } from '@/lib/displayFormat';

/**
 * J5.c (PO, Dec 7 22:59Z; Sam's calls): a take whose page closed mid-recording, recovered from its last checkpoint, shows in
 * History clearly labelled INTERRUPTED with the partial numbers it reached. It is never a normal completed take: no
 * Compare, no Open, no PDF, no transcript and no coaching, and it never counts toward Progress or comparisons.
 */
export const InterruptedTakeItem: React.FC<{ take: InterruptedTake }> = ({ take }) => {
    const when = `${shortDate(take.created_at)}, ${shortTime(take.created_at)}`;
    const { duration_seconds, total_words, wpm } = take.metrics;
    return (
        <div className="flex flex-col gap-1.5 px-5 py-4" data-testid={`${TEST_IDS.INTERRUPTED_TAKE_ITEM}-${take.id}`}>
            <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-full bg-neutral-band px-2.5 py-0.5 text-[12px] font-bold uppercase tracking-wide text-neutral-secondary">Interrupted</span>
                <span className="text-[15px] font-bold text-neutral-heading">{when}</span>
                <span className="ml-auto text-[14px] font-bold tabular-nums text-neutral-secondary">{mmss(duration_seconds)}</span>
            </div>
            <p className="text-[14px] text-neutral-secondary">
                {plural(total_words, 'word', 'words')} · {Math.round(wpm)} wpm. It ended before it was saved, so it was recovered only through its last checkpoint, with no transcript. It’s partial and doesn’t count toward Progress, comparisons or coaching.
            </p>
        </div>
    );
};

/** J5.c (Sam, Dec 13): the interrupted list could not be read; History says so and offers Retry. */
export interface InterruptedTakesReadFailed {
    checking: boolean;
    onRetry: () => void;
}

export const InterruptedTakesSection: React.FC<{ takes: InterruptedTake[]; readFailed?: InterruptedTakesReadFailed | null }> = ({ takes, readFailed = null }) => {
    if (readFailed) {
        return (
            <div className="mt-6">
                <h3 className="mb-3 text-[16px] font-extrabold text-neutral-heading">Interrupted takes</h3>
                <div role="status" className="flex flex-wrap items-center gap-3 rounded-[14px] border border-neutral-border-strong bg-white px-5 py-4" data-testid={TEST_IDS.INTERRUPTED_TAKE_READ_FAILED}>
                    <p className="text-[14px] text-neutral-secondary">Interrupted takes can&rsquo;t load right now. Retry to check for a take that ended before it was saved.</p>
                    <Button variant="outline" size="sm" className="ml-auto" onClick={readFailed.onRetry} disabled={readFailed.checking} data-testid={TEST_IDS.INTERRUPTED_TAKE_RETRY}>
                        {readFailed.checking ? 'Checking…' : 'Retry'}
                    </Button>
                </div>
            </div>
        );
    }
    if (takes.length === 0) return null;
    return (
        <div className="mt-6">
            <h3 className="mb-3 text-[16px] font-extrabold text-neutral-heading">Interrupted takes</h3>
            <div className="divide-y divide-neutral-border-soft overflow-hidden rounded-[14px] border border-neutral-border-strong bg-white" data-testid={TEST_IDS.INTERRUPTED_TAKE_LIST}>
                {takes.slice(0, 2).map((take) => <InterruptedTakeItem key={take.id} take={take} />)}
            </div>
        </div>
    );
};
