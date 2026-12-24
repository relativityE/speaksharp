/**
 * PO 2026-12-24: no Focus Points take starts until BOTH models are available, and both are prepared together.
 *
 * The page holds the button (`SessionPage.focusBothModels.component.test.tsx`). These press the real `handleStartStop`, which
 * every Start goes through: the mic card, the keyboard, the mobile bar, Retry and Practice again. The store, the matcher and
 * the published speech-model status are real; the engine, the lease and the server are stubbed.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPracticePrivacy } from '../../../tests/test-utils/practicePrivacy';

// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
const lease = vi.hoisted(() => ({ acquire: vi.fn(async () => ({ action: 'start' as const, tookOver: false })) }));
vi.mock('@/services/recordingLease', () => ({
    acquireTakeLease: lease.acquire, releaseTakeLease: vi.fn(async () => undefined), startLeaseHeartbeat: vi.fn(),
    confirmTakeLease: vi.fn(async () => 'held'), currentTakeLeaseId: () => 'lease-1',
}));
vi.mock('@/services/progress/serverProgressObligations', () => ({
    hydrateServerProgressObligations: vi.fn(async () => ({ ok: true, queued: 0, authority: 'server' })),
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: { id: 'test-user', subscription_status: 'pro' }, isVerified: true }) }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ session: { access_token: 'mock-token' }, user: { id: 'test-user' } }) }));
vi.mock('@/providers/useTranscriptionContext', () => ({ useTranscriptionContext: () => ({ runtimeState: 'READY' }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('../useUsageLimit', () => ({ useUsageLimit: () => ({ data: { can_start: true, subscription_status: 'pro', is_pro: true, streak_count: 0 } }) }));
vi.mock('../useStreak', () => ({ useStreak: () => ({ updateStreak: () => ({ isNewDay: false, currentStreak: 1 }) }) }));
vi.mock('../useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));
vi.mock('../useSessionMetrics', () => ({ useSessionMetrics: () => ({ wpm: 0, clarityScore: 0, fillerCount: 0 }) }));
vi.mock('../useSpeechRecognition', () => ({
    useSpeechRecognition: () => ({ transcript: { transcript: '', total_words: 0 }, chunks: [], interimTranscript: '', fillerData: {}, isReady: true, mode: 'private', micLevel: 0 }),
}));
vi.mock('@/services/SpeechRuntimeController', () => ({
    StartRefusedFinalizationError: class StartRefusedFinalizationError extends Error {},
    speechRuntimeController: {
        startRecording: vi.fn(async () => undefined), initiateModelDownload: vi.fn(async () => undefined),
        retireEngineForUnmount: vi.fn(async () => 'terminal'), isEngineTerminal: vi.fn(() => true), confirmEngineShutdown: vi.fn(async () => 'terminal'),
        whenStable: vi.fn(async () => undefined), reset: vi.fn(), warmUp: vi.fn(async () => undefined), getState: vi.fn(() => 'RECORDING'),
        getIdleReclamationGeneration: vi.fn(() => 0), requestModeChange: vi.fn(() => ({ accepted: true })), updatePolicy: vi.fn(), syncForensicState: vi.fn(),
    },
}));

import { useSessionLifecycle } from '../useSessionLifecycle';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';
import { publishPageModelStatus, resetPageModelStatusForTests } from '@/services/transcription/pageModelStatus';
import { MeaningMatcher, getMeaningMatcher, peekMeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { setUpMeaningDetection } from '@/services/objective/meaning/setUpMeaningDetection';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
const startRecording = vi.mocked(speechRuntimeController.startRecording);
const downloadSpeech = vi.mocked(speechRuntimeController.initiateModelDownload);

let workers: FakeMeaningWorker[] = [];
let settleSpeech: (outcome: 'ready' | 'init-failed') => void;
const loads = () => workers.flatMap((w) => w.sent).filter((m) => m.type === 'load');
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const meaning = (message: 'loaded' | 'error') => act(async () => {
    const worker = workers[workers.length - 1];
    worker.emit({ id: worker.last('load').id, type: message, loadTimeMs: 1, code: 'MEANING_MODEL_DOWNLOAD_FAILED' } as never);
    await new Promise((r) => setTimeout(r, 30));
});
const speech = (outcome: 'ready' | 'init-failed') => act(async () => { settleSpeech(outcome); await new Promise((r) => setTimeout(r, 30)); });
const focus = () => useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
/** A page on Focus Points has asked for the model (`useFocusMeaningSetup`). */
const meaningAsked = () => act(async () => { void setUpMeaningDetection(getMeaningMatcher()); });
const mount = () => renderHook(() => useSessionLifecycle());
const press = async (hook: ReturnType<typeof mount>) => {
    let settled = false;
    act(() => { void hook.result.current.handleStartStop().finally(() => { settled = true; }); });
    await pause();
    return () => settled;
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    grantPracticePrivacy({ ownerId: 'test-user' });
    window.history.replaceState(null, '', '/session');
    useSessionStore.getState().resetSession();
    useSessionStore.setState({ sttMode: 'private', runtimeState: 'READY', activeObjectiveBrief: null });
    resetPageModelStatusForTests();
    workers = [];
    resetMeaningMatcherForTests(new MeaningMatcher({
        createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test',
    }));
    downloadSpeech.mockImplementation(() => {
        publishPageModelStatus('loading', 'download');
        return new Promise<void>((resolve) => { settleSpeech = (outcome) => { publishPageModelStatus(outcome); resolve(); }; });
    });
});
afterEach(() => { vi.unstubAllEnvs(); resetMeaningMatcherForTests(null); resetPageModelStatusForTests(); useSessionStore.getState().resetSession(); });

describe('a Focus Points press before both models are ready', () => {
    it('RED: speech ready, meaning still loading — the press records nothing and takes no lease', async () => {
        publishPageModelStatus('ready');
        focus();
        const hook = mount();
        await meaningAsked();
        const settled = await press(hook);
        expect(settled()).toBe(true);
        expect(startRecording).not.toHaveBeenCalled();
        expect(lease.acquire).not.toHaveBeenCalled();
        expect(useSessionStore.getState().startupWaitStartedAt).toBeNull();

        await meaning('loaded');
        expect(startRecording, 'a refused press never starts a take later').not.toHaveBeenCalled();
        await press(hook);
        expect(startRecording).toHaveBeenCalledTimes(1);
    });

    it('RED: nothing asked for the model yet — the press is still held', async () => {
        publishPageModelStatus('ready');
        focus();
        await press(mount());
        expect(startRecording).not.toHaveBeenCalled();
    });

    it('RED: the meaning model failed — the press never starts a keyword-only take', async () => {
        publishPageModelStatus('ready');
        focus();
        const hook = mount();
        await meaningAsked();
        await meaning('error');
        await press(hook);
        expect(startRecording).not.toHaveBeenCalled();
    });
});

describe('neither model on the device: one press prepares both, then records', () => {
    /** The press is accepted and nothing has started: without the change it goes straight to the controller here. */
    const pressCold = async (hook: ReturnType<typeof mount>) => {
        const settled = await press(hook);
        expect(startRecording, 'nothing starts before both models are ready').not.toHaveBeenCalled();
        expect(settled(), 'the press is waiting for the models').toBe(false);
        return settled;
    };
    it.each([
        ['speech first', async () => { await speech('ready'); }, async () => { await meaning('loaded'); }],
        ['meaning first', async () => { await meaning('loaded'); }, async () => { await speech('ready'); }],
    ])('RED: both download at once and the take starts only after the second is ready (%s)', async (_label, first, second) => {
        publishPageModelStatus('download-required');
        focus();
        const settled = await pressCold(mount());
        expect(downloadSpeech).toHaveBeenCalledTimes(1);
        expect(loads(), 'the meaning model downloads at the same time').toHaveLength(1);
        expect(lease.acquire, 'a download never holds the account lease').not.toHaveBeenCalled();
        await first();
        expect(startRecording).not.toHaveBeenCalled();
        expect(settled()).toBe(false);
        await second();
        expect(startRecording).toHaveBeenCalledTimes(1);
        expect(downloadSpeech).toHaveBeenCalledTimes(1);
        expect(loads()).toHaveLength(1);
        expect(settled()).toBe(true);
    });

    it.each([
        ['the meaning model', () => meaning('error')],
        ['the speech model', () => speech('init-failed')],
    ])('RED: %s fails — nothing records, and the control is free for the retry', async (_label, fail) => {
        publishPageModelStatus('download-required');
        focus();
        const settled = await pressCold(mount());
        await fail();
        expect(settled()).toBe(true);
        expect(startRecording).not.toHaveBeenCalled();
    });

    it('RED: switching to Open Mic mid-download cancels the held take, and Open Mic then starts without the meaning model', async () => {
        publishPageModelStatus('download-required');
        focus();
        const hook = mount();
        const settled = await pressCold(hook);
        act(() => { useSessionStore.getState().setActiveObjectiveBrief(null); });
        await pause();
        expect(settled()).toBe(true);
        await speech('ready');
        expect(startRecording, 'the Focus press does not become an Open Mic take').not.toHaveBeenCalled();
        await press(hook);
        expect(startRecording).toHaveBeenCalledTimes(1);
        expect(getMeaningMatcher().isReady()).toBe(false);
    });

    it('RED: leaving mid-download never starts a take behind the person; on return both models are reused', async () => {
        publishPageModelStatus('download-required');
        focus();
        const hook = mount();
        await pressCold(hook);
        hook.unmount();
        window.history.replaceState(null, '', '/progress');
        await speech('ready');
        await meaning('loaded');
        expect(startRecording).not.toHaveBeenCalled();
        window.history.replaceState(null, '', '/session');
        await press(mount());
        expect(startRecording).toHaveBeenCalledTimes(1);
        expect(downloadSpeech).toHaveBeenCalledTimes(1);
        expect(loads()).toHaveLength(1);
    });
});

describe('controls', () => {
    it.each([['ready'], ['download-required']])('Open Mic (%s) goes straight to the controller and never touches the meaning model', async (status) => {
        resetMeaningMatcherForTests(null);
        publishPageModelStatus(status);
        await press(mount());
        expect(startRecording).toHaveBeenCalledTimes(1);
        expect(downloadSpeech, 'its cold press keeps the controller\'s own download path').not.toHaveBeenCalled();
        expect(peekMeaningMatcher()).toBeNull();
    });

    it('meaning ready and speech cold: the ordinary one-press download path is unchanged', async () => {
        publishPageModelStatus('download-required');
        focus();
        const hook = mount();
        await meaningAsked();
        await meaning('loaded');
        await press(hook);
        expect(startRecording).toHaveBeenCalledTimes(1);
        expect(downloadSpeech).not.toHaveBeenCalled();
    });

    it.each([['ready'], ['download-required']])('RED: with the feature off (%s) a Focus Points press is refused, never keyword-only; Open Mic starts', async (status) => {
        vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'false');
        vi.stubGlobal('__SS_TEST_MEANING_MODEL_STAND_IN__', false);
        publishPageModelStatus(status);
        focus();
        const hook = mount();
        const settled = await press(hook);
        expect(settled()).toBe(true);
        expect(startRecording).not.toHaveBeenCalled();
        expect(downloadSpeech, 'no download for a take that cannot start').not.toHaveBeenCalled();
        expect(lease.acquire).not.toHaveBeenCalled();
        act(() => { useSessionStore.getState().setActiveObjectiveBrief(null); });
        await press(hook);
        expect(startRecording).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});
