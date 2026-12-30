import { describe, expect, it } from 'vitest';
import { PACE_MAX_WPM, PACE_MIN_WPM, PACE_NEAR_WPM, PACE_PRACTICE, paceOnTrack, pacePracticeFor } from '../pacePractice';

describe('pacePracticeFor: advice starts at a real difference, not one word outside the band', () => {
    it('128 against 130 (and anything this close to the band) gives no pace advice', () => {
        for (const wpm of [128, PACE_MIN_WPM - PACE_NEAR_WPM, 140, PACE_MAX_WPM + PACE_NEAR_WPM]) {
            expect({ wpm, cue: pacePracticeFor(wpm), onTrack: paceOnTrack(wpm) }).toEqual({ wpm, cue: null, onTrack: true });
        }
    });
    it('a clearly slow or fast take still gets its direction', () => {
        expect(pacePracticeFor(PACE_MIN_WPM - PACE_NEAR_WPM - 1)).toBe(PACE_PRACTICE.slow);
        expect(pacePracticeFor(PACE_MAX_WPM + PACE_NEAR_WPM + 1)).toBe(PACE_PRACTICE.fast);
    });
    it('a missing or impossible pace gives none', () => {
        for (const wpm of [null, undefined, 0, -5, Number.NaN]) expect(pacePracticeFor(wpm)).toBeNull();
    });
});
