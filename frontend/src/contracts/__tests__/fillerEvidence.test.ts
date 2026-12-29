import { describe, expect, it } from 'vitest';
import { countFillerWords } from '@/utils/fillerWordUtils';
import { flattenToFillerCounts } from '@/utils/nextAction';
import { countedFillerEvidence, fillerCountRan, fillerEvidenceKind, measuredFillerTotal, validWordCount } from '../fillerEvidence';

// #1472 — one filler-evidence rule for the live review and every persisted surface (Browser PM 6102096434).

describe('fillerEvidenceKind — the shared rule', () => {
    it('a positive count is observed — even when the word count says no speech (inconsistent inputs keep the truthful count)', () => {
        expect(fillerEvidenceKind({ available: true, total: 2, words: 120, countRan: false })).toBe('observed');
        expect(fillerEvidenceKind({ available: true, total: 1, words: 0, countRan: false })).toBe('observed');
        expect(fillerEvidenceKind({ available: true, total: 1, words: null, countRan: false })).toBe('observed');
    });
    it('a zero over words is a best-effort zero only when the count ran', () => {
        expect(fillerEvidenceKind({ available: true, total: 0, words: 120, countRan: true })).toBe('zero_detected');
        expect(fillerEvidenceKind({ available: true, total: 0, words: 0, countRan: true })).toBe('no_speech');
        expect(fillerEvidenceKind({ available: true, total: 0, words: null, countRan: true })).toBe('unavailable');
        expect(fillerEvidenceKind({ available: false, total: 0, words: 120, countRan: true })).toBe('unavailable');
    });
    it('a zero over words with no count behind it is unobservable; no words is no_speech; an unknown word count is unavailable', () => {
        expect(fillerEvidenceKind({ available: true, total: 0, words: 120, countRan: false })).toBe('unobservable');
        expect(fillerEvidenceKind({ available: true, total: 0, words: 0, countRan: false })).toBe('no_speech');
        expect(fillerEvidenceKind({ available: true, total: 0, words: null, countRan: false })).toBe('unavailable');
    });
    it('an unavailable map is unavailable whatever the word count says', () => {
        for (const words of [null, 0, 120]) expect(fillerEvidenceKind({ available: false, total: 0, words, countRan: false })).toBe('unavailable');
    });
    it('CASUALTY: a non-integer, negative or non-finite word count is not authority for a zero', () => {
        for (const words of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect({ words, kind: fillerEvidenceKind({ available: true, total: 0, words, countRan: false }) }).toEqual({ words, kind: 'unavailable' });
        }
    });
});

describe('fillerCountRan — did a count really run', () => {
    const zeros = { um: 0, uh: 0, ah: 0, you_know: 0 };
    it('reads the live and the saved shape of a real count over clean speech, and both give 0', () => {
        const live = countFillerWords('We should start the pilot next week with one team');
        const saved = flattenToFillerCounts(live);
        expect([fillerCountRan(live), fillerCountRan(saved)]).toEqual([true, true]);
        expect(measuredFillerTotal(countedFillerEvidence({ filler_counts: saved, total_words: 10 }))).toBe(0);
    });
    it('CASUALTY: an absent, empty, partial or malformed map never proves a zero', () => {
        expect(flattenToFillerCounts(null)).toEqual({});
        for (const counts of [null, undefined, {}, [], 'um', { um: 0 }, { like: 2 }, { ...zeros, you_know: undefined }, { ...zeros, um: -1 }, { ...zeros, uh: 0.5 }]) {
            expect({ counts, ran: fillerCountRan(counts) }).toEqual({ counts, ran: false });
            expect(measuredFillerTotal(countedFillerEvidence({ filler_counts: counts, total_words: 140 }))).toBeNull();
        }
    });
});

describe('validWordCount', () => {
    it('accepts only finite non-negative integers', () => {
        expect([0, 1, 120].map(validWordCount)).toEqual([0, 1, 120]);
        for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '120', null, undefined, {}]) expect(validWordCount(bad)).toBeNull();
    });
});

describe('countedFillerEvidence — saved sessions (filler_counts + total_words)', () => {
    it('observed counts keep their total and map', () => {
        expect(countedFillerEvidence({ filler_counts: { um: 2, uh: 1 }, total_words: 140 })).toEqual({ kind: 'observed', total: 3, counts: { um: 2, uh: 1 } });
        expect(countedFillerEvidence({ filler_counts: { um: 1 }, total_words: 0 })).toMatchObject({ kind: 'observed', total: 1 });
    });
    it('CASUALTY: an empty map over saved words is unobservable — never a clean or scorable zero', () => {
        const e = countedFillerEvidence({ filler_counts: {}, total_words: 140 });
        expect(e).toEqual({ kind: 'unobservable' });
        expect(measuredFillerTotal(e)).toBeNull();
    });
    it('an empty map with zero words is no_speech, distinct from unobservable', () => {
        expect(countedFillerEvidence({ filler_counts: {}, total_words: 0 })).toEqual({ kind: 'no_speech' });
    });
    it('CASUALTY: an empty map with a missing or invalid word count is unavailable (legacy rows withheld, never zero)', () => {
        for (const total_words of [undefined, null, '140', -3, 1.2]) {
            expect({ total_words, e: countedFillerEvidence({ filler_counts: {}, total_words }) }).toEqual({ total_words, e: { kind: 'unavailable' } });
        }
    });
    it('CASUALTY: an absent or invalid filler map is unavailable', () => {
        for (const filler_counts of [undefined, null, [], 'um', { um: 'x' }, { notAFiller: 2 }]) {
            expect(countedFillerEvidence({ filler_counts, total_words: 140 }).kind).toBe('unavailable');
        }
    });
});

describe('parity and no invented zero', () => {
    const maps: Array<[unknown, boolean, number]> = [[{}, true, 0], [{ um: 2 }, true, 2], [null, false, 0],
        [{ um: 0, uh: 0, ah: 0, you_know: 0 }, true, 0], [{ like: 2 }, true, 0]];
    const words: unknown[] = [0, 7, 140, null, -1, 2.5];
    it('the persisted reader and the in-memory rule agree for every map × word-count input', () => {
        for (const [filler_counts, available, total] of maps) {
            for (const w of words) {
                const persisted = countedFillerEvidence({ filler_counts, total_words: w }).kind;
                const inMemory = fillerEvidenceKind({ available, total, words: validWordCount(w), countRan: fillerCountRan(filler_counts) });
                expect({ filler_counts, w, persisted }).toEqual({ filler_counts, w, persisted: inMemory });
            }
        }
    });
    it('only observed evidence or a best-effort zero yields a metric total', () => {
        for (const [filler_counts] of maps) {
            for (const w of words) {
                const e = countedFillerEvidence({ filler_counts, total_words: w });
                expect(measuredFillerTotal(e) === null).toBe(e.kind !== 'observed' && e.kind !== 'zero_detected');
            }
        }
    });
});
