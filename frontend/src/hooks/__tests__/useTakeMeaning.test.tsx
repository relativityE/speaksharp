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
import { clearLocalMeaning, localMeaningGeneration, localMeaningSnapshot, publishLocalMeaning } from '@/services/objective/localMeaningEvaluation';
import { RECHECK_LIMIT_MS, useTakeMeaning } from '../useTakeMeaning';

const input = {
    sessionId: 's1' as string | null, ownerId: 'owner-1' as string | null,
    points: [{ id: 'p1', label: 'Costs fell' }, { id: 'p2', label: 'Hiring plan' }], transcript: 'We cut costs by ten percent.' as string | null,
    engine: 'keyword' as 'keyword' | 'nli' | null,
};
const found = [{ status: 'covered' }, { status: 'missing' }];

describe('useTakeMeaning — the late re-check of a take that only keywords checked', () => {
    beforeEach(() => {
        model.setReady = (next) => { model.ready = next; [...model.listeners].forEach((l) => l()); };
        model.listeners.clear(); model.ready = false; model.exists = true;
        model.matchLive.mockReset().mockResolvedValue(found);
        setCurrentLogin('owner-1', 1); clearLocalMeaning();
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
