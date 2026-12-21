/**
 * Return during save (Sam, Dec 14). The person leaves the session page while a take records and comes back while that take
 * is still saving. The runtime at that moment is pinned by `returnDuringSave.state.test.ts` (real controller, save held) and
 * was observed on the J5.b local stack: STOPPING, the finalization latch armed, nothing listening, Start disabled, and the
 * status a ready line ("Private ready. Audio stays on this device…"). The page that renders it is new: it never recorded the
 * take, so its own lifecycle has no post-save prompt.
 *
 * This renders the REAL page (SessionPage, SessionOverhaulView, MicCard, StatusNotificationBar, MobileActionBar) over
 * exactly that state, and reads what a person would read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';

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

vi.mock('@/hooks/useSessionLifecycle', async (orig) => ({ ...(await orig<typeof import('@/hooks/useSessionLifecycle')>()), useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/components/session/LiveTranscriptPanel', () => ({ LiveTranscriptPanel: () => <div /> }));
vi.mock('@/components/session/FillerWordsCard', () => ({ FillerWordsCard: () => <div /> }));
vi.mock('@/components/session/UserFillerWordsManager', () => ({ UserFillerWordsManager: () => <div /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), id: vi.fn() } }));

const mockLifecycle = vi.mocked(SessionLifecycleHook.useSessionLifecycle);
const mockRecovery = vi.mocked(RecoveryHook.useUnresolvedRecovery);

const PRIVATE_READY = 'Private ready. Audio stays on this device; your transcript is saved with the session.';

/** The returned page's lifecycle: a new page that has recorded nothing, over a runtime still saving the left take. */
const lifecycle = (over: Record<string, unknown> = {}) => ({
    // The returned page has not started a take of its own.
    startedATakeHere: false,
    isListening: false,
    isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready' as const, message: PRIVATE_READY },
    modelLoadingProgress: null,
    privateModelStatus: 'ready',
    mode: 'private' as const,
    setMode: vi.fn(),
    elapsedTime: 0,
    handleStartStop: vi.fn(),
    showAnalyticsPrompt: false,
    setShowAnalyticsPrompt: vi.fn(),
    settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null,
    micLevel: 0,
    transcriptContent: '',
    interimTranscript: '',
    fillerData: {},
    isProUser: true,
    canUsePrivateStt: true,
    // useSessionLifecycle: STOPPING is not a ready runtime and finalization is running, so the control is disabled.
    isButtonDisabled: true,
    sunsetModal: { type: 'daily', open: false },
    ...over,
});

const resetStore = () => {
    const st = useSessionStore.getState();
    st.resetSession();
    st.setProgressGate(null);
    st.setProgressGateResolvedFor('');
    st.setStartupWaitStartedAt(null);
};
/**
 * The runtime the person returns to (returnDuringSave.state.test.ts). Applied AFTER the page mounts: in the app the
 * TranscriptionProvider sits above the routes and does not remount on navigation, while the test's provider is fresh and
 * initialises the runtime once on mount, which would otherwise overwrite the state being returned to.
 */
const returnWhileLeftTakeSaves = async () => {
    await act(async () => { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => {
        const st = useSessionStore.getState();
        st.setRuntimeState('STOPPING');
        st.setTranscriptFinalizing(true);
        await Promise.resolve();
    });
};

/** What a person reads on the returned page: every status line, the recorder's label and its control. */
const screenOf = (container: HTMLElement) => {
    const text = (sel: string) => Array.from(container.querySelectorAll(sel)).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
    const mic = container.querySelector('button[data-testid^="mic-"]') as HTMLButtonElement | null;
    return {
        statusBar: text('[data-testid="status-message-text"]'),
        micLabel: text('[data-testid="mic-status"]'),
        mic: mic ? `${mic.dataset.testid} ${mic.disabled ? 'disabled' : 'enabled'} "${mic.getAttribute('aria-label')}"` : 'no mic control',
        mobile: text('[data-fixed-mobile-action-bar]'),
        mobileReason: text('[data-testid="mobile-start-blocked-reason"]'),
        retrySave: container.querySelector('[data-testid="session-retry-save"]') !== null,
        page: (container.textContent ?? '').replace(/\s+/g, ' ').trim(),
    };
};

beforeEach(() => {
    vi.clearAllMocks();
    mockRecovery.mockReturnValue({ recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn() } as never);
    resetStore();
});

const FINISHING = 'Finishing up your last session — one moment.';
/** The left take's own after-state: the review surface of a take this page never recorded. */
const LEFT_TAKES_REVIEW = /Finalizing your transcript locally|Practice again\?|Loading your transcript/;

/** The left take settles while the person is on the returned page. */
const leftTakeSettles = async (settled: { runtime: 'READY' | 'IDLE'; resolution: 'full_save' | null }) => {
    await act(async () => {
        const st = useSessionStore.getState();
        if (settled.resolution) st.setEngineSelectionLock(true, settled.resolution);
        st.setTranscriptFinalizing(false);
        st.setRuntimeState(settled.runtime);
        await Promise.resolve();
    });
};

describe('return during save: what the returned page says', () => {
    it('while the left take saves, it says the last session is finishing over a disabled Start, not ready and not that take\'s review', async () => {
        mockLifecycle.mockReturnValue(lifecycle() as never);
        const view = render(<SessionPage />);
        await returnWhileLeftTakeSaves();
        const shown = screenOf(view.container);
        expect(shown.micLabel).toEqual(['Finishing your last session']);
        expect(shown.mic).toMatch(/ disabled /);
        expect(shown.page).toContain(FINISHING);
        expect(shown.mobileReason).toEqual([FINISHING]);
        expect(shown.page).not.toMatch(/Mic ready on this device|Private ready/);
        expect(shown.page).not.toMatch(LEFT_TAKES_REVIEW);
        expect(shown.statusBar.join(' ')).not.toMatch(/ready/i);
    });

    it('when the save lands, the page is ready and Start is enabled', async () => {
        mockLifecycle.mockReturnValue(lifecycle() as never);
        const view = render(<SessionPage />);
        await returnWhileLeftTakeSaves();
        expect(screenOf(view.container).micLabel, 'precondition').toEqual(['Finishing your last session']);
        // The runtime reaches READY, so the lifecycle enables the control again.
        mockLifecycle.mockReturnValue(lifecycle({ isButtonDisabled: false }) as never);
        await leftTakeSettles({ runtime: 'READY', resolution: null });
        const shown = screenOf(view.container);
        expect(shown.micLabel).toEqual(['Mic ready on this device']);
        expect(shown.mic).toMatch(/ enabled /);
        expect(shown.page).not.toContain(FINISHING);
        expect(shown.mobileReason).toEqual([]);
        expect(shown.retrySave).toBe(false);
    });

    it('when the save fails, Retry Save is on the page and the finishing notice is gone', async () => {
        mockLifecycle.mockReturnValue(lifecycle() as never);
        const view = render(<SessionPage />);
        await returnWhileLeftTakeSaves();
        expect(screenOf(view.container).micLabel, 'precondition').toEqual(['Finishing your last session']);
        mockLifecycle.mockReturnValue(lifecycle({ isButtonDisabled: false }) as never);
        await leftTakeSettles({ runtime: 'IDLE', resolution: 'full_save' });
        const shown = screenOf(view.container);
        expect(shown.retrySave).toBe(true);
        expect(shown.page).not.toContain(FINISHING);
        expect(shown.page).not.toMatch(LEFT_TAKES_REVIEW);
    });

    /**
     * Past the retirement's bound (Sam, Dec 21): the runtime reads IDLE and the lifecycle would enable Start, but the take
     * the person left is still saving. The controller publishes that (leftTakeSaving); the page keeps the finishing notice
     * over a disabled Start, then frees it when the save lands, or shows Retry Save when it fails.
     */
    const pastBoundWhileLeftTakeSaves = async () => {
        await act(async () => { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
        await act(async () => {
            const st = useSessionStore.getState();
            st.setRuntimeState('IDLE');
            st.setTranscriptFinalizing(false);
            st.setEngineSelectionLock(true, null, true);
            await Promise.resolve();
        });
    };

    it('past the bound with the save still out: the finishing notice over a disabled Start, even though the runtime is idle', async () => {
        mockLifecycle.mockReturnValue(lifecycle({ isButtonDisabled: false }) as never);
        const view = render(<SessionPage />);
        await pastBoundWhileLeftTakeSaves();
        const shown = screenOf(view.container);
        expect(shown.mic).toMatch(/ disabled /);
        expect(shown.page).toContain(FINISHING);
        expect(shown.mobileReason).toEqual([FINISHING]);
        expect(shown.retrySave).toBe(false);
        expect(shown.page).not.toMatch(LEFT_TAKES_REVIEW);
    });

    it('past the bound, then the save lands: Start is enabled and the notice is gone', async () => {
        mockLifecycle.mockReturnValue(lifecycle({ isButtonDisabled: false }) as never);
        const view = render(<SessionPage />);
        await pastBoundWhileLeftTakeSaves();
        expect(screenOf(view.container).mic, 'precondition').toMatch(/ disabled /);
        await act(async () => { useSessionStore.getState().setEngineSelectionLock(false, null, false); await Promise.resolve(); });
        const shown = screenOf(view.container);
        expect(shown.mic).toMatch(/ enabled /);
        expect(shown.page).not.toContain(FINISHING);
        expect(shown.retrySave).toBe(false);
    });

    it('past the bound, then the save fails: Retry Save is on the page and the notice is gone', async () => {
        mockLifecycle.mockReturnValue(lifecycle({ isButtonDisabled: false }) as never);
        const view = render(<SessionPage />);
        await pastBoundWhileLeftTakeSaves();
        await act(async () => { useSessionStore.getState().setEngineSelectionLock(true, 'full_save', false); await Promise.resolve(); });
        const shown = screenOf(view.container);
        expect(shown.retrySave).toBe(true);
        expect(shown.page).not.toContain(FINISHING);
    });

    it('control: a take this page recorded keeps its own finalizing review', async () => {
        mockLifecycle.mockReturnValue(lifecycle({ startedATakeHere: true }) as never);
        const view = render(<SessionPage />);
        await returnWhileLeftTakeSaves();
        const shown = screenOf(view.container);
        expect(shown.page).toMatch(/Finalizing your transcript locally/);
        expect(shown.page).not.toContain(FINISHING);
        expect(shown.mobileReason).toEqual([]);
    });
});
