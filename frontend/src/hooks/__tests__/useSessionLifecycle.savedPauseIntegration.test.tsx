// @vitest-environment jsdom
/**
 * Private pause metrics reach the SAVED take, including a pause the live metrics have not shown yet.
 *
 * Private's engine owns the microphone frames, so pause analysis sees them only through the controller's
 * `onAudioData` (the service forwarding is proven in TranscriptionService.privateAudioFrames.test.ts). This test
 * starts at that controller boundary and runs everything after it for real: the page's Stop
 * (`useSessionLifecycle`), the live hook (`useSpeechRecognition`), `useVocalAnalysis` with its one-second metrics
 * sample, the session store and `SpeechRuntimeController`'s completion payload. Only the engine and the storage /
 * network boundaries are replaced.
 *
 * Timing control: the take's last pause both starts and ends after the prior one-second sample, and Stop is pressed
 * before the next sample. The live metrics therefore still show one pause when Stop is pressed, and the completion
 * payload must carry two. Nothing in the test writes pause metrics to the store.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- IO / network boundaries ---
// CI's evidence run links packages in, and Vite then refuses the speech engine's own .wasm files; no test here uses them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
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
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));

// --- account / provider context (no engine or metric logic) ---
vi.mock('@/hooks/useProfile', () => ({ useProfile: vi.fn() }));
vi.mock('@/providers/useTranscriptionContext', () => ({
    useTranscriptionContext: vi.fn(() => ({ isReady: true, service: { getTranscriptionService: vi.fn() } })),
}));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ session: { access_token: 't' }, user: { id: 'u' } }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('../useUsageLimit', () => ({ useUsageLimit: vi.fn(() => ({ data: { can_start: true, subscription_status: 'free', is_pro: false, streak_count: 0 }, isLoading: false, isError: false, error: null })) }));
vi.mock('../useSessionManager', () => ({ useSessionManager: () => ({ saveSession: vi.fn(async () => ({ session: { id: 's' }, error: null })) }) }));
vi.mock('../useStreak', () => ({ useStreak: () => ({ updateStreak: vi.fn(() => ({ isNewDay: false, currentStreak: 1 })) }) }));
vi.mock('../useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));

import { useSessionLifecycle } from '../useSessionLifecycle';
import { useProfile } from '@/hooks/useProfile';
import { useSessionStore } from '@/stores/useSessionStore';
import { SpeechRuntimeController } from '@/services/SpeechRuntimeController';
import { completeSession } from '@/lib/storage';

const SPOKEN = 'So I want to make three points about the rollout plan and then take questions';
const FRAME_MS = 100;
/** The engine's final decode after Stop (a worker round trip; real decodes take longer). */
const DECODE_MS = 250;
/**
 * Room-noise silence and speech with brief quiet dips, as a microphone delivers them. PauseDetector adapts its silence
 * threshold to the quietest tenth of recent frames, so a constant-level tone with digital-zero silence is not speech
 * to it; one 100 ms dip every 700 ms (far below the 500 ms pause minimum) keeps the noise floor at room level.
 */
const ROOM_NOISE = 0.002;
const speech = (atMs: number) => new Float32Array(160).fill(atMs % 700 === 0 ? ROOM_NOISE : 0.2);
const silence = () => new Float32Array(160).fill(ROOM_NOISE);

type Priv = Record<string, unknown> & { serviceCallbacks: { onAudioData?: (d: Float32Array) => void } };

describe('Private pause metrics → saved take (real page Stop, real vocal analysis, real controller)', () => {
    let controller: SpeechRuntimeController;
    const T0 = new Date('2026-12-08T12:00:00Z').getTime();

    /** One frame through the controller's engine-callback boundary, then the clock moves one frame. */
    const frame = async (data: Float32Array, advanceMs: number) => {
        await act(async () => {
            (controller as unknown as Priv).serviceCallbacks.onAudioData?.(data);
            await vi.advanceTimersByTimeAsync(advanceMs);
        });
    };
    /** Frames until the clock reaches `untilMs` after the take started. */
    const framesUntil = async (untilMs: number, make: (atMs: number) => Float32Array) => {
        for (let now = Date.now() - T0; now < untilMs; now = Date.now() - T0) {
            // Do not step across a sampling boundary when React advances the fake clock off the frame grid.
            await frame(make(now), Math.min(FRAME_MS, untilMs - now));
        }
    };
    const completedPayloads = () => vi.mocked(completeSession).mock.calls
        .filter((call) => (call[1] as { status?: string } | undefined)?.status === 'completed')
        .map((call) => call[1] as { metrics?: { pauseMetrics?: Record<string, number> } });

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(T0);
        vi.mocked(useProfile).mockReturnValue({ profile: { id: 'u', subscription_status: 'free', email: 'e@e.com' }, isVerified: true } as never);

        useSessionStore.setState({ startTime: T0, elapsedTime: 0, isReady: true });
        useSessionStore.getState().setRuntimeState('RECORDING');
        useSessionStore.getState().updateTranscript(SPOKEN, '');

        controller = SpeechRuntimeController.getInstance();
        Object.assign(controller as unknown as Priv, {
            pendingDiscardSettlement: null, recordingStartedUnresolved: false,
            currentRecordingId: null, stopAcceptedForRecordingId: null, shortStopVerdictRecordingId: null, lastStopOutcome: null,
            state: 'RECORDING', initialized: true, isEngineReady: true, isEmissionsSafe: true, sessionId: 'test-sess',
            service: {
                getMode: vi.fn().mockReturnValue('private'),
                getStartTime: vi.fn().mockReturnValue(T0),
                // Private's final decode runs in a worker, so the engine's stop resolves on a later task.
                stopTranscription: vi.fn(() => new Promise((resolve) => {
                    setTimeout(() => resolve({ transcript: '', stats: { accuracy: 0.95, total_words: 15, filler_words: {} } }), DECODE_MS);
                })),
                destroy: vi.fn().mockResolvedValue(undefined),
                isServiceDestroyed: () => false,
                getState: vi.fn().mockReturnValue('RECORDING'),
                subscribe: vi.fn(() => vi.fn()),
                updateCallbacks: vi.fn(),
                fsm: { is: vi.fn().mockReturnValue(false) },
            },
        });
    });

    afterEach(() => {
        (controller as unknown as Priv).service = null;
        vi.useRealTimers();
    });

    it('a pause that ends between the last one-second sample and Stop is in the completion payload', async () => {
        const { result } = renderHook(() => useSessionLifecycle(), {
            wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter>,
        });

        // Pause 1 (about 0.9 s), sampled live at 2 s and 3 s.
        await framesUntil(1_500, speech);
        await framesUntil(2_300, silence);
        await framesUntil(6_100, speech);
        expect(useSessionStore.getState().pauseMetrics?.totalPauses, 'pause 1 reached the live metrics').toBe(1);

        // Pause 2 (700 ms) starts and ends after the 6 s sample; Stop is pressed before the 7 s sample.
        await framesUntil(6_800, silence);
        // Speech closes the interval at 6.8 s; Stop does not require advancing the sampler clock again.
        await act(async () => {
            (controller as unknown as Priv).serviceCallbacks.onAudioData?.(speech(Date.now() - T0));
        });
        expect(Date.now() - T0).toBeLessThan(7_000);
        expect(useSessionStore.getState().pauseMetrics?.totalPauses, 'control: the live metrics have not shown pause 2').toBe(1);

        // Press Stop. React renders the stop (as the browser does on its next task) while the engine decodes.
        let stopped: Promise<unknown> = Promise.resolve();
        await act(async () => { stopped = result.current.handleStartStop(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(DECODE_MS); await stopped; });

        const payloads = completedPayloads();
        expect(payloads, 'the take is completed once').toHaveLength(1);
        expect(payloads[0].metrics?.pauseMetrics?.totalPauses, 'the saved take carries both pauses').toBe(2);
        expect(payloads[0].metrics?.pauseMetrics?.transitionPauses).toBe(2);
    });
});
