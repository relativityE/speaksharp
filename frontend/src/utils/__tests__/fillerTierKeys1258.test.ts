/**
 * #1258 D4 (PO 2026-10-07: "true fillers only") — one counting rule for every surface.
 *
 * The PO's 7 Oct take showed highlights 2 ("So", "You know"), a session count of 0 and a Recent-sessions count of 1.
 * Two defects: (1) highlights used the tokenizer's all-13 flag while counts used the counting tier; (2) the tier sets
 * use display keys ("You Know") while saved rows use snake_case ("you_know"), so a saved discourse marker missed both
 * sets and was counted as a custom word.
 *
 * PO 2026-12-23 (first real human rehearsal take): "you know" moved to the true tier, so it counts and highlights by
 * default. The cross-key casualties now use "I mean", which stays a discourse marker.
 */
import { describe, expect, it } from 'vitest';
import { countedFillerMap, countedFillerTotal, fillerTierBreakdown, fillerTierKey, isCountedFillerText } from '@/utils/fillerTiers';
import { tokensFromTranscript } from '@/utils/transcriptTokens';

const PO_TRANSCRIPT = 'The tomatoes need more sun. So next week we will move four plants. You know, the soil there is also better. Please let me know.';

describe('#1258 D4 — the counting tier reads saved and live keys the same way', () => {
    it('CASUALTY: a saved { i_mean: 1, so: 1 } counts 0 by default, exactly like the live { I Mean, so }', () => {
        expect(countedFillerTotal({ i_mean: 1, so: 1 })).toBe(0);
        expect(countedFillerTotal({ 'I Mean': { count: 1, color: '' }, so: { count: 1, color: '' } } as never)).toBe(0);
        expect(countedFillerMap({ i_mean: 2, kind_of: 1, sort_of: 1 })).toEqual({});
    });
    it('PO 2026-12-23: "you know" is a coachable filler, saved and live keys alike', () => {
        expect(countedFillerTotal({ you_know: 1, so: 1 })).toBe(1);
        expect(countedFillerTotal({ 'You Know': { count: 1, color: '' }, so: { count: 1, color: '' } } as never)).toBe(1);
        expect(countedFillerMap({ you_know: 1, i_mean: 2, kind_of: 1, sort_of: 1 })).toEqual({ you_know: { count: 1, color: '' } });
    });
    it('saved multi-word markers land in their tier; discourse markers count only when opted in', () => {
        expect(fillerTierBreakdown({ you_know: 1, i_mean: 2, um: 3 })).toMatchObject({ trueFillers: 4, discourseMarkers: 2, customWords: 0, countedTotal: 4 });
        expect(countedFillerTotal({ i_mean: 2, um: 3 }, { includeDiscourseMarkers: true })).toBe(5);
    });
    it('a genuine custom word still counts, and a user word matches across spellings', () => {
        expect(countedFillerTotal({ basically_kinda: 2 })).toBe(2);
        expect(countedFillerTotal({ you_know: 1 }, { userWords: ['You know'] })).toBe(1);
        expect(fillerTierKey('You_Know')).toBe('you know');
    });
});

describe('#1258 D4 — highlights follow the same rule as the count', () => {
    it('CASUALTY (PO 7 Oct take): "So" is not highlighted under the default; "You know" is (PO 2026-12-23)', () => {
        const highlighted = tokensFromTranscript(PO_TRANSCRIPT).filter((t) => t.filler && isCountedFillerText(t.text));
        expect(highlighted.map((t) => t.text)).toEqual(['You know']);
    });
    it('um, uh and you know are highlighted; a discourse marker only when opted in', () => {
        expect(isCountedFillerText('Um,')).toBe(true);
        expect(isCountedFillerText('uh')).toBe(true);
        expect(isCountedFillerText('You know')).toBe(true);
        expect(isCountedFillerText('I mean')).toBe(false);
        expect(isCountedFillerText('I mean', { includeDiscourseMarkers: true })).toBe(true);
    });
});
