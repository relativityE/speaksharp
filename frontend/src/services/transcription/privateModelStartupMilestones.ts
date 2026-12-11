// Worker observations stay on one acquisition. File names never leave the worker as observations.
export type ModelAssetSource = 'network_observed' | 'http_cache_observed' | 'cache_storage_observed'
    | 'mixed_cache_observed' | 'mixed_observed' | 'unknown';
export type ModelFetchFailure = 'access_denied' | 'not_found' | 'host_error' | 'http_error' | 'no_http_response';
export interface ModelAssetCheckpoint {
    stage: 'requested' | 'response' | 'body' | 'fetch_failed';
    failure?: ModelFetchFailure;
    completed: number;
    source: ModelAssetSource;
}

export const MODEL_ASSET_ELAPSED_MAX_MS = 86_400_000;
export const MODEL_ASSET_COUNT_MAX = 100;

// Resource Timing records finished transfers. An absent entry (including Cache Storage reads)
// is not proof that the network was unused. Match only the pinned model URLs, not the WASM runtime.
export function modelAssetNetworkUse(
    entries: readonly Pick<PerformanceResourceTiming, 'name' | 'startTime' | 'transferSize' | 'encodedBodySize'>[],
    urls: readonly string[],
    started: number,
): boolean | null {
    const expected = new Set(urls);
    const timedCache = new Set<string>();
    let opaque = false;
    for (const entry of entries) {
        const name = entry.name.split(/[?#]/, 1)[0];
        if (entry.startTime < started || !name || !expected.has(name)) continue;
        if (entry.transferSize > 0) return true;
        if (entry.transferSize === 0 && entry.encodedBodySize > 0) timedCache.add(name);
        else opaque = true;
    }
    return !opaque && expected.size > 0 && timedCache.size === expected.size ? false : null;
}

/**
 * Observe only the exact pinned model requests, without changing fetch inputs or reading bodies.
 * Xenova's browser worker reads Cache Storage first. Its first response callback without a
 * corresponding fetch for that file therefore records an actual Cache Storage read, not a probe.
 */
export function createModelFetchObservation(
    fetchAsset: typeof fetch,
    assets: ReadonlyMap<string, string>,
    origin: string,
    onFailure: (reason: ModelFetchFailure) => void,
) {
    const fetched = new Set<string>();
    const reportFailure = (reason: ModelFetchFailure) => {
        try { onFailure(reason); } catch { /* An observation must not affect fetch. */ }
    };
    const observedFetch: typeof fetch = async (input, init) => {
        let file: string | undefined;
        try {
            const url = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input), origin);
            file = assets.get(url.href);
        } catch { /* Let the browser give its original failure for an invalid request. */ }
        if (!file) return fetchAsset(input, init);
        fetched.add(file);
        let response: Response;
        try {
            response = await fetchAsset(input, init);
        } catch (err) {
            reportFailure('no_http_response');
            throw err;
        }
        if (!response.ok) {
            const code = response.status;
            reportFailure(code === 401 || code === 403 ? 'access_denied' : code === 404 ? 'not_found'
                : code >= 500 ? 'host_error' : code === 0 ? 'no_http_response' : 'http_error');
        }
        return response;
    };
    return { observedFetch, usedFetch: (file: string) => fetched.has(file) };
}

export function trackModelAssets(
    model: string,
    files: readonly string[],
    observeNetwork: (file: string) => boolean | null,
    report: (checkpoint: ModelAssetCheckpoint) => void,
    servedFromCacheStorage?: (file: string) => boolean,
) {
    const expected = new Set(files);
    const completed = new Set<string>();
    let requested = false;
    let response = false;
    let networkObserved = false;
    let httpCacheObserved = false;
    let cacheStorageObserved = false;
    const sourceFor = (): ModelAssetSource => {
        if (networkObserved) return cacheStorageObserved || httpCacheObserved ? 'mixed_observed' : 'network_observed';
        if (cacheStorageObserved && httpCacheObserved) return 'mixed_cache_observed';
        if (cacheStorageObserved) return 'cache_storage_observed';
        return httpCacheObserved ? 'http_cache_observed' : 'unknown';
    };
    return (event: { name?: string; file?: string; status?: string }) => {
        if (event.name !== model || !event.file || !expected.has(event.file)) return;
        if (event.status === 'initiate' && !requested) {
            requested = true;
            report({ stage: 'requested', completed: 0, source: 'unknown' });
        } else if (event.status === 'download' && requested) {
            // Xenova calls this "download" for both cached and fetched responses.
            const cache = servedFromCacheStorage?.(event.file) === true;
            if (!response || (cache && !cacheStorageObserved)) {
                response = true;
                cacheStorageObserved ||= cache;
                report({ stage: 'response', completed: completed.size, source: sourceFor() });
            }
        } else if (event.status === 'done' && response && !completed.has(event.file)) {
            completed.add(event.file);
            if (servedFromCacheStorage?.(event.file) !== true) {
                try {
                    const observed = observeNetwork(event.file);
                    networkObserved ||= observed === true;
                    httpCacheObserved ||= observed === false;
                } catch { /* Timing can be unavailable. */ }
            }
            report({ stage: 'body', completed: completed.size, source: sourceFor() });
        }
    };
}

export function collectModelAssetMilestones(expected: number, now: () => number = () => performance.now()) {
    const started = now();
    let requested: number | null = null;
    let response: number | null = null;
    let retrieved: number | null = null;
    let completed = 0;
    let source: ModelAssetSource = 'unknown';
    let fetchFailure: ModelFetchFailure | null = null;

    return {
        observe(checkpoint: ModelAssetCheckpoint) {
            const elapsed = Math.round(now() - started);
            if (checkpoint.stage === 'requested' && requested === null) requested = elapsed;
            if (checkpoint.stage === 'fetch_failed' && checkpoint.failure && requested !== null) {
                // A concrete HTTP denial is stronger than an earlier opaque transport failure.
                if (!fetchFailure || checkpoint.failure === 'access_denied') fetchFailure = checkpoint.failure;
                return;
            }
            if (checkpoint.stage === 'response' && requested !== null) {
                response ??= elapsed;
                if (checkpoint.source !== 'unknown') source = checkpoint.source;
            }
            if (checkpoint.stage === 'body' && response !== null && Number.isInteger(checkpoint.completed)
                && checkpoint.completed > completed && checkpoint.completed <= expected) {
                completed = checkpoint.completed;
                if (checkpoint.source !== 'unknown') source = checkpoint.source;
                if (completed === expected) {
                    retrieved = elapsed;
                }
            }
        },
        snapshot() {
            return {
                model_assets_requested_ms: requested,
                model_first_response_ms: response,
                model_assets_retrieved_ms: retrieved,
                model_assets_completed_count: completed,
                model_assets_expected_count: expected,
                model_asset_source: source,
                model_fetch_failure: fetchFailure,
            };
        },
    };
}

export type ModelAssetMilestones = ReturnType<ReturnType<typeof collectModelAssetMilestones>['snapshot']> & { init_sequence: number };
