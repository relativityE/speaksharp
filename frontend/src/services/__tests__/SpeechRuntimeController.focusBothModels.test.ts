// @vitest-environment jsdom
/**
 * PO 2026-12-24: no Focus Points take starts until both models are available. The page and the press hold it first; this is the
 * controller's own gate, which every start reaches, including a held Start that resumes after the speech model's download.
 *
 * Drives the REAL controller and the REAL TranscriptionService with a controlled engine at the engine registry, as
 * `SpeechRuntimeController.oneClickRecording.test.ts` does. The meaning model's worker is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('../../lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'test-sess' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
}));
const server = vi.hoisted(() => ({ attest: vi.fn() }));
const mic = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/services/transcription/utils/audioUtils', () => ({ createMicStream: mic.create }));
vi.mock('../recordingLease', async (importOriginal) => ({
    ...await importOriginal<typeof import('../recordingLease')>(), confirmTakeLease: async () => 'held', currentTakeLeaseId: () => null,
}));
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'test-user' } } } }) }, functions: { invoke: server.attest },
    })),
}));

const POLICY = { allowNative: false, allowCloud: false, allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' };
const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };

class ControlledEngine {
    cached = true;
    starts = 0;
    /** Runs as the download lands, before the engine is ready. */
    onDownload: () => void = () => {};
    updateOptions() { /* no-op */ }
    async checkAvailability() { return this.cached ? { isAvailable: true } : { isAvailable: false, reason: 'CACHE_MISS' as const, message: 'not cached' }; }
    async init() {
        if (!this.cached) {
            this.cached = true;
            this.onDownload();
            return { isOk: false, error: Object.assign(new Error('CACHE_MISS'), { code: 'CACHE_MISS' }) };
        }
        return { isOk: true, value: undefined };
    }
    /** Runs while the engine itself is starting. */
    onStart: () => void = () => {};
    terminated = 0;
    async start() { this.starts += 1; this.onStart(); }
    async stop() { /* no-op */ }
    async resume() { /* no-op */ }
    async pause() { /* no-op */ }
    async terminate() { this.terminated += 1; }
    async getTranscript() { return ''; }
    getLastHeartbeatTimestamp() { return Date.now(); }
    getEngineType() { return 'transformers-js'; }
}

const settle = async (turns = 40) => {
    for (let i = 0; i < turns; i += 1) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }
};

describe('the controller refuses a Focus Points take without the meaning model', () => {
    let controller: import('../SpeechRuntimeController').SpeechRuntimeController;
    let store: typeof import('@/stores/useSessionStore').useSessionStore;
    let engine: ControlledEngine;
    let worker: import('../objective/meaning/__tests__/fakeMeaningWorker').FakeMeaningWorker;
    let matcher: import('../objective/meaning/MeaningMatcher').MeaningMatcher;
    let meaningReady: () => Promise<void>;
    let opened: Array<{ stop: ReturnType<typeof vi.fn> }>;

    beforeEach(async () => {
        localStorage.clear();
        vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
        engine = new ControlledEngine();
        opened = [];
        mic.create.mockImplementation(async () => {
            const stream = { state: 'ready', sampleRate: 16_000, onFrame: () => () => {}, offFrame: () => {}, stop: vi.fn(), close: vi.fn(), _mediaStream: {} };
            opened.push(stream);
            return stream;
        });
        server.attest.mockResolvedValue({ error: null });
        vi.resetModules();
        const { sttRegistry } = await import('../transcription/STTRegistry');
        sttRegistry.register('transformers-js', () => engine as never);
        sttRegistry.register('private', () => engine as never);
        store = (await import('@/stores/useSessionStore')).useSessionStore;
        const { createFakeMeaningWorker, memoryStore } = await import('../objective/meaning/__tests__/fakeMeaningWorker');
        const meaning = await import('../objective/meaning/MeaningMatcher');
        worker = createFakeMeaningWorker();
        matcher = new meaning.MeaningMatcher({ createWorker: () => worker, store: memoryStore(), origin: 'https://app.test' });
        meaning.resetMeaningMatcherForTests(matcher);
        meaningReady = async () => {
            const loading = matcher.ensureLoaded();
            worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 });
            await loading;
        };
        controller = (await import('../SpeechRuntimeController')).speechRuntimeController;
        Object.assign(controller as unknown as Record<string, unknown>, {
            state: 'IDLE', service: null, isEngineReady: false, recordingStartedUnresolved: false, pendingAttributionRetry: null, pendingFullSaveRetry: null,
        });
        store.getState().resetSession();
        store.getState().setRuntimeState('IDLE');
    });
    afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

    const start = async () => {
        let failure: string | null = null;
        controller.startRecording(POLICY as never, []).catch((error: Error) => { failure = error.message; });
        await settle();
        return () => failure;
    };

    it.each([['not asked for', async () => {}], ['still loading', async () => { void matcher.ensureLoaded(); }]])(
        'RED: %s — the engine never starts, the reason is shown, and the next press works once ready', async (_label, given) => {
            await given();
            store.getState().setActiveObjectiveBrief(BRIEF);
            await start();
            expect(engine.starts).toBe(0);
            expect(store.getState().sttStatus).toMatchObject({ type: 'error', message: expect.stringMatching(/meaning-based detection is ready/) });
            expect(store.getState().engineSelectionLocked).toBe(false);
            if (matcher.getStatus().kind === 'downloading') worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 });
            else await meaningReady();
            await settle(4);
            await start();
            expect(engine.starts).toBe(1);
        });

    it('RED: a held Start whose meaning model is lost during the speech download is refused when it resumes', async () => {
        await meaningReady();
        store.getState().setActiveObjectiveBrief(BRIEF);
        engine.cached = false;
        engine.onDownload = () => { worker.onerror?.({} as ErrorEvent); };
        const failure = await start();
        expect(engine.starts).toBe(0);
        expect(failure()).toMatch(/RECORDING_START_GATE_CLOSED/);
        expect(store.getState().engineSelectionLocked).toBe(false);
    });

    describe('ready at the press, then lost before the microphone is captured', () => {
        const REVIEW = { sessionId: 'earlier-take' };
        const lose = () => { worker.onerror?.({} as ErrorEvent); };
        /** Everything the refused Start must leave: no take, no live microphone, the last review, and a Start that works again. */
        const expectNothingRecorded = async (failure: () => string | null) => {
            await settle();
            const { saveSession } = await import('../../lib/storage');
            expect(matcher.getStatus().kind).toBe('failed');
            expect(saveSession, 'no saved row').not.toHaveBeenCalled();
            expect(published, 'the page never showed a recording').not.toContain('RECORDING');
            expect(opened.every((stream) => stream.stop.mock.calls.length > 0), 'every microphone that was opened is closed').toBe(true);
            expect(controller.isEngineTerminal(), 'the engine is proven off, so the account lease can be released').toBe(true);
            expect(controller.getState()).toBe('READY');
            expect(failure(), 'a refusal, not an engine failure').toBeNull();
            expect(store.getState().sttStatus).toMatchObject({ type: 'error', message: expect.stringMatching(/Press Try again under your points/) });
            expect(store.getState().engineSelectionLocked).toBe(false);
            expect(store.getState().completedSessionId, 'the last review stays').toBe(REVIEW.sessionId);
            expect(store.getState().activeObjectiveBrief).toEqual(BRIEF);
            const startsBefore = engine.starts;
            await controller.whenStable();
            const loading = matcher.ensureLoaded();
            worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 });
            await loading;
            engine.onStart = () => {};
            mic.create.mockImplementation(async () => ({ state: 'ready', sampleRate: 16_000, onFrame: () => () => {}, offFrame: () => {}, stop: vi.fn(), close: vi.fn(), _mediaStream: {} }));
            server.attest.mockResolvedValue({ error: null });
            await start();
            expect(engine.starts, 'the next press records').toBe(startsBefore + 1);
            expect(controller.getState()).toBe('RECORDING');
        };
        let published: string[];
        let stopWatching: () => void;
        beforeEach(async () => {
            await meaningReady();
            store.getState().setActiveObjectiveBrief(BRIEF);
            store.getState().setCompletedSessionId(REVIEW.sessionId);
            published = [];
            stopWatching = store.subscribe((state) => { published.push(state.runtimeState); });
        });
        afterEach(() => stopWatching());

        it('RED: the worker fails while the server is recording the take\'s engine', async () => {
            server.attest.mockImplementation(async () => { await Promise.resolve(); lose(); return { error: null }; });
            const failure = await start();
            stopWatching();
            expect(server.attest).toHaveBeenCalled();
            expect(engine.starts).toBe(0);
            expect(opened, 'the microphone is never asked for').toHaveLength(0);
            await expectNothingRecorded(failure);
        });

        it('RED: the worker fails while the person answers the microphone prompt', async () => {
            const open = mic.create.getMockImplementation()!;
            mic.create.mockImplementation(async () => { const stream = await open(); lose(); return stream; });
            const failure = await start();
            stopWatching();
            expect(opened).toHaveLength(1);
            expect(engine.starts).toBe(0);
            await expectNothingRecorded(failure);
        });

        it('RED: the worker fails while the speech engine itself is starting', async () => {
            engine.onStart = lose;
            const failure = await start();
            stopWatching();
            expect(engine.starts).toBe(1);
            expect(engine.terminated, 'the engine that had begun is stopped').toBeGreaterThan(0);
            await expectNothingRecorded(failure);
        });

        it('CONTROL: an Open Mic take keeps going when the worker fails in the same places', async () => {
            store.getState().setActiveObjectiveBrief(null);
            server.attest.mockImplementation(async () => { lose(); return { error: null }; });
            await start();
            expect(engine.starts).toBe(1);
            expect(controller.getState()).toBe('RECORDING');
        });

        it('CONTROL: a worker lost once the take is recording leaves that take alone', async () => {
            await start();
            expect(controller.getState()).toBe('RECORDING');
            lose();
            await settle();
            expect(controller.getState()).toBe('RECORDING');
        });
    });

    it('CONTROL: with the meaning model ready, the one-press speech download still becomes one take', async () => {
        await meaningReady();
        store.getState().setActiveObjectiveBrief(BRIEF);
        engine.cached = false;
        await start();
        expect(engine.starts).toBe(1);
    });

    it('CONTROL: Open Mic starts whatever the meaning model is doing', async () => {
        void matcher.ensureLoaded();
        await start();
        expect(engine.starts).toBe(1);
    });

    describe('with the feature off', () => {
        beforeEach(() => {
            vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'false');
            vi.stubGlobal('__SS_TEST_MEANING_MODEL_STAND_IN__', false);
        });
        afterEach(() => { vi.unstubAllGlobals(); });

        it('RED: Focus Points is refused with a plain reason, and Open Mic then records', async () => {
            store.getState().setActiveObjectiveBrief(BRIEF);
            await start();
            expect(engine.starts).toBe(0);
            expect(opened).toHaveLength(0);
            expect(store.getState().sttStatus).toMatchObject({ type: 'error', message: 'Focus Points isn’t available right now. Open Mic still works.' });
            expect(store.getState().engineSelectionLocked).toBe(false);
            store.getState().setActiveObjectiveBrief(null);
            await start();
            expect(engine.starts).toBe(1);
        });

        it('the tests\' stand-in model is ignored in a production build, and never replaces the real check where the feature is on', async () => {
            const { focusStartBlock } = await import('../objective/meaning/meaningReadiness');
            vi.stubGlobal('__SS_TEST_MEANING_MODEL_STAND_IN__', true);
            expect(focusStartBlock(true)).toBeNull();
            vi.stubEnv('MODE', 'production');
            expect(focusStartBlock(true)).toBe('unavailable');
            vi.stubEnv('MODE', 'test');
            vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
            expect(focusStartBlock(true)).toBe('preparing');
        });
    });
});
