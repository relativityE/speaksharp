/**
 * Sam's review of the both-models guard (2026-12-24): switching products must be proven through the control a person uses.
 *
 * The real header menu, product selection, press (`handleStartStop`), controller and transcription service run together, with a
 * controlled speech engine and a fake meaning worker. Only the account, the lease and the server are stubbed.
 */
import React from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPracticePrivacy } from '../../../tests/test-utils/practicePrivacy';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
const save = vi.hoisted(() => vi.fn(async () => ({ session: { id: 'test-sess' }, usageExceeded: false })));
vi.mock('@/lib/storage', () => ({ saveSession: save, heartbeatSession: vi.fn(async () => ({ success: true })), completeSession: vi.fn(async () => ({ success: true })) }));
const mic = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/services/transcription/utils/audioUtils', () => ({ createMicStream: mic.create }));
const server = vi.hoisted(() => ({ attest: vi.fn() }));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'test-user' } } } }) }, functions: { invoke: server.attest } }),
}));
const lease = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(async () => undefined), id: 'lease-0' }));
vi.mock('@/services/recordingLease', () => ({
    acquireTakeLease: lease.acquire, releaseTakeLease: lease.release, startLeaseHeartbeat: vi.fn(),
    confirmTakeLease: vi.fn(async () => 'held'), currentTakeLeaseId: () => lease.id,
}));
vi.mock('@/services/progress/serverProgressObligations', () => ({ hydrateServerProgressObligations: vi.fn(async () => ({ ok: true, queued: 0, authority: 'server' })) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: { id: 'test-user', subscription_status: 'pro' }, isVerified: true }) }));
vi.mock('@/hooks/useUserProfile', () => ({ useUserProfile: () => ({ data: null, isLoading: false, error: null }) }));
vi.mock('@/contexts/AuthProvider', async (orig) => ({
    ...await orig<typeof import('@/contexts/AuthProvider')>(),
    useAuthProvider: () => ({ session: { access_token: 'mock-token', user: { id: 'test-user' } }, user: { id: 'test-user' }, signOut: vi.fn() }),
}));
vi.mock('@/providers/useTranscriptionContext', () => ({ useTranscriptionContext: () => ({ runtimeState: 'READY' }) }));
vi.mock('../useUsageLimit', () => ({ useUsageLimit: () => ({ data: { can_start: true, subscription_status: 'pro', is_pro: true, streak_count: 0 } }) }));
vi.mock('../useStreak', () => ({ useStreak: () => ({ updateStreak: () => ({ isNewDay: false, currentStreak: 1 }) }) }));
vi.mock('../useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));
vi.mock('../useSessionMetrics', () => ({ useSessionMetrics: () => ({ wpm: 0, clarityScore: 0, fillerCount: 0 }) }));
vi.mock('../useSpeechRecognition', () => ({
    useSpeechRecognition: () => ({ transcript: { transcript: '', total_words: 0 }, chunks: [], interimTranscript: '', fillerData: {}, isReady: true, mode: 'private', micLevel: 0 }),
}));

import { render } from '../../../tests/support/test-utils';
import Navigation from '@/components/Navigation';
import { useSessionLifecycle } from '../useSessionLifecycle';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { sttRegistry } from '@/services/transcription/STTRegistry';
import { useSessionStore } from '@/stores/useSessionStore';
import { isTakeInFlight } from '@/services/practiceProductSelection';
import { publishPageModelStatus, resetPageModelStatusForTests } from '@/services/transcription/pageModelStatus';
import { MeaningMatcher, getMeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { setUpMeaningDetection } from '@/services/objective/meaning/setUpMeaningDetection';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };

/** Not on the device until its download, which this suite holds open, lands. */
class ColdEngine {
    cached = false;
    starts = 0;
    landed: () => void = () => {};
    private download = new Promise<void>((resolve) => { this.landed = () => { this.cached = true; resolve(); }; });
    updateOptions() { /* no-op */ }
    async checkAvailability() { return this.cached ? { isAvailable: true } : { isAvailable: false, reason: 'CACHE_MISS' as const, message: 'not cached' }; }
    async init() { await this.download; return { isOk: true, value: undefined }; }
    async start() { this.starts += 1; }
    async stop() { /* no-op */ }
    async resume() { /* no-op */ }
    async pause() { /* no-op */ }
    async terminate() { /* no-op */ }
    async getTranscript() { return ''; }
    getLastHeartbeatTimestamp() { return Date.now(); }
    getEngineType() { return 'transformers-js'; }
}

let takes = 0;
let engine: ColdEngine;
let worker: FakeMeaningWorker;
let press: () => Promise<void>;
const store = () => useSessionStore.getState();
const settle = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const meaningLoaded = () => act(async () => { worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 }); });

const Page: React.FC = () => {
    const { handleStartStop } = useSessionLifecycle();
    press = handleStartStop as () => Promise<void>;
    return <Navigation />;
};
/** The Products menu → Open Mic, as a person uses it: on a computer, or on a phone during a session. */
const chooseOpenMicInMenu = async (where: 'desktop' | 'mobile' = 'desktop') => {
    const user = userEvent.setup();
    await user.click(screen.getByTestId(where === 'desktop' ? 'nav-products-button' : 'nav-mobile-products-button'));
    await user.click(await screen.findByTestId(where === 'desktop' ? 'nav-products-open-mic' : 'nav-mobile-products-open-mic'));
};
const pressStart = async () => {
    let settled = false;
    act(() => { void press().finally(() => { settled = true; }); });
    await settle();
    return () => settled;
};

beforeEach(() => {
    vi.clearAllMocks();
    lease.id = `lease-${takes += 1}`; // the app remembers which leases recorded
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    lease.acquire.mockImplementation(async () => ({ action: 'start', tookOver: false }));
    server.attest.mockResolvedValue({ error: null });
    mic.create.mockImplementation(async () => ({ state: 'ready', sampleRate: 16_000, onFrame: () => () => {}, offFrame: () => {}, stop: vi.fn(), close: vi.fn(), _mediaStream: {} }));
    grantPracticePrivacy({ ownerId: 'test-user' });
    window.history.replaceState(null, '', '/session');
    engine = new ColdEngine();
    sttRegistry.register('transformers-js', () => engine as never);
    sttRegistry.register('private', () => engine as never);
    speechRuntimeController.fullReset();
    store().resetSession();
    resetPageModelStatusForTests();
    useSessionStore.setState({ sttMode: 'private', runtimeState: 'IDLE', progressGate: null, progressGateResolvedFor: 'test-user', pendingProductSelection: null });
    resetMeaningMatcherForTests(new MeaningMatcher({ createWorker: () => (worker = createFakeMeaningWorker()), store: memoryStore(), origin: 'https://app.test' }));
    store().setActiveObjectiveBrief(BRIEF);
    publishPageModelStatus('download-required');
});
afterEach(async () => {
    speechRuntimeController.fullReset();
    await settle();
    vi.unstubAllEnvs();
    resetMeaningMatcherForTests(null);
    resetPageModelStatusForTests();
    store().resetSession();
});

describe('switching to Open Mic in the product menu cancels a held Focus Points press', () => {
    const heldPress = async () => {
        render(<Page />, { route: '/session' });
        const settled = await pressStart();
        expect(settled(), 'the press waits for both models').toBe(false);
        expect(engine.starts).toBe(0);
        return settled;
    };

    it.each(['desktop', 'mobile'] as const)('%s menu, during the download: the held press ends at once and never records', async (where) => {
        const settled = await heldPress();
        await chooseOpenMicInMenu(where);
        await settle();
        expect(settled(), 'cancelled now, not when the downloads finish').toBe(true);
        await act(async () => { engine.landed(); });
        await meaningLoaded();
        await settle(300);
        expect(store().activeObjectiveBrief, 'Open Mic is the next take').toBeNull();
        expect(store().pendingProductSelection).toBeNull();
        expect(engine.starts).toBe(0);
        expect(save).not.toHaveBeenCalled();
        expect(lease.acquire).not.toHaveBeenCalled();
    });

    it('RED: the choice is still pending because the engine is starting — the held press is cancelled all the same', async () => {
        const settled = await heldPress();
        // The runtime can be in a starting state while the model loads; the menu then defers the switch.
        act(() => { store().setRuntimeState('ENGINE_INITIALIZING'); });
        expect(isTakeInFlight()).toBe(true);
        await chooseOpenMicInMenu();
        await settle();
        expect(store().pendingProductSelection).toEqual({ product: 'open_mic' });
        expect(screen.getByTestId('nav-open-mic-pending')).toBeInTheDocument();
        expect(store().activeObjectiveBrief, 'still bound: this is the case a brief-only check misses').toEqual(BRIEF);
        expect(settled()).toBe(true);
        await act(async () => { engine.landed(); });
        await meaningLoaded();
        await settle(300);
        expect(engine.starts, 'the old points never record by themselves').toBe(0);
        expect(save).not.toHaveBeenCalled();
        act(() => { store().setRuntimeState('READY'); });
        await settle();
        expect(store().activeObjectiveBrief, 'the choice is applied once nothing is starting').toBeNull();
    });

    it('RED: the switch comes after both models are ready but before the engine starts — nothing records', async () => {
        let grant: (answer: unknown) => void = () => {};
        lease.acquire.mockImplementation(() => new Promise((resolve) => { grant = resolve; }));
        const settled = await heldPress();
        await act(async () => { engine.landed(); });
        await meaningLoaded();
        await waitFor(() => expect(lease.acquire).toHaveBeenCalledTimes(1));
        await chooseOpenMicInMenu();
        expect(store().activeObjectiveBrief).toBeNull();
        await act(async () => { grant({ action: 'start', tookOver: false }); });
        await settle(300);
        expect(settled()).toBe(true);
        expect(engine.starts, 'a Focus Points press never becomes an Open Mic take').toBe(0);
        expect(lease.release, 'the account is free for the next Start').toHaveBeenCalledWith({ startFailed: lease.id });
    });

    it('CONTROL: with no switch, the same press records once both are ready', async () => {
        await heldPress();
        await act(async () => { engine.landed(); });
        await meaningLoaded();
        await waitFor(() => expect(engine.starts).toBe(1));
        expect(store().activeObjectiveBrief).toEqual(BRIEF);
    });

    it('CONTROL: after the switch, Open Mic starts on its own press without the meaning model', async () => {
        await heldPress();
        await chooseOpenMicInMenu();
        await act(async () => { engine.landed(); });
        await settle(300);
        expect(engine.starts).toBe(0);
        await pressStart();
        await waitFor(() => expect(engine.starts).toBe(1));
        expect(getMeaningMatcher().isReady()).toBe(false);
    });
});

describe('the switch comes while the engine is starting', () => {
    /** Both models ready, Start pressed, and the start parked at `where`; the header menu then has to defer the choice. */
    const parkedAt = async (where: 'lease' | 'attestation' | 'permission' | 'engine') => {
        let release: () => void = () => {};
        const parked = new Promise<void>((resolve) => { release = resolve; });
        const opened: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
        const open = mic.create.getMockImplementation()!;
        mic.create.mockImplementation(async () => {
            const stream = await open();
            opened.push(stream);
            if (where === 'permission') await parked;
            return stream;
        });
        if (where === 'lease') lease.acquire.mockImplementation(async () => { await parked; return { action: 'start', tookOver: false }; });
        if (where === 'attestation') server.attest.mockImplementation(async () => { await parked; return { error: null }; });
        if (where === 'engine') engine.start = async () => { engine.starts += 1; await parked; };
        engine.landed();
        publishPageModelStatus('ready');
        store().setCompletedSessionId('earlier-take');
        render(<Page />, { route: '/session' });
        await act(async () => { void setUpMeaningDetection(getMeaningMatcher()); });
        await meaningLoaded();
        const settled = await pressStart();
        expect(settled()).toBe(false);
        return { settled, opened, release: () => act(async () => { release(); }) };
    };

    it.each(['attestation', 'permission', 'engine'] as const)('RED: at the %s step, the menu defers Open Mic and the Focus Points take never begins', async (where) => {
        const { settled, opened, release } = await parkedAt(where);
        expect(isTakeInFlight()).toBe(true);
        await chooseOpenMicInMenu();
        expect(store().pendingProductSelection, 'the menu had to defer it').toEqual({ product: 'open_mic' });
        const published: string[] = [];
        const stop = useSessionStore.subscribe((state) => { published.push(state.runtimeState); });
        await release();
        await waitFor(() => expect(settled()).toBe(true));
        await settle(300);
        stop();
        expect(published).not.toContain('RECORDING');
        expect(engine.starts).toBe(where === 'engine' ? 1 : 0);
        expect(opened).toHaveLength(where === 'attestation' ? 0 : 1);
        expect(opened.every((stream) => stream.stop.mock.calls.length > 0), 'the microphone is closed').toBe(true);
        expect(save).not.toHaveBeenCalled();
        expect(store().activeObjectiveBrief, 'Open Mic is chosen now').toBeNull();
        expect(store().pendingProductSelection).toBeNull();
        expect(store().sttStatus.type, 'the person changed their mind: nothing went wrong').not.toBe('error');
        expect(store().completedSessionId).toBe('earlier-take');
        await waitFor(() => expect(lease.release).toHaveBeenCalledWith({ startFailed: lease.id }));
    });

    it('RED: an ordinary press with both models ready is dropped too when the switch comes before the engine', async () => {
        const { settled, release } = await parkedAt('lease');
        await chooseOpenMicInMenu();
        expect(store().activeObjectiveBrief).toBeNull();
        await release();
        await waitFor(() => expect(settled()).toBe(true));
        await settle(300);
        expect(engine.starts).toBe(0);
        expect(save).not.toHaveBeenCalled();
    });

    it('CONTROL: with no switch, a start parked at each step records', async () => {
        const { release } = await parkedAt('attestation');
        await release();
        await waitFor(() => expect(store().runtimeState).toBe('RECORDING'));
        expect(engine.starts).toBe(1);
    });

    it('CONTROL: once the take is recording, a switch waits for its end as before', async () => {
        const { release } = await parkedAt('attestation');
        await release();
        await waitFor(() => expect(store().runtimeState).toBe('RECORDING'));
        await chooseOpenMicInMenu();
        await settle(200);
        expect(store().runtimeState).toBe('RECORDING');
        expect(store().pendingProductSelection).toEqual({ product: 'open_mic' });
        expect(store().activeObjectiveBrief).toEqual(BRIEF);
    });
});

describe('the meaning model is lost between the press and the capture', () => {
    it('the whole page recovers: no take, the lease released, the reason shown, no failure reset', async () => {
        engine.landed();
        publishPageModelStatus('ready');
        store().setCompletedSessionId('earlier-take');
        const reset = vi.spyOn(speechRuntimeController, 'reset');
        render(<Page />, { route: '/session' });
        await act(async () => { void setUpMeaningDetection(getMeaningMatcher()); });
        await meaningLoaded();
        server.attest.mockImplementation(async () => { worker.onerror?.({} as ErrorEvent); return { error: null }; });
        const settled = await pressStart();
        await waitFor(() => expect(settled()).toBe(true));
        expect(server.attest).toHaveBeenCalled();
        expect(engine.starts).toBe(0);
        expect(save).not.toHaveBeenCalled();
        await waitFor(() => expect(lease.release).toHaveBeenCalledWith(expect.objectContaining({ startFailed: lease.id })));
        expect(reset).not.toHaveBeenCalled();
        expect(store().completedSessionId).toBe('earlier-take');
        expect(store().sttStatus).toMatchObject({ type: 'error', message: expect.stringMatching(/Press Try again under your points/) });
        expect(store().startupWaitStartedAt).toBeNull();
        reset.mockRestore();
    });
});
