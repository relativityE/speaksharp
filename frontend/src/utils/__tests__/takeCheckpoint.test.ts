// @vitest-environment node
/**
 * J5.c: the take's checkpoint is the numbers Stop's save would carry at that moment, built by the same chain, and
 * NUMBERS ONLY (PO, Dec 7 22:59Z: never upload audio or transcript to recover a take; a recovered take is never coached,
 * so it carries no next action). Stop's save guard holds: nothing below the minimum duration, nothing without words.
 */
import { describe, expect, it } from 'vitest';
import { buildTakeCheckpoint, TAKE_CHECKPOINT_INTERVAL_MS } from '../takeCheckpoint';
import { calculateCoreSessionMetrics } from '../sessionAnalysis';
import { countFillerWords } from '../fillerWordUtils';
import { flattenToFillerCounts } from '../nextAction';
import { MIN_SESSION_DURATION_SECONDS } from '@/config/env';

const SAID = 'so um today I want to talk about how our team plans the quarter and uh why we start with the customer';
const PAUSES = { totalPauses: 3, averagePauseDuration: 0.8, longestPause: 1.6, pausesPerMinute: 12, silencePercentage: 14, transitionPauses: 1, extendedPauses: 0 };

describe('buildTakeCheckpoint', () => {
    it('carries exactly the numbers Stop\'s save would carry for the same text and length, and nothing else', () => {
        const userWords = ['quarter'];
        const c = buildTakeCheckpoint({ transcript: SAID, durationSeconds: 15.9, userWords, pauseMetrics: PAUSES })!;
        const m = calculateCoreSessionMetrics({ transcript: SAID, durationSeconds: 15, fillerData: countFillerWords(SAID, userWords), userWords });
        expect(c).toEqual({
            duration_seconds: 15,
            total_words: m.wordCount,
            wpm: m.wpm,
            clarity_score: m.clarityScore,
            filler_counts: flattenToFillerCounts(m.fillerData),
            pause_metrics: PAUSES,
        });
        expect(Object.keys(c).sort()).toEqual(['clarity_score', 'duration_seconds', 'filler_counts', 'pause_metrics', 'total_words', 'wpm']);
    });

    it('is numbers only: every leaf value, at every depth, is a finite number (no string can carry text or coaching)', () => {
        const c = buildTakeCheckpoint({ transcript: SAID, durationSeconds: 20, userWords: ['quarter'], pauseMetrics: PAUSES })!;
        const leaves: unknown[] = [];
        const walk = (v: unknown) => {
            if (v !== null && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
            else leaves.push(v);
        };
        walk(c);
        expect(leaves.length).toBeGreaterThan(6);
        expect(leaves.filter((v) => typeof v !== 'number' || !Number.isFinite(v))).toEqual([]);
        expect(c).not.toHaveProperty('next_action');
        expect(c).not.toHaveProperty('transcript');
    });

    it('is content-free: no word the person said (other than a counted filler key) appears anywhere in it', () => {
        const c = buildTakeCheckpoint({ transcript: SAID, durationSeconds: 20, pauseMetrics: PAUSES })!;
        const json = JSON.stringify(c).toLowerCase();
        for (const word of ['today', 'talk', 'team', 'plans', 'quarter', 'customer', 'start']) expect(json).not.toContain(word);
    });

    it('applies Stop\'s save guard: below the minimum, over the cap, or no meaningful words gives no checkpoint', () => {
        expect(buildTakeCheckpoint({ transcript: SAID, durationSeconds: MIN_SESSION_DURATION_SECONDS - 0.1 })).toBeNull();
        expect(buildTakeCheckpoint({ transcript: SAID, durationSeconds: 601 })).toBeNull();
        expect(buildTakeCheckpoint({ transcript: SAID, durationSeconds: Number.NaN })).toBeNull();
        expect(buildTakeCheckpoint({ transcript: '', durationSeconds: 30 })).toBeNull();
        expect(buildTakeCheckpoint({ transcript: '  [BLANK_AUDIO] [inaudible] ', durationSeconds: 30 })).toBeNull();
        expect(buildTakeCheckpoint({ transcript: SAID, durationSeconds: MIN_SESSION_DURATION_SECONDS })).not.toBeNull();
    });

    it('keeps the older whole-recording numbers, and never newer ones without saying how they were measured', () => {
        const newer = { ...PAUSES, silencePercentage: 11, speechSpanSeconds: 9 };
        const at = (pauseMetrics: unknown) => buildTakeCheckpoint({ transcript: SAID, durationSeconds: 15, pauseMetrics })!.pause_metrics;
        expect(at({ ...newer, wholeRecording: PAUSES })).toEqual(PAUSES);
        expect(at(newer)).toEqual({});
        expect(at({ ...newer, speechSpanSeconds: 'bad' })).toEqual({});
    });

    it('keeps only the known pause measures, and only finite non-negative numbers', () => {
        const c = buildTakeCheckpoint({
            transcript: SAID, durationSeconds: 10,
            pauseMetrics: { ...PAUSES, longestPause: Number.NaN, pausesPerMinute: -1, notes: 'private', extra: 3 },
        })!;
        expect(c.pause_metrics).toEqual({ totalPauses: 3, averagePauseDuration: 0.8, silencePercentage: 14, transitionPauses: 1, extendedPauses: 0 });
        expect(buildTakeCheckpoint({ transcript: SAID, durationSeconds: 10, pauseMetrics: null })!.pause_metrics).toEqual({});
    });

    it('is written every 5 s, so a closed tab loses at most the last 5 s of measurement', () => {
        expect(TAKE_CHECKPOINT_INTERVAL_MS).toBe(5_000);
    });
});
