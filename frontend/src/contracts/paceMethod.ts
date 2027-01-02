import { isSpeechSpan, pauseDenominatorSeconds, pauseMethodOf, SPEECH_SPAN_KEY } from './pauseMethod';

/**
 * Criterion 6: pace counts the seconds from the first speech to the last, the same seconds its pauses are measured over. The quiet before
 * the first word and before Stop is not slow speaking: the same talk read 155 words a minute without it and 117 with it.
 * The take's own length is saved and shown unchanged. A take saved this way carries `speechSpanSeconds`, which says so for its pace too.
 */

/**
 * The seconds a finished take's pace is divided by; null when its speech was not measured, and then there is no pace. Never the
 * recording's length. `earlySpeechSeconds` is speech kept from before the clock and the detector started: its words are saved, so it
 * counts, with any gap between it and the first speech the detector heard.
 */
export function paceSecondsFor(measurements: unknown, durationSeconds: number, earlySpeechSeconds = 0): number | null {
    const span = pauseMethodOf(measurements) === 'speech_span' ? pauseDenominatorSeconds(measurements, durationSeconds) : null;
    if (span === null || !(earlySpeechSeconds > 0)) return span;
    const start = (measurements as { speechStartSeconds?: unknown }).speechStartSeconds;
    return earlySpeechSeconds + (typeof start === 'number' && start > 0 ? start : 0) + span;
}

/**
 * The seconds a take's pace is divided by while it is recorded. Live words arrive after they are spoken, so only the speech inside the
 * audio they were heard in counts (`heardSeconds`; null when the engine doesn't say). Null until speech was measured.
 */
export function livePaceSeconds(measurements: unknown, heardSeconds: number | null): number | null {
    const { [SPEECH_SPAN_KEY]: span, speechStartSeconds: start } = (measurements ?? {}) as Record<string, unknown>;
    if (!isSpeechSpan(span)) return null;
    if (heardSeconds === null || typeof start !== 'number' || !Number.isFinite(start)) return span;
    const heardSpeech = Math.min(span, heardSeconds - start);
    return heardSpeech > 0 ? heardSpeech : null;
}
