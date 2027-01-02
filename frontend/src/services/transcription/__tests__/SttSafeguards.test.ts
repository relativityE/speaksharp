import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type TranscriptionService from '../TranscriptionService';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { NavigateFunction } from 'react-router-dom';
import { setupStrictZero } from '../../../../../tests/setupStrictZero';
import { STT_CONFIG } from '../../../config';
import { STTEngine } from '../../../contracts/STTEngine';
import { Result } from '../modes/types';
import { EngineType } from '../../../contracts/IPrivateSTTEngine';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';

/**
 * @file SttSafeguards.test.ts
 * @description Verifies session lifecycle safeguards and heartbeat stability.
 */

// --- controller leaf-dep mocks (so the REAL controller loads + runs in jsdom without real IO) ---
// This suite does not run a Private engine. Do not load unused WASM URL assets
// from the linked dependencies outside the isolated test-evidence checkout.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => {
    const prefix = '/test-private-v2/';
    const files = ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm'];
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(files.map(file => [file, prefix + file])),
    };
});

// Top-level mock for storage to ensure deterministic resolution
vi.mock('@/lib/storage', () => ({
    saveSession: vi.fn(),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
    updateSession: vi.fn().mockResolvedValue({ success: true }),
}));

import type * as StorageModule from '@/lib/storage';
type MockedStorage = {
    [K in keyof typeof StorageModule]: import('vitest').Mock;
};

describe('STT Safeguards Unit Tests', () => {
    let service: TranscriptionService;
    let controller: import('../../SpeechRuntimeController').SpeechRuntimeController;
    let SpeechRuntimeControllerClass: typeof import('../../SpeechRuntimeController').SpeechRuntimeController;
    let ENV: { isTest: boolean };
    let storageMocks: MockedStorage;

    const mockMic = { stop: vi.fn(), onFrame: () => () => { } };
    const mockNavigate = vi.fn();
    const mockPolicy: TranscriptionPolicy = {
        allowNative: true,
        allowPrivate: true,
        preferredMode: 'mock',
        allowFallback: false,
        executionIntent: 'unit-safeguard'
    };

    let tsModule: { 
        resetTranscriptionService: () => Promise<void>; 
        getTranscriptionService: (opts: Partial<import('../TranscriptionService').TranscriptionServiceOptions>) => TranscriptionService;
    };

    beforeEach(async () => {
        // Step 1: Deterministic Reset
        await setupStrictZero();
        vi.useFakeTimers();
        SpeechRuntimeControllerClass = (await import('../../SpeechRuntimeController')).SpeechRuntimeController;
        SpeechRuntimeControllerClass.__resetForTests();
        controller = SpeechRuntimeControllerClass.getInstance();

        // Step 2: Supabase Mocking
        window.supabase = {
            auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'user-123' } } } })
            },
            rpc: vi.fn() // Add fallback RPC
        } as unknown as SupabaseClient;

        // Step 3: Storage Mocking
        const storage = await import('@/lib/storage');
        storageMocks = storage as unknown as MockedStorage;
        storageMocks.saveSession.mockResolvedValue({ session: { id: 'sess-123' }, usageExceeded: false });

        // Step 4: ModelManager Mocking
        const mmModule = await import('../ModelManager');
        vi.spyOn(mmModule.ModelManager, 'isModelDownloaded').mockResolvedValue(true);

        // Step 5: Service Initialization
        tsModule = await import('../TranscriptionService');
        const flagsModule = await import('../../../config/TestFlags');
        ENV = flagsModule.ENV;

        await tsModule.resetTranscriptionService();

        const { sttRegistry } = await import('../STTRegistry');
        
        class MockEngine extends STTEngine {
            public override readonly type = 'transformers-js' as EngineType;
            public async checkAvailability() { return { isAvailable: true }; }
            protected async onInit() { return Result.ok(undefined); }
            protected async onStart() {}
            protected async onStop() {}
            protected async onDestroy() {}
            async transcribe() { return Result.ok('test'); }
            public override getEngineType() { return 'transformers-js' as EngineType; }
        }
        
        sttRegistry.register('transformers-js', () => new MockEngine());
        sttRegistry.register('transformers-js', () => new MockEngine());
        sttRegistry.register('mock', () => new MockEngine());

        service = tsModule.getTranscriptionService({
            onTranscriptUpdate: vi.fn(),
            onModelLoadProgress: vi.fn(),
            onReady: vi.fn(),
            navigate: mockNavigate as unknown as NavigateFunction,
            getAssemblyAIToken: vi.fn().mockResolvedValue('mock-token'),
            policy: mockPolicy,
            session: { user: { id: 'user-123' } } as unknown as Session,
            mockMic: mockMic as unknown as import('../utils/types').MicStream
        });

        (controller as unknown as { service: TranscriptionService }).service = service;
        controller.setSubscriberCallbacks({
            session: { user: { id: 'user-123' } } as unknown as Session,
            mockMic: mockMic as unknown as import('../utils/types').MicStream,
        });
    });

    afterEach(async () => {
        vi.useRealTimers();
        if (tsModule) {
            await tsModule.resetTranscriptionService();
        }
        SpeechRuntimeControllerClass?.__resetForTests();
        delete (window as unknown as { supabase: unknown }).supabase;
        vi.clearAllMocks();
    });

    it('should generate an idempotency key and create a session at start', async () => {
        expect(ENV.isTest).toBe(true);
        storageMocks.saveSession.mockResolvedValue({ 
            session: { id: 'test-session-id' }, 
            usageExceeded: false 
        });

        await controller.startRecording(mockPolicy); 
        await controller.whenStable();

        expect(service.getSessionId()).toBe('test-session-id');
        expect(storageMocks.saveSession).toHaveBeenCalled();
    });

    it('should not create a saved session if the engine start never reaches recording', async () => {
        vi.spyOn(service, 'startTranscription').mockResolvedValue(undefined);
        vi.spyOn(service, 'getState').mockReturnValue('FAILED');

        await expect(controller.startRecording(mockPolicy)).rejects.toThrow('TRANSCRIPTION_START_DID_NOT_RECORD:FAILED');
        await controller.whenStable();

        expect(storageMocks.saveSession).not.toHaveBeenCalled();
    });

    it('should allow a new start attempt after a visible start failure', async () => {
        const startSpy = vi.spyOn(service, 'startTranscription');
        const stateSpy = vi.spyOn(service, 'getState');

        startSpy.mockResolvedValueOnce(undefined);
        stateSpy.mockReturnValueOnce('FAILED');

        await expect(controller.startRecording(mockPolicy)).rejects.toThrow('TRANSCRIPTION_START_DID_NOT_RECORD:FAILED');
        await controller.whenStable();
        expect(controller.getState()).toBe('FAILED_VISIBLE');

        storageMocks.saveSession.mockClear();
        startSpy.mockResolvedValue(undefined);
        stateSpy.mockReturnValue('RECORDING');

        await controller.startRecording(mockPolicy);
        await controller.whenStable();

        expect(storageMocks.saveSession).toHaveBeenCalled();
    });

    it('should replace a destroyed service before a later recording attempt', async () => {
        await service.destroy();
        expect(service.isServiceDestroyed()).toBe(true);
        (controller as unknown as { service: TranscriptionService }).service = service;

        storageMocks.saveSession.mockResolvedValue({
            session: { id: 'recovered-session-id' },
            usageExceeded: false
        });

        await controller.startRecording(mockPolicy);
        await controller.whenStable();

        const activeService = (controller as unknown as { service: TranscriptionService }).service;
        expect(activeService).not.toBe(service);
        expect(activeService?.isServiceDestroyed()).toBe(false);
        expect(storageMocks.saveSession).toHaveBeenCalled();
    });

    it('should start heartbeat interval after session is created', async () => {
        storageMocks.saveSession.mockResolvedValue({ 
            session: { id: 'sess-123' }, 
            usageExceeded: false 
        });

        await controller.startRecording(mockPolicy);
        controller.confirmSubscriberHandshake(); 
        await controller.whenStable();

        expect(service.getSessionId()).toBe('sess-123');

        await vi.advanceTimersByTimeAsync(STT_CONFIG.HEARTBEAT_TIMEOUT_MS + 5);
        expect(storageMocks.heartbeatSession).toHaveBeenCalledWith('sess-123', expect.any(Number));
    });

    it('should complete session and stop heartbeat when transcription stops', async () => {
        storageMocks.saveSession.mockResolvedValue({ 
            session: { id: 'sess-123' }, 
            usageExceeded: false 
        });

        await controller.startRecording(mockPolicy);
        controller.confirmSubscriberHandshake(); 
        await controller.whenStable();

        expect(service.getSessionId()).toBe('sess-123');

        await vi.advanceTimersByTimeAsync(6000);
        await controller.stopRecording();
        await controller.whenStable();

        expect(storageMocks.completeSession).toHaveBeenCalled();
        expect((controller as unknown as { heartbeatInterval: unknown }).heartbeatInterval).toBeNull();
    });

    it('should not complete or analyze empty sessions when no meaningful speech is detected', async () => {
        storageMocks.saveSession.mockResolvedValue({
            session: { id: 'sess-123' },
            usageExceeded: false
        });

        vi.spyOn(service, 'stopTranscription').mockResolvedValue({
            success: true,
            transcript: '',
            stats: {
                transcript: '',
                total_words: 0,
                accuracy: 0,
                duration: 0
            }
        });

        await controller.startRecording(mockPolicy);
        controller.confirmSubscriberHandshake();
        await controller.whenStable();
        storageMocks.completeSession.mockClear();
        storageMocks.updateSession.mockClear();

        await controller.stopRecording();
        await controller.whenStable();

        expect(storageMocks.completeSession).toHaveBeenCalledWith('sess-123', expect.objectContaining({
            status: 'failed',
            reason: expect.stringMatching(/No meaningful speech/i)
        }));
        expect(storageMocks.updateSession).not.toHaveBeenCalled();
    });


    it('#1306: persists the CONTENT-FREE metrics snapshot when transcription stops (flat filler_counts, one next action, no content)', async () => {
        storageMocks.saveSession.mockResolvedValue({
            session: { id: 'sess-123' },
            usageExceeded: false
        });

        vi.spyOn(service, 'stopTranscription').mockResolvedValue({
            success: true,
            transcript: 'um hello world this is a clear practice session',
            stats: {
                transcript: 'um hello world this is a clear practice session',
                total_words: 8,
                accuracy: 0.92,
                duration: 6
            }
        });

        await controller.startRecording(mockPolicy);
        controller.confirmSubscriberHandshake();
        await controller.whenStable();

        await vi.advanceTimersByTimeAsync(6000);
        // The pause detector is part of the page, so it does not run here: it heard speech for the whole take.
        const { useSessionStore } = await import('@/stores/useSessionStore');
        useSessionStore.setState((state) => ({ pauseMetrics: { ...state.pauseMetrics, speechSpanSeconds: 6, speechStartSeconds: 0 } }));
        await controller.stopRecording();
        await controller.whenStable();

        // #1306 Step 3: metrics now travel in the SAME atomic v2 call as the transcript and retention.
        // The separate rich-metrics PATCH is gone, so asserting it would lock in a removed second write.
        expect(storageMocks.updateSession).not.toHaveBeenCalled();
        expect(storageMocks.completeSession).toHaveBeenCalledWith('sess-123', expect.objectContaining({
            status: 'completed',
            metrics: expect.objectContaining({
                totalWords: 9,
                wpm: 90,
                fillerCounts: expect.objectContaining({ um: 1 }),
                clarityScore: expect.any(Number),
                pauseMetrics: expect.any(Object),
            }),
            nextActionSignal: expect.any(Object),
        }));
        // The SINGLE authorized transcript boundary: `finalTranscript` on the completion call. Every other
        // content field remains forbidden — retention changed WHERE the transcript may go, not whether the
        // banned per-session content fields may travel.
        const completeArg = storageMocks.completeSession.mock.calls[
            storageMocks.completeSession.mock.calls.length - 1
        ]?.[1] ?? {};
        expect(typeof completeArg.finalTranscript).toBe('string');
        for (const banned of ['accuracy', 'filler_words', 'custom_words', 'ground_truth', 'ai_suggestions']) {
            expect(completeArg).not.toHaveProperty(banned);
        }
        // ...and no content field is smuggled inside the metrics sub-object either.
        expect(JSON.stringify(completeArg.metrics ?? {})).not.toContain('hello world');
    });

    it('#1306: completion is ATOMIC — there is no later metrics write that can fail separately', async () => {
        storageMocks.saveSession.mockResolvedValue({
            session: { id: 'sess-123' },
            usageExceeded: false
        });
        // The previous version of this test simulated a FAILING second metrics write and proved the
        // completion survived it. Under v2 that scenario is unreachable: metrics, transcript and retention
        // commit in one transaction, so "saved but metrics missing" is not a state the client can enter.
        // The replacement asserts the stronger property — no second write is issued at all.

        vi.spyOn(service, 'stopTranscription').mockResolvedValue({
            success: true,
            transcript: 'um hello world this transcript should stay saved',
            stats: {
                transcript: 'um hello world this transcript should stay saved',
                total_words: 7,
                accuracy: 0.95,
                duration: 6
            }
        });

        await controller.startRecording(mockPolicy);
        controller.confirmSubscriberHandshake();
        await controller.whenStable();
        storageMocks.completeSession.mockClear();

        await vi.advanceTimersByTimeAsync(6000);
        await controller.stopRecording();
        await controller.whenStable();

        // #1306 metrics-only: the completed session is persisted as content-free metrics + one next action; the
        // metrics-update failure must NOT flip it to 'failed' or lose the completion.
        expect(storageMocks.completeSession).toHaveBeenCalledTimes(1);
        expect(storageMocks.completeSession).toHaveBeenCalledWith('sess-123', expect.objectContaining({
            status: 'completed',
        }));
        expect(storageMocks.updateSession).not.toHaveBeenCalled();
        const completeArg = storageMocks.completeSession.mock.calls[0][1];
        // The transcript travels as `finalTranscript` — the one authorized boundary — never as a bare
        // `transcript` field smuggled onto the options object.
        expect(completeArg).not.toHaveProperty('transcript');
        expect(typeof completeArg?.finalTranscript).toBe('string');
        // The client derives the word count itself ("um hello world this transcript should stay saved" = 8).
        expect(completeArg?.metrics?.totalWords).toBe(8);
        expect(storageMocks.completeSession).not.toHaveBeenCalledWith('sess-123', expect.objectContaining({
            status: 'failed'
        }));
        // (The stale `expect(updateSession).toHaveBeenCalled()` that lived here asserted the removed
        // second write; it is superseded by the not-called assertion above.)
        expect(document.documentElement.getAttribute('data-session-persisted')).toBe('true');
    });
});
