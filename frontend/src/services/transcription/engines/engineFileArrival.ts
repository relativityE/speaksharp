/**
 * The engine file (the ONNX runtime's `ort-wasm*.wasm`) that runs the on-device models. The library fetches it itself while it
 * opens the first model file and reports no progress for it, so the download bar could read 100% while it was still on its way.
 * PO 2026-12-26: 100% means every needed file has arrived.
 *
 * The browser's own record of finished downloads says when it arrived. The response itself is never read, copied or wrapped, so
 * the library still compiles it as it streams in and the browser can still reuse its compiled copy.
 */
import type { ProgressEvent } from './progressAggregator';

/** The engine file's key among a model's expected files. */
export const ENGINE_FILE = 'ort-wasm';
/** Its size unpacked: the variant an isolated page uses. The other variants are within a tenth of it (bound to the package by test). */
export const ENGINE_FILE_BYTES = 9_960_821;

/** A model's expected files with the engine file added. Without every model file's size there is no list to add it to. */
export const withEngineFile = (setupFileBytes?: Readonly<Record<string, number>>): Record<string, number> | undefined =>
    setupFileBytes && Object.keys(setupFileBytes).length > 0 ? { ...setupFileBytes, [ENGINE_FILE]: ENGINE_FILE_BYTES } : undefined;

/** The variant the runtime fetches: it is chosen by thread count (a browser without SIMD gets another, which then counts at `loaded()`). */
const engineFileName = (threads: number | null): string => (threads !== null && threads > 1 ? 'ort-wasm-simd-threaded.wasm' : 'ort-wasm-simd.wasm');

/**
 * Reports the engine file as done, once, when THIS load's own download of it is confirmed as received. An earlier try's record,
 * another variant or an ending the browser does not name proves nothing, and then `loaded()` decides: a model that has opened is
 * certain proof that the engine is here. `stop()` ends the watch; a stopped watch reports nothing.
 */
export function watchEngineFile(directory: string, threads: number | null, report: (event: ProgressEvent) => void): { loaded: () => void; stop: () => void } {
    let over = false;
    let observer: PerformanceObserver | null = null;
    const stop = () => { over = true; observer?.disconnect(); };
    const loaded = () => {
        if (over) return;
        stop();
        report({ status: 'done', file: ENGINE_FILE });
    };
    try {
        const from = performance.now();
        const wanted = `${new URL(directory, globalThis.location.href).href}${engineFileName(threads)}`;
        observer = new PerformanceObserver((list) => {
            if ((list.getEntries() as PerformanceResourceTiming[]).some((entry) => entry.name === wanted && entry.startTime >= from && entry.responseStatus === 200)) loaded();
        });
        observer.observe({ type: 'resource' });
    } catch {
        // No such record in this browser: the file counts once the model has opened.
    }
    return { loaded, stop };
}
