import { useState, type ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { scoreParts, type ScoreMetric, type SessionImprovement } from '@/services/progress/sessionImprovement';
import { measuredCopy, OPEN_MIC_CONTENT_COPY, SCORE_PART_COPY, SCORE_POINTS_BY_PRODUCT } from '@/services/progress/sessionImprovementCopy';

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
                <p className="font-semibold">What makes up the 100 points</p>
                {parts ? <>
                    <ul className="mt-2 space-y-1.5">{parts.map(({ metric, earned, max }) => (
                        <li key={metric} data-testid={`score-part-${metric}`}>
                            <span className="flex justify-between font-medium"><span>{SCORE_PART_COPY[metric].name}</span><span>{earned} / {max}</span></span>
                            {measured && measuredCopy(metric, measured) && <span className="block text-xs">{measuredCopy(metric, measured)}</span>}
                            <span className="block text-xs text-muted-foreground">{SCORE_PART_COPY[metric].rule}</span>
                        </li>
                    ))}</ul>
                    <p className="mt-2 border-t pt-2 font-semibold" data-testid="score-sum">
                        {parts.map(p => p.earned).join(' + ')} = {parts.reduce((sum, p) => sum + p.earned, 0)} / 100
                    </p>
                    {!parts.some(p => p.metric === 'content') && <p className="mt-1 text-xs text-muted-foreground">{OPEN_MIC_CONTENT_COPY}</p>}
                </> : SCORE_POINTS_BY_PRODUCT.map(({ product, points }) => (
                    <p key={product} className="mt-2 text-xs">
                        <span className="font-semibold">{product}: </span>
                        {(Object.entries(points) as [ScoreMetric, number][]).map(([metric, max]) => `${SCORE_PART_COPY[metric].name} ${max}`).join(' + ')} = 100
                    </p>
                ))}
            </PopoverContent>
        </Popover>
    );
}
