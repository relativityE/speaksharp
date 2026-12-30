import { describe, expect, it } from 'vitest';
import { holdsSoftSpeech, isLoneWordAudio, LEAD_IN_SAMPLES, needsLeadIn } from '../quietSpeech';

const SR = 16_000;
const ROOM = 0.0016;
let seed = 7;
const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 1073741824 - 1; };
const make = (seconds: number, level: (t: number) => number) =>
    Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => noise() * Math.sqrt(3) * level(i / SR));
/** Words of 0.2 s with a 0.08 s dip back to the room between them, at `loudness`. */
const words = (loudness: number) => (t: number) => (t % 0.28 < 0.2 ? loudness : ROOM);
const between = (from: number, to: number, level: (t: number) => number) => (t: number) => (t >= from && t < to ? level(t) : ROOM);

describe('speech judged against the room it is spoken in', () => {
    it.each([0.02, 0.028, 0.04])('a soft sentence at %f in a quiet room is speech', (loudness) => {
        expect(holdsSoftSpeech(make(3, words(loudness)))).toBe(true);
        expect(holdsSoftSpeech(make(5, between(1, 4, words(loudness)))), 'with pauses around it').toBe(true);
    });

    it.each<[string, (t: number) => number]>([
        ['the room', () => ROOM],
        ['steady hiss', () => 0.02],
        ['loud steady hiss', () => 0.2],
        ['typing', (t) => (t % 0.33 < 0.012 ? 0.12 : ROOM)],
        ['the end of a word already heard', between(0, 0.3, () => 0.05)],
        ['a sentence no louder than twice the noise around it', (t) => (t % 0.28 < 0.2 ? 0.02 : 0.01)],
    ])('%s is not', (_name, level) => {
        expect(holdsSoftSpeech(make(3, level))).toBe(false);
    });

    it('one word with quiet on both sides is a word of its own; a sound that touches either end, a click or no sound is not', () => {
        expect(isLoneWordAudio(make(2, between(0.6, 1, () => 0.1)))).toBe(true);
        expect(isLoneWordAudio(make(2, between(0, 0.4, () => 0.1)))).toBe(false);
        expect(isLoneWordAudio(make(2, between(1.6, 2, () => 0.1)))).toBe(false);
        expect(isLoneWordAudio(make(2, between(1, 1.05, () => 0.3)))).toBe(false);
        expect(isLoneWordAudio(make(2, () => ROOM))).toBe(false);
        expect(isLoneWordAudio(new Float32Array(0))).toBe(false);
    });

    it('gives back the quiet before a lone word that starts its piece, and only then', () => {
        const quiet = make(LEAD_IN_SAMPLES / SR, () => ROOM);
        const word = make(1, between(0.04, 0.36, () => 0.2));
        expect(isLoneWordAudio(word), 'taken for a scrap without it').toBe(false);
        expect(needsLeadIn(word, quiet)).toBe(true);
        expect(isLoneWordAudio(Float32Array.from([...quiet, ...word]))).toBe(true);

        expect(needsLeadIn(word, make(0.2, between(0.15, 0.2, () => 0.2))), 'the word began before the cut').toBe(false);
        expect(needsLeadIn(word, new Float32Array(0)), 'the start of the take').toBe(false);
        expect(needsLeadIn(make(1, between(0.3, 0.62, () => 0.2)), quiet), 'it has its own quiet').toBe(false);
        expect(needsLeadIn(make(3, words(0.2)), quiet), 'a sentence').toBe(false);
        expect(needsLeadIn(make(1, () => ROOM), quiet), 'no sound').toBe(false);
    });
});
