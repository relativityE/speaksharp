/** #11 (PO 2026-12-23) — on the real Session page a phone's Start waits for the Private model, says why, then starts. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { fireEvent, render, screen } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import { publishPageModelStatus, resetPageModelStatusForTests } from '@/services/transcription/pageModelStatus';

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/components/session/StatusNotificationBar', () => ({ StatusNotificationBar: () => <div data-testid="status-bar" /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), id: vi.fn() } }));

const handleStartStop = vi.fn();
const lifecycle = (over: Record<string, unknown>) => vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockReturnValue({
    isListening: false, isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready', message: 'Ready' }, modelLoadingProgress: null, mode: 'private', setMode: vi.fn(), elapsedTime: 0,
    handleStartStop, showAnalyticsPrompt: false, sessionFeedbackMessage: null,
    pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 },
    transcriptContent: '', fillerData: {}, isProUser: true, canUsePrivateStt: true, isButtonDisabled: false, ...over,
} as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
const mobile = () => screen.getByTestId('session-start-stop-button-mobile');

describe('SessionPage — phone Start while the Private model loads', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetPageModelStatusForTests();
        useSessionStore.getState().setProgressGate(null);
        useSessionStore.getState().setProgressGateResolvedFor('');
        useSessionStore.getState().setStartupWaitStartedAt(null);
    });

    it.each([['no progress', null], ['a stale 100', 100]])('switching products loads from this device (%s): "Preparing…", held, then ready and one accepted Start', (_name, modelLoadingProgress) => {
        publishPageModelStatus('loading');
        lifecycle({ privateModelStatus: 'loading', modelLoadingProgress });
        const { rerender } = render(<SessionPage />);
        expect(mobile()).toHaveTextContent('Preparing…');
        expect(mobile()).not.toHaveTextContent(/Download/);
        expect(mobile()).toBeDisabled();
        fireEvent.click(mobile());
        expect(handleStartStop).not.toHaveBeenCalled();

        publishPageModelStatus('ready');
        lifecycle({ privateModelStatus: 'ready' });
        rerender(<SessionPage />);
        expect(mobile()).toHaveTextContent('Start Recording');
        expect(mobile()).toBeEnabled();
        fireEvent.click(mobile());
        expect(handleStartStop).toHaveBeenCalledTimes(1);
    });

    it('NEGATIVE CONTROL: only a real download says "Downloading"', () => {
        publishPageModelStatus('loading', 'download');
        lifecycle({ privateModelStatus: 'loading', modelLoadingProgress: 40 });
        render(<SessionPage />);
        expect(mobile()).toHaveTextContent('Downloading 40%');
        expect(mobile()).toBeDisabled();
    });
});
