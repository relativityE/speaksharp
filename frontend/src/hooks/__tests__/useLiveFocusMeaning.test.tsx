/** #12 — points light up by meaning during a take, from the real matcher and rules; only the model's answers are scripted. */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_MEANING_REST_MS, useLiveFocusMeaning } from '../useLiveFocusMeaning';
import { resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { answeringMatcher, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

const flag = vi.hoisted(() => ({ on: true }));
vi.mock('@/config/focusMeaningMatcher', () => ({ isFocusMeaningMatcherEnabled: () => flag.on }));

const POINTS = ['Pricing stays the same', 'Launch in June'];
/** Paraphrases with none of the point's own words: only meaning can match them. */
const SAME_PRICE = 'Nobody will pay more next year.';
const SUMMER = 'We ship at the start of summer.';
const entails = (premise: string, hypothesis: string) =>
    (premise.includes('Nobody will pay more') && /pricing/i.test(hypothesis)) || (premise.includes('start of summer') && /june/i.test(hypothesis));

let worker: FakeMeaningWorker;
let control: { answering: boolean };
const questions = () => worker.sent.filter((m) => m.type === 'nli').length;

async function matcher(ready = true) {
    const made = answeringMatcher(entails);
    ({ worker, control } = made);
    resetMeaningMatcherForTests(made.matcher);
    if (ready) await made.finishLoading();
    return { finish: made.finishLoading };
}
const start = (over: Partial<Parameters<typeof useLiveFocusMeaning>[0]> = {}) => renderHook((props) => useLiveFocusMeaning(props), {
    initialProps: { recording: true, points: POINTS, transcript: '', elapsedSeconds: 10, detectionTexts: [] as string[], ...over },
});
const statuses = (r: { current: ReturnType<typeof useLiveFocusMeaning> }) => r.current?.map((row) => row.status) ?? null;
const rested = () => act(async () => { await new Promise((r) => setTimeout(r, LIVE_MEANING_REST_MS + 50)); });

beforeEach(() => { flag.on = true; });
afterEach(() => { resetMeaningMatcherForTests(null); });

describe('useLiveFocusMeaning', () => {
    it('a paraphrase lights its point during the take; the point not made stays open', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: 'Hello everyone.' });
        await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
        await rested();
        rerender({ recording: true, points: POINTS, transcript: SAME_PRICE, elapsedSeconds: 12, detectionTexts: [] });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        expect(result.current![0]).toMatchObject({ meaningVerified: true, covered: true, quote: SAME_PRICE });
        expect(result.current![1]).toMatchObject({ meaningVerified: true, covered: false, quote: null });
    });

    // Sam's review of 3eb1fd52 (#12): the rules answer "missing" for no words without asking the model anything.
    it.each([['no words yet', '', []], ['only spaces, on screen and in the second reading', '  ', ['  ']]])('NC: %s is not a check: nothing is asked and nothing is claimed', async (_label, transcript, detectionTexts) => {
        await matcher();
        const { result, rerender } = start({ transcript, detectionTexts });
        await rested();
        expect(questions()).toBe(0);
        expect(result.current).toBeNull();
        rerender({ recording: true, points: POINTS, transcript: SAME_PRICE, elapsedSeconds: 12, detectionTexts: [] });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
    });

    it('a covered point stays covered when the words on screen are rewritten, and is not asked about again', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        const before = worker.sent.length;
        rerender({ recording: true, points: POINTS, transcript: SUMMER, elapsedSeconds: 14, detectionTexts: [] });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'covered']));
        const later = worker.sent.slice(before).flatMap((m) => (m.type === 'nli' ? [m.hypothesis] : []));
        expect(later.length).toBeGreaterThan(0);
        expect(later.filter((h) => /pricing/i.test(h))).toEqual([]);
    });

    it('text already judged is not asked about twice', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: 'Hello everyone.' });
        await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
        await rested();
        rerender({ recording: true, points: POINTS, transcript: `Hello everyone. ${SAME_PRICE}`, elapsedSeconds: 14, detectionTexts: [] });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        const asked = worker.sent.flatMap((m) => (m.type === 'nli' ? [`${m.premise}|${m.hypothesis}`] : []));
        expect(new Set(asked).size).toBe(asked.length);
    });

    it('a second reading of the audio can raise a mark, but its words are never quoted or timed', async () => {
        await matcher();
        const { result } = start({ transcript: 'Hello everyone.', detectionTexts: [SUMMER] });
        await waitFor(() => expect(statuses(result)).toEqual(['missing', 'covered']));
        expect(result.current![1]).toMatchObject({ quote: null, coveredAtSec: null });
    });

    it('a model that finishes loading mid-take starts judging then; until then nothing is claimed', async () => {
        const { finish } = await matcher(false);
        const { result } = start({ transcript: SAME_PRICE });
        await rested();
        expect(result.current).toBeNull();
        await act(finish);
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
    });

    it('if the model is lost mid-take, what it confirmed stands and the rest becomes unverified', async () => {
        await matcher();
        const { result } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        act(() => { worker.onerror?.({} as ErrorEvent); });
        expect(result.current!.map((row) => row.meaningVerified)).toEqual([true, false]);
    });

    it('Stop ends live checking at once: at most the one open question is ahead of the saved check', async () => {
        await matcher();
        control.answering = false;
        const { result, rerender } = start({ transcript: `Hello everyone. ${SAME_PRICE} ${SUMMER}` });
        await waitFor(() => expect(questions()).toBe(1));
        rerender({ recording: false, points: POINTS, transcript: '', elapsedSeconds: 14, detectionTexts: [] });
        await act(async () => { worker.emit({ id: worker.last('nli').id, type: 'nli-result', entail: 0.95, contradict: 0 }); });
        await rested();
        expect(questions()).toBe(1);
        expect(result.current).toBeNull();
    });

    it('a new take starts from nothing', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        rerender({ recording: false, points: POINTS, transcript: '', elapsedSeconds: 14, detectionTexts: [] });
        expect(result.current).toBeNull();
        rerender({ recording: true, points: POINTS, transcript: '', elapsedSeconds: 0, detectionTexts: [] });
        await rested();
        expect(result.current).toBeNull();
        rerender({ recording: true, points: POINTS, transcript: 'Hello everyone.', elapsedSeconds: 2, detectionTexts: [] });
        await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
    });

    it('CONTROL: with the feature off, nothing is asked and nothing is claimed', async () => {
        await matcher();
        flag.on = false;
        const { result } = start({ transcript: SAME_PRICE });
        await rested();
        expect(questions()).toBe(0);
        expect(result.current).toBeNull();
    });
});
