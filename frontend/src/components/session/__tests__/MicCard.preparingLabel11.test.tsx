/**
 * #11 (PO, Dec 23) — "a cache warm-up should say 'Preparing private transcription…', not 'Downloading'. Only an
 * actual download should use that label. The mic remains disabled until ready."
 *
 * Every product switch re-runs the Private warm-up, which loads the model from this device for a few seconds. The mic
 * read "Downloading private transcription…" for all of it, which made a cache load look like a fresh download (#9).
 */
import { render, screen } from '../../../../tests/support/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { MicCard } from '../MicCard';
import { MobileActionBar } from '../MobileActionBar';
import { publishPageModelStatus, resetPageModelStatusForTests } from '@/services/transcription/pageModelStatus';
import { TEST_IDS } from '@/constants/testIds';

afterEach(() => resetPageModelStatusForTests());

describe('#11 desktop mic: a load from this device says Preparing, never Downloading', () => {
    it('RED: a cache warm-up (loading, no download source) reads "Preparing private transcription…" and stays disabled', () => {
        publishPageModelStatus('loading');
        render(<MicCard onStart={vi.fn()} privateModelStatus="loading" modelLoadingProgress={40} />);
        expect(screen.getByTestId('mic-status')).toHaveTextContent(/Preparing private transcription… 40%/);
        expect(screen.getByTestId('mic-card')).not.toHaveTextContent(/Download/i);
        expect(screen.getByTestId('mic-start'), 'the mic stays disabled until the model is ready').toBeDisabled();
    });

    it('RED: with no progress yet, the cache load still says Preparing and claims no percent downloaded', () => {
        publishPageModelStatus('loading');
        render(<MicCard onStart={vi.fn()} privateModelStatus="loading" modelLoadingProgress={null} />);
        expect(screen.getByTestId('mic-status')).toHaveTextContent('Preparing private transcription…');
        expect(screen.getByTestId('mic-card')).not.toHaveTextContent(/downloaded|Downloading/);
        expect(screen.getByTestId('mic-start')).toBeDisabled();
    });

    it('control: a real download (the page published `download`) keeps "Downloading private transcription… N%"', () => {
        publishPageModelStatus('loading', 'download');
        render(<MicCard onStart={vi.fn()} privateModelStatus="loading" modelLoadingProgress={40} />);
        expect(screen.getByTestId('mic-status')).toHaveTextContent(/Downloading private transcription… 40%/);
        expect(screen.getByTestId('mic-card')).toHaveTextContent('40% downloaded');
        expect(screen.getByTestId('mic-start')).toBeDisabled();
    });

    it('control: a download source never leaks past its load (ready reads "Mic ready on this device")', () => {
        publishPageModelStatus('loading', 'download');
        publishPageModelStatus('ready');
        render(<MicCard onStart={vi.fn()} privateModelStatus="ready" modelLoadingProgress={null} />);
        expect(screen.getByTestId('mic-status')).toHaveTextContent('Mic ready on this device');
        expect(screen.getByTestId('mic-start')).toBeEnabled();
    });
});

describe('#11 mobile bar: the same rule as the desktop mic', () => {
    const MOBILE_BTN = `${TEST_IDS.SESSION_START_STOP_BUTTON}-mobile`;

    it('RED: a cache load in progress reads "Preparing 40%", never "Downloading", and stays disabled', () => {
        publishPageModelStatus('loading');
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={40} onStartStop={vi.fn()} mode="private" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Preparing 40%');
        expect(screen.getByTestId(MOBILE_BTN)).not.toHaveTextContent(/Downloading/);
        expect(screen.getByTestId(MOBILE_BTN)).toBeDisabled();
    });

    it('control: a real download reads "Downloading 40%"', () => {
        publishPageModelStatus('loading', 'download');
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={40} onStartStop={vi.fn()} mode="private" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Downloading 40%');
    });

    // #11 v2: the loading STATE holds the control, whatever the progress number says.
    it.each([
        ['no progress yet (null)', null],
        ['a stale finished progress (100)', 100],
    ])('RED: a loading model with %s is disabled and reads "Preparing…", even when the parent gate lags', (_label, progress) => {
        publishPageModelStatus('loading');
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={progress}
            onStartStop={vi.fn()} mode="private" privateModelStatus="loading" />);
        const btn = screen.getByTestId(MOBILE_BTN);
        expect(btn).toHaveTextContent('Preparing…');
        expect(btn).not.toHaveTextContent(/Start Recording|Downloading/);
        expect(btn).toBeDisabled();
    });

    it('control: the same bar unlocks once the model is ready', () => {
        publishPageModelStatus('ready');
        const onStartStop = vi.fn();
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={100}
            onStartStop={onStartStop} mode="private" privateModelStatus="ready" />);
        const btn = screen.getByTestId(MOBILE_BTN);
        expect(btn).toHaveTextContent('Start Recording');
        expect(btn).toBeEnabled();
        btn.click();
        expect(onStartStop).toHaveBeenCalledOnce();
    });

    it('control: a real download with no percent yet reads "Downloading…" and stays disabled', () => {
        publishPageModelStatus('loading', 'download');
        render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={null}
            onStartStop={vi.fn()} mode="private" privateModelStatus="loading" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Downloading…');
        expect(screen.getByTestId(MOBILE_BTN)).toBeDisabled();
    });

    it('control: cold start, retry and starting keep their own paths', () => {
        const cold = render(<MobileActionBar isListening={false} isButtonDisabled={false} modelLoadingProgress={null}
            onStartStop={vi.fn()} mode="private" privateModelStatus="download-required" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Download & start recording');
        expect(screen.getByTestId(MOBILE_BTN)).toBeEnabled();
        cold.unmount();
        const onDownloadModel = vi.fn();
        const retry = render(<MobileActionBar isListening={false} isButtonDisabled modelLoadingProgress={null}
            onStartStop={vi.fn()} onDownloadModel={onDownloadModel} mode="private" privateModelStatus="init-failed" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Retry Private setup');
        expect(screen.getByTestId(MOBILE_BTN)).toBeEnabled();
        screen.getByTestId(MOBILE_BTN).click();
        expect(onDownloadModel).toHaveBeenCalledOnce();
        retry.unmount();
        render(<MobileActionBar isListening={false} starting isButtonDisabled={false} modelLoadingProgress={null}
            onStartStop={vi.fn()} mode="private" privateModelStatus="loading" />);
        expect(screen.getByTestId(MOBILE_BTN)).toHaveTextContent('Starting…');
        expect(screen.getByTestId(MOBILE_BTN)).toBeDisabled();
    });
});
