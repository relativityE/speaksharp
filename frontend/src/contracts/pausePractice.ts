import { hasValidPauseEvidence } from './pauseEvidence';
import { pauseDenominatorSeconds } from './pauseMethod';

/** The share of a take that is silence, in percent: the one target the pause score, the goals card and the pause cue use. */
export const SILENCE_IDEAL: [number, number] = [5, 20];
/**
 * The cue speaks only when a take is clearly outside the target. Takes measured the older way count the quiet before the first word and
 * before Stop, which adds several percent, so the upper side is given more room than the lower one.
 */
export const SILENCE_CLEARLY_LOW = 3;
export const SILENCE_CLEARLY_HIGH = 25;
/** The same least length a score needs: in a shorter take one pause decides the percentage. */
const MIN_SECONDS = 30;

const finiteIn = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const count = (n: unknown): n is number => finiteIn(n, 0, Number.MAX_SAFE_INTEGER) && Number.isSafeInteger(n);

/**
 * The silence a take's own detector measured, or null. The placeholder of zeros is refused (`hasValidPauseEvidence`). Zero counted
 * pauses is a real measurement; a count without a length is not.
 */
export function measuredSilencePercent(snapshot: unknown, durationSeconds: number): number | null {
    if (!hasValidPauseEvidence(snapshot)) return null;
    const { silencePercentage, transitionPauses, extendedPauses, longestPause } = snapshot as Record<string, unknown>;
    return finiteIn(silencePercentage, 0, 100) && count(transitionPauses) && count(extendedPauses)
        && finiteIn(longestPause, transitionPauses + extendedPauses > 0 ? Number.MIN_VALUE : 0, durationSeconds) ? silencePercentage : null;
}

export interface SavedPauseEvidence { duration?: unknown; pause_metrics?: unknown }

/** The silence of a take with enough talk to judge its pauses by, or null. */
export const judgedSilencePercent = ({ duration, pause_metrics }: SavedPauseEvidence): number | null =>
    finiteIn(duration, MIN_SECONDS, Number.MAX_SAFE_INTEGER) && finiteIn(pauseDenominatorSeconds(pause_metrics, duration), MIN_SECONDS, Number.MAX_SAFE_INTEGER)
        ? measuredSilencePercent(pause_metrics, duration) : null;

export type PauseDirection = 'less_silence' | 'more_silence';
/** The step in words, without its full stop. A take's recommendation stores exactly this, which is the proof the step was given. */
export const PAUSE_PRACTICE_COPY: Record<PauseDirection, string> = { less_silence: 'Shorten your pauses', more_silence: 'Pause between your ideas' };
/** Which way to go, only when the silence is clearly outside the target; null is on track or close to it. */
export const pauseDirectionFor = (silencePercent: number): PauseDirection | null =>
    silencePercent > SILENCE_CLEARLY_HIGH ? 'less_silence' : silencePercent < SILENCE_CLEARLY_LOW ? 'more_silence' : null;
