import { PRIV_CLOUD_AUDIO, PRIV_STT, samplesToSeconds } from '../sttConstants';
import { computeWasmThreadCount, getHardwareThreads, isCrossOriginIsolated } from '../utils/wasmThreads';
import { createProgressAggregator, type ProgressEvent } from './progressAggregator';
import { watchEngineFile, withEngineFile } from './engineFileArrival';
import { createSetupActivityTracker } from './setupActivity';
import { TRANSFORMERS_V2_WASM_PATH_PREFIX } from './transformersV2WasmAssets';
import { decodePauseWindows, finishedTake, joinWindows, pauseWindows } from '../utils/pauseWindows';
import { reuseEncoder, type EncoderReuse, type EncoderSession } from '../encoderReuse';
import { mergeHintedFillers } from '../fillerHintMerge';
import { addPreferredFillers } from '../fillerPreference';
import { createVerifiedLibraryLoader, installVerifiedAssetFetch, type AssetResponsePin } from '../verifiedAssetFetch';

type Pipeline = Awaited<ReturnType<typeof import('@xenova/transformers')['pipeline']>>;
import { createModelFetchObservation, modelAssetNetworkUse, trackModelAssets, type ModelAssetCheckpoint } from '../privateModelStartupMilestones';
import { observeAcquisitionNetwork } from '../acquisitionNetworkObservation';
import { composeAcquisitionReceipt, type AcquisitionReceipt } from '../acquisitionAttempt';
type WhisperDecodeOptions = Record<string, unknown>;

type WorkerRequest =
    | {
        id: number; type: 'init'; isE2E: boolean;
        model?: { key: string; localId: string; remoteId: string };
        /** #1259: URL prefixes identifying this candidate's assets, so the receipt below counts model
         *  fetches and not whatever else the worker might request. */
        assetPrefixes?: string[];
        responsePins?: AssetResponsePin[];
        /** The built-in model: the library stores the files, and `responsePins` check what it stores and fetches (CR-1). */
        libraryCache?: boolean;
        modelAssetFiles?: readonly string[];
        /** The candidate's model files: setup counts as downloaded only when every one is done (setupActivity). */
        setupFiles?: readonly string[];
        /** Each of those files' size, from the candidate's pins: what the download percent is measured against. */
        setupFileBytes?: Readonly<Record<string, number>>;
        expectedComponentGroups?: Array<{
            prefixes: string[];
            minimumUniqueCount: number;
            expectedResourceUrls?: string[];
            allowedResourceUrls?: string[];
        }>;
        /** Test-build-only input used to identify the pinned runtime subset without exposing names. */
        diagnosticAssetUrls?: string[];
        /** #1259: the attempt this load belongs to. Echoed back so a superseded receipt is detectable. */
        attempt?: { token: string; candidateId: string };
      }
    | { id: number; type: 'transcribe'; audio: Float32Array; decodeOptions?: WhisperDecodeOptions; captureEvidence?: boolean;
        /** A finished take: cut it at its pauses into windows of this length (utils/pauseWindows). */
        finalWindowSeconds?: number;
        /** A filler pass is to follow: what the encoder answers is kept for it, until that pass ends or `stop-fillers` says none will come. */
        fillersFollow?: boolean }
    /**
     * #1818: decode the take again with a prompt of fillers and add those it agrees on to `parts`, the finished text of each window.
     * It stops at the next token once `budgetMs` has passed or it is asked to stop.
     */
    | { id: number; type: 'fillers'; audio: Float32Array; parts: string[]; hint: string; windowSeconds: number; budgetMs: number; captureEvidence?: boolean;
        /** Local evaluator only: the last step alone, as for a take too long for the second decode. */
        gapCheckOnly?: boolean }
    /** Nobody waits for the filler pass any more, or none will come. No reply: a pass that is running still answers, as not complete. */
    | { id: number; type: 'stop-fillers' }
    | { id: number; type: 'destroy' };

type WorkerResponse =
    | { id: number; type: 'ready' }
    | { id: number; type: 'progress'; progress: number }
    /** Setup timer input: whether any model file is still downloading (the percent cannot say; see setupActivity). */
    | { id: number; type: 'setup-activity'; downloading: boolean }
    | { id: number; type: 'model-assets'; checkpoint: ModelAssetCheckpoint }
    | {
        id: number;
        type: 'loaded';
        loadTimeMs: number;
        model: string;
        device: string;
        requestedThreads: number | null;
        configuredThreads: number | null;
        workerReportedThreads: null;
        crossOriginIsolated: boolean;
        /**
         * #1259 — THE ACQUISITION RECEIPT, MEASURED WHERE THE BYTES ACTUALLY ARRIVE.
         *
         * The model is fetched HERE, inside the worker, so these requests are recorded on the WORKER's
         * performance timeline. `window.performance` on the main thread cannot see them at all: an
         * observer there finds zero matching entries and honestly reports null bytes, null duration and
         * unknown network use for every real v2 and v4 load — which is no measurement at all.
         *
         * Content-free by construction: counts, bytes, milliseconds and booleans. No URL, no asset name,
         * no path. A pinned asset URL can identify a build, so none crosses this boundary.
         */
        acquisition: AcquisitionReceipt | null;
        /** Presence bitmask only, gated to test builds; never contains resource names or URLs. */
        diagnosticAssetMask?: boolean[];
      }
    | {
        id: number;
        type: 'result';
        transcript: string;
        latencyMs: number;
        audioLengthSeconds: number;
        resultShape: string;
        /** The transcript by window, for a finished take cut at its pauses. */
        parts?: string[];
        inputEvidence?: { sha256: string; samples: number; bytes: number };
      }
    /** `gapError`: the last step failed, and the fillers both decodes agreed on, for the whole take, were kept. */
    | { id: number; type: 'fillers'; text: string; added: number; complete: boolean; latencyMs: number; gapError?: string;
        /** Whether the second decode, and whether the last step, covered the whole take. */
        agreed: boolean; settled: boolean;
        /** Only when evidence was asked for: what the second decode alone gave (null when it did not finish), and its time. */
        stages?: { agreedText: string | null; agreedMs: number } }
    | { id: number; type: 'destroyed' }
    | { id: number; type: 'error'; errorName: string; errorMessage: string };

interface TranscriptionResult {
    text?: string;
    transcript?: string;
}

let transcriber: Pipeline | null = null;
/** What the encoder answered for the finished take, for the filler steps that listen to it again. */
let encoderReuse: EncoderReuse | null = null;

const WARMUP_AUDIO_SECONDS = 1;

async function sha256Float32(audio: Float32Array): Promise<string> {
    const bytes = new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength);
    const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function warmUpTranscriber(): Promise<void> {
    if (!transcriber) return;

    const warmupAudio = new Float32Array(PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ * WARMUP_AUDIO_SECONDS);
    const options: Record<string, unknown> = {
        chunk_length_s: PRIV_STT.WHISPER_WINDOW_SECONDS,
        stride_length_s: 0,
        return_timestamps: false,
    };

    await (transcriber as (audio: Float32Array, options: Record<string, unknown>) => Promise<string | TranscriptionResult>)(warmupAudio, options);
}

function post(response: WorkerResponse): void {
    self.postMessage(response);
}

let restorePackageFetch: (() => void) | null = null;
async function init(
    id: number, isE2E: boolean,
    model?: { key: string; localId: string; remoteId: string },
    // #1259: supplied by the main thread, which knows the selected candidate. Empty means the receipt
    // reports itself unobservable rather than counting whatever happened to be fetched.
    assetPrefixes: string[] = [],
    expectedComponentGroups: Array<{
        prefixes: string[];
        minimumUniqueCount: number;
        expectedResourceUrls?: string[];
        allowedResourceUrls?: string[];
    }> = [],
    diagnosticAssetUrls: string[] = [],
    attempt?: { token: string; candidateId: string },
    responsePins?: AssetResponsePin[],
    modelAssetFiles?: readonly string[],
    setupFiles?: readonly string[],
    setupFileBytes?: Readonly<Record<string, number>>,
    libraryCache = false,
): Promise<void> {
    if (transcriber) {
        post({ id, type: 'ready' });
        return;
    }

    if (isE2E) {
        post({ id, type: 'ready' });
        return;
    }

    const transformers = await import('@xenova/transformers');
    const { pipeline, env } = transformers;

    if (!env) {
        throw new Error('TransformersJS environment (env) is undefined. Check import logic.');
    }

    env.allowLocalModels = true;
    env.localModelPath = '/models/';
    env.allowRemoteModels = false;
    env.useBrowserCache = true;
    const trackSetupActivity = createSetupActivityTracker(() => performance.now(), setupFiles);
    const reportSetupActivity = (event: Parameters<typeof trackSetupActivity>[0]) => {
        const activity = trackSetupActivity(event);
        if (activity) post({ id, type: 'setup-activity', downloading: activity.downloading });
    };
    // PO 2026-12-26: 100% also waits for the engine file, which the library never reports.
    const aggregateProgress = createProgressAggregator(withEngineFile(setupFileBytes));
    const reportPercent = (event: ProgressEvent) => {
        const overall = aggregateProgress(event);
        if (overall !== null) post({ id, type: 'progress', progress: overall });
    };
    // A pinned file is verified before the library sees it, so the library reports no progress during its
    // transfer. Report the received bytes instead, against the expected setup file that the URL serves.
    const setupFileForUrl = (url: string) => setupFiles?.length
        ? setupFiles.filter((file) => url.endsWith(`/${file}`)).sort((a, b) => b.length - a.length)[0] ?? null
        : url;
    const reportReceivedBytes = (url: string, loaded: number) => {
        const file = setupFileForUrl(url);
        if (file) reportSetupActivity({ status: 'progress', file, loaded });
        if (file && setupFileBytes) reportPercent({ file, loaded });
    };
    const pinnedScopes = () => [new URL(`/models/${model!.localId}/`, self.location.origin).href];
    if (responsePins && !libraryCache) {
        env.useBrowserCache = false;
        restorePackageFetch?.();
        restorePackageFetch = installVerifiedAssetFetch(responsePins, pinnedScopes(), reportReceivedBytes);
    }

    // PERF (P3): The ONNX WASM backend defaults to a single thread, which is the
    // dominant reason CPU Whisper decodes take tens of seconds and no live text
    // appears while a decode is blocked. Multi-threaded WASM requires the worker
    // to be cross-origin isolated (COOP/COEP). The shared `computeWasmThreadCount`
    // policy degrades to 1 thread (the guaranteed CPU floor) when isolation is
    // unavailable, so this is safe everywhere. Telemetry below reports the actual
    // device/threads so release proof can confirm which CPU tier ran.
    let requestedThreads: number | null = null;
    let configuredThreads: number | null = null;
    const cpuIsolated = isCrossOriginIsolated();
    try {
        const wasmBackend = env.backends?.onnx?.wasm;
        if (wasmBackend) {
            wasmBackend.wasmPaths = TRANSFORMERS_V2_WASM_PATH_PREFIX;
            const desiredThreads = computeWasmThreadCount(cpuIsolated, getHardwareThreads());
            requestedThreads = desiredThreads;
            wasmBackend.numThreads = desiredThreads;
            wasmBackend.simd = true;
            configuredThreads = desiredThreads;
        }
    } catch {
        // Non-fatal: the library may continue with its defaults, but those
        // defaults are not observable here. Never relabel an unknown runtime
        // configuration as explicit single-thread evidence.
        configuredThreads = null;
    }

    // MAXDEPTH FIX (Part 4): whisper-base.en is a SPLIT model (separate encoder +
    // decoder ONNX files). transformers.js fires progress_callback PER FILE, each
    // ramping 0→100 independently, so forwarding the raw per-file `progress` yields a
    // non-monotonic, oscillating stream that drives a React render loop ("Maximum
    // update depth exceeded"). Aggregate to one monotonic overall percent at the
    // source — see createProgressAggregator for the full rationale + the trace.
    const loadStart = performance.now();
    const assetUrlByFile = new Map(model?.localId && modelAssetFiles?.length
        ? modelAssetFiles.map((file) => [file, new URL(`/models/${model.localId}/${file}`, self.location.origin).href] as const)
        : []);
    const previousFetch = self.fetch;
    const assetFetch = assetUrlByFile.size && (!responsePins || libraryCache) && env.useBrowserCache && !env.useFSCache
        ? createModelFetchObservation(previousFetch.bind(self),
            new Map(Array.from(assetUrlByFile, ([file, url]) => [url, file])), self.location.origin,
            (failure) => post({ id, type: 'model-assets', checkpoint: { stage: 'fetch_failed', completed: 0, source: 'unknown', failure } }))
        : undefined;
    const trackAssets = model?.localId && modelAssetFiles?.length
        ? trackModelAssets(model.localId, modelAssetFiles, (file) => {
            const url = assetUrlByFile.get(file);
            return url ? modelAssetNetworkUse(
                self.performance.getEntriesByType('resource') as PerformanceResourceTiming[], [url], loadStart,
            ) : null;
        }, (checkpoint) => post({ id, type: 'model-assets', checkpoint }),
        assetFetch ? (file) => !assetFetch.usedFetch(file) : undefined)
        : undefined;
    const progress_callback = (data: ProgressEvent) => {
        trackAssets?.(data);
        reportPercent(data);
        // After the percent, so a file's final `done` lands as "not downloading" once its 100% is posted.
        reportSetupActivity(data);
    };

    // The main thread passes the selected local model descriptor.
    if (!model?.localId || !model.key || !model.remoteId) {
        throw new Error('MODEL_DESCRIPTOR_REQUIRED: local Whisper loading requires explicit model identity');
    }
    const localModelId = model.localId;
    const loadedModelKey = model.key;
    // SELF-HOSTED, NO HUGGINGFACE AT RUNTIME: the selected local Whisper model
    // is bundled under /models/ and served from our own origin (Vercel, via Git LFS). We load
    // LOCAL-ONLY and fail closed — `allowRemoteModels` stays false so a missing/misnamed asset
    // surfaces a clear MODEL_LOAD_FAILED instead of silently reaching out to huggingface.co.
    // (env.allowLocalModels/localModelPath='/models/' are set to the local floor above.)
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    // CR-1: the library gets checked bytes only, from its cache and from the network. A damaged stored file fails this load
    // and is removed, so the next try downloads just that file.
    const libraryLoader = responsePins && libraryCache
        ? createVerifiedLibraryLoader(responsePins, pinnedScopes(), assetFetch?.observedFetch ?? previousFetch.bind(self), reportReceivedBytes)
        : null;
    if (libraryLoader) {
        env.useBrowserCache = false;
        env.useCustomCache = true;
        env.customCache = libraryLoader.cache;
    }
    const loaderFetch: typeof fetch | undefined = libraryLoader?.fetch ?? assetFetch?.observedFetch;
    const engineFile = watchEngineFile(TRANSFORMERS_V2_WASM_PATH_PREFIX, configuredThreads, reportPercent);
    try {
        if (loaderFetch) self.fetch = loaderFetch;
        const loaded = await pipeline('automatic-speech-recognition', localModelId, {
            quantized: true,
            progress_callback,
        });
        // CR-1: the library can carry on without a file that was refused. That model is incomplete: release it, never announce it.
        const refused = libraryLoader?.refusal() ?? null;
        if (refused !== null) {
            await Promise.resolve((loaded as { dispose?: () => Promise<unknown> }).dispose?.()).catch(() => undefined);
            throw refused;
        }
        engineFile.loaded();
        transcriber = loaded;
        encoderReuse = reuseEncoder((loaded as unknown as { model?: { session?: EncoderSession } }).model?.session);
    } catch (loadError) {
        // Fail-fast with a NAMED, attributable error so the harness/mic isn't left hanging.
        // The worker's onmessage handler catches this and posts a single type:'error'.
        const cause = libraryLoader?.refusal() ?? loadError;
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`MODEL_LOAD_FAILED [${loadedModelKey} local /models/${localModelId}]: ${detail}`);
    } finally {
        engineFile.stop();
        if (loaderFetch && self.fetch === loaderFetch) self.fetch = previousFetch;
    }

    // Read the WORKER's own Resource Timing for the window this load occupied. `self.performance` is
    // the worker timeline; it is the only place these fetches appear — measured, not assumed: see
    // tests/e2e/worker-acquisition-timeline.e2e.spec.ts, where the window records zero.
    //
    // Taken AFTER the load has fully settled, deliberately. A resource entry is recorded when the
    // response BODY completes, not when its headers arrive, so a reading taken mid-load would find
    // fewer entries than were actually fetched and under-report the transfer.
    let acquisition: AcquisitionReceipt | null = null;
    let diagnosticAssetMask: boolean[] | undefined;
    try {
        if (import.meta.env.MODE === 'test' && diagnosticAssetUrls.length > 0) {
            const entries = self.performance.getEntriesByType('resource') as PerformanceResourceTiming[];
            const normalize = (value: string) => {
                try { const url = new URL(value); return `${url.origin}${url.pathname}`; }
                catch { return value.split(/[?#]/, 1)[0]; }
            };
            const observed = new Set(entries.filter((entry) => entry.startTime >= loadStart)
                .map((entry) => normalize(entry.name)));
            diagnosticAssetMask = diagnosticAssetUrls.map((url) => observed.has(normalize(url)));
        }
        // NO RECEIPT WITHOUT AN IDENTITY. An observation that cannot say which attempt it describes is
        // indistinguishable from a stale one, and the consumer would have to guess.
        acquisition = composeAcquisitionReceipt(
            observeAcquisitionNetwork(assetPrefixes, loadStart, self.performance,
                // A DEDICATED WORKER'S TIMELINE IS THE ACQUISITION'S. `self.performance`
                // records this worker's own fetches and nothing else, so an unmatched entry
                // really is an unexplained request inside the download — which is what makes
                // the out-of-scope count evidence here and not on the main window.
                { timeline: 'exclusive', expectedComponents: null, expectedComponentGroups }),
            attempt,
        );
    } catch {
        // A receipt we could not take is ABSENT, never a zero. Telemetry must not fail a model load.
        acquisition = null;
    }

    post({
        id,
        type: 'loaded',
        loadTimeMs: Math.round(performance.now() - loadStart),
        acquisition,
        ...(diagnosticAssetMask ? { diagnosticAssetMask } : {}),
        model: loadedModelKey,
        device: configuredThreads == null
            ? 'wasm-default-unverified'
            : configuredThreads > 1 ? 'wasm-multithread' : 'wasm-singlethread',
        requestedThreads,
        configuredThreads,
        // ORT v1.14 accepts numThreads configuration but does not expose an
        // independent effective-thread count. Never relabel configuration as proof.
        workerReportedThreads: null,
        crossOriginIsolated: cpuIsolated,
    });
    await warmUpTranscriber();
    post({ id, type: 'ready' });
}

async function transcribe(
    id: number,
    audio: Float32Array,
    decodeOptions?: WhisperDecodeOptions,
    captureEvidence = false,
    finalWindowSeconds?: number,
    fillersFollow = false,
): Promise<void> {
    if (!transcriber) {
        throw new Error('TransformersJS worker engine not initialized. Call init() first.');
    }

    const start = performance.now();
    const audioLengthSeconds = samplesToSeconds(audio.length, PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ);
    // #1304: window/stride/timestamps come from the SHARED builder so the v2 product path, the v4
    // engine and the A1 harness cannot drift apart. Do not re-derive these here.
    if (!decodeOptions || typeof decodeOptions.chunk_length_s !== 'number'
        || typeof decodeOptions.stride_length_s !== 'number'
        || typeof decodeOptions.return_timestamps !== 'boolean') {
        throw new Error('Worker requires descriptor-resolved Whisper decode options');
    }
    const options = decodeOptions;

    // Hash only when the dedicated evidence harness explicitly opts in. Ordinary
    // Private sessions avoid the full-buffer copy and digest cost entirely.
    const inputEvidence = captureEvidence ? {
        sha256: await sha256Float32(audio),
        samples: audio.length,
        bytes: audio.byteLength,
    } : undefined;
    const run = transcriber as (audio: Float32Array, options: Record<string, unknown>) => Promise<string | TranscriptionResult>;
    let resultShape = '';
    const decode = async (input: Float32Array, decodeWith: Record<string, unknown>) => {
        const result = await run(input, decodeWith);
        resultShape = typeof result === 'string' ? 'string' : Object.keys(result).sort().join(',');
        return typeof result === 'string' ? result : result.text ?? result.transcript ?? '';
    };
    const take = finalWindowSeconds === undefined ? { windows: null, audio } : finishedTake(audio, finalWindowSeconds);
    if (take.windows && fillersFollow) encoderReuse?.keep();
    const parts = take.windows ? await decodePauseWindows(take.windows, options, decode) : undefined;
    const transcript = parts ? joinWindows(parts) : await decode(take.audio, options);

    post({
        id,
        type: 'result',
        transcript,
        latencyMs: Math.round(performance.now() - start),
        audioLengthSeconds,
        resultShape,
        ...(parts ? { parts } : {}),
        ...(inputEvidence ? { inputEvidence } : {}),
    });
}

type ModelTensor = { constructor: new (type: 'int64', data: BigInt64Array, dims: number[]) => unknown };
type HintedDecoder = {
    tokenizer: { encode(text: string, pair: null, options: { add_special_tokens: boolean }): number[]; decode(ids: number[], options: { skip_special_tokens: boolean }): string };
    processor(audio: Float32Array): Promise<{ input_features: unknown }>;
    model: {
        (inputs: Record<string, unknown>): Promise<{ logits: { data: ArrayLike<number>; dims: number[] }; encoder_outputs?: unknown }>;
        /** `callback_function` runs after every token. */
        generate(features: unknown, options: Record<string, unknown>): Promise<ArrayLike<ArrayLike<number | bigint>>>;
    };
};
/** Whisper keeps 448 tokens of text in all; a 30-second window of speech needs well under this. */
const HINTED_WINDOW_MAX_TOKENS = 200;

/** Thrown from the decoder's per-token callback: the pass is stopped, not failed. */
class FillerPassStopped extends Error {}
/** The one filler pass that can be running. Anything else that needs the model stops it and waits until it has let go of it. */
let fillerPass: { stop: boolean; settled: Promise<void> } | null = null;
async function releaseModelFromFillerPass(): Promise<void> {
    if (!fillerPass) return;
    fillerPass.stop = true;
    await fillerPass.settled;
}

/**
 * The take decoded again, window by window, after a prompt of fillers. Its words are only ever compared (fillerHintMerge.ts); then the
 * model is asked about the gaps that comparison can't settle (fillerPreference.ts). Neither changes an ordinary word.
 * The second step takes about a quarter of the time of the first, so on a take too long for both it reads the whole take by itself.
 * `complete` is false when any part of the take was left out: the caller then keeps the ordinary transcript as it is.
 */
async function transcribeFillers(
    id: number, audio: Float32Array, texts: string[], hint: string, windowSeconds: number, budgetMs: number, pass: { stop: boolean }, captureEvidence = false, gapCheckOnly = false,
): Promise<void> {
    if (!transcriber) throw new Error('TransformersJS worker engine not initialized. Call init() first.');
    const { tokenizer, processor, model } = transcriber as unknown as HintedDecoder;
    const start = performance.now();
    const encode = (text: string) => tokenizer.encode(text, null, { add_special_tokens: false }).map(Number);
    const special = (token: string) => {
        const ids = encode(token);
        if (ids.length !== 1) throw new Error('The tokenizer has no single id for a Whisper control token');
        return ids[0];
    };
    const prompt = [special('<|startofprev|>'), ...encode(hint), special('<|startoftranscript|>'), special('<|notimestamps|>')];
    const windows = pauseWindows(audio, windowSeconds) ?? [];
    if (windows.length === 0 || windows.length !== texts.length) throw new Error('The filler pass needs the text of each window of the take');
    const spent = () => performance.now() - start;
    const stopIfOver = () => { if (pass.stop || spent() >= budgetMs) throw new FillerPassStopped(); };
    // Lets a waiting message in: the decode itself never gives the worker back between tokens.
    const letMessagesIn = async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); stopIfOver(); };
    const agreed: string[] = [];
    const features: unknown[] = [];
    let added = 0;
    try {
        for (const window of gapCheckOnly ? [] : windows) {
            await letMessagesIn();
            // At this pace the take cannot be finished in time, and a part of it is of no use: do not keep the person waiting.
            const done = agreed.length;
            if (done > 0 && (spent() / done) * windows.length > budgetMs) break;
            const { input_features } = await processor(window);
            const output = await model.generate(input_features, { decoder_input_ids: prompt, max_new_tokens: HINTED_WINDOW_MAX_TOKENS, callback_function: stopIfOver });
            const hinted = tokenizer.decode(Array.from(output[0], Number).slice(prompt.length), { skip_special_tokens: true });
            const merged = mergeHintedFillers(texts[done], hinted);
            added += merged.added;
            agreed.push(merged.text);
            features.push(input_features);
        }
    } catch (error) {
        if (!(error instanceof FillerPassStopped)) throw error;
    }
    const decodedAgain = agreed.length === windows.length;
    const stages = captureEvidence ? { agreedText: decodedAgain ? joinWindows(agreed) : null, agreedMs: Math.round(spent()) } : undefined;
    const from = decodedAgain ? agreed : texts;
    if (!decodedAgain) added = 0;
    let text = decodedAgain ? joinWindows(agreed) : '';
    let complete = decodedAgain;
    let gapError: string | undefined;
    let settledAll = false;
    try {
        // All windows or none, like the pass above: a count must cover the whole take the same way.
        const settled: string[] = [];
        let more = 0;
        for (const [index, window] of windows.entries()) {
            await letMessagesIn();
            const input_features = features[index] ?? (await processor(window)).input_features;
            let encoded: unknown;
            const result = await addPreferredFillers({
                encode,
                decode: (ids) => tokenizer.decode(ids, { skip_special_tokens: false }),
                scores: async (ids) => {
                    await letMessagesIn();
                    const Tensor = (input_features as ModelTensor).constructor;
                    const decoder_input_ids = new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]);
                    const { logits, encoder_outputs } = await model({ ...(encoded ? { encoder_outputs: encoded } : { input_features }), decoder_input_ids });
                    encoded = encoder_outputs;
                    return { data: logits.data, vocabulary: logits.dims[2] };
                },
            }, prompt, from[index]);
            more += result.added;
            settled.push(result.text);
        }
        text = joinWindows(settled);
        added += more;
        complete = true;
        settledAll = true;
    } catch (error) {
        // The agreed fillers above, when they cover the whole take, stand, whatever went wrong here.
        if (!(error instanceof FillerPassStopped)) {
            if (!decodedAgain) throw error;
            gapError = error instanceof Error ? error.name : 'Error';
        }
    }
    post({ id, type: 'fillers', text, added: complete ? added : 0, complete, latencyMs: Math.round(spent()), agreed: decodedAgain, settled: settledAll, ...(gapError ? { gapError } : {}), ...(stages ? { stages } : {}) });
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
    const request = event.data;
    void (async () => {
        try {
            switch (request.type) {
                case 'init':
                    await init(request.id, request.isE2E, request.model, request.assetPrefixes ?? [],
                        request.expectedComponentGroups ?? [], request.diagnosticAssetUrls ?? [], request.attempt, request.responsePins, request.modelAssetFiles,
                        request.setupFiles, request.setupFileBytes, request.libraryCache);
                    break;
                case 'transcribe':
                    await releaseModelFromFillerPass();
                    encoderReuse?.clear();
                    try {
                        await transcribe(request.id, request.audio, request.decodeOptions, request.captureEvidence, request.finalWindowSeconds, request.fillersFollow);
                    } catch (error) { encoderReuse?.clear(); throw error; }
                    break;
                case 'fillers':
                {
                    await releaseModelFromFillerPass();
                    const pass = { stop: false, settled: Promise.resolve() };
                    const run = transcribeFillers(request.id, request.audio, request.parts, request.hint, request.windowSeconds, request.budgetMs, pass, request.captureEvidence, request.gapCheckOnly);
                    pass.settled = run.catch(() => undefined);
                    fillerPass = pass;
                    try { await run; } finally { encoderReuse?.clear(); if (fillerPass === pass) fillerPass = null; }
                    break;
                }
                case 'stop-fillers':
                    if (fillerPass) fillerPass.stop = true;
                    else encoderReuse?.clear();
                    break;
                case 'destroy':
                    await releaseModelFromFillerPass();
                    encoderReuse?.clear(); encoderReuse = null;
                    transcriber = null;
                    restorePackageFetch?.(); restorePackageFetch = null;
                    post({ id: request.id, type: 'destroyed' });
                    break;
            }
        } catch (error) {
            const e = error instanceof Error ? error : new Error(String(error));
            post({
                id: request.id,
                type: 'error',
                errorName: e.name,
                errorMessage: e.message,
            });
        }
    })();
};
