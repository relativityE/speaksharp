/**
 * Fetch the meaning model's files while the person is in Open Mic, so that a first visit to Focus Points downloads nothing.
 *
 * PO 2026-12-24: "Meaning model should download when STT model downloads … both cached for reuse", and "moving from open mic
 * download to focus points caused a new download instead of using cache". The page calls this once the speech model is ready.
 * It puts any missing file in the meaning cache and nothing more: no worker, no model in memory, and Open Mic never waits for
 * it or hears of its failure. Focus Points opened meanwhile joins this fetch (`MeaningMatcher.follow`) instead of starting
 * another. One attempt a page load; after a failure, Focus Points fetches what is missing and has its own Try again.
 * Where there is no room to keep the files, fetching them ahead is no use: it stops, and Focus Points downloads them for the visit.
 *
 * A file already in the cache is only found here, not read, so that a page load with everything in place reads none of it. It
 * may be corrupt, so it counts for nothing in the progress: the worker checks every file before use, and only then does the bar
 * reach 100%.
 */
import logger from '@/lib/logger';
import { MEANING_MODEL_CACHE, meaningModelResponsePins } from './meaningAssetPins';
import { downloadFile, filesPercent, MEANING_LOAD_STALL_MS, MEANING_STORAGE_FULL, stopIfAborted } from './meaningFiles';
import { keepMeaningReceipt } from './meaningModelConsent';
import { meaningStatus } from './meaningReadiness';

export interface MeaningFilesFetch {
    /** Bytes this fetch has downloaded over the pinned total. 100 only when it downloaded, checked and kept every file. */
    pct(): number;
    /** True while nothing has been requested: every file so far was already here. */
    fromCache(): boolean;
    subscribe(listener: () => void): () => void;
    /** Never rejects: null once every file is kept, otherwise the failure's code. */
    done: Promise<string | null>;
}

let underWay: MeaningFilesFetch | null = null;
let attempted = false;

export const meaningFilesUnderWay = (): MeaningFilesFetch | null => underWay;

export function fetchMeaningFiles(): void {
    // Once Focus Points has asked for the model, its own load owns the files.
    const kind = meaningStatus()?.kind;
    if (attempted || (kind !== undefined && kind !== 'absent' && kind !== 'consented')) return;
    attempted = true;
    const listeners = new Set<() => void>();
    let pct = 0;
    let fromCache = true;
    const done = keepMissingFiles((next) => {
        if (next <= pct && !fromCache) return;
        pct = Math.max(pct, next);
        fromCache = false;
        listeners.forEach((l) => l());
    })
        .then(() => null, (cause: unknown) => {
            const message = cause instanceof Error ? cause.message : '';
            const code = message.startsWith('MEANING_') ? message.split(':')[0] : 'MEANING_MODEL_DOWNLOAD_FAILED';
            logger.warn({ code }, '[MeaningFiles] the files were not all fetched; Focus Points fetches the rest');
            return code;
        })
        .finally(() => { if (underWay === files) underWay = null; });
    const files: MeaningFilesFetch = { pct: () => pct, fromCache: () => fromCache, subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; }, done };
    underWay = files;
}

/** Whether the browser says it has room for this many more bytes. True when it does not say: keeping the file then decides. */
async function hasRoomFor(bytes: number): Promise<boolean> {
    try {
        const { quota, usage } = await navigator.storage.estimate();
        return quota === undefined || usage === undefined || quota - usage >= bytes;
    } catch {
        return true;
    }
}

/** `onDownload` hears of downloads only: first as one starts, then as its bytes arrive and it is kept. */
async function keepMissingFiles(onDownload: (pct: number) => void): Promise<void> {
    if (typeof caches === 'undefined') throw new Error('MEANING_MODEL_CACHE_UNAVAILABLE');
    // Without a receipt the files could not be used from the cache later. This one says the app prepared them by itself.
    keepMeaningReceipt('open-mic-background', new Date().toISOString());
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (error: Error) => void = () => {};
    const stalled = new Promise<never>((_, reject) => { stop = reject; });
    const watch = () => {
        if (abort.signal.aborted) return; // an attempt already given up never starts the clock again
        clearTimeout(timer);
        timer = setTimeout(() => { stop(new Error('MEANING_MODEL_LOAD_STALLED')); abort.abort(); }, MEANING_LOAD_STALL_MS);
    };
    const pins = meaningModelResponsePins(window.location.origin);
    const total = pins.reduce((sum, p) => sum + p.bytes, 0);
    const run = async () => {
        const cache = await caches.open(MEANING_MODEL_CACHE);
        stopIfAborted(abort.signal);
        let downloaded = 0;
        const report = (arriving: number) => { watch(); onDownload(filesPercent(downloaded, arriving, total)); };
        for (const pin of pins) {
            const present = await cache.match(pin.url);
            stopIfAborted(abort.signal);
            watch();
            if (present) continue;
            if (!(await hasRoomFor(pin.bytes))) throw new Error(MEANING_STORAGE_FULL);
            stopIfAborted(abort.signal);
            report(0);
            if (!(await downloadFile(cache, pin, report, abort.signal)).kept) throw new Error(MEANING_STORAGE_FULL);
            stopIfAborted(abort.signal);
            downloaded += pin.bytes;
            report(0);
        }
    };
    watch();
    try {
        await Promise.race([run(), stalled]);
    } finally {
        clearTimeout(timer);
        abort.abort(); // whatever a failed attempt still awaits ends there
    }
}

/** Test seam: a new page load. */
export function resetMeaningFilesForTests(): void {
    underWay = null;
    attempted = false;
}
