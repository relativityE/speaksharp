import { countedFillerEvidence, measuredFillerTotal } from '@/contracts/fillerEvidence';
import { sameFillerMethod } from '@/contracts/fillerMethod';
import type { RepeatResultView } from './loadSessionProgress';

/** One take's saved filler map and the word count of its evaluation. */
export interface CountedFillerTake { fillerCounts: unknown; words: number | null | undefined; /** The take's `pause_metrics`, which says how its fillers were counted (#1818). */ measurements: unknown }

/** Criterion 6: pace was measured over another part of one take, so neither its values nor the stored outcome made from them are shown. */
export const PACE_METHOD_DIFFERS = { status: 'unavailable', legacyConflict: true, paceMethodDiffers: true } as const satisfies RepeatResultView;
/** Nothing measured on fillers is compared between takes that counted them in different ways (#1818). */
export const FILLER_METHOD_DIFFERS = { status: 'unavailable', legacyConflict: true, fillerMethodDiffers: true } as const satisfies RepeatResultView;

/** Counted fillers per 100 words, or null when not measured. A best-effort zero is a value: 3 fillers, then none, is a change worth showing. */
const percentOfWords = ({ fillerCounts, words }: CountedFillerTake): number | null => {
    const counted = measuredFillerTotal(countedFillerEvidence({ filler_counts: fillerCounts, total_words: words }));
    return counted === null || typeof words !== 'number' || words <= 0 ? null : (counted / words) * 100;
};

/** Both takes' counted fillers, or null when either has none measured or they were counted in different ways (#1818). */
export function compareCountedFillers(original: CountedFillerTake, repeat: CountedFillerTake): { before: number; after: number } | null {
    if (!sameFillerMethod(original.measurements, repeat.measurements)) return null;
    const before = percentOfWords(original);
    const after = percentOfWords(repeat);
    return before === null || after === null ? null : { before, after };
}

/**
 * #38 (PO 2026-12-23, review) — a filler repeat re-measured from BOTH takes' saved maps, counting only um, uh, ah
 * and "you know", in the original units (percent of words). The server's `source_metric_value`, outcome and target count
 * every tracked word; they are never rewritten, and replacing one side alone would invent an improvement.
 *
 * `legacyConflict` is set when either side differs from the server's figure, or cannot be counted at all: the stored
 * target and outcome were then judged on different words, so a surface must not show them beside these values.
 */
export function countedFillerRepeat(
    recommendation: { target_direction: 'decrease' | 'increase' | 'maintain'; target_units: string },
    server: { before: number; after: number },
    original: CountedFillerTake, repeat: CountedFillerTake,
): RepeatResultView {
    // #1818: the server's outcome compared the two counts as if they were made the same way, so it is not shown either.
    if (!sameFillerMethod(original.measurements, repeat.measurements)) return FILLER_METHOD_DIFFERS;
    const counted = compareCountedFillers(original, repeat);
    if (counted === null) return { status: 'unavailable', legacyConflict: true };
    const { before, after } = counted;
    const same = (a: number, b: number) => Math.abs(a - b) < 0.005; // the server may store a rounded percent
    return {
        status: 'available', metric: 'filler_rate', direction: recommendation.target_direction, units: recommendation.target_units,
        before, after, measurement: 'counted_fillers',
        ...(same(before, server.before) && same(after, server.after) ? {} : { legacyConflict: true as const }),
    };
}
