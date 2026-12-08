// @vitest-environment jsdom
/**
 * G5 (#1861, live AHT-03 run 43585559387) — INTEGRATED: the page's Stop of a take under the five-second minimum must
 * not save a completed session.
 *
 * The page measures the take on the live clock and tells the user it is too short. Until the fix it then called the
 * controller's ordinary Stop, and the real controller completed the session. The hook-only tests mock the controller
 * and assert the message, so they could not see it. Here the hook drives the REAL SpeechRuntimeController (only its
 * engine and storage boundaries are mocked) and the persistence boundary is asserted at the five-second edge, plus the
 * external-stop path that must keep saving short takes.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- controller leaf-dep mocks (so the REAL controller loads + runs in jsdom without real IO) ---
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 's' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
    updateSession: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'u' } } } }) },
        functions: { invoke: vi.fn().mockResolvedValue({ data: { attributed: true }, error: null }) },
    })),
}));
vi.mock('@/services/progress/recordProgress', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/progress/recordProgress')>()),
    wireProgressEvaluationOnSave: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/services/telemetry/fillerMeasurement', () => ({ emitFillerMeasurement: vi.fn() }));

// --- hook dep mocks (mirror useSessionLifecycle.reclamationIntegration.test.tsx: everything but the controller) ---
vi.mock('@/hooks/useProfile', () => ({ useProfile: vi.fn() }));
vi.mock('@/providers/useTranscriptionContext', () => ({ useTranscriptionContext: vi.fn(() => ({ service: { getTranscriptionService: vi.fn() } })) }));
vi.mock('@/providers/TranscriptionProvider', () => ({ TranscriptionProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ session: { access_token: 't' }, user: { id: 'u' } }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/stores/useSessionStore', () => ({ useSessionStore: vi.fn() }));
vi.mock('../useUsageLimit', () => ({ useUsageLimit: vi.fn(() => ({ data: { can_start: true, subscription_status: 'free', is_pro: false, streak_count: 0 }, isLoading: false, isError: false, error: null })) }));
vi.mock('../useSpeechRecognition', () => ({
    useSpeechRecognition: vi.fn(() => ({
        transcript: { transcript: '', total_words: 0, accuracy: 100, duration: 0 }, chunks: [], interimTranscript: '',
        fillerData: { total: { count: 0, color: '' } }, startListening: vi.fn(), stopListening: vi.fn(), isListening: false,
        isReady: true, isSupported: true, error: null, reset: vi.fn(), pauseMetrics: {}, modelLoadingProgress: null,
        sttStatus: { type: 'ready', message: 'Ready' }, mode: 'private', micWarning: null, micLevel: 0, hasSpeechActivity: false,
    })),
}));
vi.mock('../useVocalAnalysis', () => ({ useVocalAnalysis: () => ({ pauseMetrics: {}, processAudioFrame: vi.fn(), reset: vi.fn() }) }));
vi.mock('../useSessionManager', () => ({ useSessionManager: () => ({ saveSession: vi.fn(async () => ({ session: { id: 's' }, error: null })) }) }));
vi.mock('../useSessionMetrics', () => ({ useSessionMetrics: () => ({ wpm: 0, clarityScore: 0, fillerCount: 0 }) }));
vi.mock('../useStreak', () => ({ useStreak: () => ({ updateStreak: vi.fn(() => ({ isNewDay: false, currentStreak: 1 })) }) }));
vi.mock('../useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));
vi.mock('@/constants/subscriptionTiers', () => ({
    isPro: vi.fn((s?: string) => s === 'pro'), isActiveTrialProfile: vi.fn(() => false), hasPaidProEntitlement: vi.fn(() => false),
    getEffectiveSubscriptionStatus: vi.fn((u?: string, p?: { subscription_status?: string } | null) => u ?? p?.subscription_status ?? 'free'),
}));
vi.mock('@/config/env', () => ({ MIN_SESSION_DURATION_SECONDS: 5 }));

import { useSessionLifecycle } from '../useSessionLifecycle';
import { useProfile } from '@/hooks/useProfile';
import { useSessionStore } from '@/stores/useSessionStore';
import { TranscriptionProvider } from '@/providers/TranscriptionProvider';
import { createTestSessionStore } from '../../../tests/unit/factories/storeFactory';
import { SpeechRuntimeController } from '@/services/SpeechRuntimeController';
import { completeSession } from '@/lib/storage';

// Synthetic fixture text: meaningful words, so the existing no-speech guard does NOT apply.
const SPOKEN = 'So um I want to make um three points um about the rollout plan';

type Priv = {
    state: string; initialized: boolean; isEngineReady: boolean; isEmissionsSafe: boolean; sessionId: string | null; service: unknown;
    pendingDiscardSettlement: unknown; recordingStartedUnresolved: boolean;
};

describe('G5 INTEGRATED — page Stop under the minimum → real controller → no completed session', () => {
    let controller: SpeechRuntimeController;
    let store: ReturnType<typeof createTestSessionStore>;

    /** A recording take that went live `ms` ago, on the page clock and the engine clock alike. */
    const recordingFor = (ms: number) => {
        // The page clock is frozen, so the 4.999 s edge cannot drift to 5 s while the hook renders.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
        const startedAt = Date.now() - ms;
        store = createTestSessionStore({ runtimeState: 'RECORDING', isListening: true, startTime: startedAt, elapsedTime: Math.floor(ms / 1000) });
        (useSessionStore as unknown as { mockImplementation: (f: unknown) => void }).mockImplementation(store);
        (useSessionStore as unknown as { getState: unknown }).getState = store.getState;
        (useSessionStore as unknown as { setState: unknown }).setState = store.setState;
        store.getState().updateTranscript(SPOKEN, '');
        Object.assign(controller as unknown as Priv, {
            state: 'RECORDING', initialized: true, isEngineReady: true, isEmissionsSafe: true, sessionId: 'test-sess',
            service: {
                getMode: vi.fn().mockReturnValue('private'),
                getStartTime: vi.fn().mockReturnValue(startedAt),
                stopTranscription: vi.fn(async () => ({ transcript: '', stats: { accuracy: 0.95, total_words: 13, filler_words: {} } })),
                destroy: vi.fn().mockResolvedValue(undefined),
                isServiceDestroyed: () => false,
                getState: vi.fn().mockReturnValue('RECORDING'),
                subscribe: vi.fn(() => vi.fn()),
                fsm: { is: vi.fn().mockReturnValue(false) },
            },
        });
        return renderHook(() => useSessionLifecycle(), { wrapper: ({ children }) => <TranscriptionProvider>{children}</TranscriptionProvider> });
    };
    const completions = (status: string) => vi.mocked(completeSession).mock.calls.filter((call) => call[1]?.status === status);
    /** Every status the page was shown during the stop, newest last (later page effects may overwrite the latest). */
    const statusesShown = () => vi.mocked(store.getState().setSTTStatus).mock.calls.map((call) => String(call[0]?.message ?? ''));

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.mocked(useProfile).mockReturnValue({ profile: { id: 'u', subscription_status: 'free', email: 'e@e.com' }, isVerified: true } as never);
        controller = SpeechRuntimeController.getInstance();
        Object.assign(controller as unknown as Priv, { pendingDiscardSettlement: null, recordingStartedUnresolved: false });
        // #1880: each test is its own take; no verdict or accepted Stop carries over on the shared controller.
        Object.assign(controller as unknown as Record<string, unknown>, {
            currentRecordingId: null, stopAcceptedForRecordingId: null, shortStopVerdictRecordingId: null, lastStopOutcome: null,
        });
    });

    afterEach(() => {
        (controller as unknown as Priv).service = null;
        vi.useRealTimers();
    });

    it.each([
        ['3 s', 3_000, 3],
        ['4.999 s', 4_999, 4],
    ])('a %s take is reported too short AND saved as no completed session', async (_label, ms, shownSeconds) => {
        const { result } = recordingFor(ms);
        await act(async () => { await result.current.handleStartStop(); });

        expect(statusesShown().some((m) => new RegExp(`too short \\(${shownSeconds}s\\)`, 'i').test(m)), 'the user is told the take is too short').toBe(true);
        expect(completions('completed'), 'the user was told the take is too short; nothing may be completed').toHaveLength(0);
        expect(completions('failed'), 'the row created at Start is resolved as failed').toHaveLength(1);
        expect(controller.getState()).toBe('READY');
        expect(store.getState().isTranscriptFinalizing).toBe(false);
        expect(store.getState().sessionSaved).toBe(false);
    });

    // Sam on 3a91a20: the page must not report a clean discard when the row's `failed` mark was not confirmed.
    it('a 3 s take whose failed mark is not confirmed is not reported discarded; Try again is offered', async () => {
        const { result } = recordingFor(3_000);
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
        await act(async () => { await result.current.handleStartStop(); });

        expect(completions('completed')).toHaveLength(0);
        expect(controller.pendingResolutionKind(), 'the take is an explicit unsettled discard').toBe('discard');
        const lockCalls = vi.mocked(store.getState().setEngineSelectionLock).mock.calls;
        expect(lockCalls[lockCalls.length - 1], 'the page is told to show Try again')
            .toEqual([true, 'discard']);
        expect(statusesShown().some((m) => /couldn't finish clearing it/i.test(m))).toBe(true);
        expect(statusesShown().some((m) => /Minimum 5s required/i.test(m)), 'no clean-discard message').toBe(false);
        expect(controller.getState()).toBe('READY');
        expect(store.getState().sessionSaved).toBe(false);
    });

    // Codex P2 on a58a348: once Try again settles the discard, the page must not keep saying clearing failed.
    it('a confirmed Try again replaces the "couldn\'t finish clearing it" warning with the too-short message', async () => {
        const { result } = recordingFor(3_000);
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
        await act(async () => { await result.current.handleStartStop(); });
        expect(store.getState().sttStatus.message).toMatch(/couldn't finish clearing it/i);

        await act(async () => { expect(await controller.retryRecordingSave()).toBe(true); });

        expect(controller.pendingResolutionKind()).toBeNull();
        expect(store.getState().sttStatus).toEqual({ type: 'info', message: '⚠️ Session too short (3s). Minimum 5s required.' });
        expect(completions('failed'), 'the same row marked failed twice, never completed').toHaveLength(2);
        expect(completions('completed')).toHaveLength(0);
    });

    it('a confirmed Try again leaves alone a status published after the warning', async () => {
        const { result } = recordingFor(3_000);
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
        await act(async () => { await result.current.handleStartStop(); });
        const later = { type: 'error' as const, message: 'Microphone disconnected.' };
        act(() => { store.getState().setSTTStatus(later); });

        await act(async () => { expect(await controller.retryRecordingSave()).toBe(true); });

        expect(store.getState().sttStatus).toBe(later);
    });

    it('positive control: a 5 s take is not refused and is completed', async () => {
        const { result } = recordingFor(5_000);
        await act(async () => { await result.current.handleStartStop(); });

        expect(statusesShown().some((m) => /too short/i.test(m)), 'a 5 s take is not refused').toBe(false);
        expect(completions('completed')).toHaveLength(1);
        expect(completions('failed')).toHaveLength(0);
    });

    // #1880 (queued Stop): a Stop without the page's verdict (a lease revoke, a page leave) is queued just before the
    // user's short Stop, so the page still shows the take recording when the user presses Stop. Before the fix the
    // earlier Stop completed the take and the page then said "Session too short" about a saved take. Now the user's
    // verdict reaches the earlier Stop's save decision: the take is discarded, and the too-short message is true.
    it('a short Stop pressed just after an unverdicted Stop was queued discards the take; nothing is completed', async () => {
        const { result } = recordingFor(3_000);
        Object.assign(controller as unknown as Record<string, unknown>, { currentRecordingId: 'rec-int', stopAcceptedForRecordingId: null });

        await act(async () => {
            const earlier = controller.stopRecording(); // no verdict, as a lease revoke or page leave calls it
            const userStop = result.current.handleStartStop();
            await Promise.all([earlier, userStop]);
        });

        expect(completions('completed'), 'the take the page calls too short is never completed').toHaveLength(0);
        expect(completions('failed')).toHaveLength(1);
        expect(statusesShown().some((m) => /too short \(3s\)/i.test(m))).toBe(true);
        expect(store.getState().sessionSaved).toBe(false);
    });

    // #1880 (Codex P2 on 0610880d): the earlier queued Stop arms Try again on the user's verdict when the take's failed
    // mark is not confirmed. The user's Stop was then a no-op, but its warning must still be registered for that take,
    // so a confirmed Try again replaces "couldn't finish clearing it" with the too-short message.
    it('after a queued unverdicted Stop leaves the discard unsettled, a confirmed Try again replaces the warning', async () => {
        const { result } = recordingFor(3_000);
        Object.assign(controller as unknown as Record<string, unknown>, { currentRecordingId: 'rec-int', stopAcceptedForRecordingId: null });
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);

        await act(async () => {
            const earlier = controller.stopRecording(); // no verdict, as a lease revoke or page leave calls it
            const userStop = result.current.handleStartStop();
            await Promise.all([earlier, userStop]);
        });
        expect(controller.pendingResolutionKind()).toBe('discard');
        expect(store.getState().sttStatus.message).toMatch(/couldn't finish clearing it/i);

        await act(async () => { expect(await controller.retryRecordingSave()).toBe(true); });

        expect(controller.pendingResolutionKind()).toBeNull();
        expect(store.getState().sttStatus).toEqual({ type: 'info', message: '⚠️ Session too short (3s). Minimum 5s required.' });
        expect(completions('completed')).toHaveLength(0);
    });

    // #1880: if the take was in fact completed by another accepted Stop, the page must not call it too short.
    it('when the controller reports the take completed, the page does not report it too short or discarded', async () => {
        const { result } = recordingFor(3_000);
        const stop = vi.spyOn(controller, 'stopRecording').mockImplementationOnce(async (opts) => {
            opts?.onTakeOutcome?.('completed');
            return null;
        });

        await act(async () => { await result.current.handleStartStop(); });

        expect(stop).toHaveBeenCalledWith(expect.objectContaining({ belowMinimumDuration: true }));
        expect(statusesShown().some((m) => /too short/i.test(m)), 'a saved take is never reported too short').toBe(false);
        stop.mockRestore();
    });

    // KNOWN GAP, left for Sam to decide (not changed by G5): leaving the page ("Stop and save this session before
    // leaving?"), route-exit teardown and a revoked lease call the controller's Stop directly, with no verdict, so a
    // take under the minimum is still completed on those paths. Tracked in the G5 evidence README and the PR body,
    // not as a pending test: the changed-test execution evidence accepts only tests that run.

    // PO 2026-12-08 item 2 ("Cut the repeat-take wait"): a take that ends with no review on screen must still tell the
    // page the next take can be prepared — but only once its discard is SETTLED, never while Try again is pending.
    describe('the page is told when a take ended without a review (so it can prepare the next take)', () => {
        type WithFlag = { takeEndedWithoutReview?: boolean };

        it('a settled too-short discard reports it', async () => {
            const { result } = recordingFor(3_000);
            expect((result.current as WithFlag).takeEndedWithoutReview, 'not before the take ends').toBe(false);
            await act(async () => { await result.current.handleStartStop(); });
            expect(controller.pendingResolutionKind()).toBeNull();
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(true);
        });

        it('an UNSETTLED too-short discard (Try again pending) does not', async () => {
            const { result } = recordingFor(3_000);
            vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
            await act(async () => { await result.current.handleStartStop(); });
            expect(controller.pendingResolutionKind()).toBe('discard');
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(false);
        });

        it('a settled no-speech discard reports it', async () => {
            const { result } = recordingFor(6_000);
            const stop = vi.spyOn(controller, 'stopRecording').mockResolvedValueOnce(null as never);
            await act(async () => { await result.current.handleStartStop(); });
            expect(stop).toHaveBeenCalled();
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(true);
            stop.mockRestore();
        });

        it('CONTROL: a saved take goes to its review instead (the review prepares the next take); it is not reported', async () => {
            const { result } = recordingFor(5_000);
            await act(async () => { await result.current.handleStartStop(); });
            expect(completions('completed')).toHaveLength(1);
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(false);
        });

        it('the next press clears it', async () => {
            const { result } = recordingFor(3_000);
            await act(async () => { await result.current.handleStartStop(); });
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(true);
            const start = vi.spyOn(controller, 'startRecording').mockResolvedValue(undefined as never);
            act(() => { store.setState({ runtimeState: 'READY', isListening: false }); });
            await act(async () => { await result.current.handleStartStop().catch(() => undefined); });
            expect((result.current as WithFlag).takeEndedWithoutReview).toBe(false);
            start.mockRestore();
        });
    });

    it('an external stop (a stop reason) still saves a take under the minimum, as before', async () => {
        const { result } = recordingFor(3_000);
        await act(async () => { await result.current.handleStartStop({ stopReason: 'Usage limit reached.' }); });

        expect(completions('completed')).toHaveLength(1);
        expect(completions('failed')).toHaveLength(0);
    });
});
