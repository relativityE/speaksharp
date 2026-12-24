// @vitest-environment jsdom
/**
 * #11 (PO, Dec 23) — a cache warm-up must not say "Downloading". Every product switch re-runs the Private warm-up,
 * which publishes `loading` for a few seconds while the model loads FROM THIS DEVICE, and the mic card labelled every
 * `loading` "Downloading private transcription…". The service is the only party that knows whether the load downloads:
 * the availability probe just before it found the model missing (CACHE_MISS). So it publishes that source with
 * `loading`, and only then may a presentation say "Downloading".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { Result } from '../modes/types';
import { pageModelLoadSource, pageModelStatus, resetPageModelStatusForTests } from '../pageModelStatus';
import type { NavigateFunction } from 'react-router-dom';

vi.mock('../STTStrategyFactory');
vi.mock('@/lib/toast', () => ({
    toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

const CACHE_MISS = { isAvailable: false, reason: 'CACHE_MISS', message: 'Private model unavailable at first-use.', sizeMB: 80 };

describe('#11 — the page knows whether a loading Private model is downloading', () => {
    let release: () => void;
    let checkAvailability: ReturnType<typeof vi.fn>;

    const makeService = () => new TranscriptionService({
        onTranscriptUpdate: vi.fn(),
        onModelLoadProgress: vi.fn(),
        onReady: vi.fn(),
        onStatusChange: vi.fn(),
        session: null,
        navigate: vi.fn() as unknown as NavigateFunction,
        getAssemblyAIToken: vi.fn(),
    });
    const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

    beforeEach(() => {
        vi.clearAllMocks();
        resetPageModelStatusForTests();
        checkAvailability = vi.fn().mockResolvedValue({ isAvailable: true });
        vi.mocked(STTStrategyFactory.create).mockReturnValue({
            checkAvailability,
            // Each init stays pending until the test releases it, so the `loading` state can be read while it lasts.
            init: vi.fn().mockImplementation(() => new Promise((resolve) => { release = () => resolve(Result.ok(undefined)); })),
            start: vi.fn().mockResolvedValue(undefined),
            stop: vi.fn().mockResolvedValue(undefined),
            terminate: vi.fn().mockResolvedValue(undefined),
            getEngineType: vi.fn().mockReturnValue('mock'),
        } as unknown as ReturnType<typeof STTStrategyFactory.create>);
    });
    afterEach(() => resetPageModelStatusForTests());

    it('RED: a warm-up that loads a cached model is `loading` with NO download source', async () => {
        const service = makeService();
        const warm = service.warmUp('private');
        await settle();
        expect(pageModelStatus(), 'the warm-up is a loading model').toBe('loading');
        expect(pageModelLoadSource(), 'a cache load is never a download').toBeNull();
        release();
        await warm;
        await settle();
        expect(pageModelStatus()).toBe('ready');
        expect(pageModelLoadSource()).toBeNull();
    });

    it('a load the probe found missing (CACHE_MISS) is published as a download, and the source ends with it', async () => {
        checkAvailability.mockResolvedValue(CACHE_MISS);
        const service = makeService();
        await service.warmUp('private');
        await settle();
        expect(pageModelStatus(), 'the background pulse stops at the cold gate').toBe('download-required');
        expect(pageModelLoadSource()).toBeNull();

        const download = service.initiateDownload('private');
        await settle();
        expect(pageModelStatus()).toBe('loading');
        expect(pageModelLoadSource(), 'only this load is a real download').toBe('download');
        release();
        await download;
        await settle();
        expect(pageModelStatus()).toBe('ready');
        expect(pageModelLoadSource(), 'the source never outlives its load').toBeNull();
    });

    it('control: after a download, the next load from the now-cached model is not a download again', async () => {
        checkAvailability.mockResolvedValue(CACHE_MISS);
        const service = makeService();
        await service.warmUp('private');
        const download = service.initiateDownload('private');
        await settle();
        release();
        await download;
        await settle();

        checkAvailability.mockResolvedValue({ isAvailable: true });
        const reload = service.initiateDownload('private');
        await settle();
        expect(pageModelStatus()).toBe('loading');
        expect(pageModelLoadSource(), 'a stale download source would relabel a cache load').toBeNull();
        release();
        await reload;
    });
});
