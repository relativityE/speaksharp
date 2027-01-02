/**
 * J5.c (Sam, ledger Dec 7 21:01Z) — THE TAKE'S CHECKPOINT: the numbers the take had reached, kept while it records.
 *
 * A take whose tab closes mid-recording was lost: its numbers were computed only at Stop, in the page, and the page is
 * gone. While the take records, and only while the person has saving on, the controller writes this checkpoint onto the
 * take's own row every few seconds (`checkpoint_session`); when the take stops recording without ending, the next page
 * of the account recovers its numbers once from there (`settle_closed_tab_takes`) as an INTERRUPTED take, changing
 * nothing else about the take, so its own page may still save it exactly.
 *
 * PO decision (Dec 7 22:59Z): a recovered take shows in History as interrupted and never counts toward Progress,
 * comparisons or coaching, and no audio or transcript is uploaded to recover it. So the checkpoint is NUMBERS ONLY:
 * duration, words, pace, clarity, the strict filler map and the pause numbers. No next action (a recovered take is never
 * coached), no text. The transcript is read to count and is never part of the result. Built by the same chain Stop's
 * save uses (calculateCoreSessionMetrics → flattenToFillerCounts) over the text committed so far.
 *
 * Stop's save guard applies: below the minimum duration, or with no meaningful words, there is nothing Stop would save,
 * so there is no checkpoint (null), and a take closed then is not saved.
 */
import { MIN_SESSION_DURATION_SECONDS } from '@/config/env';
import { calculateCoreSessionMetrics } from '@/utils/sessionAnalysis';
import { countFillerWords } from '@/utils/fillerWordUtils';
import { flattenToFillerCounts } from '@/utils/nextAction';
import type { PersistedFillerCounts } from '@/contracts/fillerCounts';
import { pauseMethodOf } from '@/contracts/pauseMethod';

export const TAKE_CHECKPOINT_INTERVAL_MS = 5_000;

/**
 * The take this page is measuring right now, if any. The reopened page's settle names it in `except`, so it never claims
 * a take this page is still recording and will save itself (Sam, Dec 8: a still-live tab must never be displaced,
 * charged again or reported saved). The server already refuses such a take; this keeps the page from asking at all.
 */
let measuringTake: string | null = null;
export const setMeasuringTake = (sessionId: string | null): void => { measuringTake = sessionId; };
export const getMeasuringTake = (): string | null => measuringTake;

const PAUSE_KEYS = ['totalPauses', 'averagePauseDuration', 'longestPause', 'pausesPerMinute', 'silencePercentage', 'transitionPauses', 'extendedPauses'] as const;
const NON_SPEECH = /\[(inaudible|blank_audio|music|applause|laughter|noise|mumbles)\]/gi;

export interface TakeCheckpoint {
    duration_seconds: number;
    total_words: number;
    wpm: number;
    clarity_score: number;
    filler_counts: PersistedFillerCounts;
    pause_metrics: Record<string, number>;
}

export interface TakeCheckpointInput {
    /** The text committed so far (never a partial), read to count only. */
    transcript: string;
    /** Whole seconds recorded so far. */
    durationSeconds: number;
    userWords?: string[];
    pauseMetrics?: unknown;
}

export function buildTakeCheckpoint(input: TakeCheckpointInput): TakeCheckpoint | null {
    const durationSeconds = Math.floor(input.durationSeconds);
    if (!Number.isFinite(durationSeconds) || durationSeconds < MIN_SESSION_DURATION_SECONDS || durationSeconds > 600) return null;
    const transcript = input.transcript ?? '';
    if (transcript.replace(NON_SPEECH, '').trim().split(/\s+/).filter(Boolean).length === 0) return null;
    const userWords = input.userWords ?? [];
    const metrics = calculateCoreSessionMetrics({
        transcript,
        durationSeconds,
        fillerData: countFillerWords(transcript, userWords),
        userWords,
    });
    if (!(metrics.wordCount >= 1)) return null;
    // The server accepts only the older pause fields here, with no way to say how they were measured, so a checkpoint keeps the older way.
    const given = (input.pauseMetrics ?? null) as (Record<string, unknown> & { wholeRecording?: Record<string, unknown> }) | null;
    // Numbers measured the newer way never go in without saying so: then there is nothing to keep.
    const pauses = given?.wholeRecording ?? (pauseMethodOf(given) === 'whole_recording' ? given : null);
    const pause_metrics = pauses
        ? PAUSE_KEYS.reduce<Record<string, number>>((acc, k) => {
            const v = pauses[k];
            if (typeof v === 'number' && Number.isFinite(v) && v >= 0) acc[k] = v;
            return acc;
        }, {})
        : {};
    return {
        duration_seconds: durationSeconds,
        total_words: metrics.wordCount,
        wpm: metrics.wpm,
        clarity_score: metrics.clarityScore,
        filler_counts: flattenToFillerCounts(metrics.fillerData),
        pause_metrics,
    };
}
