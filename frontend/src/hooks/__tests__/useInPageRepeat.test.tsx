/**
 * "Retry this set" and "Practice again?" on the after-recording review must make the SAME link the saved review makes, or
 * "What changed" can never show. Real `useInPageRepeat` → real `useLinkedRepeat` → real handoff and tab intent; only the
 * server answers are supplied.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EARLIER_REPEAT_WAIT_MS, LINK_WAIT_MS, REPEAT_NOT_LINKED, useInPageRepeat } from '../useInPageRepeat';
import { clearOpenAttempt, getOpenAttemptForUser, setOpenAttempt } from '@/services/progress/openAttempt';
import { clearPracticeAgainIntent, getPracticeAgainIntent, setPracticeAgainIntent } from '@/services/progress/practiceAgainIntent';
import { saveSession } from '@/lib/storage';
import { trackSavedReviewLinkedAttempt } from '@/services/reviewSurfaceTelemetry';

const USER = 'user-1';
const TAKE = 'take-a';
const LINKED = { status: 'eligible', recommendationId: 'rec-1', latestAttempt: null };
let answers: unknown[] = [];
const load = vi.fn(async () => { const next = answers.length > 1 ? answers.shift() : answers[0]; if (next instanceof Error) throw next; return next; });
const create = vi.fn(async (): Promise<string | null> => 'attempt-1');
const rpc = vi.fn(async (name: string, _args?: Record<string, unknown>) => ({ data: name === 'create_session_and_update_usage' ? { new_session: { id: 'next-take' } } : true, error: null }));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ rpc: (name: string, args?: Record<string, unknown>) => rpc(name, args) }) }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: USER }, signedOutByUser: false }) }));
vi.mock('@/services/progress/loadSessionProgress', () => ({ loadSessionProgress: () => load() }));
vi.mock('@/services/progress/recordProgress', () => ({
    readPendingRecommendationAttempt: async () => ({ status: 'none' }),
    recordRecommendationAttempt: () => create(),
    abandonRecommendationAttempt: async () => true,
}));
vi.mock('@/services/reviewSurfaceTelemetry', () => ({ trackSavedReviewLinkedAttempt: vi.fn() }));

beforeEach(() => { vi.useFakeTimers(); answers = [LINKED]; load.mockClear(); rpc.mockClear(); create.mockReset(); create.mockResolvedValue('attempt-1'); });
afterEach(() => { clearPracticeAgainIntent(); clearOpenAttempt(); vi.useRealTimers(); });

const settle = (ms = 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function review(sessionId = TAKE) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const hook = renderHook(({ id }) => useInPageRepeat(id), { wrapper, initialProps: { id: sessionId } });
    await settle();
    const start = vi.fn();
    const press = () => act(() => { hook.result.current.repeat(start); });
    return { ...hook, start, press };
}
const link = () => getOpenAttemptForUser(USER);
/** The real save of this tab's next take; answers which attempts it was registered to. */
async function nextTakeRegisteredTo() {
    rpc.mockClear();
    await act(async () => { await saveSession({ user_id: USER }, {} as never); });
    expect(rpc).toHaveBeenCalledWith('create_session_and_update_usage', expect.anything());
    return rpc.mock.calls.filter(([name]) => name === 'register_practice_again_take_v1').map(([, args]) => args?.p_attempt);
}

describe('the in-page repeat', () => {
    it('links the next take to the one under review BEFORE it starts', async () => {
        const { result, start, press } = await review();
        start.mockImplementation(() => {
            expect(link()).toMatchObject({ attemptId: 'attempt-1', sourceSessionId: TAKE, registrationRequired: true });
            expect(getPracticeAgainIntent(USER)).toEqual({ attemptId: 'attempt-1', userId: USER });
        });
        press();
        expect(start).not.toHaveBeenCalled();
        expect(result.current.linking).toBe(true);
        await settle();
        expect(start).toHaveBeenCalledOnce();
        expect(result.current).toMatchObject({ linking: false, error: null });
        expect(trackSavedReviewLinkedAttempt, 'this is not the saved review').not.toHaveBeenCalled();
    });

    it('two presses make one link and one start', async () => {
        const { start, press } = await review();
        press(); press();
        await settle();
        expect(create).toHaveBeenCalledOnce();
        expect(start).toHaveBeenCalledOnce();
    });

    it.each(['insufficient', 'ineligible'])('a take that can’t be compared (%s) starts plainly, with no link', async (status) => {
        answers = [{ status }];
        const { start, press } = await review();
        press();
        await settle();
        expect(start).toHaveBeenCalledOnce();
        expect(link()).toBeNull();
    });

    it('an answer read before the evaluation was saved is read again, so a comparable take is still linked', async () => {
        answers = [{ status: 'insufficient' }, LINKED];
        const { start, press } = await review();
        press();
        await settle();
        expect(start).toHaveBeenCalledOnce();
        expect(link()).toMatchObject({ sourceSessionId: TAKE });
    });

    it('a failed read says so and records nothing; the next press links', async () => {
        answers = [new Error('offline')];
        const { result, start, press } = await review();
        press();
        await settle();
        expect(start).not.toHaveBeenCalled();
        expect(result.current).toMatchObject({ linking: false, error: REPEAT_NOT_LINKED });
        answers = [LINKED];
        press();
        await settle();
        expect(result.current.error).toBeNull();
        expect(start).toHaveBeenCalledOnce();
        expect(link()).toMatchObject({ sourceSessionId: TAKE });
    });

    it('a link the server refuses says so and records nothing', async () => {
        create.mockResolvedValue(null);
        const { result, start, press } = await review();
        press();
        await settle();
        expect(start).not.toHaveBeenCalled();
        expect(result.current).toMatchObject({ linking: false, error: REPEAT_NOT_LINKED });
    });

    it('a link that never answers ends with the message, and its late answer never starts a recording by itself', async () => {
        let answer: (id: string) => void = () => undefined;
        create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        const { result, start, press } = await review();
        press();
        await settle(LINK_WAIT_MS + EARLIER_REPEAT_WAIT_MS + 10);
        expect(result.current).toMatchObject({ linking: false, error: REPEAT_NOT_LINKED });
        answer('attempt-1');
        await settle();
        expect(start).not.toHaveBeenCalled();
        press(); // the link did land: this press uses it rather than making a second one
        await settle();
        expect(start).toHaveBeenCalledOnce();
        expect(create).toHaveBeenCalledOnce();
        expect(await nextTakeRegisteredTo()).toEqual(['attempt-1']);
    });

    it('a link that answers after its press ended is never given to the next ordinary take on the same page', async () => {
        let answer: (id: string) => void = () => undefined;
        create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        const { press } = await review();
        press();
        await settle(LINK_WAIT_MS + EARLIER_REPEAT_WAIT_MS + 10);
        answer('attempt-1');
        await settle();
        expect(link(), 'the late link did land').toMatchObject({ attemptId: 'attempt-1', sourceSessionId: TAKE });
        expect(await nextTakeRegisteredTo()).toEqual([]);
    });

    it('a start that failed after linking reuses that link', async () => {
        const { start, press } = await review();
        press(); await settle();
        press(); await settle();
        expect(start).toHaveBeenCalledTimes(2);
        expect(create).toHaveBeenCalledOnce();
    });

    it('waits for the previous repeat to finish resolving, so its comparison isn’t lost', async () => {
        const { start, press } = await review('take-b');
        setOpenAttempt({ attemptId: 'attempt-0', userId: USER, sourceSessionId: TAKE, registrationRequired: true });
        setPracticeAgainIntent({ attemptId: 'attempt-0', userId: USER });
        press();
        await settle();
        expect(create).not.toHaveBeenCalled();
        expect(link()?.attemptId).toBe('attempt-0');
        act(() => clearOpenAttempt()); // resolved
        await settle();
        expect(start).toHaveBeenCalledOnce();
        expect(link()).toMatchObject({ attemptId: 'attempt-1', sourceSessionId: 'take-b' });
    });

    it('a previous repeat that never resolves doesn’t hold the button for ever', async () => {
        const { start, press } = await review('take-b');
        setOpenAttempt({ attemptId: 'attempt-0', userId: USER, sourceSessionId: TAKE, registrationRequired: true });
        setPracticeAgainIntent({ attemptId: 'attempt-0', userId: USER });
        press();
        await settle(EARLIER_REPEAT_WAIT_MS + 50);
        expect(start).toHaveBeenCalledOnce();
    });

    it('a press belongs to the take it was made on', async () => {
        let answer: (id: string) => void = () => undefined;
        create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        const { result, rerender, start, press } = await review();
        press();
        await settle();
        rerender({ id: 'take-other' });
        answer('attempt-1');
        await settle();
        expect(start).not.toHaveBeenCalled();
        expect(result.current).toMatchObject({ linking: false, error: null });
    });

    it('leaving the page drops the press: a link that answers later never starts a recording', async () => {
        let answer: (id: string) => void = () => undefined;
        create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        const { unmount, start, press } = await review();
        press();
        await settle();
        unmount();
        answer('attempt-1');
        await settle(LINK_WAIT_MS + EARLIER_REPEAT_WAIT_MS + 10);
        expect(start).not.toHaveBeenCalled();
    });

    it('leaving before the repeat recorded drops its link: a later, unrelated take is never registered as it', async () => {
        const { unmount, start, press } = await review();
        press();
        await settle();
        expect(start).toHaveBeenCalledOnce();
        unmount(); // the microphone never delivered, and the person left
        expect(getPracticeAgainIntent(USER)).toBeNull();
    });

    it('closing or reloading the page drops it too', async () => {
        const { press } = await review();
        press();
        await settle();
        window.dispatchEvent(new Event('pagehide'));
        expect(getPracticeAgainIntent(USER)).toBeNull();
    });

    it('leaving the page keeps a link made on the saved review', async () => {
        const { unmount } = await review();
        setOpenAttempt({ attemptId: 'attempt-0', userId: USER, sourceSessionId: 'take-b', registrationRequired: true });
        setPracticeAgainIntent({ attemptId: 'attempt-0', userId: USER });
        unmount();
        expect(getPracticeAgainIntent(USER)).toEqual({ attemptId: 'attempt-0', userId: USER });
    });

    it('with no saved take under review it starts at once', async () => {
        const { start, press } = await review('');
        press();
        expect(start).toHaveBeenCalledOnce();
        expect(load).not.toHaveBeenCalled();
    });
});
