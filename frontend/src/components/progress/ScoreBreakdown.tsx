import { useState, type ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SCORE_POINTS, scoreParts, type ScoreMetric, type SessionImprovement } from '@/services/progress/sessionImprovement';
import { measuredCopy, SCORE_PART_COPY, TRANSCRIPT_NOT_SCORED_COPY, transcriptPartLines } from '@/services/progress/sessionImprovementCopy';

/**
 * PO 2026-12-27: hover, focus or tap the score to see the points each part earned. Without a score it shows what each part is worth.
 */
export function ScoreBreakdown({ improvement, children }: { improvement: SessionImprovement | undefined; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    const scored = improvement?.status === 'comparison' || improvement?.status === 'baseline' ? improvement : null;
    const parts = scored && scoreParts(scored.current);
    const measured = scored?.measured;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" data-testid="score-breakdown-trigger"
                    className="rounded-sm text-left underline decoration-dotted decoration-1 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen(true); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOpen(false); }}
                    // The mouse already opened it by arriving; a click must not close it again.
                    onClick={(e) => { if (open) { e.preventDefault(); } }}
                >
                    {children}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 text-sm" data-testid="score-breakdown"
                onOpenAutoFocus={(e) => e.preventDefault()}>
                <p className="font-semibold">What makes up the {scored?.outOf ?? 100} points</p>
                {parts ? <>
                    <ul className="mt-2 space-y-1.5">{parts.map(({ metric, earned, max }) => (
                        <li key={metric} data-testid={`score-part-${metric}`}>
                            <span className="flex justify-between font-medium"><span>{SCORE_PART_COPY[metric].name}</span><span data-testid="score-part-points">{earned} / {max}</span></span>
                            {measured && measuredCopy(metric, measured) && <span className="block text-xs">{measuredCopy(metric, measured)}</span>}
                            {metric === 'content' && measured && transcriptPartLines(measured).map(line => <span key={line} className="block text-xs" data-testid="score-transcript-line">{line}</span>)}
                            <span className="block text-xs text-muted-foreground">{SCORE_PART_COPY[metric].rule}</span>
                        </li>
                    ))}</ul>
                    <p className="mt-2 border-t pt-2 font-semibold" data-testid="score-sum">
                        {parts.map(p => p.earned).join(' + ')} = {parts.reduce((sum, p) => sum + p.earned, 0)} / {scored?.outOf}
                    </p>
                    {!parts.some(p => p.metric === 'content') && <p className="mt-1 text-xs text-muted-foreground">{TRANSCRIPT_NOT_SCORED_COPY}</p>}
                </> : <p className="mt-2 text-xs">
                    {(Object.entries(SCORE_POINTS) as [ScoreMetric, number][]).map(([metric, max]) => `${SCORE_PART_COPY[metric].name} ${max}`).join(' + ')} = 100
                </p>}
            </PopoverContent>
        </Popover>
    );
}
