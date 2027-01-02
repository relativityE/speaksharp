/**
 * J1.e (nightly audit Dec 23, #8): the saved take's metrics are the ones its saved transcript gives. The product computes them at
 * Stop from the finalized transcript (sessionAnalysis.ts calculateCoreSessionMetrics): total_words = countTranscriptWords(text)
 * and wpm = calculateWpm(words, duration) = round(words / duration × 60). The two functions are copied here (no product import
 * in a live spec) and pinned equal to the product's source text by tests/unit/rwtSavedMetricsConsistency.test.ts.
 */
export const countTranscriptWords = (transcript: string): number =>
    transcript.match(/\b[\p{L}\p{N}][\p{L}\p{N}'-]*\b/gu)?.length ?? 0;

export const calculateWpm = (wordCount: number, durationSeconds: number): number =>
    durationSeconds > 0 ? Math.round((wordCount / durationSeconds) * 60) : 0;

/**
 * `duration` is the saved column. The page computed wpm from its own duration, which the column may hold rounded to whole
 * seconds, so the accepted wpm is any the product's rounding gives for a duration within half a second of the saved one.
 *
 * A take whose pauses carry `speechSpanSeconds` has a pace over its speech (frontend/src/contracts/paceMethod.ts): that many seconds, and
 * more only for words kept from before the clock. So its pace is never faster than the one over that speech, and never slower than the
 * one over the whole take. That quiet ends are left out is proved at the save itself (SpeechRuntimeController.savedTakeSnapshot.test.ts).
 */
export function savedMetricsConsistency(row: { transcript: unknown; total_words: unknown; wpm: unknown; duration: unknown; pause_metrics?: unknown } | null):
    { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string } {
    if (row === null) return { status: 'HOLD', reason: 'saved_unread' };
    const { transcript, total_words: words, wpm, duration } = row;
    if (typeof transcript !== 'string' || transcript.trim() === '') return { status: 'FAIL', reason: 'no_transcript' };
    if (typeof words !== 'number' || !Number.isInteger(words) || words <= 0) return { status: 'FAIL', reason: 'no_word_count' };
    if (typeof wpm !== 'number' || !Number.isFinite(wpm) || wpm <= 0) return { status: 'FAIL', reason: 'no_pace' };
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return { status: 'FAIL', reason: 'no_duration' };
    if (words !== countTranscriptWords(transcript)) return { status: 'FAIL', reason: 'words_not_transcript' };
    const lo = calculateWpm(words, duration + 0.5);
    const span = (row.pause_metrics as { speechSpanSeconds?: unknown } | null | undefined)?.speechSpanSeconds;
    const hi = calculateWpm(words, typeof span === 'number' && span > 0 ? Math.min(span, Math.max(0.5, duration - 0.5)) : Math.max(0.5, duration - 0.5));
    if (wpm < lo || wpm > hi) return { status: 'FAIL', reason: 'wpm_not_words_per_minute' };
    return { status: 'PASS', reason: 'consistent' };
}
