import { describe, expect, it, vi } from 'vitest';
import { decodePauseWindows, finishedTake, joinWindows, pauseWindows } from '../pauseWindows';

const SR = 16_000;
/** `[seconds, amplitude]` pieces of a tone: a stand-in for speech with real pauses. */
const take = (...pieces: Array<[number, number]>) => {
    const audio = new Float32Array(Math.round(pieces.reduce((sum, [s]) => sum + s, 0) * SR));
    let at = 0;
    for (const [seconds, amplitude] of pieces) for (let n = 0; n < Math.round(seconds * SR); n++, at++) audio[at] = amplitude * Math.sin(at * 0.2);
    return audio;
};
const seconds = (windows: Float32Array[] | null) => windows!.map((w) => +(w.length / SR).toFixed(1));

describe('a finished take is cut at its pauses', () => {
    const peak = (audio: Float32Array, from: number, to: number) => audio.slice(from * SR, to * SR).reduce((most, x) => Math.max(most, Math.abs(x)), 0);

    it('is one window when it fits in one', () => {
        expect(seconds(pauseWindows(take([20, 0.2]), 30))).toEqual([20]);
    });

    it('cuts in the middle of the quietest moment, not at the limit', () => {
        const [first, second] = pauseWindows(take([25, 0.2], [0.6, 0], [20, 0.2]), 30)!;
        expect(first.length / SR).toBeGreaterThan(25.1);
        expect(first.length / SR).toBeLessThan(25.5);
        expect(first.length + second.length).toBe(45.6 * SR);
    });

    /** Speech that pauses for a third of a second at the end of every seven seconds. */
    const talk = (length: number) => { const audio = take([length, 0.2]); for (let i = 0; i < audio.length; i++) if (i % (7 * SR) >= 6.65 * SR) audio[i] = 0; return audio; };

    it.each([31, 65, 190, 331])('decodes every sample of a %s s take exactly once, in windows the model can hold, cut only in pauses', (length) => {
        const audio = talk(length);
        const windows = pauseWindows(audio, 30)!;
        expect(windows.every((w) => w.length > 0 && w.length <= 30 * SR)).toBe(true);
        const ends = windows.map((w) => w.byteOffset / 4 + w.length);
        expect(windows.map((w) => w.byteOffset / 4), 'each window starts where the last one ended').toEqual([0, ...ends.slice(0, -1)]);
        expect(ends[ends.length - 1]).toBe(audio.length);
        expect(ends.slice(0, -1).filter((cut) => audio.slice(cut - 800, cut + 800).some((x) => x !== 0)), 'cuts inside a word').toEqual([]);
    });

    it('goes back to an earlier pause when the last eight seconds of a window have none', () => {
        const [first, second] = pauseWindows(take([17, 0.2], [0.6, 0], [20, 0.2]), 30)!;
        expect(first.length / SR).toBeGreaterThan(17.1);
        expect(first.length / SR).toBeLessThan(17.5);
        expect(first.length + second.length).toBe(37.6 * SR);
    });

    it.each([
        ['steady speech', take([40, 0.2])],
        ['speech whose quietest moments are only between sounds (14 dB down)', take(...Array.from({ length: 50 }, () => [[0.5, 0.2], [0.3, 0.04]] as Array<[number, number]>).flat())],
        ['speech with short stops inside words (0.1 s of silence)', take(...Array.from({ length: 70 }, () => [[0.5, 0.2], [0.1, 0]] as Array<[number, number]>).flat())],
        ['a pause only in the first window', take([20, 0.2], [0.6, 0], [45, 0.2])],
        ['a soft phrase that goes on straight after loud speech', take([25, 0.2], [20, 0.015])],
        ['a soft phrase between loud speech', take([24, 0.2], [4, 0.015], [20, 0.2])],
    ])('never cuts inside a word: leaves the whole take to the overlapping decode for %s', (_name, audio) => {
        expect(pauseWindows(audio, 30)).toBeNull();
    });

    it('never makes many small windows: with a pause only in the first half of a window, the take is not cut', () => {
        expect(pauseWindows(take([10, 0.2], [0.6, 0], [25, 0.2]), 30)).toBeNull();
        const often = pauseWindows(take(...Array.from({ length: 150 }, () => [[1.5, 0.2], [0.5, 0]] as Array<[number, number]>).flat()), 30)!;
        expect(Math.min(...often.slice(0, -1).map((w) => w.length / SR))).toBeGreaterThanOrEqual(15);
    });

    it('a take that never pauses keeps its quiet last phrase, raised, and loses only the silence after it', () => {
        const audio = take([40, 0.2], [6, 0.004], [10, 0]);
        const { windows, audio: whole } = finishedTake(audio, 30);
        expect(windows).toBeNull();
        expect(whole.length / SR).toBeCloseTo(46.3, 1);
        expect(peak(whole, 42, 45)).toBeGreaterThan(0.004 * 7);
        expect(peak(whole, 5, 15)).toBeCloseTo(0.2, 3);
    });

    it('leaves a silent take exactly as it is', () => {
        const audio = take([12, 0.0003]);
        expect(finishedTake(audio, 30)).toEqual({ windows: null, audio });
    });

    it.each([0.002, 0.015])('takes a pause in a room with noise (level %s) as a pause', (noise) => {
        expect(pauseWindows(take([25, 0.2], [0.6, noise], [20, 0.2]), 30)).toHaveLength(2);
    });

    it('keeps speech at a twentieth of the volume, and leaves out the silence after it', () => {
        expect(seconds(pauseWindows(take([10, 0.2], [5, 0.01], [12, 0]), 30))).toEqual([15.3]);
    });

    it.each([26, 38])('keeps a last phrase %s dB softer than the speech before it, and raises it so the model hears it', (db) => {
        const soft = 0.2 * 10 ** (-db / 20);
        const windows = pauseWindows(take([20, 0.2], [6, soft], [10, 0]), 30)!;
        expect(seconds(windows)).toEqual([26.3]);
        expect(peak(windows[0], 22, 25)).toBeGreaterThan(soft * 7);
        expect(peak(windows[0], 22, 25), 'never above the loud speech').toBeLessThanOrEqual(0.2);
        expect(peak(windows[0], 5, 15), 'loud speech is left as it is').toBeCloseTo(0.2, 3);
    });

    it('never raises a silence between words, and leaves the recording itself unchanged', () => {
        const audio = take([10, 0.2], [4, 0.0005], [10, 0.2]);
        const before = audio.slice();
        const [window] = pauseWindows(audio, 30)!;
        expect(peak(window, 11, 13)).toBeLessThanOrEqual(0.0005);
        expect(audio).toEqual(before);
    });

    it('leaves out a window with no sound in it, and keeps the speech after a long silence', () => {
        const windows = pauseWindows(take([10, 0.2], [60, 0], [5, 0.2]), 30)!;
        expect(windows).toHaveLength(2);
        expect(windows[1].slice(-SR).some((x) => Math.abs(x) > 0.1)).toBe(true);
    });

    it.each([['digital silence', 0], ['a silent room', 0.0003]])('says there is nothing to cut in %s', (_name, level) => {
        expect(pauseWindows(take([12, level]), 30)).toBeNull();
    });

    it('returns null for an empty take', () => { expect(pauseWindows(new Float32Array(0), 30)).toBeNull(); });

    it('keeps the profile options but never an overlap or timestamps', async () => {
        const decode = vi.fn(async () => ' some words ');
        const windows = pauseWindows(take([20, 0.2], [0.6, 0], [20, 0.2]), 30)!;
        expect(joinWindows([...await decodePauseWindows(windows, { language: 'en', stride_length_s: 5, return_timestamps: true }, decode), ''])).toBe('some words some words');
        expect(decode).toHaveBeenCalledWith(windows[0], { language: 'en', stride_length_s: 0, return_timestamps: false });
    });
});
