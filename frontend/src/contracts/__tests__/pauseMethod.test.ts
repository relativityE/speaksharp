import { describe, expect, it } from 'vitest';
import { pauseDenominatorSeconds, pauseMethodOf, samePauseMethod } from '../pauseMethod';
import { judgedSilencePercent } from '../pausePractice';

const old = { silencePercentage: 26, transitionPauses: 8, extendedPauses: 2, longestPause: 3.4 };
const now = { ...old, silencePercentage: 18, speechSpanSeconds: 50 };

describe('how a take\u2019s pauses were measured (criterion 6)', () => {
    it('compares old with old and new with new, never old with new, and nothing with an unreadable mark', () => {
        expect(samePauseMethod(old, { ...old, longestPause: 1 })).toBe(true);
        expect(samePauseMethod(now, { ...now, speechSpanSeconds: 120 })).toBe(true);
        expect(samePauseMethod(old, now)).toBe(false);
        expect(samePauseMethod(now, null)).toBe(false);
        for (const bad of [0, -1, NaN, Infinity, 1e6, '50', null]) {
            const unreadable = { ...old, speechSpanSeconds: bad };
            expect(pauseMethodOf(unreadable), String(bad)).toBeNull();
            expect(samePauseMethod(unreadable, unreadable), String(bad)).toBe(false);
            expect(pauseDenominatorSeconds(unreadable, 56), String(bad)).toBeNull();
        }
    });
    it('divides a new take\u2019s rate by its speech and an old one\u2019s by its whole length', () => {
        expect(pauseDenominatorSeconds(now, 56)).toBe(50);
        expect(pauseDenominatorSeconds(old, 56)).toBe(56);
        expect(pauseDenominatorSeconds(now, 40), 'longer than its own recording').toBeNull();
        expect(pauseDenominatorSeconds(now, 0)).toBeNull();
    });
    it('judges pauses only with enough talk, and keeps judging old takes as before', () => {
        expect(judgedSilencePercent({ duration: 56, pause_metrics: now })).toBe(18);
        expect(judgedSilencePercent({ duration: 56, pause_metrics: old })).toBe(26);
        expect(judgedSilencePercent({ duration: 56, pause_metrics: { ...now, speechSpanSeconds: 12 } }), 'a minute with 12 seconds of talk').toBeNull();
    });
});
