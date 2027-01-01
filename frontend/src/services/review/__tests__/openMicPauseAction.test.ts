import { describe, expect, it } from 'vitest';
import { openMicNextAction, savedNextActionCopy, type SavedOpenMicTake } from '../savedNextAction';
import { deriveNextActionSignal } from '@/utils/nextAction';

/**
 * PO 2027-01-01: an Open Mic take whose pace is measured and on target gets a pause step when it clearly had too much or too little
 * silence. Nothing else gives one: a missing pace is not an on-target pace, a missing measurement is not zero silence, and the fillers
 * never choose it (R7).
 */
const cue = (wpm: number, fillers = 2) => deriveNextActionSignal({ durationSeconds: 60, wordCount: Math.round(wpm), wpm, countedFillerTotal: fillers });
const pauses = (silencePercentage: number, over: Record<string, unknown> = {}) =>
    ({ silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2.5, ...over });
const take = (over: Partial<SavedOpenMicTake> = {}): SavedOpenMicTake =>
    ({ next_action_signal: cue(140), wpm: 140, duration: 60, pause_metrics: pauses(32), ...over });

describe('the pause step of an on-pace Open Mic take', () => {
    it('the saved cue of this take says the pace was on track', () => expect(cue(140)?.reasonCode).toBe('ON_TRACK'));

    it('too much silence: shorten, with the measurement and the target', () => {
        const action = openMicNextAction(take());
        expect(action).toEqual({ kind: 'pause', direction: 'less_silence', silencePercent: 32 });
        expect(savedNextActionCopy(action!)).toEqual({ title: 'Shorten your pauses.', measure: 'This take: 32% silence. Aim for 5\u201320%.' });
    });

    it('too little silence: pause more, with the measurement and the target', () => {
        const action = openMicNextAction(take({ pause_metrics: pauses(1.2, { transitionPauses: 1, extendedPauses: 0, longestPause: 0.7 }) }));
        expect(action).toEqual({ kind: 'pause', direction: 'more_silence', silencePercent: 1.2 });
        expect(savedNextActionCopy(action!)).toEqual({ title: 'Pause between your ideas.', measure: 'This take: 1% silence. Aim for 5\u201320%.' });
    });

    it.each([3, 5, 12, 20, 25])('%s%% silence is on target or close to it: no step', (silence) => {
        expect(openMicNextAction(take({ pause_metrics: pauses(silence) }))).toBeNull();
    });

    it('pace comes first: an off-target pace keeps its own step whatever the silence', () => {
        for (const wpm of [172, 100]) expect(openMicNextAction(take({ next_action_signal: cue(wpm), wpm }))).toMatchObject({ kind: 'pace', measuredWpm: wpm });
    });

    it('the filler count never changes the step', () => {
        for (const fillers of [0, 25]) {
            expect(openMicNextAction(take({ next_action_signal: cue(140, fillers) }))).toMatchObject({ kind: 'pause', direction: 'less_silence' });
            expect(openMicNextAction(take({ next_action_signal: cue(140, fillers), pause_metrics: pauses(12) }))).toBeNull();
        }
    });

    it.each<[string, Partial<SavedOpenMicTake>]>([
        ['no saved cue', { next_action_signal: null }],
        ['a cue that could not be read', { next_action_signal: { reasonCode: 'ON_TRACK' } }],
        ['a cue that only set a baseline', { next_action_signal: { reasonCode: 'ESTABLISH_BASELINE', actionCode: 'RECORD_BASELINE', metric: 'none', value: 0, comparator: 'no_baseline', templateVersion: 'rec_v1' } }],
        ['a legacy filler cue', { next_action_signal: { reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 10, comparator: 'above_target', templateVersion: 'rec_v1' } }],
        ...([['actionCode', 'TIGHTEN_PAUSES'], ['metric', 'wpm'], ['value', 7], ['comparator', 'below_target']] as const).map(([field, value]): [string, Partial<SavedOpenMicTake>] =>
            [`an on-track cue whose ${field} contradicts it`, { next_action_signal: { ...cue(140), [field]: value } }]),
        ['no saved pace', { wpm: null }],
        ['a saved pace off target', { wpm: 190 }],
        ['a take under 30 seconds', { duration: 29 }],
        ['no saved length', { duration: null }],
        ['no pause measurement', { pause_metrics: null }],
        ['the placeholder of zeros', { pause_metrics: { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 } }],
        ['a silence over 100%', { pause_metrics: pauses(140) }],
        ['counted pauses with no length', { pause_metrics: pauses(32, { longestPause: 0 }) }],
        ['a pause longer than the take', { pause_metrics: pauses(32, { longestPause: 61 }) }],
        ['a part of a pause', { pause_metrics: pauses(32, { transitionPauses: 1.5 }) }],
    ])('%s: no step', (_label, over) => expect(openMicNextAction(take(over))).toBeNull());
});
