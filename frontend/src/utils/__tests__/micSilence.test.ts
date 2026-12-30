import { describe, expect, it } from 'vitest';
import { MIC_SILENT_AFTER_SPEECH_SEC, MIC_SILENT_FROM_START_SEC, NO_WORDS_YET_SEC, advanceHeard, micSilent, noWordsYet, nothingHeardYet, type HeardState } from '../micSilence';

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

describe('sound but no words (PO 2026-12-30: a blank transcript while speaking)', () => {
    /** What the screen says at each second: silent microphone, no words yet, or nothing. */
    const said = (seconds: number, at: (t: number) => { sound?: boolean; words?: string }): string[] => {
        let state: HeardState = nothingHeardYet;
        return Array.from({ length: seconds + 1 }, (_, t) => {
            const { sound = false, words = state.words } = at(t);
            state = advanceHeard(state, { elapsedSec: t, soundActive: sound, words });
            expect(micSilent(state, t) && noWordsYet(state, t), 'never both at once').toBe(false);
            return micSilent(state, t) ? 'silent' : noWordsYet(state, t) ? 'no words' : '';
        });
    };
    it('is said once the first words are overdue, and clears when words appear', () => {
        const shown = said(60, (t) => ({ sound: true, words: t >= 40 ? 'hello' : '' }));
        expect(shown.indexOf('no words')).toBe(NO_WORDS_YET_SEC);
        expect(shown.lastIndexOf('no words')).toBe(39);
    });
    it('the tester\'s 1:33 take, one faint sound and then nothing, is never left without a word on screen', () => {
        const shown = said(93, (t) => ({ sound: t === 6 }));
        expect(shown.slice(NO_WORDS_YET_SEC).every(Boolean)).toBe(true);
        expect(shown[93]).toBe('silent');
    });
    it('CONTROL: a take whose words arrive in time, and any pause after them, never shows it', () => {
        expect(said(120, (t) => ({ sound: t < 30, words: t >= 6 ? 'hello' : '' }))).not.toContain('no words');
    });
});
