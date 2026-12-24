/**
 * Private model setup activity: has the download really advanced, and has every model file arrived?
 *
 * The setup timer (TransformersJSEngine) gives a download a stall budget and model startup its own budget. Neither
 * question can be answered from the progress PERCENT: without every file's size the aggregate counts only files that have started, so a small
 * file that completes before the large model files begin reads 100%, and the monotonic guard then suppresses every
 * later percent (createProgressAggregator). This tracker answers both from per-file events instead:
 * - Activity is REAL progress only: an expected file starting, its loaded byte count increasing, or it finishing.
 *   A repeated, unchanged byte count is not activity, so a stuck download still trips the stall budget.
 * - The download is finished only when EVERY expected model file is done. No file in flight is not proof: there can
 *   be a gap between one file finishing and the next starting. Without an expected list it never claims completion,
 *   and model startup then begins only when the worker reports the model loaded.
 *
 * Returns what to post, or `null` to skip. Activity is reported at most once per interval, except that the arrival
 * of the last expected file is reported at once.
 */

export const SETUP_ACTIVITY_MIN_INTERVAL_MS = 1_000;

export interface SetupActivityEvent {
    status?: string;
    file?: string;
    loaded?: number;
    total?: number;
}

export type SetupActivityTracker = (event: SetupActivityEvent) => { downloading: boolean } | null;

const DOWNLOADING_STATUSES = new Set(['initiate', 'download', 'progress']);

export function createSetupActivityTracker(now: () => number, expectedFiles?: readonly string[]): SetupActivityTracker {
    const expected = expectedFiles && expectedFiles.length > 0 ? new Set(expectedFiles) : null;
    const started = new Set<string>();
    const done = new Set<string>();
    const loadedBytes = new Map<string, number>();
    let lastDownloading: boolean | null = null;
    let lastPostedAt = Number.NEGATIVE_INFINITY;

    return (event) => {
        const file = event.file;
        if (!file || (expected && !expected.has(file))) return null;
        let advanced = false;
        if (event.status === 'done') {
            if (!done.has(file)) { done.add(file); advanced = true; }
        } else if (event.status && DOWNLOADING_STATUSES.has(event.status)) {
            if (!started.has(file)) { started.add(file); advanced = true; }
            if (typeof event.loaded === 'number' && event.loaded > (loadedBytes.get(file) ?? 0)) {
                loadedBytes.set(file, event.loaded);
                advanced = true;
            }
        }
        if (!advanced) return null;
        const downloading = expected ? Array.from(expected).some((name) => !done.has(name)) : true;
        const at = now();
        if (downloading === lastDownloading && at - lastPostedAt < SETUP_ACTIVITY_MIN_INTERVAL_MS) return null;
        lastDownloading = downloading;
        lastPostedAt = at;
        return { downloading };
    };
}
