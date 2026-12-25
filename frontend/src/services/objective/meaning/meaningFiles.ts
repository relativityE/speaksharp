/**
 * One pinned meaning-model file: fetched, verified, and kept in the meaning cache. Used by the worker that loads the model and
 * by the page that fetches the files ahead of it, so both accept the same bytes and store them the same way. No model code.
 */
import type { MeaningResponsePin } from './meaningAssetPins';

/** A load or fetch that receives nothing for this long has stopped: it fails and can be retried, never waited on without end. */
export const MEANING_LOAD_STALL_MS = 120_000;
/**
 * While bytes keep arriving but the whole percent has not moved (on a slow line 1% of the model can take minutes), the worker says
 * so at most this often. It keeps the stall allowance above from running out on a download that is still going; it moves no bar.
 * Bytes the throttle holds back are said once when it allows, so the allowance runs from the last real bytes or up to this much
 * after them: a download that then receives nothing ends as stalled between 120 s and 135 s after its last bytes.
 */
export const MEANING_RECEIVING_EVERY_MS = 15_000;

const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function verified(bytes: ArrayBuffer, pin: MeaningResponsePin): Promise<boolean> {
    if (bytes.byteLength !== pin.bytes) return false;
    return hex(await crypto.subtle.digest('SHA-256', bytes)) === pin.sha256;
}

/** Percent of the pinned total, rounded down. 100 only once every file is verified and kept: bytes still arriving stop at 99. */
export function filesPercent(kept: number, arriving: number, total: number): number {
    if (total <= 0) return 100;
    return Math.min(arriving > 0 ? 99 : 100, Math.floor(((kept + arriving) / total) * 100));
}

/** The file's verified bytes from the cache, or null when it is missing. A corrupt entry is deleted and counts as missing. */
export async function readKeptFile(cache: Cache, pin: MeaningResponsePin): Promise<ArrayBuffer | null> {
    const cached = await cache.match(pin.url);
    if (!cached) return null;
    const bytes = await cached.arrayBuffer();
    if (await verified(bytes, pin)) return bytes;
    await cache.delete(pin.url);
    return null;
}

/** For an attempt that was given up while something it awaited was still pending. */
export function stopIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error('MEANING_MODEL_LOAD_STALLED');
}

/** The browser has no room to keep the files. A take can still use them this visit; the next visit downloads them again. */
export const MEANING_STORAGE_FULL = 'MEANING_MODEL_STORAGE_FULL';

const outOfSpace = (cause: unknown): boolean => (cause as { name?: unknown } | null)?.name === 'QuotaExceededError';

/**
 * Stream one pinned file, reporting bytes as they arrive, and keep it only once it is verified. `kept` is false when the browser had
 * no room for it: the bytes are verified all the same. Any other failure to keep it is a failure.
 */
export async function downloadFile(
    cache: Cache, pin: MeaningResponsePin, onBytes: (received: number) => void, signal?: AbortSignal,
): Promise<{ bytes: ArrayBuffer; kept: boolean }> {
    const response = await fetch(pin.url, { credentials: 'same-origin', ...(signal ? { signal } : {}) });
    if (!response.ok || !response.body) throw new Error('MEANING_MODEL_DOWNLOAD_FAILED');
    const reader = response.body.getReader();
    const out = new Uint8Array(pin.bytes);
    const stopReading = () => { void reader.cancel().catch(() => {}); }; // nobody will read the rest: stop receiving it
    signal?.addEventListener('abort', stopReading, { once: true });
    try {
        let received = 0;
        for (;;) {
            stopIfAborted(signal);
            const { done, value } = await reader.read();
            stopIfAborted(signal);
            if (done) break;
            if (received + value.byteLength > pin.bytes) throw new Error('MEANING_MODEL_INTEGRITY_FAILED');
            out.set(value, received);
            received += value.byteLength;
            onBytes(received);
        }
        if (received !== pin.bytes || !(await verified(out.buffer, pin))) throw new Error('MEANING_MODEL_INTEGRITY_FAILED');
        stopIfAborted(signal);
    } catch (cause) {
        stopReading();
        throw cause;
    } finally {
        signal?.removeEventListener('abort', stopReading);
    }
    try {
        await cache.put(pin.url, new Response(out.buffer.slice(0), {
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(pin.bytes) },
        }));
    } catch (cause) {
        if (!outOfSpace(cause)) throw cause;
        return { bytes: out.buffer, kept: false };
    }
    return { bytes: out.buffer, kept: true };
}
