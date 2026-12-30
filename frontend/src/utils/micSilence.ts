/**
 * When a recording should say it can't hear anyone. A pause to think is ordinary and says nothing; a muted or wrong microphone must
 * not record for minutes without a word. Times are the take's own seconds.
 */
/** Nothing heard since the take began. */
export const MIC_SILENT_FROM_START_SEC = 10;
/** Heard before, then nothing for longer than any ordinary pause. */
export const MIC_SILENT_AFTER_SPEECH_SEC = 25;

export const MIC_SILENT_NOTICE = 'We can’t hear anything. Check that your microphone is on and not muted. If you’re just pausing, carry on when you’re ready.';

export interface HeardState { at: number; heard: boolean; words: string }
export const nothingHeardYet: HeardState = { at: 0, heard: false, words: '' };

/** Sound at speaking level, or new live words (they can arrive late, and a soft voice can stay under the level), counts as hearing the speaker. */
export function advanceHeard(prev: HeardState, now: { elapsedSec: number; soundActive: boolean; words: string }): HeardState {
    const newWords = now.words !== prev.words && now.words.trim() !== '';
    return now.soundActive || newWords ? { at: now.elapsedSec, heard: true, words: now.words } : prev;
}

export function micSilent(state: HeardState, elapsedSec: number): boolean {
    return elapsedSec - state.at >= (state.heard ? MIC_SILENT_AFTER_SPEECH_SEC : MIC_SILENT_FROM_START_SEC);
}
