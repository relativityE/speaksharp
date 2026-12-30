// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({
    ready: false, exists: true, listeners: new Set<() => void>(), matchLive: vi.fn(), setReady: (_next: boolean): void => {},
}));
vi.mock('@/config/focusMeaningMatcher', () => ({ isFocusMeaningMatcherEnabled: () => true }));
vi.mock('@/services/objective/meaning/MeaningMatcher', () => ({
    peekMeaningMatcher: () => (model.exists ? {
        isReady: () => model.ready,
        getStatus: () => ({ kind: model.ready ? 'ready' : 'downloading' }),
        subscribe: (l: () => void) => { model.listeners.add(l); return () => { model.listeners.delete(l); }; },
        matchLive: model.matchLive,
    } : null),
}));

import { authEpoch, setCurrentLogin } from '@/services/loginSessionLog';
import { textFingerprint } from '@/services/objective/textFingerprint';
import { clearLocalMeaning, localMeaningGeneration, localMeaningSnapshot, publishLocalMeaning, witnessFinishedTake } from '@/services/objective/localMeaningEvaluation';
import type { SpokenPauses } from '@/services/objective/meaning/spokenPauses';
import { RECHECK_LIMIT_MS, useTakeMeaning } from '../useTakeMeaning';

const input = {
    sessionId: 's1' as string | null, ownerId: 'owner-1' as string | null,
    points: [{ id: 'p1', label: 'Costs fell' }, { id: 'p2', label: 'Hiring plan' }], transcript: 'We cut costs by ten percent.' as string | null,
    engine: 'keyword' as 'keyword' | 'nli' | null,
};
const PAUSES: SpokenPauses = { textKey: textFingerprint('We cut costs by ten percent.'), at: [{ word: 3, seconds: 2 }] };
const found = [{ status: 'covered' }, { status: 'missing' }];
/** This tab finished the take, as the controller records at Stop. */
const finished = (over: Partial<{ sessionId: string; ownerId: string; epoch: number; points: typeof input.points; pauses: SpokenPauses }> = {}) => witnessFinishedTake({
    startedAtGeneration: localMeaningGeneration(), sessionId: 's1', ownerId: 'owner-1', epoch: authEpoch(), points: input.points, ...over });

describe('useTakeMeaning — the late re-check of a take that only keywords checked', () => {
    beforeEach(() => {
        model.setReady = (next) => { model.ready = next; [...model.listeners].forEach((l) => l()); };
        model.listeners.clear(); model.ready = false; model.exists = true;
        model.matchLive.mockReset().mockResolvedValue(found);
        setCurrentLogin('owner-1', 1); clearLocalMeaning(); finished();
    });

    // Sam's review of 3eb1fd52 (#13): the same session, person and points can all come from a saved row.
    it.each<[string, () => void]>([
        ['reopened, reloaded or recovered: this tab never finished it', () => { clearLocalMeaning(); }],
        ['finished here under an earlier login', () => { setCurrentLogin('owner-1', 2); }],
        ['another take finished here', () => { finished({ sessionId: 's2' }); }],
        ['a take with other points finished here', () => { finished({ points: [input.points[0], { id: 'p9', label: 'Launch date' }] }); }],
        ['finished here, but its points are now in another order', () => { finished({ points: [...input.points].reverse() }); }],
    ])('NC: no re-check for a take that is %s', async (_label, given) => {
        given();
        model.ready = true;
        const { result } = renderHook(() => useTakeMeaning(input));
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(model.matchLive).not.toHaveBeenCalled();
        expect(result.current).toMatchObject({ evaluation: null, recheckPending: false });
    });

    it('NC: a finish by someone else, or from before the current take, proves nothing', () => {
        const before = localMeaningGeneration();
        clearLocalMeaning();
        expect(witnessFinishedTake({ startedAtGeneration: before, sessionId: 's1', ownerId: 'owner-1', epoch: authEpoch(), points: input.points })).toBe(false);
        expect(finished({ ownerId: 'owner-2' })).toBe(false);
        expect(finished({ epoch: authEpoch() + 1 })).toBe(false);
    });

    it('waits for the model, then checks the words on this page once and uses the result', async () => {
        const { result } = renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(result.current.recheckPending).toBe(true));
        expect(model.matchLive).not.toHaveBeenCalled();
        act(() => { model.setReady(true); });
        await waitFor(() => expect(result.current.evaluation?.points.map((p) => p.status)).toEqual(['covered', 'missing']));
        expect(result.current.recheckPending).toBe(false);
        expect(model.matchLive).toHaveBeenCalledTimes(1);
        expect(model.matchLive.mock.calls[0].slice(0, 2)).toEqual([['Costs fell', 'Hiring plan'], [{ text: input.transcript, startSec: 0 }]]);
    });

    it('reads the take split where the speaker paused, as the check at Stop does', async () => {
        finished({ pauses: PAUSES });
        model.ready = true;
        const { result } = renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(result.current.evaluation?.points.map((p) => p.status)).toEqual(['covered', 'missing']));
        expect(model.matchLive).toHaveBeenCalledTimes(1);
        expect(model.matchLive.mock.calls[0][1]).toEqual([{ text: 'We cut costs', startSec: 0 }, { text: 'by ten percent.', startSec: 2 }]);
    });

    it('uses the pauses this take had before the check began, never a later take\'s', async () => {
        finished({ pauses: PAUSES });
        const { result } = renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(result.current.recheckPending).toBe(true));
        act(() => { finished({ sessionId: 's2', pauses: { ...PAUSES, at: [{ word: 1, seconds: 9 }] } }); model.setReady(true); });
        await act(async () => { await Promise.resolve(); });
        expect(model.matchLive.mock.calls.filter(([, read]) => JSON.stringify(read).includes('"startSec":9'))).toEqual([]);
    });

    it('a page showing other words, even as many of them, is checked whole', async () => {
        finished({ pauses: PAUSES });
        model.ready = true;
        const transcript = 'We cut staff by two percent.';
        renderHook(() => useTakeMeaning({ ...input, transcript }));
        await waitFor(() => expect(model.matchLive).toHaveBeenCalledTimes(1));
        expect(model.matchLive.mock.calls[0][1]).toEqual([{ text: transcript, startSec: 0 }]);
    });

    it.each([
        ['words that expired or were not kept', { transcript: null }],
        ['no take', { sessionId: null }],
        ['nobody signed in', { ownerId: null }],
    ])('NC: nothing is checked for %s', async (_label, over) => {
        model.ready = true;
        const { result } = renderHook(() => useTakeMeaning({ ...input, ...over }));
        await act(async () => { await Promise.resolve(); });
        expect(model.matchLive).not.toHaveBeenCalled();
        expect(result.current).toMatchObject({ evaluation: null, recheckPending: false });
    });

    it('NC: a check that could not finish leaves the take unverified', async () => {
        model.ready = true;
        model.matchLive.mockResolvedValue(null);
        const { result } = renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(model.matchLive).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(result.current.recheckPending).toBe(false));
        expect(localMeaningSnapshot()).toBeNull();
    });

    it.each([
        ['the next take starts', () => { clearLocalMeaning(); }],
        ['another person signs in', () => { setCurrentLogin('owner-2', 5); }],
    ])('NC: a check still running when %s never publishes', async (_label, change) => {
        model.ready = true;
        let finish: (value: unknown) => void = () => {};
        model.matchLive.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(model.matchLive).toHaveBeenCalledTimes(1));
        await act(async () => { change(); finish(found); await Promise.resolve(); });
        expect(localMeaningSnapshot()).toBeNull();
    });

    it('a result for other text than the page shows is not used: the shown text gets its own check', async () => {
        model.ready = true;
        publishLocalMeaning({ startedAtGeneration: localMeaningGeneration(), sessionId: 's1', ownerId: 'owner-1', epoch: authEpoch(),
            judged: 'We cut costs by ten percent and more.', engine: 'nli', fallbackReason: undefined,
            points: input.points.map((p) => ({ ...p, status: 'covered' })) });
        const { result } = renderHook(() => useTakeMeaning({ ...input, engine: 'nli' }));
        expect(result.current.evaluation, 'never borrowed from the other text').toBeNull();
        await waitFor(() => expect(result.current.evaluation?.points.map((p) => p.status)).toEqual(['covered', 'missing']));
        expect(model.matchLive).toHaveBeenCalledTimes(1);
    });

    it('NC: a check that never answers stops waiting at its limit, is told to stop, and its late answer is dropped', async () => {
        model.ready = true;
        let finish: (value: unknown) => void = () => {};
        model.matchLive.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { result } = renderHook(() => useTakeMeaning(input));
            await waitFor(() => expect(result.current.recheckPending).toBe(true));
            act(() => { vi.advanceTimersByTime(RECHECK_LIMIT_MS + 1); });
            expect(result.current.recheckPending).toBe(false);
            expect(model.matchLive.mock.calls[0][2].cancelled()).toBe(true);
            await act(async () => { finish(found); await Promise.resolve(); });
            expect(localMeaningSnapshot()).toBeNull();
        } finally { vi.useRealTimers(); }
    });

    it('NC: leaving the page stops the check and drops its answer', async () => {
        model.ready = true;
        let finish: (value: unknown) => void = () => {};
        model.matchLive.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        const { unmount } = renderHook(() => useTakeMeaning(input));
        await waitFor(() => expect(model.matchLive).toHaveBeenCalledTimes(1));
        unmount();
        expect(model.matchLive.mock.calls[0][2].cancelled()).toBe(true);
        await act(async () => { finish(found); await Promise.resolve(); });
        expect(localMeaningSnapshot()).toBeNull();
    });
});
