/**
 * #38 (PO 2026-12-23) — one filler rule: um, uh, ah and "you know" count in the review, Progress and Session improvement;
 * "so", "like" and the other discourse markers never do. Fixtures agreed with the coaching service (60 s, 120 words).
 */
import { describe, expect, it } from 'vitest';
import { TRUE_FILLER_WORDS } from '@/config';
import { COUNTED_FILLER_KEYS } from '@/contracts/fillerCounts';
import { countedFillerEvidence, measuredFillerTotal } from '@/contracts/fillerEvidence';
import { calculateOverallStats } from '@/lib/analyticsUtils';
import { signalsFromSession } from '@/utils/aggregateProgress';
import { fillerTierKey } from '@/utils/fillerTiers';
import type { PracticeSession } from '@/types/session';
import { countedFillerRepeat } from '../countedFillers';
import { assessDelivery, type ImprovementEvaluation, type ImprovementSession } from '../sessionImprovement';

const ALL_DISCOURSE = { like: 9, so: 9, actually: 9, oh: 9, i_mean: 9, basically: 9, literally: 9, kind_of: 9, sort_of: 9 };
const FIXTURES: [string, unknown, number | null][] = [
    ['um with discourse markers', { um: 2, so: 5, like: 3 }, 2],
    ['every counted word plus all nine discourse markers', { um: 1, uh: 1, ah: 1, you_know: 1, ...ALL_DISCOURSE }, 4],
    ['discourse markers only', { so: 5, like: 3 }, null],
    ['an empty map', {}, null],
    ['a counted zero', { um: 0 }, null],
    ['a malformed count refuses the whole map', { um: 2, so: '5' }, null],
    ['an unknown key refuses the whole map', { um: 2, erm: 1 }, null],
    ['no map', null, null],
];
const row = (filler_counts: unknown) => ({
    id: 's', user_id: 'u', created_at: '2026-12-23T12:00:00Z', duration: 60, total_words: 120, wpm: 120, filler_counts,
}) as unknown as PracticeSession;

describe('#38 one counted-filler rule', () => {
    it('the saved keys are exactly the words the review counts', () => {
        expect(COUNTED_FILLER_KEYS.map(fillerTierKey).sort()).toEqual(TRUE_FILLER_WORDS.map(fillerTierKey).sort());
    });

    it.each(FIXTURES)('%s: evidence, Progress rate, chart point and composite agree', (_name, counts, expected) => {
        expect(measuredFillerTotal(countedFillerEvidence({ filler_counts: counts, total_words: 120 }))).toBe(expected);
        const stats = calculateOverallStats([row(counts)]);
        expect(stats.avgFillerWordsPerMin === null ? null : Number(stats.avgFillerWordsPerMin)).toBe(expected);
        const point = stats.chartData[0]['FW/min'];
        expect(point === null ? null : Number(point)).toBe(expected);
        expect(signalsFromSession(row(counts)).fillerRate).toBe(expected);
    });

    it('a discourse-only take adds neither fillers nor time to the average', () => {
        expect(Number(calculateOverallStats([row({ um: 3 }), row({ so: 30 })]).avgFillerWordsPerMin)).toBe(3);
    });

    it('Session improvement scores the same fillers whether or not discourse markers were said', () => {
        const evaluation = {
            session_id: 's', user_id: 'u', eligible: true, cohort_key: 'c', duration_seconds: 60, word_count: 120, wpm: 120,
            previous_comparable_session_id: null, baseline_session_id: null,
        } satisfies ImprovementEvaluation;
        const session = (filler_counts: unknown): ImprovementSession => ({
            id: 's', user_id: 'u', status: 'completed', created_at: '2026-12-23T12:00:00Z', product: 'open_mic', filler_counts,
            pause_metrics: { totalPauses: 3, averagePauseDuration: 1, longestPause: 2, pausesPerMinute: 3, silencePercentage: 20, transitionPauses: 2, extendedPauses: 1 },
        });
        const plain = assessDelivery(evaluation, session({ um: 2 }));
        expect(plain).not.toBeNull();
        expect(assessDelivery(evaluation, session({ um: 2, so: 5, like: 3 }))).toEqual(plain);
        expect(assessDelivery(evaluation, session({ um: 4 }))?.filler).toBeLessThan(plain?.filler ?? 0);
        // PO 2026-12-27: a count that ran and found none gets full filler marks; a map with no such zeros, or a refused one, gives no score.
        expect(assessDelivery(evaluation, session({ um: 0, uh: 0, ah: 0, you_know: 0, so: 5 }))?.filler).toBe(100);
        expect(assessDelivery(evaluation, session({ so: 5 }))).toBeNull();
        expect(assessDelivery(evaluation, session({ um: 2, so: '5' }))).toBeNull();
    });
});

describe('#38 a filler repeat is re-measured on both sides or not at all', () => {
    const rec = { target_direction: 'decrease' as const, target_units: '% of words' };
    const take = (fillerCounts: unknown, words = 100, measurements: unknown = null) => ({ fillerCounts, words, measurements });

    it.each([
        ['the plain decode, then the filler pass', null, { fillerPass: 1 }], ['the filler pass, then its plain fallback', { fillerPass: 1 }, { totalPauses: 2 }],
        ['the first filler pass, then the current one', { fillerPass: 1 }, { fillerPass: 2 }], ['a take read in full, then a long one read by the last step alone', { fillerPass: 2 }, { fillerPass: 3 }],
        ['a full reading, then one whose last step did not finish', { fillerPass: 2 }, { fillerPass: 4 }], ['the older plain decode, then the new one', null, { fillerPass: 5 }],
        ['an unknown mark on both', { fillerPass: 6 }, { fillerPass: 6 }],
    ])('#1818: one recording counted two ways is not eight more fillers (%s)', (_name, first, second) => {
        // The same minute of speech: 4 fillers heard by the plain decode, 12 with the filler pass.
        expect(countedFillerRepeat(rec, { before: 4, after: 12 }, take({ um: 4 }, 100, first), take({ um: 12 }, 100, second)))
            .toEqual({ status: 'unavailable', legacyConflict: true, fillerMethodDiffers: true });
    });

    it('#1818 control: two takes that both used the filler pass are compared', () => {
        expect(countedFillerRepeat(rec, { before: 4, after: 2 }, take({ um: 4 }, 100, { fillerPass: 1 }), take({ uh: 2 }, 100, { fillerPass: 1 })))
            .toMatchObject({ status: 'available', before: 4, after: 2 });
    });

    it('matching figures keep the saved outcome', () => {
        expect(countedFillerRepeat(rec, { before: 4, after: 2 }, take({ um: 4 }), take({ uh: 2 })))
            .toEqual({ status: 'available', metric: 'filler_rate', direction: 'decrease', units: '% of words', before: 4, after: 2, measurement: 'counted_fillers' });
    });

    it('dropping only "so" is not an improvement, and the old outcome is marked as conflicting', () => {
        expect(countedFillerRepeat(rec, { before: 10, after: 2 }, take({ um: 2, so: 8 }), take({ um: 2 })))
            .toMatchObject({ status: 'available', before: 2, after: 2, legacyConflict: true });
    });

    it.each([
        ['the original has no map', null, { um: 2 }], ['the repeat has no map', { um: 2 }, undefined],
        ['a side has only discourse markers', { so: 4 }, { um: 2 }], ['a side is malformed', { um: 2 }, { um: -1 }],
    ])('%s: unavailable, and the old outcome is not shown', (_name, before, after) => {
        expect(countedFillerRepeat(rec, { before: 4, after: 2 }, take(before), take(after))).toEqual({ status: 'unavailable', legacyConflict: true });
    });
});
