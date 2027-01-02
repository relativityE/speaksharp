import { describe, expect, it } from 'vitest';
import { PauseDetector } from '../pauseDetector';

const FRAME_MS = 50;
type Part = [level: number, ms: number];
/** Speech rises and falls; a hum does not. */
const speech = (ms: number): Part[] => Array.from({ length: ms / 200 }, (_, i): Part[] => [[i % 2 ? 0.05 : 0.12, 150], [0.002, 50]]).flat();
const talk: Part[] = [...speech(10_000), [0.001, 1_000], ...speech(10_000), [0.001, 2_000], ...speech(10_000)];

/** The talk in a room that hums, with the hum alone before and after it. */
const inRoom = (hum: number): Part[] => [[hum, 8_000], ...talk.map(([level, ms]): Part => [Math.max(level, hum), ms]), [hum, 8_000]];

function measure(parts: Part[]) {
    const detector = new PauseDetector(0.01, 500, 0);
    let now = 0;
    for (const [level, ms] of parts) for (let t = 0; t < ms; t += FRAME_MS) {
        detector.processAudioFrame(new Float32Array(256).fill(level), now);
        now += FRAME_MS;
    }
    return { ...detector.getMetrics(now), heard: detector.hasMeasuredSpeech(now) };
}
const shown = ({ totalPauses, pausesPerMinute, silencePercentage, longestPause, speechSpanSeconds }: ReturnType<typeof measure>) =>
    ({ totalPauses, pausesPerMinute, silencePercentage, longestPause, speechSpanSeconds });

describe('pauses are measured from the first speech to the last (criterion 6)', () => {
    it('RED: the same talk gives the same pauses with and without quiet before and after it', () => {
        const alone = measure(talk);
        expect(alone.totalPauses).toBe(2);
        expect(alone.silencePercentage).toBeCloseTo((3.1 / 33) * 100, 0);
        for (const [before, after] of [[3_000, 0], [0, 4_000], [3_000, 4_000], [20_000, 20_000]]) {
            const padded = measure([[0.001, before], ...talk, [0.001, after]]);
            const a = shown(alone), b = shown(padded);
            for (const key of Object.keys(a) as Array<keyof typeof a>) expect(b[key], `${key} with ${before} ms before and ${after} ms after`).toBeCloseTo(a[key]!, 1);
        }
    });
    it('keeps the whole-recording numbers beside them, unchanged, for a closed-tab checkpoint', () => {
        const padded = measure([[0.001, 3_000], ...talk, [0.001, 4_000]]);
        expect(padded.wholeRecording).toMatchObject({ totalPauses: 4 });
        expect(padded.wholeRecording!.silencePercentage).toBeCloseTo((10.1 / 40) * 100, 0);
    });
    it('a click before the first word or at Stop is not speech', () => {
        const clicked = measure([[0.001, 1_000], [0.3, 50], [0.001, 2_000], ...talk, [0.001, 2_000], [0.3, 100], [0.001, 300]]);
        expect(shown(clicked).totalPauses).toBe(2);
        expect(clicked.speechSpanSeconds).toBeCloseTo(33, 0);
    });
    it('a steady hum before and after the talk is not speech', () => {
        const hum = measure(inRoom(0.007));
        expect(hum.speechSpanSeconds).toBeCloseTo(33, 0);
        expect(hum.totalPauses).toBe(2);
    });
    it('RED: the same talk gives the same pauses at any level the voice can be measured at, and its real long pause stays', () => {
        const loud = measure(talk);
        expect(loud.longestPause).toBeCloseTo(2, 1);
        for (const level of [4, 2, 0.5, 0.3, 0.2]) {
            const a = shown(loud), b = shown(measure(talk.map(([l, ms]): Part => [l * level, ms])));
            for (const key of Object.keys(a) as Array<keyof typeof a>) expect(b[key], `${key} at ${level}`).toBeCloseTo(a[key]!, 1);
        }
    });
    it('a voice too faint, or too close to the room, is not measured: never a false silence', () => {
        for (const parts of [talk.map(([level, ms]): Part => [level * 0.1, ms]), inRoom(0.02)]) {
            const faint = measure(parts);
            expect(faint.heard).toBe(false);
            expect(faint).toMatchObject({ totalPauses: 0, silencePercentage: 0 });
            expect(faint.speechSpanSeconds).toBeUndefined();
        }
    });
    it('no speech, or only a hum, measures no pauses and says so', () => {
        for (const parts of [[[0.001, 30_000]], [[0.02, 30_000]], [[0.3, 50], [0.001, 10_000]]] as Part[][]) {
            const none = measure(parts);
            expect(none.heard).toBe(false);
            expect(none).toMatchObject({ totalPauses: 0, silencePercentage: 0 });
            expect(none.speechSpanSeconds).toBeUndefined();
        }
    });
    it('a pause still open is counted once speech goes on, and a reset forgets the last take', () => {
        expect(measure([...speech(5_000), [0.001, 3_000]]).totalPauses).toBe(0);
        expect(measure([...speech(5_000), [0.001, 3_000], ...speech(1_000)]).totalPauses).toBe(1);
        const detector = new PauseDetector(0.01, 500, 0);
        for (let t = 0; t < 2_000; t += FRAME_MS) detector.processAudioFrame(new Float32Array(256).fill(t % 200 < 150 ? 0.1 : 0.002), t);
        expect(detector.hasMeasuredSpeech(2_000)).toBe(true);
        detector.reset(2_000);
        expect(detector.hasMeasuredSpeech(2_000)).toBe(false);
    });
});
