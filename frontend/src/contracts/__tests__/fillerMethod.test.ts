import { describe, expect, it } from 'vitest';
import { hasValidPauseEvidence } from '@/contracts/pauseEvidence';
import { FILLER_MARKS, fillerMethodOf, sameFillerMethod, savedFromFinalDecode } from '../fillerMethod';

describe('#1818: how a saved take\'s fillers were counted', () => {
    const pauses = { totalPauses: 3, averagePauseDuration: 1, longestPause: 2, pausesPerMinute: 3, silencePercentage: 20, transitionPauses: 2, extendedPauses: 1 };

    it.each<[string, unknown, string]>([
        ['no measurements', null, 'plain'], ['none read', undefined, 'plain'], ['an older take', pauses, 'plain'], ['a take without pauses', {}, 'plain'],
        ['a complete filler pass', { ...pauses, fillerPass: 1 }, 'mark-1'], ['the mark alone', { fillerPass: 1 }, 'mark-1'],
        ...Object.values(FILLER_MARKS).map((mark) => [`listed way ${mark}`, { ...pauses, fillerPass: mark }, `mark-${mark}`] satisfies [string, unknown, string]),
    ])('%s', (_name, saved, method) => { expect(fillerMethodOf(saved)).toBe(method); });

    it.each([[6], [0], ['1'], [true], [null], [undefined], [{}], [1.5]])('an unknown mark (%j) compares with nothing, itself included', (fillerPass) => {
        const unknown = { ...pauses, fillerPass };
        expect(fillerMethodOf(unknown)).toBeNull();
        for (const other of [unknown, pauses, { fillerPass: 1 }, null]) expect(sameFillerMethod(unknown, other)).toBe(false);
    });

    it.each([['text', 'fillerPass'], ['a list', [1]], ['a number', 1]])('%s is not a measurements map', (_name, saved) => { expect(fillerMethodOf(saved)).toBeNull(); });

    it('compares like with like only', () => {
        expect(sameFillerMethod(pauses, null)).toBe(true);
        expect(sameFillerMethod({ fillerPass: 1 }, { ...pauses, fillerPass: 1 })).toBe(true);
        expect(sameFillerMethod(pauses, { ...pauses, fillerPass: 1 })).toBe(false);
        // Each way finds a different share of the fillers, so every pair of different ways, the older plain decode included, is kept apart.
        const ways = [null, ...Object.values(FILLER_MARKS).map((mark) => ({ fillerPass: mark }))];
        for (const a of ways) for (const b of ways) expect([a, b, sameFillerMethod(a, b)]).toEqual([a, b, a === b]);
    });

    it('the mark is never pause evidence, and never spoils it', () => {
        expect(hasValidPauseEvidence({ fillerPass: 1 })).toBe(false);
        expect(hasValidPauseEvidence({ ...pauses, fillerPass: 1 })).toBe(hasValidPauseEvidence(pauses));
    });

    it('holds only for the text the pass produced', () => {
        expect(savedFromFinalDecode('We should um, start  now.', 'We should um, start now')).toBe(true);
        expect(savedFromFinalDecode('Today, I um, think so.', 'today i um, think so'), 'the save tidies capitals and commas').toBe(true);
        expect(savedFromFinalDecode('We should start now.', 'We should um, start now')).toBe(false);
        expect(savedFromFinalDecode('Drum rolls.', 'um roll'), 'whole words').toBe(false);
        expect(savedFromFinalDecode('We should um start now and then uh continue.', 'We should um start now'), 'Stop saved the longer live text').toBe(false);
        expect(savedFromFinalDecode('So we should um start now.', 'We should um start now'), 'text before it').toBe(false);
        for (const none of [null, undefined, '', '  ']) expect(savedFromFinalDecode('We should start now.', none)).toBe(false);
    });
});
