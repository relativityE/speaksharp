/**
 * #10 (PO 2026-12-23): opening Focus Points loads the meaning model, and the status bar says so.
 *
 * The PO's take was checked by keywords only, with no sign on screen that the model had never loaded. These drive the real
 * page, dialog, status bar and matcher; only the model's worker is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { act, render, screen, waitFor } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { ObjectiveSetupDialog } from '@/components/practice/ObjectiveSetupDialog';
import { MEANING_FAILED_BAR_COPY, MEANING_NOT_KEPT_BAR_COPY } from '@/hooks/useFocusMeaningSetup';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { MeaningMatcher, peekMeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ data: undefined, isFetching: false, failureCount: 0, refetch: vi.fn() }) }));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/components/session/ObjectiveSetupForm', () => ({ ObjectiveSetupForm: () => <div data-testid="objective-setup-form" /> }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const actual = await orig<typeof import('@/contexts/AuthProvider')>();
    return { ...actual, useAuthProvider: () => ({ session: { user: { id: 'user-1' } } }) };
});

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
const lifecycle = (over: Record<string, unknown> = {}) => ({
    isListening: false, isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready' as const, message: 'Ready' }, modelLoadingProgress: null, mode: 'private' as const, setMode: vi.fn(),
    elapsedTime: 0, handleStartStop: vi.fn(), showAnalyticsPrompt: false, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null, pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 },
    transcriptContent: '', fillerData: {}, isProUser: true, isButtonDisabled: false, sunsetModal: { type: 'daily', open: false }, ...over,
}) as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>;

let workers: FakeMeaningWorker[] = [];
const loads = () => workers.flatMap((w) => w.sent).filter((m) => m.type === 'load');
const install = () => {
    workers = [];
    resetMeaningMatcherForTests(new MeaningMatcher({
        createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; },
        store: memoryStore(), origin: 'https://app.test',
    }));
};
const given = (over: Record<string, unknown> = {}) => { vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockReturnValue(lifecycle(over)); };

beforeEach(() => {
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    useSessionStore.getState().resetSession();
    vi.mocked(RecoveryHook.useUnresolvedRecovery).mockReturnValue({
        recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn(),
    } as unknown as ReturnType<typeof RecoveryHook.useUnresolvedRecovery>);
    install();
    given();
});
afterEach(() => { vi.unstubAllEnvs(); resetMeaningMatcherForTests(null); useSessionStore.getState().resetSession(); });

describe('#10: opening Focus Points loads the meaning model', () => {
    it('RED: the points form starts it, before there are any points', async () => {
        render(<ObjectiveSetupDialog open onOpenChange={vi.fn()} onReady={vi.fn()} />);
        await waitFor(() => expect(loads()).toHaveLength(1));
    });

    it('RED: a take that is already recording when the page shows (Retry, a new set) starts it too', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        useSessionStore.setState({ captureLive: true });
        given({ isListening: true, sttStatus: { type: 'recording', message: 'Speak now' } });
        render(<SessionPage />);
        await waitFor(() => expect(loads()).toHaveLength(1));
        expect(screen.queryByTestId('focus-meaning-opt-in'), 'control: the before-take panel is not what started it').not.toBeInTheDocument();
    });

    it('RED: the status bar shows progress, then goes quiet once ready; one load however many places ask', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await waitFor(() => expect(loads()).toHaveLength(1));
        const { id } = workers[0].last('load');
        act(() => workers[0].emit({ id, type: 'progress', pct: 42, downloading: true }));
        const bar = await screen.findByTestId('live-session-header');
        expect(bar).toHaveAttribute('data-state', 'downloading');
        expect(bar).toHaveTextContent('Downloading meaning-based detection… 42%');
        await act(async () => { workers[0].emit({ id, type: 'loaded', loadTimeMs: 3 }); });
        await waitFor(() => expect(screen.queryByTestId('live-session-header')).not.toBeInTheDocument());
        expect(loads(), 'the page and the panel share one load').toHaveLength(1);
    });

    it('RED: a failure is said plainly in the status bar', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<SessionPage />);
        await waitFor(() => expect(loads()).toHaveLength(1));
        await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: 'MEANING_MODEL_DOWNLOAD_FAILED' }); });
        expect(await screen.findByTestId('live-session-header')).toHaveTextContent(MEANING_FAILED_BAR_COPY);
        expect(loads(), 'only Try again acquires again').toHaveLength(1);
    });

    it('RED (PO 2026-12-24): no room to keep the download: ready, and the status bar says the next visit downloads it again', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        const page = render(<SessionPage />);
        await waitFor(() => expect(loads()).toHaveLength(1));
        await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'loaded', loadTimeMs: 3, notKept: true }); });
        const bar = await screen.findByTestId('live-session-header');
        expect(bar).toHaveTextContent(MEANING_NOT_KEPT_BAR_COPY);
        expect(bar).toHaveAttribute('data-state', 'warning');
        expect(peekMeaningMatcher()!.isReady(), 'Focus Points can be used').toBe(true);
        expect(loads(), 'nothing more is downloaded this visit').toHaveLength(1);
        // A take that starts takes the bar over.
        given({ isListening: true, sttStatus: { type: 'recording', message: 'Speak now' } });
        page.rerender(<SessionPage />);
        expect(screen.getByTestId('live-session-header')).toHaveTextContent('Speak now');
        expect(screen.getByTestId('live-session-header')).not.toHaveTextContent('storage');
    });

    it('NC: it never covers a status that matters more', async () => {
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        given({ sttStatus: { type: 'error', message: 'Microphone blocked' } });
        render(<SessionPage />);
        await waitFor(() => expect(loads()).toHaveLength(1));
        expect(screen.getByTestId('live-session-header')).toHaveTextContent('Microphone blocked');
        expect(screen.getByTestId('live-session-header')).not.toHaveTextContent('meaning-based');
    });

    it('NC: Open Mic, and a closed form, load nothing', async () => {
        render(<><SessionPage /><ObjectiveSetupDialog open={false} onOpenChange={vi.fn()} onReady={vi.fn()} /></>);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(loads()).toHaveLength(0);
    });

    it('NC: with the feature off, nothing is created', async () => {
        vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'false');
        resetMeaningMatcherForTests(null);
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        render(<><SessionPage /><ObjectiveSetupDialog open onOpenChange={vi.fn()} onReady={vi.fn()} /></>);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(peekMeaningMatcher()).toBeNull();
    });
});
