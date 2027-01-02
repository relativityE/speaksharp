// @vitest-environment jsdom
/**
 * A take's saved length, end to end: microphone code -> Private engine -> service -> controller -> the saved row, all real.
 * Only the audio hardware, the speech model and the server are stand-ins.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Result } from '../transcription/modes/types';
import type { TranscriptionPolicy } from '../transcription/TranscriptionPolicy';

const engine = vi.hoisted(() => ({ transcribe: vi.fn(), init: vi.fn(), start: vi.fn(), stop: vi.fn(), destroy: vi.fn() }));
vi.unmock('../transcription/modes/PrivateWhisper');
vi.unmock('../transcription/utils/AudioProcessor');
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('../transcription/engines/PrivateSTT', () => ({ createPrivateSTT: () => ({ ...engine, checkAvailability: async () => ({ isAvailable: true }), getEngineType: () => 'transformers-js' }) }));
vi.mock('../transcription/STTStrategyFactory');
vi.mock('posthog-js', () => ({ default: { capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), reloadFeatureFlags: vi.fn() } }));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ status: 'saved', session: { id: 'take-1' } }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
    updateSession: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('../../lib/supabaseClient', () => ({ getSupabaseClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'test-user' } } } }) },
    functions: { invoke: async () => ({ data: { attributed: true }, error: null }) },
}) }));
vi.mock('../progress/recordProgress', () => ({
    wireProgressEvaluationOnSave: vi.fn().mockResolvedValue({ kind: 'recorded' }), progressOutcomeAllowsNextRecording: () => true,
}));
vi.mock('@/services/objective/finalizeObjectiveSessionOnSave', () => ({
    finalizeObjectiveSessionOnSave: vi.fn().mockResolvedValue({ ok: true, registered: true, objectiveSessionId: 'o', evidenceCount: 1, coverage: [] }),
}));

import PrivateWhisper from '../transcription/modes/PrivateWhisper';
import TranscriptionService from '../transcription/TranscriptionService';
import { STTStrategyFactory } from '../transcription/STTStrategyFactory';
import { createMicStreamImpl } from '../transcription/utils/audioUtils.impl';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { completeSession } from '../../lib/storage';
import { useSessionStore } from '@/stores/useSessionStore';

const PIECE = 8_000; // half a second at 16 kHz
const worklets: FakeWorkletNode[] = [];
class FakeWorkletNode {
    port = { onmessage: null as ((event: MessageEvent<unknown>) => void) | null, postMessage: vi.fn() };
    connect = vi.fn((target: unknown) => target);
    disconnect = vi.fn();
    constructor() { worklets.push(this); }
}
class FakeAudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: async () => undefined };
    close = async () => undefined;
    createMediaStreamSource = () => ({ connect: (target: unknown) => target, disconnect: vi.fn() });
    createGain = () => ({ gain: { value: 1 }, connect: (target: unknown) => target, disconnect: vi.fn() });
}
const words = Array.from({ length: 39 }, (_, i) => `word${i}`).join(' ');
const finals: number[] = [];

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    finals.length = 0; worklets.length = 0;
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({
        getAudioTracks: () => [{ getSettings: () => ({}) }], getTracks: () => [{ stop: vi.fn(), readyState: 'ended' }],
    }) } });
    window.__SS_E2E__ = { isActive: true, engineType: 'real' };
    engine.init.mockResolvedValue(Result.ok('transformers-js'));
    engine.destroy.mockResolvedValue(undefined);
    engine.transcribe.mockImplementation(async (audio: Float32Array, options?: { final?: boolean }) => {
        if (options?.final) finals.push(audio.length / PIECE);
        return Result.ok(words);
    });
});
afterEach(() => {
    vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
    delete window.__SS_E2E__;
    Reflect.deleteProperty(navigator, 'mediaDevices');
});

/** Speaks `early` pieces while the engine starts, `live` pieces on the clock, and `late` pieces that are still on their way at Stop. */
async function saveTake({ early, live, late, finalizeMs = 0 }: { early: number; live: number; late: number; finalizeMs?: number }) {
    const policy = { allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' } as unknown as TranscriptionPolicy;
    const speak = () => worklets[0].port.onmessage!({ data: new Float32Array(PIECE).fill(0.25) } as MessageEvent<unknown>);
    const mic = await createMicStreamImpl({ sampleRate: 16_000, frameSize: 1024 });
    vi.mocked(STTStrategyFactory.create).mockImplementation((_mode, options) => new PrivateWhisper(options as never) as never);
    for (let i = 0; i < early; i += 1) speak();
    const service = new TranscriptionService({ policy, mockMic: mic } as never);
    await service.startTranscription(policy);
    expect(service.getState()).toBe('RECORDING');
    const startedAt = service.getStartTime();

    const controller = SpeechRuntimeController.getInstance();
    Object.assign(controller as unknown as Record<string, unknown>, {
        service, state: 'RECORDING', initialized: true, sessionId: 'take-1', stopAcceptedForRecordingId: null,
    });
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setRuntimeState('RECORDING');
    useSessionStore.getState().setSTTMode('private');
    for (let i = 0; i < live; i += 1) { speak(); await vi.advanceTimersByTimeAsync(500); }
    // The pause detector is part of the page, so it does not run here: it heard speech for the whole time on the clock.
    const onTheClock = (Date.now() - startedAt!) / 1000;
    useSessionStore.setState((s) => ({ pauseMetrics: { ...s.pauseMetrics, speechSpanSeconds: onTheClock, speechStartSeconds: 0 } }));

    let startAfterStop: number | null = null;
    const stop = service.stopTranscription.bind(service);
    vi.spyOn(service, 'stopTranscription').mockImplementation(async () => {
        for (let i = 0; i < late; i += 1) speak();
        const result = await stop();
        startAfterStop = service.getStartTime();
        vi.setSystemTime(Date.now() + finalizeMs); // the final decode is slow
        return result;
    });
    const stopping = controller.stopRecording();
    await vi.advanceTimersByTimeAsync(2_000);
    await stopping;
    await controller.whenStable();
    const saved = vi.mocked(completeSession).mock.calls[0]?.[1] as { duration?: number; metrics?: { wpm?: number } } | undefined;
    return {
        duration: saved?.duration, wpm: saved?.metrics?.wpm, decodedPieces: finals[0],
        shown: useSessionStore.getState().completedSessionDurationSeconds, startedAt, startAfterStop,
    };
}

it('26 half-second pieces are saved as 13 s: 4 before the clock, 20 on it, 2 still on their way at Stop', async () => {
    const take = await saveTake({ early: 4, live: 20, late: 2, finalizeMs: 30_000 });
    expect(take).toMatchObject({ duration: 13, wpm: 180, shown: 13, decodedPieces: 26 }); // 39 words; the 30 s decode adds nothing
    expect(take.startAfterStop).toBe(take.startedAt);
});

it('control: when the clock is already the longer one, it stays the saved length', async () => {
    const take = await saveTake({ early: 0, live: 20, late: 0, finalizeMs: 30_000 });
    expect(take).toMatchObject({ duration: 10, shown: 10, decodedPieces: 20 });
});
