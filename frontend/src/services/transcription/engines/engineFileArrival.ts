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

/**
 * Reports the engine file as done, once, when its download ends. `loaded()` is for a model that has opened: the engine is
 * certainly here, even where the browser recorded nothing. `stop()` ends the watch; a stopped watch reports nothing.
 */
export function watchEngineFile(directory: string, report: (event: ProgressEvent) => void): { loaded: () => void; stop: () => void } {
    let over = false;
    let observer: PerformanceObserver | null = null;
    const stop = () => { over = true; observer?.disconnect(); };
    const loaded = () => {
        if (over) return;
        stop();
        report({ status: 'done', file: ENGINE_FILE });
    };
    try {
        const prefix = `${new URL(directory, globalThis.location.href).href}ort-wasm`;
        observer = new PerformanceObserver((list) => {
            const arrived = (list.getEntries() as PerformanceResourceTiming[]).some(({ name, responseStatus }) =>
                name.startsWith(prefix) && /\.wasm(?:[?#]|$)/.test(name) && (!responseStatus || (responseStatus >= 200 && responseStatus < 400)));
            if (arrived) loaded();
        });
        observer.observe({ type: 'resource', buffered: true });
    } catch {
        // No such record in this browser: the file counts once the model has opened.
    }
    return { loaded, stop };
}
