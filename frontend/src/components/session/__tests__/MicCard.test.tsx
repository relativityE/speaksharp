import { render, screen, fireEvent } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { MicCard } from '../MicCard';

// #1222 slot A — mic card: start control, Private-only (input-device picker not an engine selector), error in place.
describe('MicCard (#1222 slot A)', () => {
    it('renders the start control with the prompt copy and fires onStart', () => {
        const onStart = vi.fn();
        render(<MicCard onStart={onStart} />);
        // #1415 — the warm control says exactly what it does: it records.
        expect(screen.getByText('Start recording')).toBeInTheDocument();
        // Nothing listens for the Space key, so the card must not offer it.
        expect(screen.getByTestId('mic-card')).not.toHaveTextContent(/space bar/i);
        fireEvent.click(screen.getByTestId('mic-start'));
        expect(onStart).toHaveBeenCalledOnce();
    });

    it('shows an input-device picker only when devices are supplied (labelled as a mic device, not an engine)', () => {
        const { rerender } = render(<MicCard onStart={vi.fn()} />);
        expect(screen.queryByTestId('mic-device-select')).toBeNull();

        const onSelectDevice = vi.fn();
        rerender(
            <MicCard
                onStart={vi.fn()}
                devices={[{ deviceId: 'a', label: 'Built-in Mic' }, { deviceId: 'b', label: 'USB Mic' }]}
                selectedDeviceId="a"
                onSelectDevice={onSelectDevice}
            />,
        );
        const select = screen.getByTestId('mic-device-select');
        expect(select).toHaveAccessibleName('Microphone input device');
        fireEvent.change(select, { target: { value: 'b' } });
        expect(onSelectDevice).toHaveBeenCalledWith('b');
    });

    it('#1258: after a Private setup failure, shows an ENABLED "Retry Private setup" that invokes the setup entry point', () => {
        const onDownloadModel = vi.fn();
        const onStart = vi.fn();
        // Even with the durable button gate `disabled` set, the retry action must be actionable (not a dead end).
        render(
            <MicCard
                onStart={onStart}
                onDownloadModel={onDownloadModel}
                privateModelStatus="init-failed"
                disabled
            />,
        );
        const retry = screen.getByTestId('mic-retry');
        expect(retry).toBeEnabled();
        expect(retry).toHaveAccessibleName('Retry Private setup');
        expect(screen.getByText('Retry Private setup')).toBeInTheDocument();

        fireEvent.click(retry);
        expect(onDownloadModel).toHaveBeenCalledOnce(); // routes to the Private setup entry point, not onStart
        expect(onStart).not.toHaveBeenCalled();
    });

    it('renders a permission/device error in place (page stays in before)', () => {
        render(<MicCard onStart={vi.fn()} error="Microphone access was blocked." />);
        expect(screen.getByTestId('mic-error')).toHaveTextContent('Microphone access was blocked.');
        expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    // #1222 S12a — Private model lifecycle so a first-time user can download + start.
    it('#1415 download-required: ONE truthful activation that downloads AND records', () => {
        // This test previously asserted the two-click failure: the control downloaded and did not
        // record, so a user who wanted to speak had to press again after the download. It now asserts
        // the corrected contract, and both halves matter — the label must not hide the download, and
        // the press must not stop at it.
        const onStart = vi.fn();
        const onDownloadModel = vi.fn();
        render(<MicCard onStart={onStart} privateModelStatus="download-required" onDownloadModel={onDownloadModel} />);

        expect(screen.getByTestId('mic-card')).toHaveAttribute('data-model-status', 'download-required');
        expect(screen.getByTestId('speech-download-size')).toHaveTextContent(/about \d+ MB of speech model files/);
        // Truthful about BOTH things the press will do — no undisclosed download.
        expect(screen.getByText('Download & start recording')).toBeInTheDocument();
        expect(screen.getByText(/One-time model download to this device, then recording starts automatically/i))
            .toBeInTheDocument();
        expect(screen.getByTestId('mic-download')).toHaveAccessibleName('Download & start recording');

        fireEvent.click(screen.getByTestId('mic-download'));
        // The single activation goes to the recording intent, which consents, prepares and starts.
        expect(onStart).toHaveBeenCalledOnce();
        expect(onDownloadModel).not.toHaveBeenCalled();
    });

    it('#1415 a FAILED setup keeps its own retry action — it is not a cold start', () => {
        // Auto-retrying a broken engine would loop behind a spinner the user cannot escape, so this
        // path deliberately does NOT become one-click recording.
        const onStart = vi.fn();
        const onDownloadModel = vi.fn();
        render(<MicCard onStart={onStart} privateModelStatus="init-failed" onDownloadModel={onDownloadModel} />);
        expect(screen.getByText('Retry Private setup')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('mic-retry'));
        expect(onDownloadModel).toHaveBeenCalledOnce();
        expect(onStart).not.toHaveBeenCalled();
    });

    it('downloading: shows "Downloading… N%" and greys/disables the mic until ready', () => {
        // The store's real shape: an integer percent (#1491 6238566653), never a raw fraction.
        render(<MicCard onStart={vi.fn()} privateModelStatus="loading" modelLoadSource="download" modelLoadingProgress={42} />);
        expect(screen.getByTestId('mic-progress')).toHaveTextContent('42%');
        expect(screen.getByTestId('mic-status')).toHaveTextContent(/Downloading private transcription… 42%/i);
        expect(screen.getByTestId('mic-start')).toBeDisabled();
    });

    it('disabled prop blocks the start control (busy)', () => {
        render(<MicCard onStart={vi.fn()} disabled />);
        expect(screen.getByTestId('mic-start')).toBeDisabled();
    });
});

describe('G16 D5 — the device status sits right, out of the reading path', () => {
    it('CASUALTY: "Mic ready" follows the Start recording control in DOM order and is not its label', () => {
        render(<MicCard onStart={vi.fn()} privateModelStatus="ready" />);
        const start = screen.getByTestId('mic-start');
        const status = screen.getByTestId('mic-status');
        // Status after the button: the left edge reads mic → "Start recording" → hint.
        expect(start.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(start).not.toContainElement(status);
        expect(screen.getByTestId('mic-status-row').parentElement).toContainElement(start);
        expect(status).toHaveTextContent('Mic ready on this device');
    });
});
