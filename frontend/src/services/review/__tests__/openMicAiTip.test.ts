import { describe, expect, it } from 'vitest';
import { openMicAiTip } from '../openMicAiTip';
import { openMicOnTrack, type SavedOpenMicTake } from '../savedNextAction';

/** PO 2027-01-02: the AI's own tip may stand in for a missing measured step, but never about fillers, pace or pauses. */
describe('the AI tip an Open Mic take may show: only a clear change to the message itself', () => {
    it.each([
        'Add one real example, such as Priya saving 40,000 dollars.', 'Add one sentence on why the plant now sorts the glass.', 'Give one concrete example of the expected improvement.',
        'Lead with the recommendation before the bottleneck.', 'Lead with the example.', 'End with a dated owner commitment.', 'Name the price first.', 'State the ask first.', 'Close on the next step.',
        'Cut the repeated setup and close on the decision.', 'Put the supporting example before the implementation detail.', 'Name the verification delay before asking for setup help.',
        'Open with your main point, then give one example.', 'Close by restating the requested decision.', 'Explain the timeline before you close.', 'Next time, name the owner and the deadline.',
        'Back your main claim with a figure.', 'Explain why the old process cost the team two days.',
    ])('shown word for word: %s', (tip) => expect(openMicAiTip(`  ${tip} `)).toBe(tip));
    it('a missing full stop is added, nothing else', () => expect(openMicAiTip('Name the price first')).toBe('Name the price first.'));
    it.each([
        // Sam's review of f936acfad: delivery advice no list of forbidden words had foreseen.
        'Speak more deliberately.', 'Leave room between ideas.', 'Replace repeated interjections with stronger wording.',
        // The same advice in other words: none of it names a part of the message as the thing to change.
        'Give each point more room.', 'Give every idea time to register.', 'Put space between your points.', 'Add weight to each point.', 'Add emphasis to the price.', 'Use fewer throwaway words.', 'Cut the repeated words.', 'Tighten your delivery.',
        'Finish each sentence before starting the next.', 'End each sentence firmly.', 'State the ask with conviction.', 'State the ask deliberately.', 'Name the price and let it land.', 'Name the price, then wait.', 'Open with more energy before the main point.',
        'Vary your sentence length.', 'Sound more certain.', 'Say the price first.', 'Make the recommendation louder.', 'Add one example. Then pause.', 'Explain how calmly you handled it.', 'Keep going.',
    ])('ambiguous or about delivery, so hidden: %s', (tip) => expect(openMicAiTip(tip)).toBeNull());
    it.each([
        // Sam's second review: acceptable advice with delivery advice carried along inside it.
        'Add one example of how to speak more deliberately.', 'Name the decision, then leave room between ideas.', 'Name the decision and leave room between ideas.',
        'Explain how to hold the audience.', 'Explain why the price matters, then wait.', 'Explain why the price matters and let it land.', 'Explain why the price matters while standing still.',
        'Add one example, such as Priya saving 40,000 dollars, then hold.', 'Add one example, such as speaking with conviction.', 'Add one example, such as Priya with more conviction.', 'Name the price, give one example and hold.',
    ])('a second instruction about the speaking hides the whole tip: %s', (tip) => expect(openMicAiTip(tip)).toBeNull());
    it.each([
        'Pause instead of um.', 'Drop the "like" before each number.', 'Say like less often.', 'Cut the filler sentence.', 'Trim the verbal tics in your close.',
        'Slow the close.', 'Pick up the pace slightly.', 'Next time, pace the Calendly demo slowly.', 'Do not rush the pricing line.', 'Give a slower summary.', 'Stay under 150 words a minute.',
        'Pause before your key point.', 'Add a beat after the price.', 'Take a breath before the ask.', 'Add a pause before the conclusion.', 'Leave a moment after the question.', 'Add one example, such as a longer silence.',
    ])('a measured subject is hidden: %s', (tip) => expect(openMicAiTip(tip)).toBeNull());
    it.each(['', '   ', 'Good job.', 'Your score was 84.', 'You used 142 words in this take.', '12% of the take was spoken.', 'Maybe open with the price.', 'Could you open with the price?', 'The transcript is too short to coach.', 'Your example was clear.'])(
        'empty, a measurement or not an instruction is hidden: "%s"', (tip) => expect(openMicAiTip(tip)).toBeNull());
    it('no saved tip is no tip', () => { for (const tip of [null, undefined]) expect(openMicAiTip(tip)).toBeNull(); });
    it('the longest tip the server saves is judged at once, shown or not', () => {
        const started = performance.now();
        for (const tip of ['Add one more real customer '.repeat(9).slice(0, 239), `Name the price ${'before the price '.repeat(20)}`.slice(0, 239), `Add ${'a-'.repeat(118)}`]) openMicAiTip(tip);
        expect(performance.now() - started).toBeLessThan(200);
    });
});

describe('"on track" needs the saved on-track cue, the pace and the silence, all measured and on target', () => {
    const CUE = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
    const take = (over: Partial<SavedOpenMicTake> = {}, silencePercentage = 12): SavedOpenMicTake =>
        ({ next_action_signal: CUE, wpm: 140, duration: 60, pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 }, ...over });
    it.each([[4.9, false], [5, true], [20, true], [20.1, false], [3, false], [25, false]])('silence %s%%: %s', (silence, on) => expect(openMicOnTrack(take({}, silence))).toBe(on));
    it.each([[124, false], [125, true], [155, true], [156, false]])('pace %s: %s', (wpm, on) => expect(openMicOnTrack(take({ wpm }))).toBe(on));
    it.each<[string, Partial<SavedOpenMicTake>]>([
        ['no saved cue', { next_action_signal: null }], ['a cue that cannot be read', { next_action_signal: { reasonCode: 'ON_TRACK' } }],
        ['a cue that contradicts itself', { next_action_signal: { ...CUE, actionCode: 'SLOW_DOWN' } }], ['an on-track cue with a value', { next_action_signal: { ...CUE, value: 7 } }],
        ['a cue that only set a baseline', { next_action_signal: { ...CUE, reasonCode: 'ESTABLISH_BASELINE', actionCode: 'RECORD_BASELINE', comparator: 'no_baseline' } }],
        ['a pace cue', { next_action_signal: { ...CUE, reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target' } }],
        ['no pace', { wpm: null }], ['no silence', { pause_metrics: null }], ['under 30 seconds', { duration: 29 }], ['no length', { duration: null }],
    ])('%s: never', (_label, over) => expect(openMicOnTrack(take(over))).toBe(false));
});
