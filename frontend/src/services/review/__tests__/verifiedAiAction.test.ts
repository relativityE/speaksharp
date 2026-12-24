import { describe, it, expect } from 'vitest';
import { verifiedAiActionTitle } from '../verifiedAiAction';
import type { SavedNextAction } from '../savedNextAction';

const fast: SavedNextAction = { kind: 'pace', reasonCode: 'PACE_TOO_FAST', measuredWpm: 186, targetWpm: 150, copy: 'Slow down to about 150 words per minute' };
const slow: SavedNextAction = { kind: 'pace', reasonCode: 'PACE_TOO_SLOW', measuredWpm: 95, targetWpm: 130, copy: 'Speed up to about 130 words per minute' };
const focus: SavedNextAction = { kind: 'focus_coverage', missed: [{ number: 2, label: 'Two', tip: 'Say it before you close.' }], detected: 1, total: 2 };

describe('#40 verifiedAiActionTitle — conservative whole-instruction match', () => {
    it.each(['Slow down a little next run.', 'Try speaking a bit more slowly', 'Try to slow down.', 'Speak slower on your next take.'])(
        'matches the verified SLOW_DOWN target: %s', (tip) => {
            expect(verifiedAiActionTitle(tip, fast)).toMatch(/\.$/);
        });

    it.each(['Speed up a little next run.', 'Try speaking a bit faster.', 'Pick up the pace slightly.'])(
        'matches the verified SPEED_UP target: %s', (tip) => {
            expect(verifiedAiActionTitle(tip, slow)).not.toBeNull();
        });

    it.each([
        "Don't slow down.",
        'Slower would be worse.',
        'Do not slow down next run.',
        'Slow down and add more pauses.',
        'Slow down, then cut the fillers.',
        'Slow down. Also breathe.',
        'Never slow down.',
        'Slow down?',
        'Speak more slowly instead of rushing the ending of every sentence you say to the audience today.',
        'Speed up a little.', // contradicts a too-fast take
    ])('rejects negation, multiple targets, extra sentences, ambiguity or contradiction: %s', (tip) => {
        expect(verifiedAiActionTitle(tip, fast)).toBeNull();
    });

    it('a Focus tip is never verified, even when it names the missed point', () => {
        expect(verifiedAiActionTitle('Cover point 2 next run.', focus)).toBeNull();
        expect(verifiedAiActionTitle('Skip point 2 next time.', focus)).toBeNull();
    });

    it('no saved action, or no tip, never yields an action', () => {
        expect(verifiedAiActionTitle('Slow down a little next run.', null)).toBeNull();
        expect(verifiedAiActionTitle(undefined, fast)).toBeNull();
        expect(verifiedAiActionTitle('   ', fast)).toBeNull();
    });
});
