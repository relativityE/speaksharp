import { describe, expect, it } from 'vitest';
import { livePaceSeconds, paceSecondsFor } from '../paceMethod';
import { PauseDetector } from '@/services/audio/pauseDetector';
import { calculateCoreSessionMetrics, getSessionAnalysisMetrics } from '@/utils/sessionAnalysis';
import { deriveNextActionSignal } from '@/utils/nextAction';
import type { PracticeSession } from '@/types/session';

const FRAME_MS = 50;
type Part = [level: number, ms: number];
const speech = (ms: number, level = 0.12): Part[] => Array.from({ length: ms / 200 }, (): Part[] => [[level, 150], [0.002, 50]]).flat();
function record(parts: Part[]) {
    const detector = new PauseDetector(0.01, 500, 0);
    let now = 0;
    for (const [level, ms] of parts) for (let t = 0; t < ms; t += FRAME_MS) { detector.processAudioFrame(new Float32Array(256).fill(level), now); now += FRAME_MS; }
    return { measured: detector.getMetrics(now), seconds: now / 1000 };
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const paceOf = ({ measured, seconds }: ReturnType<typeof record>, n = 120) =>
    calculateCoreSessionMetrics({ transcript: words(n), durationSeconds: seconds, paceSeconds: paceSecondsFor(measured, seconds), fillerData: undefined }).wpm;

describe('pace counts from the first speech to the last (criterion 6)', () => {
    const talk: Part[] = [...speech(25_000), [0.001, 1_000], ...speech(25_000)];

    it('RED: the same talk has the same pace with and without quiet ends', () => {
        const alone = paceOf(record(talk));
        expect(alone).toBe(141);
        for (const [before, after] of [[6_000, 8_000], [0, 20_000], [20_000, 0]]) {
            expect(Math.abs(paceOf(record([[0.001, before], ...talk, [0.001, after]])) - alone)).toBeLessThanOrEqual(1);
        }
        // What was saved before: the 14 quiet seconds read as a slower speaker.
        expect(calculateCoreSessionMetrics({ transcript: words(120), durationSeconds: 65, fillerData: undefined }).wpm).toBe(111);
    });
    it('quiet first and last words still count as speech', () => {
        const quietEnds: Part[] = [...speech(3_000, 0.03), ...speech(45_000), ...speech(3_000, 0.03)];
        expect(record([[0.001, 5_000], ...quietEnds, [0.001, 5_000]]).measured.speechSpanSeconds).toBeCloseTo(51, 0);
    });
    it('a click, a hum or silence gives no pace', () => {
        for (const parts of [[[0.001, 30_000]], [[0.02, 30_000]], [[0.3, 50], [0.001, 30_000]]] as Part[][]) {
            const { measured, seconds } = record(parts);
            expect(paceSecondsFor(measured, seconds)).toBeNull();
        }
    });
    it('a missing, invalid or too long speech length gives no pace, never one over the whole recording', () => {
        for (const measured of [undefined, null, {}, { speechSpanSeconds: 0 }, { speechSpanSeconds: Number.NaN }, { speechSpanSeconds: 66 }]) expect(paceSecondsFor(measured, 60)).toBeNull();
        expect(paceSecondsFor({ speechSpanSeconds: 51 }, 60)).toBe(51);
        // Words kept from before the clock bring their seconds with them.
        expect(paceSecondsFor({ speechSpanSeconds: 12, speechStartSeconds: 1 }, 16, 3)).toBe(16);
        expect(calculateCoreSessionMetrics({ transcript: words(120), durationSeconds: 60, paceSeconds: null, fillerData: undefined })).toMatchObject({ wpm: 0, wpmLabel: 'Not Measured' });
    });
    it('a take saved without a pace is not given one, and is never told it was on track', () => {
        const row = { id: 's', user_id: 'u', duration: 60, total_words: 120, wpm: null, pause_metrics: {} } as unknown as PracticeSession;
        expect(getSessionAnalysisMetrics(row)).toMatchObject({ wpm: 0, wpmLabel: 'Not Measured' });
        const step = (wpm: number | null) => deriveNextActionSignal({ durationSeconds: 60, wordCount: 120, wpm, countedFillerTotal: 0 }).reasonCode;
        expect(step(null)).toBe('ESTABLISH_BASELINE');
        expect(step(141)).toBe('ON_TRACK');
    });
});

describe('pace while recording', () => {
    it('counts only the speech inside the audio the words were heard in', () => {
        const measured = { speechSpanSeconds: 20, speechStartSeconds: 10 };
        expect(livePaceSeconds(measured, 26)).toBe(16);
        expect(livePaceSeconds(measured, 40)).toBe(20);
        expect(livePaceSeconds(measured, null)).toBe(20);
        expect(livePaceSeconds(measured, 9)).toBeNull();
        expect(livePaceSeconds({}, 26)).toBeNull();
    });
});
