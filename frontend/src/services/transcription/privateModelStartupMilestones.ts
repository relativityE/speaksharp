// Worker observations stay on one acquisition. File names never leave the worker as observations.
export type ModelAssetSource = 'network_observed' | 'http_cache_observed' | 'unknown';
export interface ModelAssetCheckpoint {
    stage: 'requested' | 'response' | 'body';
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

export function trackModelAssets(
    model: string,
    files: readonly string[],
    observeNetwork: () => boolean | null,
    report: (checkpoint: ModelAssetCheckpoint) => void,
) {
    const expected = new Set(files);
    const completed = new Set<string>();
    let requested = false;
    let response = false;
    let networkObserved = false;
    return (event: { name?: string; file?: string; status?: string }) => {
        if (event.name !== model || !event.file || !expected.has(event.file)) return;
        if (event.status === 'initiate' && !requested) {
            requested = true;
            report({ stage: 'requested', completed: 0, source: 'unknown' });
        } else if (event.status === 'download' && requested && !response) {
            // Xenova calls this "download" for both cached and fetched responses.
            response = true;
            report({ stage: 'response', completed: 0, source: 'unknown' });
        } else if (event.status === 'done' && response && !completed.has(event.file)) {
            completed.add(event.file);
            let observed: boolean | null = null;
            try { observed = observeNetwork(); } catch { /* Timing can be unavailable. */ }
            networkObserved ||= observed === true;
            const source = networkObserved ? 'network_observed'
                : observed === false && completed.size === expected.size ? 'http_cache_observed'
                    : 'unknown';
            report({ stage: 'body', completed: completed.size, source });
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

    return {
        observe(checkpoint: ModelAssetCheckpoint) {
            const elapsed = Math.round(now() - started);
            if (checkpoint.stage === 'requested' && requested === null) requested = elapsed;
            if (checkpoint.stage === 'response' && requested !== null && response === null) response = elapsed;
            if (checkpoint.stage === 'body' && response !== null && Number.isInteger(checkpoint.completed)
                && checkpoint.completed > completed && checkpoint.completed <= expected) {
                completed = checkpoint.completed;
                if (checkpoint.source === 'network_observed') source = checkpoint.source;
                if (completed === expected) {
                    retrieved = elapsed;
                    if (source === 'unknown' && checkpoint.source === 'http_cache_observed') source = checkpoint.source;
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
            };
        },
    };
}

export type ModelAssetMilestones = ReturnType<ReturnType<typeof collectModelAssetMilestones>['snapshot']> & { init_sequence: number };
