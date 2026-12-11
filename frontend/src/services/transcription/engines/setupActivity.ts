/**
 * Private model setup activity: is any model file still downloading?
 *
 * The setup timer (TransformersJSEngine) gives a download a stall budget and model startup its own budget, so it
 * must know which phase setup is in. The progress PERCENT cannot tell it: the aggregate counts only files that have
 * started, so a small file that completes before the large model files begin reads 100%, and the monotonic guard
 * then suppresses every later percent (createProgressAggregator). Per-file state can: a file is downloading from
 * its first `initiate`/`download`/`progress` event until its `done`.
 *
 * Returns what to post, or `null` to skip. A change of state is reported at once; an unchanged state at most once
 * per interval, so a long download keeps the stall timer alive without flooding the main thread.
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

export function createSetupActivityTracker(now: () => number): SetupActivityTracker {
    const inFlight = new Set<string>();
    let lastDownloading: boolean | null = null;
    let lastPostedAt = Number.NEGATIVE_INFINITY;

    return (event) => {
        if (event.file) {
            if (event.status === 'done') inFlight.delete(event.file);
            else if (event.status && DOWNLOADING_STATUSES.has(event.status)) inFlight.add(event.file);
        }
        const downloading = inFlight.size > 0;
        const at = now();
        if (downloading === lastDownloading && at - lastPostedAt < SETUP_ACTIVITY_MIN_INTERVAL_MS) return null;
        lastDownloading = downloading;
        lastPostedAt = at;
        return { downloading };
    };
}
