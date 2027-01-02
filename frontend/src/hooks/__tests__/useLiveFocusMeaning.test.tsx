/** #12 — points light up by meaning during a take, from the real matcher and rules; only the model's answers are scripted. */
import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_MEANING_REST_MS, useLiveFocusMeaning } from '../useLiveFocusMeaning';
import * as safe from '@/services/telemetry/safeEmit';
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

    it('a point taken back loses its mark; an older second reading cannot bring it back, saying it again does (Sam, 2026-12-27)', async () => {
        await matcher();
        const at = (transcript: string, detectionTexts: string[] = []) => ({ recording: true, points: POINTS, transcript, elapsedSeconds: 20, detectionTexts });
        const { result, rerender } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        rerender(at(`${SAME_PRICE} Scratch that.`, [SAME_PRICE]));
        await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
        expect(result.current![0]).toMatchObject({ covered: false, quote: null, coveredAtSec: null });
        await rested();
        expect(statuses(result)).toEqual(['missing', 'missing']);
        rerender(at(`${SAME_PRICE} Scratch that. To be clear, it is settled. ${SAME_PRICE}`, [SAME_PRICE]));
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
    });

    it('CONTROL: "but" and "Actually" that take nothing back leave the mark, also when the words on screen were rewritten', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        for (const transcript of [`${SAME_PRICE} Actually, everyone is happy.`, 'Other words, but nothing about money. Actually, hello.']) {
            rerender({ recording: true, points: POINTS, transcript, elapsedSeconds: 20, detectionTexts: [] });
            await rested();
            expect(statuses(result)).toEqual(['covered', 'missing']);
        }
    });

    describe('a cut in the live speech (nightly 52581830652)', () => {
        const at = (cut: { id: number; before: string; after: string }, hearAgain: (id: number) => void, over = {}) =>
            ({ recording: true, points: POINTS, transcript: 'Nobody will pay. More next year.', elapsedSeconds: 12, detectionTexts: [] as string[], cuts: [cut], hearAgain, ...over });
        const split = { id: 7, before: 'Hello everyone. Nobody will', after: 'pay more next year. Thanks.' };

        it('asks once to hear it again when an open point may lie across it, and marks nothing on that alone', async () => {
            await matcher();
            const hearAgain = vi.fn();
            const { result, rerender } = start({ transcript: 'Hello everyone.' });
            await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
            await rested();
            rerender(at(split, hearAgain));
            await waitFor(() => expect(hearAgain).toHaveBeenCalledTimes(1));
            expect(hearAgain).toHaveBeenCalledWith(7);
            await rested();
            rerender(at(split, hearAgain, { transcript: 'Nobody will pay. More next year. And so on.' }));
            await rested();
            expect(hearAgain).toHaveBeenCalledTimes(1);
            expect(statuses(result)).toEqual(['missing', 'missing']);
            rerender(at(split, hearAgain, { detectionTexts: [SAME_PRICE] }));
            await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
            expect(result.current![0]).toMatchObject({ quote: null, coveredAtSec: null });
        });

        it('discards a cut evicted while its judgment is pending and considers the two newer cuts once in order', async () => {
            await matcher();
            const hearAgain = vi.fn();
            const { result, rerender } = start({ transcript: 'Nobody will pay. More next year.' });
            await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
            await rested();
            control.answering = false;
            rerender(at(split, hearAgain));
            await waitFor(() => expect(worker.last('nli').premise).toContain('Nobody will pay more'));
            const newer = [{ ...split, id: 8, before: 'Next. Nobody will' }, { ...split, id: 9, before: 'Finally. Nobody will' }];
            rerender(at(newer[1], hearAgain, { cuts: newer }));
            control.answering = true;
            await act(async () => worker.emit({ id: worker.last('nli').id, type: 'nli-result', entail: 0.95, contradict: 0 }));
            await waitFor(() => expect(hearAgain.mock.calls).toEqual([[8], [9]]));
            await rested();
            expect(hearAgain.mock.calls).toEqual([[8], [9]]);
            expect(statuses(result)).toEqual(['missing', 'missing']);
        });

        it('does not ask to reread a cut after Stop while the cross-cut judgment is pending', async () => {
            await matcher();
            const hearAgain = vi.fn();
            const { result, rerender } = start({ transcript: 'Nobody will pay. More next year.' });
            await waitFor(() => expect(statuses(result)).toEqual(['missing', 'missing']));
            await rested();
            control.answering = false;
            rerender(at(split, hearAgain));
            await waitFor(() => expect(worker.last('nli').premise).toContain('Nobody will pay more'));
            rerender(at(split, hearAgain, { recording: false, cuts: [] }));
            await act(async () => worker.emit({ id: worker.last('nli').id, type: 'nli-result', entail: 0.95, contradict: 0 }));
            await rested();
            expect(hearAgain).not.toHaveBeenCalled();
            expect(result.current).toBeNull();
        });

        it('asks for nothing when no point lies across it, or the point it would show is already made', async () => {
            await matcher();
            const hearAgain = vi.fn();
            const { result, rerender } = start({ transcript: SAME_PRICE });
            await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
            await rested();
            rerender(at(split, hearAgain, { transcript: `${SAME_PRICE} And more.` }));
            await rested();
            rerender(at({ id: 8, before: 'We had lunch.', after: 'It was good.' }, hearAgain, { transcript: `${SAME_PRICE} And more. Lunch.` }));
            await rested();
            expect(hearAgain).not.toHaveBeenCalled();
        });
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

    it('publishes a confirmed spoken point before an unrelated second reading finishes', async () => {
        await matcher();
        const send = worker.postMessage.bind(worker);
        const extra = 'Unrelated second reading.';
        worker.postMessage = (message) => {
            if (message.type === 'nli' && message.premise.includes(extra)) control.answering = false;
            send(message);
        };
        const { result, rerender } = start({ transcript: SAME_PRICE, detectionTexts: [extra] });
        await waitFor(() => expect(worker.last('nli').premise).toContain(extra));
        // The model has answered every question about the spoken transcript, but this extra read is still pending.
        expect(statuses(result)).toEqual(['covered', 'missing']);
        expect(result.current![0]).toMatchObject({ meaningVerified: true, covered: true, quote: SAME_PRICE });
        expect(window.__FOCUS_MARK_TIMING__!.map((m) => m.point)).toEqual([0]);
        rerender({ recording: false, points: POINTS, transcript: '', elapsedSeconds: 14, detectionTexts: [] });
        await act(async () => { worker.emit({ id: worker.last('nli').id, type: 'nli-result', entail: 0.95, contradict: 0 }); });
        expect(result.current).toBeNull();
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

    describe('PO 2026-12-25: green only when fully made; partly made shows after Stop', () => {
        const TWO_PART = ['Measure missed deadlines and time spent on status requests'];
        const HALF = 'We sometimes discover a deadline too late.';
        const REST = 'We will count the hours that go into status requests.';
        const halves = (premise: string, hypothesis: string) => (premise.includes('deadline too late') && /missed deadlines/i.test(hypothesis) && !/status/i.test(hypothesis))
            || (premise.includes('go into status requests') && /status requests/i.test(hypothesis) && !/missed/i.test(hypothesis));
        const two = async () => { const made = answeringMatcher(halves); ({ worker, control } = made); resetMeaningMatcherForTests(made.matcher); await made.finishLoading(); };

        it('half of a point, heard in an earlier sentence, stays open with no quote or time; the whole point turns green', async () => {
            await two();
            const { result, rerender } = start({ points: TWO_PART, transcript: HALF });
            await waitFor(() => expect(result.current).not.toBeNull());
            expect(result.current![0]).toMatchObject({ status: 'missing', covered: false, meaningVerified: true, quote: null, coveredAtSec: null });
            expect(window.__FOCUS_MARK_TIMING__).toEqual([]);
            await rested();
            rerender({ recording: true, points: TWO_PART, transcript: `${HALF} ${REST}`, elapsedSeconds: 20, detectionTexts: [] });
            await waitFor(() => expect(statuses(result)).toEqual(['covered']));
        });
        it('CONTROL: the rules do call that first sentence partly made', async () => {
            const { computeMeaningCoverage } = await import('@/services/objective/meaning/meaningCoverage');
            const [row] = await computeMeaningCoverage(TWO_PART, [{ text: HALF, startSec: 0 }], async (p, h) => ({ entail: halves(p, h) ? 0.95 : 0.01, contradict: 0 }));
            expect(row.status).toBe('partial');
        });
    });

    it('each green mark leaves its own steps in order, once, and a new take starts with none', async () => {
        await matcher();
        const { result, rerender } = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(result)).toEqual(['covered', 'missing']));
        const marks = window.__FOCUS_MARK_TIMING__!;
        expect(marks.map((m) => m.point)).toEqual([0]);
        const { textAtMs, askedAtMs, answeredAtMs, committedAtMs } = marks[0];
        expect(textAtMs).toBeGreaterThan(0);
        expect([textAtMs, askedAtMs, answeredAtMs, committedAtMs]).toEqual([textAtMs, askedAtMs, answeredAtMs, committedAtMs].sort((a, b) => a - b));
        await rested();
        rerender({ recording: true, points: POINTS, transcript: `${SAME_PRICE} ${SUMMER}`, elapsedSeconds: 14, detectionTexts: [] });
        await waitFor(() => expect(window.__FOCUS_MARK_TIMING__!.map((m) => m.point)).toEqual([0, 1]));
        rerender({ recording: false, points: POINTS, transcript: '', elapsedSeconds: 15, detectionTexts: [] });
        rerender({ recording: true, points: POINTS, transcript: '', elapsedSeconds: 0, detectionTexts: [] });
        expect(window.__FOCUS_MARK_TIMING__).toEqual([]);
    });

    it('every take ends with one timing summary, also when nothing turned green or the check never answered', async () => {
        const emit = vi.spyOn(safe, 'safeEmit');
        const takes = () => emit.mock.calls.filter(([name]) => name === 'focus_take_timing').map(([, props]) => props);
        const stop = { recording: false, points: POINTS, transcript: '', elapsedSeconds: 14, detectionTexts: [] };
        await matcher();
        const first = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(first.result)).toEqual(['covered', 'missing']));
        expect(takes()).toEqual([]);
        first.rerender(stop);
        expect(takes()).toEqual([expect.objectContaining({ ended: 'stopped', points_total: 2, points_green: 1, meaning_checks: 1, meaning_check_unfinished_ms: 0 })]);
        await matcher();
        control.answering = false;
        const stalled = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(questions()).toBe(1));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        stalled.rerender(stop);
        expect(takes()[1]).toMatchObject({ points_total: 2, points_green: 0, meaning_checks: 0 });
        expect((takes()[1] as { meaning_check_unfinished_ms: number }).meaning_check_unfinished_ms).toBeGreaterThan(20);
        emit.mockRestore();
    });

    it('one timing summary per take: not when the points change in the middle, and a page that goes away says so', async () => {
        const emit = vi.spyOn(safe, 'safeEmit');
        const takes = () => emit.mock.calls.filter(([name]) => name === 'focus_take_timing').map(([, props]) => props as Record<string, unknown>);
        const settle = () => act(async () => { await Promise.resolve(); });
        const props = (over: object) => ({ recording: true, points: POINTS, transcript: SAME_PRICE, elapsedSeconds: 12, detectionTexts: [] as string[], ...over });
        await matcher();
        const once = renderHook((p) => useLiveFocusMeaning(p), { initialProps: props({}), wrapper: StrictMode });
        await waitFor(() => expect(statuses(once.result)).toEqual(['covered', 'missing']));
        once.rerender(props({ points: [...POINTS] })); // the same points in a new array
        once.rerender(props({ points: [POINTS[0]] })); // the points really changed
        await waitFor(() => expect(statuses(once.result)).toEqual(['covered']));
        await settle();
        expect(takes()).toEqual([]);
        once.rerender(props({ recording: false }));
        once.unmount();
        await settle();
        expect(takes()).toEqual([expect.objectContaining({ ended: 'stopped', points_total: 1, points_green: 1, meaning_checks: 2 })]);
        const gone = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(statuses(gone.result)).toEqual(['covered', 'missing']));
        gone.unmount();
        await settle();
        expect(takes().slice(1)).toEqual([expect.objectContaining({ ended: 'abandoned', points_total: 2, points_green: 1, meaning_check_unfinished_ms: 0 })]);
        // Left while a check and a speech pass were still running: the event says for how long.
        await matcher();
        control.answering = false;
        const hung = start({ transcript: SAME_PRICE });
        await waitFor(() => expect(questions()).toBe(1));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const speech = window.__PRIVATE_FOCUS_DETECT__;
        window.__PRIVATE_FOCUS_DETECT__ = { mainRunningSinceMs: Date.now() - 5_000 } as typeof speech;
        hung.unmount();
        window.__PRIVATE_FOCUS_DETECT__ = speech; // the engine is torn down with the page
        await settle();
        expect(takes()).toHaveLength(3);
        expect(takes()[2]).toMatchObject({ ended: 'abandoned', meaning_checks: 0 });
        expect(takes()[2].meaning_check_unfinished_ms).toBeGreaterThan(20);
        expect(takes()[2].speech_pass_unfinished_ms).toBeGreaterThanOrEqual(5_000);
        emit.mockRestore();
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
