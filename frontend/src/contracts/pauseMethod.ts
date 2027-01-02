import { hasValidPauseEvidence } from './pauseEvidence';

/**
 * Criterion 6: which part of a take its pauses were measured over. Until 2027-01 that was the whole recording, so the quiet before the
 * first word and before Stop counted as pauses. Now it is from the first speech to the last. The same recording gives a different
 * percentage and rate each way, so pauses are compared only between takes measured the same way.
 *
 * A new take saves one content-free number inside its existing measurements JSON (`pause_metrics`): how many seconds its speech ran for.
 * That number is also what its pause rate is divided by. No number = the older way: every older row, and a closed-tab checkpoint.
 * It is not pause evidence by itself (`pauseEvidence.ts` still needs every pause field).
 */
export const SPEECH_SPAN_KEY = 'speechSpanSeconds';
/** No recording is this long, so a larger number is not a length. */
const MAX_SPAN_SECONDS = 3_600;
/** The take's own clock and the detector's start moments apart, and the saved length is whole seconds. */
const CLOCK_SLACK_SECONDS = 5;

export const isSpeechSpan = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_SPAN_SECONDS;

export type PauseMethod = 'whole_recording' | 'speech_span';

/** How a saved take's pauses were measured; null when its measurements can't be read, which compares with nothing. */
export function pauseMethodOf(savedMeasurements: unknown): PauseMethod | null {
    if (savedMeasurements === null || savedMeasurements === undefined) return 'whole_recording';
    if (typeof savedMeasurements !== 'object' || Array.isArray(savedMeasurements)) return null;
    if (!Object.prototype.hasOwnProperty.call(savedMeasurements, SPEECH_SPAN_KEY)) return 'whole_recording';
    return isSpeechSpan((savedMeasurements as Record<string, unknown>)[SPEECH_SPAN_KEY]) ? 'speech_span' : null;
}

/** Both takes' measurements were made the same known way. It does not say that either take has pauses to compare. */
export function samePauseMethod(a: unknown, b: unknown): boolean {
    const method = pauseMethodOf(a);
    return method !== null && method === pauseMethodOf(b);
}

/** Both takes have real pause measurements, made the same way. A take nobody was heard in has none, whatever its zeros say. */
export const pausesComparable = (a: unknown, b: unknown): boolean =>
    hasValidPauseEvidence(a) && hasValidPauseEvidence(b) && samePauseMethod(a, b);

/** The seconds a take's pause rate is divided by: its speech when that was measured, else its whole length. Null when neither is known. */
export function pauseDenominatorSeconds(savedMeasurements: unknown, durationSeconds: unknown): number | null {
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
    const method = pauseMethodOf(savedMeasurements);
    if (method !== 'speech_span') return method === null ? null : durationSeconds;
    const span = (savedMeasurements as Record<string, number>)[SPEECH_SPAN_KEY];
    return span <= durationSeconds + CLOCK_SLACK_SECONDS ? span : null;
}
