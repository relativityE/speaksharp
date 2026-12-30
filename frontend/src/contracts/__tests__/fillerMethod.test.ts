import { describe, expect, it } from 'vitest';
import { hasValidPauseEvidence } from '@/contracts/pauseEvidence';
import { fillerMethodOf, sameFillerMethod, savedFromFillerPass } from '../fillerMethod';

describe('#1818: how a saved take\'s fillers were counted', () => {
    const pauses = { totalPauses: 3, averagePauseDuration: 1, longestPause: 2, pausesPerMinute: 3, silencePercentage: 20, transitionPauses: 2, extendedPauses: 1 };

    it.each([
        ['no measurements', null, 'plain'], ['none read', undefined, 'plain'], ['an older take', pauses, 'plain'], ['a take without pauses', {}, 'plain'],
        ['a complete filler pass', { ...pauses, fillerPass: 1 }, 'filler-pass-1'], ['the mark alone', { fillerPass: 1 }, 'filler-pass-1'],
        ['a complete pass of the current kind', { ...pauses, fillerPass: 2 }, 'filler-pass-2'],
    ])('%s', (_name, saved, method) => { expect(fillerMethodOf(saved)).toBe(method); });

    it.each([[3], [0], ['1'], [true], [null], [undefined], [{}], [1.5]])('an unknown mark (%j) compares with nothing, itself included', (fillerPass) => {
        const unknown = { ...pauses, fillerPass };
        expect(fillerMethodOf(unknown)).toBeNull();
        for (const other of [unknown, pauses, { fillerPass: 1 }, null]) expect(sameFillerMethod(unknown, other)).toBe(false);
    });

    it.each([['text', 'fillerPass'], ['a list', [1]], ['a number', 1]])('%s is not a measurements map', (_name, saved) => { expect(fillerMethodOf(saved)).toBeNull(); });

    it('compares like with like only', () => {
        expect(sameFillerMethod(pauses, null)).toBe(true);
        expect(sameFillerMethod({ fillerPass: 1 }, { ...pauses, fillerPass: 1 })).toBe(true);
        expect(sameFillerMethod(pauses, { ...pauses, fillerPass: 1 })).toBe(false);
        expect(sameFillerMethod({ fillerPass: 2 }, { ...pauses, fillerPass: 2 })).toBe(true);
        expect(sameFillerMethod({ fillerPass: 1 }, { fillerPass: 2 }), 'the current pass finds more fillers than the first').toBe(false);
    });

    it('the mark is never pause evidence, and never spoils it', () => {
        expect(hasValidPauseEvidence({ fillerPass: 1 })).toBe(false);
        expect(hasValidPauseEvidence({ ...pauses, fillerPass: 1 })).toBe(hasValidPauseEvidence(pauses));
    });

    it('holds only for the text the pass produced', () => {
        expect(savedFromFillerPass('We should um, start  now.', 'We should um, start now')).toBe(true);
        expect(savedFromFillerPass('Today, I um, think so.', 'today i um, think so'), 'the save tidies capitals and commas').toBe(true);
        expect(savedFromFillerPass('We should start now.', 'We should um, start now')).toBe(false);
        expect(savedFromFillerPass('Drum rolls.', 'um roll'), 'whole words').toBe(false);
        expect(savedFromFillerPass('We should um start now and then uh continue.', 'We should um start now'), 'Stop saved the longer live text').toBe(false);
        expect(savedFromFillerPass('So we should um start now.', 'We should um start now'), 'text before it').toBe(false);
        for (const none of [null, undefined, '', '  ']) expect(savedFromFillerPass('We should start now.', none)).toBe(false);
    });
});
