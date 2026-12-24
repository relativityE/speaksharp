/**
 * PO 2026-12-24: "For Focus Points, Meaning model should download when STT model downloads, stored in the same place, both
 * cached for reuse. No use should start until both are available."
 *
 * These drive the real page, mic card, mobile bar, points panel and matcher. The speech model's status is the lifecycle's
 * (mocked) answer, and only the meaning model's worker is a fake. The press itself is proven in
 * `useSessionLifecycle.focusBothModels.test.tsx`, and the last gate in `SpeechRuntimeController.focusBothModels.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { act, fireEvent, render, screen, waitFor } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { reconcileFinalizedFillers } from '@/utils/finalizedSessionAnalysis';
import { MeaningMatcher, peekMeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { meaningConsentTerms, recordMeaningConsent } from '@/services/objective/meaning/meaningModelConsent';
import { MEANING_NOT_CACHED } from '@/services/objective/meaning/meaningWorkerProtocol';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ data: undefined, isFetching: false, failureCount: 0, refetch: vi.fn() }) }));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const actual = await orig<typeof import('@/contexts/AuthProvider')>();
    return { ...actual, useAuthProvider: () => ({ session: { user: { id: 'user-1' } } }) };
});

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
const handleStartStop = vi.fn();
const lifecycle = (over: Record<string, unknown> = {}) => ({
    isListening: false, isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready' as const, message: 'Ready' }, modelLoadingProgress: null, mode: 'private' as const, setMode: vi.fn(),
    privateModelStatus: 'ready', canUsePrivateStt: true,
    elapsedTime: 0, handleStartStop, showAnalyticsPrompt: false, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null, pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 },
    transcriptContent: '', fillerData: {}, isProUser: true, isButtonDisabled: false, sunsetModal: { type: 'daily', open: false }, ...over,
}) as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>;
const given = (over: Record<string, unknown> = {}) => { vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockImplementation(() => lifecycle(over)); };

let workers: FakeMeaningWorker[] = [];
const loads = () => workers.flatMap((w) => w.sent).filter((m) => m.type === 'load');
const downloads = () => loads().filter((m) => m.type === 'load' && m.mode === 'download');
const newest = () => workers[workers.length - 1];
const install = (store = memoryStore()) => {
    workers = [];
    const matcher = new MeaningMatcher({
        createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store, origin: 'https://app.test',
    });
    resetMeaningMatcherForTests(matcher);
    return matcher;
};
const consentedStore = () => { const store = memoryStore(); recordMeaningConsent(meaningConsentTerms(), 'earlier', store); return store; };
const emit = (message: 'loaded' | 'progress' | 'error', more: Record<string, unknown> = {}) => act(async () => {
    const worker = newest();
    worker.emit({ id: worker.last('load').id, type: message, ...(message === 'loaded' ? { loadTimeMs: 1 } : {}), ...more } as never);
});
const meaningAsked = (count = 1) => waitFor(() => expect(loads()).toHaveLength(count));
const chooseFocus = () => act(() => { useSessionStore.getState().setActiveObjectiveBrief(BRIEF); });
const chooseOpenMic = () => act(() => { useSessionStore.getState().setActiveObjectiveBrief(null); });

const mic = () => screen.getByTestId('mic-start');
const mobile = () => screen.getByTestId('session-start-stop-button-mobile');
const startHeld = () => { expect(mic()).toBeDisabled(); expect(mobile()).toBeDisabled(); };
const startOpen = () => { expect(mic()).toBeEnabled(); expect(mobile()).toBeEnabled(); };

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    useSessionStore.getState().resetSession();
    useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'user-1' });
    vi.mocked(RecoveryHook.useUnresolvedRecovery).mockReturnValue({
        recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn(),
    } as unknown as ReturnType<typeof RecoveryHook.useUnresolvedRecovery>);
    install();
    given();
});
afterEach(() => { vi.unstubAllEnvs(); resetMeaningMatcherForTests(null); useSessionStore.getState().resetSession(); });

describe('Focus Points: Start waits for the meaning model as well as the speech model', () => {
    it('RED: speech ready, meaning downloading — Start is held with its reason and progress, then unlocks', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await meaningAsked();
        await emit('progress', { pct: 42 });
        startHeld();
        expect(screen.getByTestId('mic-card')).toHaveTextContent('Start unlocks when meaning-based detection is ready.');
        expect(screen.getByTestId('mic-status')).not.toHaveTextContent('Mic ready');
        expect(screen.getByTestId('mobile-start-blocked-reason')).toHaveTextContent('Start unlocks when meaning-based detection is ready.');
        expect(await screen.findByTestId('focus-meaning-progress')).toHaveTextContent('42%');
        fireEvent.click(mic());
        fireEvent.click(mobile());
        expect(handleStartStop).not.toHaveBeenCalled();

        await emit('loaded');
        startOpen();
        expect(screen.getByTestId('mic-status')).toHaveTextContent('Mic ready on this device');
        fireEvent.click(mic());
        expect(handleStartStop).toHaveBeenCalledTimes(1);
    });

    it('meaning ready, speech loading — the speech model still holds Start and shows its own progress', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        given({ privateModelStatus: 'loading', modelLoadingProgress: 30, isButtonDisabled: true });
        render(<SessionPage />);
        await meaningAsked();
        expect(screen.getByTestId('mic-progress'), 'both loading: the mic card keeps the speech progress').toHaveTextContent('30%');
        await emit('loaded');
        startHeld();
        expect(screen.getByTestId('mic-status')).toHaveTextContent('30%');
    });

    it('RED: the meaning model fails — Start stays held, it never falls back to keywords, and Try again recovers', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await meaningAsked();
        await emit('error', { code: 'MEANING_MODEL_DOWNLOAD_FAILED' });
        startHeld();
        expect(await screen.findByTestId('focus-meaning-failed')).toHaveTextContent('Focus Points can’t start without it.');
        expect(screen.getByTestId('session-page')).not.toHaveTextContent(/checked by keywords/i);

        fireEvent.click(screen.getByTestId('focus-meaning-retry'));
        await meaningAsked(2);
        startHeld();
        await emit('loaded');
        startOpen();
    });

    it('the speech model fails while meaning is ready — its own Retry stays available and Start is not offered', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        given({ privateModelStatus: 'init-failed', isButtonDisabled: true });
        render(<SessionPage />);
        await meaningAsked();
        await emit('loaded');
        expect(screen.getByTestId('mic-retry')).toBeEnabled();
        expect(screen.queryByTestId('mic-start')).not.toBeInTheDocument();
    });

    it('neither model on the device: the one press that downloads the speech model stays available while meaning downloads', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        given({ privateModelStatus: 'download-required' });
        render(<SessionPage />);
        await meaningAsked();
        expect(screen.getByTestId('mic-download')).toBeEnabled();
        expect(mobile()).toBeEnabled();
    });

    it('RED: neither model, and meaning has failed — the press is held until Try again', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        given({ privateModelStatus: 'download-required' });
        render(<SessionPage />);
        await meaningAsked();
        await emit('error', { code: 'MEANING_MODEL_DOWNLOAD_FAILED' });
        expect(screen.getByTestId('mic-download')).toBeDisabled();
        expect(mobile()).toBeDisabled();
        fireEvent.click(await screen.findByTestId('focus-meaning-retry'));
        await waitFor(() => expect(screen.getByTestId('mic-download')).toBeEnabled());
    });
});

/** What a model that just said ready can do next: its worker breaks, or it answers a question with an error. */
const BREAKS: [string, () => Promise<void>][] = [
    ['its worker breaks', () => act(async () => { newest().onerror?.({} as ErrorEvent); })],
    ['it cannot answer', () => act(async () => {
        const answer = peekMeaningMatcher()!.match(['The ask'], [{ text: 'We need your support today.', startSec: 1 }], { timeoutMs: 3000 });
        newest().emit({ id: newest().last('nli').id, type: 'error', code: 'MEANING_WORKER_ERROR' });
        await answer;
    })],
];
const LIVE_READY_NOTE = 'Points are checked by meaning as you speak.';
const LIVE_KEYWORD_NOTE = 'Keyword-based for now: meaning-based detection isn’t ready.';
const FINISHED = /mic ready|detection is ready|complete\b/i;

describe('the meaning model says ready and then fails', () => {
    it.each(BREAKS)('RED for the second: %s: Start closes, the failure is shown, nothing says ready, and it does not reload by itself; Try again can fail the same way', async (_, breaks) => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await meaningAsked();
        for (const attempt of [1, 2]) {
            await emit('loaded');
            startOpen();
            await breaks();
            startHeld();
            expect(await screen.findByTestId('focus-meaning-failed')).toHaveTextContent('Focus Points can’t start without it.');
            expect(screen.getByTestId('live-session-header')).toHaveTextContent('Meaning-based detection couldn’t be loaded. Press Try again to start Focus Points.');
            expect(screen.getByTestId('session-page')).not.toHaveTextContent(FINISHED);
            expect(loads()).toHaveLength(attempt);
            fireEvent.click(screen.getByTestId('focus-meaning-retry'));
            await meaningAsked(attempt + 1);
            startHeld();
        }
        expect(handleStartStop).not.toHaveBeenCalled();
        chooseOpenMic();
        startOpen();
    });

    it.each(BREAKS)('RED for the second: %s during a take: Stop still works, the points say they are keyword-based, and the next Start is held', async (_, breaks) => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        const page = render(<SessionPage />);
        await meaningAsked();
        await emit('loaded');
        useSessionStore.setState({ captureLive: true });
        given({ isListening: true, sttStatus: { type: 'recording', message: 'Speak now' } });
        page.rerender(<SessionPage />);
        await waitFor(() => expect(screen.getByTestId('session-page')).toHaveTextContent(LIVE_READY_NOTE));
        await breaks();
        await waitFor(() => expect(screen.getByTestId('session-page')).toHaveTextContent(LIVE_KEYWORD_NOTE));
        expect(screen.getByTestId('session-page')).not.toHaveTextContent(FINISHED);
        expect(screen.getByTestId('session-page')).not.toHaveTextContent(LIVE_READY_NOTE);
        expect(mobile()).toBeEnabled();
        useSessionStore.setState({ captureLive: false });
        given();
        page.rerender(<SessionPage />);
        startHeld();
        expect(await screen.findByTestId('focus-meaning-retry')).toBeEnabled();
        expect(loads()).toHaveLength(1);
    });
});

describe('both models are reused, never downloaded again', () => {
    it('RED: a device that has the model loads it from storage with no download; Start is held only for that load', async () => {
        install(consentedStore());
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await meaningAsked();
        startHeld();
        await emit('loaded');
        startOpen();
        expect(downloads()).toHaveLength(0);
    });

    it('RED: Open Mic → Focus Points → Open Mic → Focus Points: Open Mic never waits, and there is one download in all', async () => {
        render(<SessionPage />);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(loads(), 'Open Mic loads no model').toHaveLength(0);
        startOpen();
        chooseFocus();
        await meaningAsked();
        startHeld();
        chooseOpenMic();
        startOpen();
        expect(screen.queryByTestId('mobile-start-blocked-reason')).not.toBeInTheDocument();
        chooseFocus();
        startHeld();
        await emit('loaded');
        startOpen();
        chooseOpenMic();
        chooseFocus();
        startOpen();
        expect(loads()).toHaveLength(1);
    });

    it('Open Mic on a device with no meaning model never creates the matcher', async () => {
        resetMeaningMatcherForTests(null);
        render(<SessionPage />);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        startOpen();
        expect(peekMeaningMatcher()).toBeNull();
    });
});

describe('nobody is left waiting for a load that is not running', () => {
    it('RED: leaving mid-download and coming back joins the same download, then unlocks', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        const first = render(<SessionPage />);
        await meaningAsked();
        await emit('progress', { pct: 20 });
        first.unmount();
        await emit('progress', { pct: 60 });
        render(<SessionPage />);
        startHeld();
        expect(await screen.findByTestId('focus-meaning-progress')).toHaveTextContent('60%');
        await emit('loaded');
        startOpen();
        expect(loads()).toHaveLength(1);
    });

    it('RED: it finished while the person was away — Start is ready on return', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        const first = render(<SessionPage />);
        await meaningAsked();
        startHeld();
        first.unmount();
        await emit('loaded');
        render(<SessionPage />);
        startOpen();
        expect(loads()).toHaveLength(1);
    });

    it('RED: a check that ran out of time drops the model — it comes back from storage, or one download if storage lost it', async () => {
        const matcher = install(consentedStore());
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await meaningAsked();
        await emit('loaded');
        startOpen();
        await act(async () => { await matcher.match(['The ask'], [{ text: 'We need your support today.', startSec: 1 }], { timeoutMs: 5 }); });
        await meaningAsked(2);
        startHeld();
        // Storage lost it: the page looks there once more itself, then downloads once.
        await emit('error', { code: MEANING_NOT_CACHED });
        await meaningAsked(3);
        startHeld();
        await emit('error', { code: MEANING_NOT_CACHED });
        await waitFor(() => expect(downloads()).toHaveLength(1));
        startHeld();
        await emit('loaded');
        startOpen();
        expect(downloads()).toHaveLength(1);
    });

    it('RED: after a take whose model was lost, Retry waits and the review offers Try again', async () => {
        given({ showAnalyticsPrompt: true });
        const s = useSessionStore.getState();
        const reconciliation = reconcileFinalizedFillers('Opening hook. The ask.', {});
        s.setFinalizedAnalysis({ sessionId: 'session-1', mode: 'private', reconciliation, persistedTotal: reconciliation.persistedTotal });
        s.setCompletedObjectiveBrief(BRIEF);
        s.setObjectiveCoverageResult([
            { id: 'p1', label: 'Opening hook', status: 'covered' },
            { id: 'p2', label: 'The ask', status: 'missing' },
        ]);
        render(<SessionPage />);
        await meaningAsked();
        await emit('error', { code: 'MEANING_WORKER_ERROR' });
        expect(screen.getByTestId('focus-points-retry')).toBeDisabled();
        expect(screen.getByTestId('run-shape-mic')).toBeDisabled();
        fireEvent.click(await screen.findByTestId('focus-meaning-retry'));
        await meaningAsked(2);
        await emit('loaded');
        expect(screen.getByTestId('focus-points-retry')).toBeEnabled();
        expect(screen.getByTestId('run-shape-mic')).toBeEnabled();
        expect(screen.queryByTestId('focus-meaning-opt-in'), 'nothing to say once ready').not.toBeInTheDocument();
    });

    it('losing the model during a take never disables Stop', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        useSessionStore.setState({ captureLive: true });
        given({ isListening: true, sttStatus: { type: 'recording', message: 'Speak now' } });
        render(<SessionPage />);
        await meaningAsked();
        await emit('error', { code: 'MEANING_WORKER_ERROR' });
        expect(mobile()).toBeEnabled();
        fireEvent.click(mobile());
        expect(handleStartStop).toHaveBeenCalledTimes(1);
    });
});

it('RED: with the feature off, Focus Points is held and says so; nothing is downloaded, and Open Mic still starts', async () => {
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'false');
    vi.stubGlobal('__SS_TEST_MEANING_MODEL_STAND_IN__', false);
    resetMeaningMatcherForTests(null);
    useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
    render(<SessionPage />);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    startHeld();
    expect(screen.getByTestId('mic-card')).toHaveTextContent('Focus Points isn’t available right now. Open Mic still works.');
    expect(screen.getByTestId('mobile-start-blocked-reason')).toHaveTextContent('Focus Points isn’t available right now. Open Mic still works.');
    expect(peekMeaningMatcher()).toBeNull();
    chooseOpenMic();
    startOpen();
    vi.unstubAllGlobals();
});
