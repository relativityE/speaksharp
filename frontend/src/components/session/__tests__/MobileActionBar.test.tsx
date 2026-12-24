import { render, screen, fireEvent } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { MobileActionBar } from '../MobileActionBar';
import { TEST_IDS } from '@/constants/testIds';

const MOBILE_BTN = `${TEST_IDS.SESSION_START_STOP_BUTTON}-mobile`;

describe('MobileActionBar (#1258 retry)', () => {
    it('after a Private setup failure, shows an ENABLED "Retry Private setup" that routes to the setup entry point', () => {
        const onDownloadModel = vi.fn();
        const onStartStop = vi.fn();
        // isButtonDisabled is set — the retry action must still be enabled (not a dead end on mobile either).
        render(
            <MobileActionBar
                isListening={false}
                isButtonDisabled
                modelLoadingProgress={null}
                onStartStop={onStartStop}
                mode="private"
                privateModelStatus="init-failed"
                onDownloadModel={onDownloadModel}
            />,
        );
        const btn = screen.getByTestId(MOBILE_BTN);
        expect(btn).toBeEnabled();
        expect(screen.getByText('Retry Private setup')).toBeInTheDocument();

        fireEvent.click(btn);
        expect(onDownloadModel).toHaveBeenCalledOnce(); // routes to Private setup, not start/stop
        expect(onStartStop).not.toHaveBeenCalled();
    });

    it('does not treat init-failed as a retry while a recording is active (never interrupt)', () => {
        const onDownloadModel = vi.fn();
        const onStartStop = vi.fn();
        render(
            <MobileActionBar
                isListening
                isButtonDisabled={false}
                modelLoadingProgress={null}
                onStartStop={onStartStop}
                mode="private"
                privateModelStatus="init-failed"
                onDownloadModel={onDownloadModel}
            />,
        );
        const btn = screen.getByTestId(MOBILE_BTN);
        fireEvent.click(btn);
        expect(onStartStop).toHaveBeenCalledOnce(); // Stop, not a setup retry
        expect(onDownloadModel).not.toHaveBeenCalled();
    });
});

describe('MobileActionBar (#1474 focus clearance)', () => {
    it('publishes its RENDERED height for the root scroll-padding, follows resizes, and clears it on unmount', () => {
        // A holder, not a `let`: TypeScript cannot see the constructor's assignment and would narrow a `let` to never.
        const observed: { resize: (() => void) | null } = { resize: null };
        vi.stubGlobal('ResizeObserver', class {
            constructor(cb: () => void) { observed.resize = cb; }
            observe() {}
            disconnect() {}
        });
        let height = 75;
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height } as DOMRect));
        try {
            const { unmount } = render(
                <MobileActionBar isListening={false} isButtonDisabled modelLoadingProgress={null} onStartStop={vi.fn()} blockedReason="Checking your last session…" />,
            );
            const root = document.documentElement;
            expect(root.style.getPropertyValue('--mobile-action-bar-height')).toBe('75px');
            // A blocked-start reason (or its wrapping) makes the fixed bar taller; the reserved space must follow.
            height = 118.4;
            observed.resize?.();
            expect(root.style.getPropertyValue('--mobile-action-bar-height')).toBe('119px');
            unmount();
            expect(root.style.getPropertyValue('--mobile-action-bar-height')).toBe('');
        } finally {
            rect.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    // First-visit probe 2026-12-14: the service holds progress at 100 for 5 s after the Private model is ready
    // (TranscriptionService.markPrivateModelReady). The phone's only Start/Stop control read "Downloading 100%" with a
    // spinner for that window, including over the first seconds of the first recording.
    it('a finished download (100) never labels the control "Downloading": it is Stop while recording, Start when idle', () => {
        const recording = render(<MobileActionBar isListening isButtonDisabled={false} modelLoadingProgress={100} onStartStop={vi.fn()} mode="private" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Stop Recording');
        expect(screen.getByTestId(MOBILE_BTN)).not.toHaveTextContent(/Downloading/);
        expect(screen.getByTestId(MOBILE_BTN)).toBeEnabled();
        recording.unmount();
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={100} onStartStop={vi.fn()} mode="private" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Start Recording');
        expect(screen.getByTestId(MOBILE_BTN)).not.toHaveTextContent(/Downloading/);
    });

    it('negative control: a download still in flight (40) keeps the disabled "Downloading 40%" control', () => {
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={40} modelLoadSource="download" onStartStop={vi.fn()} mode="private" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Downloading 40%');
        expect(screen.getByTestId(MOBILE_BTN)).toBeDisabled();
    });
});
