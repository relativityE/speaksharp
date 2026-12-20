import { describe, expect, it, vi } from 'vitest';
import { collectModelAssetMilestones, createModelFetchObservation, modelAssetNetworkUse, trackModelAssets } from '../privateModelStartupMilestones';
import { sanitizePrivateTelemetryProps } from '../privateTelemetrySanitizer';

describe('Private model startup checkpoints', () => {
    it('isolates request, first response, and complete retrieval without counting duplicate or unrelated files', () => {
        let now = 0;
        const observed = collectModelAssetMilestones(2, () => now);
        let network: boolean | null = null;
        const track = trackModelAssets('v2', ['encoder', 'decoder'], () => network, observed.observe);
        const event = (file: string, status: string, name = 'v2') => track({ file, status, name });
        now = 5; event('encoder', 'initiate');
        now = 10; event('encoder', 'download');
        now = 15; event('encoder', 'done');
        now = 20; event('encoder', 'done'); event('runtime', 'done'); event('decoder', 'done', 'other');
        expect(observed.snapshot()).toMatchObject({
            model_assets_requested_ms: 5, model_first_response_ms: 10, model_assets_retrieved_ms: null,
            model_assets_completed_count: 1, model_asset_source: 'unknown',
        });
        network = true;
        now = 29; event('decoder', 'done');
        now = 80; event('decoder', 'done');
        expect(observed.snapshot()).toMatchObject({
            model_assets_retrieved_ms: 29, model_assets_completed_count: 2, model_asset_source: 'network_observed',
        });
    });

    it('does not confuse an unobservable or stale transfer with the browser cache', () => {
        const url = 'https://example.test/models/base/encoder';
        const entry = { name: url, startTime: 10, transferSize: 0, encodedBodySize: 1 };
        expect(modelAssetNetworkUse([], [url], 0)).toBeNull();
        expect(modelAssetNetworkUse([entry], [url], 11)).toBeNull();
        expect(modelAssetNetworkUse([{ ...entry, encodedBodySize: 0 }], [url], 0)).toBeNull();
        expect(modelAssetNetworkUse([entry, { ...entry, name: url + '-runtime', transferSize: 20 }], [url], 0)).toBe(false);
        expect(modelAssetNetworkUse([{ ...entry, transferSize: 20 }], [url, url + '-decoder'], 0)).toBe(true);
        expect(modelAssetNetworkUse([entry], [url, url + '-decoder'], 0)).toBeNull();
    });

    it('distinguishes an actual Cache Storage response from the host and proves a mixed load', async () => {
        const url = 'https://example.test/models/base/decoder';
        const fetchAsset = vi.fn<typeof fetch>(async () => new Response('ok'));
        const tracker = collectModelAssetMilestones(2);
        const record = createModelFetchObservation(fetchAsset, new Map([[url, 'decoder']]), 'https://example.test', vi.fn());
        let transferred: boolean | null = null;
        const observe = trackModelAssets('v2', ['encoder', 'decoder'], () => transferred, tracker.observe,
            (file) => !record.usedFetch(file));
        observe({ name: 'v2', file: 'encoder', status: 'initiate' });
        observe({ name: 'v2', file: 'encoder', status: 'download' });
        expect(tracker.snapshot().model_asset_source).toBe('cache_storage_observed');
        observe({ name: 'v2', file: 'encoder', status: 'done' });
        expect(fetchAsset).not.toHaveBeenCalled();
        await record.observedFetch('/models/base/decoder');
        observe({ name: 'v2', file: 'decoder', status: 'download' });
        transferred = true;
        observe({ name: 'v2', file: 'decoder', status: 'done' });
        expect(tracker.snapshot().model_asset_source).toBe('mixed_observed');
    });

    it('records HTTP denial separately from no response and leaves both fetch results unchanged', async () => {
        const url = '/models/base/encoder';
        const origin = 'https://example.test';
        const refused = new Response(null, { status: 403 });
        const lost = new TypeError('opaque browser failure');
        const fetchAsset = vi.fn<typeof fetch>().mockResolvedValueOnce(refused).mockRejectedValueOnce(lost)
            .mockResolvedValueOnce(new Response(null, { status: 503 }));
        const report = vi.fn();
        const record = createModelFetchObservation(fetchAsset, new Map([[origin + url, 'encoder']]), origin, report);
        expect(await record.observedFetch(url)).toBe(refused);
        await expect(record.observedFetch(url)).rejects.toBe(lost);
        await record.observedFetch('/unrelated');
        expect(report.mock.calls).toEqual([['access_denied'], ['no_http_response']]);
    });

    it('drops invalid values at the real Private send boundary', () => {
        expect(sanitizePrivateTelemetryProps({ model_asset_source: 'mixed_cache_observed' }))
            .toEqual({ model_asset_source: 'mixed_cache_observed' });
        expect(sanitizePrivateTelemetryProps({
            model_asset_source: 'https://example.test/secret',
            model_assets_requested_ms: 'raw error',
            model_assets_completed_count: -1,
            model_assets_expected_count: 7,
            model_assets_retrieved_ms: null,
        })).toEqual({ model_assets_expected_count: 7, model_assets_retrieved_ms: null });
    });
});
