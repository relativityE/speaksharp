import { describe, expect, it } from 'vitest';
import { MIC_SILENT_AFTER_SPEECH_SEC, MIC_SILENT_FROM_START_SEC, advanceHeard, micSilent, nothingHeardYet, type HeardState } from '../micSilence';

/** The seconds at which the notice would show, given what each second of the take heard. */
const shownAt = (seconds: number, at: (t: number) => { sound?: boolean; words?: string }): number[] => {
    let state: HeardState = nothingHeardYet;
    const shown: number[] = [];
    for (let t = 0; t <= seconds; t++) {
        const { sound = false, words = state.words } = at(t);
        state = advanceHeard(state, { elapsedSec: t, soundActive: sound, words });
        if (micSilent(state, t)) shown.push(t);
    }
    return shown;
};

describe('silent microphone', () => {
    it('a muted microphone is reported once nothing has been heard since the start, and stays reported', () => {
        const shown = shownAt(120, () => ({}));
        expect(shown[0]).toBe(MIC_SILENT_FROM_START_SEC);
        expect(shown).toHaveLength(120 - MIC_SILENT_FROM_START_SEC + 1);
    });
    it('ordinary pauses, even long ones to think, never report it', () => {
        expect(shownAt(120, (t) => ({ sound: t % (MIC_SILENT_AFTER_SPEECH_SEC - 5) < 2 }))).toEqual([]);
    });
    it('a microphone that dies mid-take is reported, and speaking again clears it', () => {
        const shown = shownAt(90, (t) => ({ sound: t < 20 || t >= 70 }));
        expect(shown[0]).toBe(19 + MIC_SILENT_AFTER_SPEECH_SEC);
        expect(shown[shown.length - 1]).toBe(69);
    });
    it('a soft voice under the sound level is never told it can’t be heard while its words keep arriving', () => {
        expect(shownAt(90, (t) => ({ words: 'word '.repeat(Math.floor(t / 8)) }))).toEqual([]);
    });
});
