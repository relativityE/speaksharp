/**
 * Focus Points meaning model worker (default-off; see `config/focusMeaningMatcher.ts`).
 *
 * Mirrors the Private STT v2 loader (`transcription/engines/transformers-js.worker.ts`):
 *   - `@xenova/transformers` is imported DYNAMICALLY here, inside the worker, so it never enters the main bundle;
 *   - models load from our own origin (`/models/`) with remote loading OFF;
 *   - the ORT WASM runtime comes from our own origin (`transformersV2WasmAssets.ts`) with the shared thread policy.
 *
 * Acquisition is done here rather than by the library so that (a) progress is TRUTHFUL — bytes received over the
 * pinned total, not the library's per-file callbacks — and (b) every byte is verified against its sha256 and
 * length BEFORE it is cached or handed to the runtime. The library then reads the verified bytes from memory via
 * a scoped fetch guard; any other request under the model's directory is refused.
 *
 * Nothing here posts transcript text anywhere: inputs arrive by postMessage and only scores go back.
 */
import { computeWasmThreadCount, getHardwareThreads, isCrossOriginIsolated } from '../../transcription/utils/wasmThreads';
import { TRANSFORMERS_V2_WASM_PATH_PREFIX } from '../../transcription/engines/transformersV2WasmAssets';
import { MEANING_MODEL_CACHE, type MeaningResponsePin } from './meaningAssetPins';
import { downloadFile, filesPercent, MEANING_RECEIVING_EVERY_MS, readKeptFile } from './meaningFiles';
import { MEANING_NOT_CACHED, type MeaningLoadMode, type MeaningWorkerRequest, type MeaningWorkerResponse } from './meaningWorkerProtocol';

type Tokenizer = (text: string, options: Record<string, unknown>) => Promise<Record<string, unknown>>;
type SequenceClassifier = ((inputs: Record<string, unknown>) => Promise<{ logits: { data: ArrayLike<number> } }>) & {
    config: { id2label?: Record<string, string> };
};

let tokenizer: Tokenizer | null = null;
let classifier: SequenceClassifier | null = null;
let entailIndex = -1;
let contradictIndex = -1;
/** One inference at a time; a timed-out caller's last question still finishes before the next starts. */
let queue: Promise<unknown> = Promise.resolve();

function post(response: MeaningWorkerResponse): void {
    self.postMessage(response);
}

/**
 * Every pinned file, verified, as bytes in memory. Cached files are re-verified (a corrupt entry is deleted and,
 * in `download` mode, fetched again); missing files are fetched only in `download` mode. A file the browser has no room to keep is
 * still used for this load (`allKept` is then false).
 */
async function acquire(id: number, mode: MeaningLoadMode, pins: MeaningResponsePin[]): Promise<{ files: Map<string, ArrayBuffer>; allKept: boolean }> {
    if (typeof caches === 'undefined') throw new Error('MEANING_MODEL_CACHE_UNAVAILABLE');
    const cache = await caches.open(MEANING_MODEL_CACHE);
    const total = pins.reduce((sum, p) => sum + p.bytes, 0);
    let done = 0;
    let lastPct = -1;
    let lastSaid = Date.now();
    let lastBytes = 0;
    let downloading = false;
    let allKept = true;
    // A grown total the throttle held back. It is said once, when the throttle allows, unless a post says it sooner. So a burst of
    // bytes is never lost to the throttle, and the page's allowance runs from the last real bytes, or at most 15 s after them.
    let held: ReturnType<typeof setTimeout> | undefined;
    const sayReceiving = () => { clearTimeout(held); held = undefined; lastSaid = Date.now(); post({ id, type: 'receiving', bytes: lastBytes }); };
    const report = (arriving: number, startsDownload = false) => {
        const pct = Math.min(filesPercent(done, arriving, total), allKept ? 100 : 99); // 100 only when every file is kept
        if (pct > lastPct || startsDownload) {
            lastPct = pct; lastSaid = Date.now(); clearTimeout(held); held = undefined;
            post({ id, type: 'progress', pct, downloading });
        }
    };
    // Each read of a file being downloaded: a new percent when there is one, otherwise, only when the received total has grown, a
    // throttled word that bytes are still coming. An empty read, or none at all, says nothing, so a real stall still runs out.
    const received = (arriving: number) => {
        const before = lastPct;
        report(arriving);
        const bytes = done + arriving;
        if (bytes <= lastBytes) return;
        lastBytes = bytes;
        if (lastPct !== before) return;
        const wait = MEANING_RECEIVING_EVERY_MS - (Date.now() - lastSaid);
        if (wait <= 0) sayReceiving();
        else held ??= setTimeout(sayReceiving, wait);
    };
    try {
        const files = new Map<string, ArrayBuffer>();
        for (const pin of pins) {
            const kept = await readKeptFile(cache, pin);
            if (!kept && mode === 'cache-only') throw new Error(MEANING_NOT_CACHED);
            if (!kept && !downloading) { downloading = true; report(0, true); }
            const file = kept ? { bytes: kept, kept: true } : await downloadFile(cache, pin, received);
            allKept &&= file.kept;
            files.set(pin.url, file.bytes);
            done += pin.bytes;
            report(0);
        }
        return { files, allKept };
    } finally {
        // The load's files are acquired, or it failed: nothing it held back is said after that.
        clearTimeout(held);
        held = undefined;
    }
}

/** Serve the model directory from verified memory only; leave every other request (e.g. ORT wasm) alone. */
function installScopedFetch(files: Map<string, ArrayBuffer>, scope: string): () => void {
    const upstream = globalThis.fetch;
    const guarded: typeof fetch = async (input, init) => {
        const raw = input instanceof Request ? input.url : input.toString();
        const url = new URL(raw, self.location.href).href;
        if (!url.startsWith(scope)) return upstream(input, init);
        const bytes = files.get(url);
        if (!bytes) throw new Error('MEANING_MODEL_UNPINNED_REQUEST');
        return new Response(bytes.slice(0), {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
        });
    };
    globalThis.fetch = guarded;
    return () => { if (globalThis.fetch === guarded) globalThis.fetch = upstream; };
}

async function load(request: Extract<MeaningWorkerRequest, { type: 'load' }>): Promise<void> {
    if (tokenizer && classifier) {
        post({ id: request.id, type: 'loaded', loadTimeMs: 0 });
        return;
    }
    const start = performance.now();
    const { files, allKept } = await acquire(request.id, request.mode, request.pins);

    const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import('@xenova/transformers');
    env.allowLocalModels = true;
    env.localModelPath = '/models/';
    env.allowRemoteModels = false;
    // The verified bytes come from our own cache; the library must not keep a second, unverified copy.
    env.useBrowserCache = false;
    try {
        const wasm = env.backends?.onnx?.wasm;
        if (wasm) {
            wasm.wasmPaths = TRANSFORMERS_V2_WASM_PATH_PREFIX;
            wasm.numThreads = computeWasmThreadCount(isCrossOriginIsolated(), getHardwareThreads());
            wasm.simd = true;
        }
    } catch {
        // Non-fatal: the runtime keeps its defaults.
    }

    const restore = installScopedFetch(files, request.scope);
    try {
        const tok = await AutoTokenizer.from_pretrained(request.modelId);
        const model = await AutoModelForSequenceClassification.from_pretrained(request.modelId, { quantized: true });
        const labels = (model as unknown as SequenceClassifier).config.id2label ?? {};
        const find = (prefix: string) => Number(Object.keys(labels).find((k) => labels[k].toLowerCase().startsWith(prefix)));
        entailIndex = find('entail');
        contradictIndex = find('contra');
        if (!Number.isInteger(entailIndex) || !Number.isInteger(contradictIndex)) throw new Error('MEANING_MODEL_LABELS_MISSING');
        tokenizer = tok as unknown as Tokenizer;
        classifier = model as unknown as SequenceClassifier;
    } catch (err) {
        const code = err instanceof Error && err.message.startsWith('MEANING_') ? err.message : 'MEANING_MODEL_LOAD_FAILED';
        throw new Error(code);
    } finally {
        restore();
        files.clear();
    }
    post({ id: request.id, type: 'loaded', loadTimeMs: Math.round(performance.now() - start), ...(allKept ? {} : { notKept: true }) });
}

async function infer(id: number, premise: string, hypothesis: string): Promise<void> {
    if (!tokenizer || !classifier) throw new Error('MEANING_MODEL_NOT_LOADED');
    const inputs = await tokenizer(premise, { text_pair: hypothesis, padding: true, truncation: true });
    const { logits } = await classifier(inputs);
    const v = Array.from(logits.data);
    const m = Math.max(...v);
    const ex = v.map((x) => Math.exp(x - m));
    const z = ex.reduce((a, b) => a + b, 0);
    post({ id, type: 'nli-result', entail: ex[entailIndex] / z, contradict: ex[contradictIndex] / z });
}

self.onmessage = (event: MessageEvent<MeaningWorkerRequest>) => {
    const request = event.data;
    const run = async () => {
        switch (request.type) {
            case 'load': await load(request); break;
            case 'nli': await infer(request.id, request.premise, request.hypothesis); break;
            case 'destroy':
                tokenizer = null;
                classifier = null;
                post({ id: request.id, type: 'destroyed' });
                break;
        }
    };
    queue = queue.then(run).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        // Codes only — never a message that could carry transcript text or a URL.
        post({ id: request.id, type: 'error', code: /^MEANING_[A-Z_]+$/.test(message) ? message : 'MEANING_WORKER_ERROR' });
    });
};
