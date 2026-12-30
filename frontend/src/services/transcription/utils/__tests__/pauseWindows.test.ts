import { describe, expect, it, vi } from 'vitest';
import { decodePauseWindows, joinWindows, pauseWindows } from '../pauseWindows';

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
    it('is one window when it fits in one', () => {
        expect(seconds(pauseWindows(take([20, 0.2]), 30))).toEqual([20]);
    });

    it('cuts in the middle of the quietest moment, not at the limit', () => {
        const [first, second] = pauseWindows(take([25, 0.2], [0.6, 0], [20, 0.2]), 30)!;
        expect(first.length / SR).toBeGreaterThan(25.1);
        expect(first.length / SR).toBeLessThan(25.5);
        expect(first.length + second.length).toBe(45.6 * SR);
    });

    it.each([31, 65, 190, 331])('decodes every sample of a %s s take exactly once, in windows the model can hold', (length) => {
        const audio = take([length, 0.2]);
        const windows = pauseWindows(audio, 30)!;
        expect(windows.every((w) => w.length > 0 && w.length <= 30 * SR)).toBe(true);
        let at = 0;
        for (const w of windows) { expect(w.byteOffset).toBe(at * 4); at += w.length; }
        expect(at).toBe(audio.length);
    });

    it('keeps speech at a twentieth of the volume, and leaves out the silence after it', () => {
        expect(seconds(pauseWindows(take([10, 0.2], [5, 0.01], [12, 0]), 30))).toEqual([15.3]);
    });

    const peak = (audio: Float32Array, from: number, to: number) => audio.slice(from * SR, to * SR).reduce((most, x) => Math.max(most, Math.abs(x)), 0);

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
        const windows = pauseWindows(take([40, 0.2]), 30)!;
        expect(joinWindows([...await decodePauseWindows(windows, { language: 'en', stride_length_s: 5, return_timestamps: true }, decode), ''])).toBe('some words some words');
        expect(decode).toHaveBeenCalledWith(windows[0], { language: 'en', stride_length_s: 0, return_timestamps: false });
    });
});
