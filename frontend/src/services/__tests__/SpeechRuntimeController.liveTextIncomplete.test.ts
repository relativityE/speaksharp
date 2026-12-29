// @vitest-environment jsdom
/**
 * J3.b — the live-text-incomplete notice is latched per take at the controller's store boundary.
 *
 * Private marks its live updates once a live decode dropped audio. The controller latches that for the current take
 * only: a later clean update does not clear it, an update arriving outside RECORDING (a late update from a stopped
 * take) never sets it, and the next take's reset clears it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';
import type { TranscriptUpdate } from '@/types/transcription';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

vi.mock('../../lib/logger', () => ({
    default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'test-sess' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'test-user' } } } }) },
    })),
}));

type Internals = {
    state: string;
    initialized: boolean;
    isEngineReady: boolean;
    isEmissionsSafe: boolean;
    isSubscriberReady: boolean;
    emissionQueue: TranscriptUpdate[];
    subscriberCallbacks: Record<string, unknown>;
    handleTranscriptUpdate: (u: TranscriptUpdate) => void;
    resetAnalysisStateForNewRecording: () => void;
    service: { requestFocusReread: (cutId: number) => void } | null;
    requestFocusReread: (cutId: number) => void;
};

describe('J3.b — live-text-incomplete latch (controller → store)', () => {
    let c: Internals;
    const latched = () => useSessionStore.getState().liveTextIncomplete;

    beforeEach(() => {
        localStorage.clear();
        c = SpeechRuntimeController.getInstance() as unknown as Internals;
        c.state = 'RECORDING';
        c.initialized = true;
        c.isEngineReady = true;
        c.isEmissionsSafe = true;
        c.emissionQueue = [];
        c.isSubscriberReady = true;
        c.subscriberCallbacks = { onTranscriptUpdate: vi.fn() };
        useSessionStore.getState().resetSession();
        useSessionStore.getState().setRuntimeState('RECORDING');
    });

    it('a clean take never shows the notice', () => {
        c.handleTranscriptUpdate({ transcript: { final: 'first words of the take' } });
        c.handleTranscriptUpdate({ transcript: { partial: 'and a bit more' } });
        expect(latched()).toBe(false);
    });

    it('latches on the first marked update and stays latched through later clean updates in the same take', () => {
        c.handleTranscriptUpdate({ transcript: { final: 'words before the gap' } });
        expect(latched()).toBe(false);
        c.handleTranscriptUpdate({ transcript: { final: 'words after the gap', liveTextIncomplete: true } });
        expect(latched()).toBe(true);
        c.handleTranscriptUpdate({ transcript: { partial: 'a clean later partial' } });
        expect(latched()).toBe(true);
    });

    it.each(['STOPPING', 'IDLE', 'READY'])('a marked update arriving in %s (outside RECORDING) never sets it', (state) => {
        c.state = state;
        c.handleTranscriptUpdate({ transcript: { final: 'late words', liveTextIncomplete: true } });
        expect(latched()).toBe(false);
    });

    it('a flag-only update (capped decode, no text) latches the notice without reaching subscribers or the transcript', () => {
        const onTranscriptUpdate = vi.fn();
        c.subscriberCallbacks = { onTranscriptUpdate };
        useSessionStore.getState().updateTranscript('Words so far.', '');
        c.handleTranscriptUpdate({ transcript: { liveTextIncomplete: true } });
        expect(latched()).toBe(true);
        expect(onTranscriptUpdate).not.toHaveBeenCalled();
        expect(c.emissionQueue).toHaveLength(0);
        expect(useSessionStore.getState().transcript).toEqual({ transcript: 'Words so far.', partial: '' });
    });

    it('a flag-only update outside RECORDING never sets it', () => {
        c.state = 'STOPPING';
        c.handleTranscriptUpdate({ transcript: { liveTextIncomplete: true } });
        expect(latched()).toBe(false);
    });

    it('keeps how much audio the live text was heard in, for live pace only, and never from outside RECORDING', () => {
        const heard = () => useSessionStore.getState().liveHeardSeconds;
        expect(heard()).toBeNull();
        c.handleTranscriptUpdate({ transcript: { final: 'first words of the take', heardSeconds: 12.5 } });
        expect(heard()).toBe(12.5);
        c.state = 'STOPPING';
        c.handleTranscriptUpdate({ transcript: { partial: 'late words', heardSeconds: 30 } });
        expect(heard()).toBe(12.5);
        useSessionStore.getState().resetSession();
        expect(heard()).toBeNull();
    });

    it('the next take starts without the notice', () => {
        c.handleTranscriptUpdate({ transcript: { final: 'gap take words', liveTextIncomplete: true } });
        expect(latched()).toBe(true);
        c.resetAnalysisStateForNewRecording();
        expect(latched()).toBe(false);
    });

    describe('J3.b overlap marker pass: detection text is kept apart from every transcript consumer', () => {
        const detection = () => useSessionStore.getState().focusDetectionTexts ?? [];

        it('stores the detection text for the rail only: no subscriber, queue, transcript or chunk sees it', () => {
            const onTranscriptUpdate = vi.fn();
            c.subscriberCallbacks = { onTranscriptUpdate };
            useSessionStore.getState().updateTranscript('After that we will pilot the board with water.', '');
            const chunksBefore = useSessionStore.getState().chunks.length;
            c.handleTranscriptUpdate({ transcript: { focusDetectionText: 'pilot the board with one team' } });
            expect(detection()).toEqual(['pilot the board with one team']);
            expect(onTranscriptUpdate).not.toHaveBeenCalled();
            expect(c.emissionQueue).toHaveLength(0);
            expect(useSessionStore.getState().transcript).toEqual({ transcript: 'After that we will pilot the board with water.', partial: '' });
            expect(useSessionStore.getState().chunks.length).toBe(chunksBefore);
            expect(JSON.stringify(useSessionStore.getState().chunks)).not.toContain('one team');
        });

        it('a live cut is stored for the meaning check only, dropped outside RECORDING and cleared with the take; a request reaches the engine only while recording', () => {
            const cut = () => useSessionStore.getState().focusCut ?? null;
            const onTranscriptUpdate = vi.fn();
            c.subscriberCallbacks = { onTranscriptUpdate };
            useSessionStore.getState().updateTranscript('On the board. Every task has an owner.', '');
            const requestFocusReread = vi.fn();
            c.service = { requestFocusReread };
            c.handleTranscriptUpdate({ transcript: { focusCut: { id: 4, before: 'On the board.', after: 'Every task has an owner.' } } });
            expect(cut()).toEqual({ id: 4, before: 'On the board.', after: 'Every task has an owner.' });
            expect(onTranscriptUpdate).not.toHaveBeenCalled();
            expect(c.emissionQueue).toHaveLength(0);
            expect(detection()).toEqual([]);
            expect(useSessionStore.getState().transcript).toEqual({ transcript: 'On the board. Every task has an owner.', partial: '' });
            c.requestFocusReread(4);
            expect(requestFocusReread).toHaveBeenCalledWith(4);
            c.resetAnalysisStateForNewRecording();
            expect(cut()).toBeNull();
            c.state = 'STOPPING';
            c.requestFocusReread(4);
            c.handleTranscriptUpdate({ transcript: { focusCut: { id: 5, before: 'a', after: 'b' } } });
            expect(cut()).toBeNull();
            expect(requestFocusReread).toHaveBeenCalledTimes(1);
            c.service = null;
        });

        it.each(['STOPPING', 'IDLE', 'READY'])('a detection arriving in %s (outside RECORDING) is dropped', (state) => {
            c.state = state;
            c.handleTranscriptUpdate({ transcript: { focusDetectionText: 'late detection' } });
            expect(detection()).toEqual([]);
        });

        it('the next take starts with no detection text', () => {
            c.handleTranscriptUpdate({ transcript: { focusDetectionText: 'first take detection' } });
            expect(detection()).toHaveLength(1);
            c.resetAnalysisStateForNewRecording();
            expect(detection()).toEqual([]);
        });
    });
});
