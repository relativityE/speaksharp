/**
 * Meaning-based detection, ON BY DEFAULT behind the flag (PO 2026-11-29: no separate opt-in). Flag off: nothing renders and
 * no matcher is touched. Flag on: opening Focus Points sets it up with no button — verified cache first for a browser that
 * loaded it before, else one download with truthful progress; ready is stated; a failure falls back to keywords with a retry.
 */
import { act, fireEvent, render, screen } from '../../../../tests/support/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import FocusMeaningOptIn, { MEANING_ABOUT_COPY, MEANING_READY_COPY } from '../FocusMeaningOptIn';
import { setUpMeaningDetection } from '@/services/objective/meaning/setUpMeaningDetection';
import { MeaningMatcher, peekMeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { MEANING_CONSENT_STORAGE_KEY, meaningConsentTerms, recordMeaningConsent } from '@/services/objective/meaning/meaningModelConsent';
import { MEANING_MODEL_APPROX_MB } from '@/services/objective/meaning/meaningAssetPins';
import { MEANING_NOT_CACHED } from '@/services/objective/meaning/meaningWorkerProtocol';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

function install(store = memoryStore()) {
    const workers: FakeMeaningWorker[] = [];
    const matcher = new MeaningMatcher({
        createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; },
        store,
        origin: 'https://app.test',
    });
    resetMeaningMatcherForTests(matcher);
    return { matcher, workers, store };
}

describe('FocusMeaningOptIn', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        resetMeaningMatcherForTests(null);
    });

    describe('flag off', () => {
        it.each(['', 'false', 'TRUE'])('flag=%j renders nothing and creates no matcher', (value) => {
            vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', value);
            const { container } = render(<FocusMeaningOptIn />);
            expect(container).toBeEmptyDOMElement();
            expect(screen.queryByTestId('focus-meaning-opt-in')).not.toBeInTheDocument();
            expect(peekMeaningMatcher()).toBeNull();
        });
    });

    describe('flag on', () => {
        beforeEach(() => vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true'));

        it('there is no opt-in button: mounting starts the one-time download, with the pinned size stated', () => {
            const { workers, store } = install();
            render(<FocusMeaningOptIn />);
            expect(screen.queryByTestId('focus-meaning-enable')).not.toBeInTheDocument();
            expect(workers).toHaveLength(1);
            expect(workers[0].last('load').mode).toBe('download');
            expect(store.data.has(MEANING_CONSENT_STORAGE_KEY)).toBe(true);
            expect(screen.getByTestId('focus-meaning-about')).toHaveTextContent(MEANING_ABOUT_COPY);
            expect(MEANING_ABOUT_COPY).toContain(`about ${MEANING_MODEL_APPROX_MB} MB, downloaded once`);
            // Points light up by meaning during the take, so the panel must not say the check waits for Stop.
            expect(MEANING_ABOUT_COPY).toMatch(/by meaning as you speak, on this device/);
            expect(MEANING_ABOUT_COPY).not.toMatch(/after you stop/i);
        });

        it('download → truthful progress → ready', async () => {
            const { workers } = install();
            render(<FocusMeaningOptIn />);
            const load = workers[0].last('load');
            act(() => workers[0].emit({ id: load.id, type: 'progress', pct: 42 }));
            expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('Downloading meaning-based detection… 42%');
            expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
            await act(async () => { workers[0].emit({ id: load.id, type: 'loaded', loadTimeMs: 3 }); });
            expect(screen.getByTestId('focus-meaning-ready')).toHaveTextContent(MEANING_READY_COPY);
        });

        it('failure → keyword fallback stated; retry starts a fresh download; no automatic retry loop', async () => {
            const { workers } = install();
            render(<FocusMeaningOptIn />);
            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: 'MEANING_MODEL_DOWNLOAD_FAILED' }); });
            expect(screen.getByTestId('focus-meaning-failed')).toHaveTextContent('Your points will be checked by keywords.');
            expect(workers).toHaveLength(1);

            fireEvent.click(screen.getByTestId('focus-meaning-retry'));
            expect(workers).toHaveLength(2);
            expect(workers[1].last('load').mode).toBe('download');
            await act(async () => { workers[1].emit({ id: workers[1].last('load').id, type: 'loaded', loadTimeMs: 1 }); });
            expect(screen.getByTestId('focus-meaning-ready')).toBeInTheDocument();
        });

        it('review of #2010: after an async failure a remount starts nothing; only Try again acquires again', async () => {
            const { workers } = install();
            const first = render(<FocusMeaningOptIn />);
            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: 'MEANING_MODEL_DOWNLOAD_FAILED' }); });
            first.unmount();
            render(<FocusMeaningOptIn />);
            expect(workers).toHaveLength(1);
            expect(workers.flatMap((w) => w.sent).filter((m) => m.type === 'load')).toHaveLength(1);
            expect(screen.getByTestId('focus-meaning-failed')).toBeInTheDocument();
            fireEvent.click(screen.getByTestId('focus-meaning-retry'));
            expect(workers).toHaveLength(2);
        });

        it('a browser that loaded it before uses the verified cache first; a cache miss then downloads once', async () => {
            const store = memoryStore();
            recordMeaningConsent(meaningConsentTerms(), 'earlier', store);
            const { workers } = install(store);
            render(<FocusMeaningOptIn />);
            expect(workers).toHaveLength(1);
            expect(workers[0].last('load').mode).toBe('cache-only');
            expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('Loading meaning-based detection…');

            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: MEANING_NOT_CACHED }); });
            const downloads = workers.flatMap((w) => w.sent).filter((m) => m.type === 'load' && m.mode === 'download');
            expect(downloads).toHaveLength(1);
        });

        it('review of #2010: a cache read that fails for a reason other than a miss stops at failed — no download until Try again', async () => {
            const store = memoryStore();
            recordMeaningConsent(meaningConsentTerms(), 'earlier', store);
            const { workers } = install(store);
            render(<FocusMeaningOptIn />);
            expect(workers[0].last('load').mode).toBe('cache-only');
            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: 'MEANING_MODEL_INTEGRITY_FAILED' }); });
            expect(screen.getByTestId('focus-meaning-failed')).toBeInTheDocument();
            expect(workers.flatMap((w) => w.sent).some((m) => m.type === 'load' && m.mode === 'download')).toBe(false);
            fireEvent.click(screen.getByTestId('focus-meaning-retry'));
            expect(workers.flatMap((w) => w.sent).filter((m) => m.type === 'load' && m.mode === 'download')).toHaveLength(1);
        });

        it('a cached hit is ready with no download at all', async () => {
            const store = memoryStore();
            recordMeaningConsent(meaningConsentTerms(), 'earlier', store);
            const { workers } = install(store);
            render(<FocusMeaningOptIn />);
            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'loaded', loadTimeMs: 1 }); });
            expect(screen.getByTestId('focus-meaning-ready')).toBeInTheDocument();
            expect(workers.flatMap((w) => w.sent).some((m) => m.type === 'load' && m.mode === 'download')).toBe(false);
        });

        it('set-up is idempotent: ready or already loading starts nothing new', async () => {
            const { matcher, workers } = install();
            render(<FocusMeaningOptIn />);
            await setUpMeaningDetection(matcher).catch(() => {});
            expect(workers).toHaveLength(1);
            await act(async () => { workers[0].emit({ id: workers[0].last('load').id, type: 'loaded', loadTimeMs: 1 }); });
            await setUpMeaningDetection(matcher);
            expect(workers.flatMap((w) => w.sent).filter((m) => m.type === 'load')).toHaveLength(1);
        });
    });
});
