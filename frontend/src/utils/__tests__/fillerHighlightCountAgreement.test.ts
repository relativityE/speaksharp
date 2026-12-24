import { describe, it, expect } from 'vitest';
import { tokensFromTranscript } from '../transcriptTokens';
import { isCountedFillerText, countedFillerTotal } from '../fillerTiers';
import { countFillerWords } from '../fillerWordUtils';
import { builtInFillerKeyFor } from '../fillerVariants';

/**
 * PO 2026-12-23 (#37): when fillers are measured, the count and the transcript highlights (which also place the
 * waveform marks) come from one spelling table, so they agree word for word.
 */
const highlightedFillers = (text: string): string[] =>
    tokensFromTranscript(text)
        .map((t) => (t.filler && !isCountedFillerText(t.text) ? { ...t, filler: false } : t))
        .filter((t) => t.filler)
        .map((t) => t.text);

describe('#37 filler count = highlighted fillers', () => {
    it.each([
        ['Um so I think, uh, we should start.', ['Um', 'uh']],
        ['You know, the plan is you know simple.', ['You know', 'you know']],
        ['Like I said, basically we um, er, ah, hmm.', ['um', 'er', 'ah']],
        ['Umm, okay. Uhh, err, ahm.', ['Umm', 'Uhh', 'err', 'ahm']],
    ])('%s', (text, expected) => {
        const highlighted = highlightedFillers(text);
        expect(highlighted).toEqual(expected);
        expect(countedFillerTotal(countFillerWords(text))).toBe(expected.length);
    });

    it('negative control: discourse markers and non-filler sounds are neither counted nor highlighted', () => {
        const text = 'So like I basically actually literally kind of sort of mean it, hmm.';
        expect(highlightedFillers(text)).toEqual([]);
        expect(countedFillerTotal(countFillerWords(text))).toBe(0);
    });

    it('a spelling variant belongs to its built-in filler (shared colour and tier)', () => {
        expect(builtInFillerKeyFor('Umm')).toBe('um');
        expect(builtInFillerKeyFor('er')).toBe('uh');
        expect(builtInFillerKeyFor('kinda')).toBe(builtInFillerKeyFor('kind of'));
        expect(builtInFillerKeyFor('hmm')).toBeNull();
    });
});
