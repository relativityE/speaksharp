/**
 * ============================================================================
 * TRANSFORMERS.JS ENGINE
 * ============================================================================
 * 
 * Safe fallback engine using @xenova/transformers for Private STT.
 * Uses ONNX Runtime with automatic CPU fallback when WebGPU is unavailable.
 * 
 * This engine is:
 * - More stable than whisper-turbo
 * - Works in CI/Playwright environments
 * - Slower but reliable on all hardware
 * 
 * @see docs/ARCHITECTURE.md - "Dual-Engine Private STT"
 */

import { FinalDecodeTimeoutError, Result, TranscriptionModeOptions } from '@/services/transcription/modes/types';
import { EngineType, type PrivateRuntimeEvidence } from '@/contracts/IPrivateSTTEngine';
import { MicStream } from '@/services/transcription/utils/types';

import { ENV } from '@/config/TestFlags';
import logger from '@/lib/logger';
import { redactTranscript } from '@/lib/logRedaction';
import { STTEngine, InitCancelledError, TeardownRejectionError, isTeardownRejection } from '@/contracts/STTEngine';
import { PRIV_CLOUD_AUDIO, PRIV_STT, samplesToSeconds } from '../sttConstants';
import { publishPrivateModelTelemetry } from '../utils/privateModelFlag';
import workerUrl from './transformers-js.worker.ts?worker&url';
import { TRANSFORMERS_V2_WASM_PATH_PREFIX } from './transformersV2WasmAssets';
import type { ModelAssetCheckpoint } from '../privateModelStartupMilestones';
import { acquisitionComponentGroupsFor, acquisitionScopeFor } from '../candidateAssetRequests';
import { effectiveCandidate } from '../candidateSelection';
import type { Candidate } from '../candidateRegistry';
import { modelResponsePins } from '../candidateAssetRequests';
import { createProgressAggregator, type ProgressEvent } from './progressAggregator';
import { ENGINE_FILE, withEngineFile } from './engineFileArrival';
import { installVerifiedAssetFetch, installVerifiedLibraryLoader, type AssetResponsePin } from '../verifiedAssetFetch';
import { buildWhisperDecodeOptions } from '../decodeOptions';
import { FILLER_MARKS, type NewFillerMark, type PrivateFillerStages } from '@/contracts/fillerMethod';
import { decodePauseWindows, finishedTake, joinWindows } from '../utils/pauseWindows';
import {
    mintAcquisitionAttempt, receiptMatches,
    type AcquisitionAttempt, type AcquisitionReceipt,
} from '../acquisitionAttempt';

// Lazy-load transformers.js to avoid bundle bloat
type Pipeline = Awaited<ReturnType<typeof import('@xenova/transformers')['pipeline']>>;
type UnknownRecord = Record<string, unknown>;
type WhisperDecodeOptions = Record<string, unknown>;
type WorkerRequest =
    | {
        type: 'init'; isE2E: boolean;
        model?: { key: string; localId: string; remoteId: string };
        assetPrefixes?: string[];
        responsePins?: AssetResponsePin[];
        libraryCache?: boolean;
        modelAssetFiles?: readonly string[];
        setupFiles?: readonly string[];
        setupFileBytes?: Readonly<Record<string, number>>;
        expectedComponentGroups?: Array<{
            prefixes: string[];
            minimumUniqueCount: number;
            expectedResourceUrls?: string[];
            allowedResourceUrls?: string[];
        }>;
        attempt?: AcquisitionAttempt;
      }
    | { type: 'transcribe'; audio: Float32Array; decodeOptions?: WhisperDecodeOptions; captureEvidence?: boolean; finalWindowSeconds?: number; fillersFollow?: boolean }
    | { type: 'fillers'; audio: Float32Array; parts: string[]; hint: string; windowSeconds: number; budgetMs: number; captureEvidence?: boolean; gapCheckOnly?: boolean }
    | { type: 'destroy' };
type WorkerResponse =
    | { id: number; type: 'ready' }
    | { id: number; type: 'progress'; progress: number }
    | { id: number; type: 'setup-activity'; downloading: boolean }
    | { id: number; type: 'model-assets'; checkpoint: ModelAssetCheckpoint }
    | {
        id: number;
        type: 'loaded';
        loadTimeMs: number;
        model: string;
        device?: string;
        requestedThreads?: number | null;
        configuredThreads?: number | null;
        workerReportedThreads?: number | null;
        crossOriginIsolated?: boolean;
        /** #1259: the acquisition receipt, measured on the WORKER timeline where the bytes arrive. */
        acquisition?: AcquisitionReceipt | null;
      }
    | {
        id: number;
        type: 'result';
        transcript: string;
        latencyMs: number;
        audioLengthSeconds: number;
        resultShape: string;
        parts?: string[];
        inputEvidence?: { sha256: string; samples: number; bytes: number };
      }
    | { id: number; type: 'fillers'; text: string; added: number; complete: boolean; latencyMs: number; gapError?: string; agreed: boolean; settled: boolean;
        stages?: { agreedText: string | null; agreedMs: number } }
    | { id: number; type: 'destroyed' }
    | { id: number; type: 'error'; errorName: string; errorMessage: string };

type PendingWorkerRequest = {
    resolve: (response: WorkerResponse) => void;
    reject: (error: Error) => void;
    /** Stops every timer this request owns. */
    clearTimers: () => void;
    /**
     * Model setup only: a message for THIS request re-arms its timer. `download`/`startup` set the phase (from the
     * worker's per-file setup activity, or `loaded`); a phase-less message is activity within the current phase.
     */
    noteSetupActivity?: (phase?: 'download' | 'startup') => void;
};

interface TranscriptionResult {
    text?: string;
    transcript?: string;
}

declare global {
    interface Window {
        /**
         * Test/release proof hook only. Lets browser proofs A/B supported Whisper
         * generation options without changing product defaults. Ignored unless set.
         */
        __PRIVATE_STT_DECODE_OPTIONS__?: UnknownRecord;
        /** Explicit diagnostic opt-in; false/absent in the product journey. */
        __PRIVATE_V2_WORKER_EVIDENCE_ENABLED__?: boolean;
        /** Worker-origin runtime identity for #1037 release evidence. */
        __PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?: {
            model: string;
            device: string | null;
            requestedThreads: number | null;
            configuredThreads: number | null;
            workerReportedThreads: number | null;
            crossOriginIsolated: boolean;
            modelLoadTimeMs: number;
        };
        /** Hash/count proof for the last PCM payload decoded by the production worker. */
        __PRIVATE_V2_WORKER_INPUT_EVIDENCE__?: {
            sha256: string;
            samples: number;
            bytes: number;
            audioLengthSeconds: number;
            latencyMs: number;
        };
        /** What each filler step of the last finished take gave, and its time. Same diagnostic opt-in; null = that step did not finish. */
        __PRIVATE_V2_FILLER_STAGES__?: PrivateFillerStages;
        /** Local evaluator only, and ignored without the opt-in above: run the last filler step without the second decode. */
        __PRIVATE_V2_GAP_CHECK_ONLY__?: boolean;
    }
}

const isPrivateTranscriptTraceEnabled = () =>
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __PRIVATE_TRANSCRIPT_TRACE__?: boolean }).__PRIVATE_TRANSCRIPT_TRACE__);

/** Non-setup worker requests (live decodes, destroy) keep one wall-clock budget. The final decode of a take has its own (`budgetMs`). */
export const TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS = 120_000;
/** #1818: the filler pass stops itself after this long, and is no longer waited for if it has not even answered by then. */
export const FILLER_PASS_BUDGET_MS = 30_000;
export const FILLER_PASS_GIVE_UP_MS = 45_000;
/** #1818: how long an abandoned pass may take to let go of the model before its worker is ended. */
export const FILLER_PASS_RELEASE_MS = 5_000;
/**
 * Model setup is judged by progress, not by one wall clock (J5.b 12-09: a single 120 s timer could not say whether the
 * download stalled or the model hung, and would also cut off a slow but healthy ~47 MB download).
 * - No new download progress for this long fails the setup as a stalled download.
 * - Only real download progress re-arms the stall budget: a model file starting, its bytes increasing or finishing.
 * - Once every expected model file has arrived (or the worker reports `loaded`), model startup gets its own budget.
 *   The progress PERCENT never decides this: it can read 100% while the large files have not started.
 * - A generous cap bounds setup that shows no new bytes. Each report of real download progress restarts it, so a slow
 *   connection is never cut off while data is arriving; one that stops still ends at the stall budget.
 * Every message keeps "timed out", so acquisition telemetry still classifies it as `timeout`.
 */
export const PRIVATE_SETUP_STALL_TIMEOUT_MS = 30_000;
export const PRIVATE_SETUP_STARTUP_TIMEOUT_MS = 60_000;
export const PRIVATE_SETUP_MAX_MS = 600_000;

const ALLOWED_DECODE_OPTIONS = new Set([
    'return_timestamps',
    'condition_on_previous_text',
    'compression_ratio_threshold',
    'logprob_threshold',
    'no_speech_threshold',
    'no_repeat_ngram_size',
    'temperature',
]);

function readPrivateDecodeOptionsOverride(): WhisperDecodeOptions | undefined {
    if (typeof window === 'undefined') return undefined;
    const source = window.__PRIVATE_STT_DECODE_OPTIONS__;
    if (!source || typeof source !== 'object') return undefined;

    const out: WhisperDecodeOptions = {};
    for (const [key, value] of Object.entries(source)) {
        if (!ALLOWED_DECODE_OPTIONS.has(key)) continue;
        if (typeof value === 'boolean' || typeof value === 'number') {
            out[key] = value;
        } else if (Array.isArray(value) && value.every((item) => typeof item === 'number')) {
            out[key] = value;
        }
    }

    return Object.keys(out).length > 0 ? out : undefined;
}

function summarizeRawResult(result: unknown): UnknownRecord {
    if (typeof result === 'string') {
        return {
            kind: 'string',
            length: result.length,
            trimLength: result.trim().length,
            preview: redactTranscript(result),
        };
    }

    if (!result || typeof result !== 'object') {
        return {
            kind: result === null ? 'null' : typeof result,
        };
    }

    const record = result as UnknownRecord;
    const summary: UnknownRecord = {
        kind: 'object',
        keys: Object.keys(record).sort(),
    };

    for (const key of ['text', 'transcript', 'chunks', 'segments']) {
        const value = record[key];
        if (typeof value === 'string') {
            summary[key] = {
                type: 'string',
                length: value.length,
                trimLength: value.trim().length,
                preview: redactTranscript(value),
            };
        } else if (Array.isArray(value)) {
            summary[key] = { type: 'array', length: value.length };
        } else if (value !== undefined) {
            summary[key] = { type: typeof value };
        }
    }

    return summary;
}

/** The size of every file the model needs, from the candidate's pins, or undefined when any is unknown. */
function setupFileBytes(candidate: Candidate): Record<string, number> | undefined {
    const sizes = new Map((candidate.assets.files ?? []).map((file) => [file.path, file.bytes]));
    const files = candidate.execution.cacheFiles ?? [];
    if (files.length === 0 || files.some((file) => !sizes.has(file))) return undefined;
    return Object.fromEntries(files.map((file) => [file, sizes.get(file)!]));
}

export class TransformersJSEngine extends STTEngine {
    public readonly type: EngineType = 'transformers-js';
    private transcriber: Pipeline | null = null;
    /** Main-thread pipeline calls in flight. Teardown disposes the pipeline only after these settle (review of c8b04e5f): releasing an
     *  ONNX session underneath an active run is not safe. */
    private readonly mainThreadRuns = new Set<Promise<unknown>>();
    private trackMainThreadRun<T>(run: Promise<T>): Promise<T> {
        this.mainThreadRuns.add(run);
        const settled = () => { this.mainThreadRuns.delete(run); };
        run.then(settled, settled);
        return run;
    }
    private worker: Worker | null = null;
    private workerRequestId: number = 0;
    private activeLoadRequestId: number | null = null;
    private pendingWorkerRequests = new Map<number, PendingWorkerRequest>();
    private restorePackageFetch: (() => void) | null = null;
    /** #1818: set while an abandoned filler pass may still hold the model. Settles once that worker is free or has been ended. */
    private workerRelease: Promise<void> | null = null;
    /** #1818: an abandoned pass's worker had to be ended, or a decode without a Worker is still running past its limit, so this
     *  engine has no usable model. No take may start on it. */
    private workerLost = false;

    private resolvedModel() {
        const candidate = (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate
            ?? effectiveCandidate().candidate;
        const localId = candidate.execution.localModelId;
        if (candidate.engine !== 'transformers-js' || !localId ||
            candidate.assets.provenance !== 'self_hosted') {
            throw new Error('Xenova Whisper requires an explicit self-hosted descriptor');
        }
        return { key: localId, localId, remoteId: candidate.model.id,
            approxMB: candidate.execution.expectedDownloadMb ?? 0 };
    }

    private async warmUpTranscriber(): Promise<void> {
        if (!this.transcriber || ENV.isTest || ENV.isE2E) return;

        const warmupAudio = new Float32Array(PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ);
        const options: Record<string, unknown> = {
            chunk_length_s: PRIV_STT.WHISPER_WINDOW_SECONDS,
            stride_length_s: 0,
            return_timestamps: false,
        };

        await this.trackMainThreadRun((this.transcriber as (audio: Float32Array, options: Record<string, unknown>) => Promise<string | TranscriptionResult>)(warmupAudio, options));
    }

    constructor(options?: TranscriptionModeOptions) {
        super(options);
    }

    protected override async onInit(): Promise<Result<void, Error>> {
        // Release review of 12552563: a teardown that lands while loadModel runs (for example one queued from the 100% progress
        // callback) owns the engine; this lifetime never reports ready afterwards.
        const generation = this.lifecycleGeneration;
        const result = await this.loadModel(ENV.isE2E);
        if (!result.isOk) return result;
        if (generation !== this.lifecycleGeneration || this.isTerminated) {
            return Result.err(new InitCancelledError('[TransformersJS] init cancelled by destroy/terminate.'));
        }
        (this.options as TranscriptionModeOptions).onReady?.();
        return Result.ok(undefined);
    }

    protected async loadModel(isMock?: boolean): Promise<Result<void, Error>> {
        // Reviews of 38253831 and c1585147: this attempt's lifetime, captured before ANY await. A destroy/terminate advances
        // the generation, so after each await a superseded attempt stops: it never publishes, never calls back and never
        // runs the shared failure cleanup, which by then may belong to the attempt that followed.
        const generation = this.lifecycleGeneration;
        const superseded = () => generation !== this.lifecycleGeneration || this.isTerminated;
        const cancelled = () => Result.err(new InitCancelledError('[TransformersJS] init cancelled by destroy/terminate.'));
        const options = (this.options || {}) as TranscriptionModeOptions;
        if (this.transcriber || this.worker) {
            logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Engine already initialized, skipping.');
            if (options.onReady) options.onReady();
            return Result.ok(undefined);
        }
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Initializing engine...');
        
        if (isMock) {
            logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] 🧪 Mock mode detected - bypassing heavy initialization');
            if (options.onReady) options.onReady();
            return Result.ok(undefined);
        }

        try {
            if (this.shouldUseWorker()) {
                await this.initWorker(isMock);
                // App-developer review of c1585147: a worker attempt superseded while it started reports nothing ready.
                if (superseded()) return cancelled();
                if (options.onModelLoadProgress) {
                    options.onModelLoadProgress(100);
                }
                if (superseded()) return cancelled();   // the progress callback itself may have torn the engine down
                this.updateHeartbeat();
                options.onReady?.();
                return Result.ok(undefined);
            }

            // Lazy import transformers.js
            const transformers = await import('@xenova/transformers');
            if (superseded()) return cancelled();
            const { pipeline, env } = transformers;

            if (ENV.debug) {
                logger.debug({
                    hasPipeline: !!pipeline,
                    hasEnv: !!env,
                    allKeys: Object.keys(transformers)
                }, '[TransformersJS] Import check');
            }

            if (!env) {
                throw new Error('TransformersJS environment (env) is undefined. Check import logic.');
            }

            // Enable local models from the public directory
            env.allowLocalModels = true;
            env.localModelPath = '/models/';

            // STRICT NO-HF (release policy): Private STT is self-hosted. Load ONLY from the bundled
            // local assets and never reach out to Hugging Face. allowRemoteModels stays false for the
            // engine's whole lifetime (matches transformers-js.worker.ts), so a missing/misnamed local
            // model fails closed with a clear error instead of silently fetching from huggingface.co.
            env.allowRemoteModels = false;
            if (env.backends?.onnx?.wasm) {
                env.backends.onnx.wasm.wasmPaths = TRANSFORMERS_V2_WASM_PATH_PREFIX;
            }

            // Browser cache is only available in a real browser, not Happy-DOM/Node
            const isBrowser = typeof window !== 'undefined' &&
                typeof window.document !== 'undefined' &&
                !navigator.userAgent.includes('HappyDOM');

            env.useBrowserCache = isBrowser && !ENV.isE2E;
            const packageCandidate = (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate;
            if (packageCandidate?.modelPackage) {
                env.useBrowserCache = false;
                this.restorePackageFetch?.();
                this.restorePackageFetch = installVerifiedAssetFetch(modelResponsePins(packageCandidate),
                    [new URL(packageCandidate.assets.servedFrom + '/', window.location.origin).href]);
            }

            if (ENV.debug) {
                logger.debug({
                    isBrowser,
                    cacheEnabled: env.useBrowserCache,
                    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'none'
                }, '[TransformersJS] Env check');
            }

            // Report progress (transformers.js manages its own download progress callbacks)
            if (options.onModelLoadProgress) {
                options.onModelLoadProgress(0);
            }

            const aggregateProgress = createProgressAggregator(withEngineFile(setupFileBytes(
                (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate ?? effectiveCandidate().candidate)));
            const progress_callback = (data: ProgressEvent) => {
                // The download cannot be aborted: a superseded attempt keeps reporting after teardown (review of 29c088e4).
                if (superseded()) return;
                const percent = aggregateProgress(data);
                if (percent !== null) options.onModelLoadProgress?.(percent);
            };

            // Selected-model-aware: honor the resolved Private model's LOCAL asset dir (base.en default /
            // tiny.en fallback), not a hardcoded model — mirrors the worker path.
            const localModelId = this.resolvedModel().localId;
            const loadStart = performance.now();
            // Release and app-developer reviews of 38253831: pipeline() cannot be aborted, so a load that completes after a destroy/terminate
            // is disposed below instead of being published.
            let loaded: Pipeline;
            // CR-1: the same checked bytes the worker gives the library, for a browser without workers.
            const libraryLoader = env.useBrowserCache ? installVerifiedLibraryLoader(
                modelResponsePins(packageCandidate ?? effectiveCandidate().candidate),
                [new URL(`/models/${localModelId}/`, window.location.origin).href],
                (url, received) => progress_callback({ file: url.split(`/models/${localModelId}/`)[1], loaded: received })) : null;
            env.useCustomCache = libraryLoader !== null;
            if (libraryLoader) {
                env.useBrowserCache = false;
                env.customCache = libraryLoader.cache;
            }
            try {
                loaded = await pipeline(
                    'automatic-speech-recognition',
                    localModelId, // local directory name in public/models/ — local-only (allowRemoteModels=false)
                    {
                        // Use quantized model for faster loading
                        quantized: true,
                        progress_callback
                    }
                );
                // CR-1: the library can carry on without a file that was refused. That model is incomplete: release it, never announce it.
                const refused = libraryLoader?.refusal() ?? null;
                if (refused !== null) {
                    await Promise.resolve((loaded as { dispose?: () => Promise<unknown> }).dispose?.()).catch((disposeError: unknown) => {
                        this.recordReleaseFailure(new Error('[TransformersJS] disposing a pipeline with a refused file FAILED (release uncertain): '
                            + (disposeError instanceof Error ? disposeError.message : String(disposeError))));
                    });
                    throw refused;
                }
                // The library never reports the engine file; an opened model is certain proof that it is here.
                progress_callback({ status: 'done', file: ENGINE_FILE });
            } catch (error) {
                const localError = libraryLoader?.refusal() ?? error;
                // STRICT NO-HF: do NOT fall back to Hugging Face. Keep allowRemoteModels=false and fail
                // loudly with a clear, actionable local-model-unavailable error, so the no-HF/self-host
                // guarantee holds even when the worker path is unavailable (this main-thread fallback).
                logger.error({
                    sId: this.serviceId,
                    rId: this.runId,
                    eId: this.instanceId,
                    model: localModelId,
                    errorName: localError instanceof Error ? localError.name : typeof localError,
                    errorMessage: localError instanceof Error ? localError.message : String(localError),
                }, '[TransformersJS] Local model load failed; NOT falling back to Hugging Face (strict no-HF).');
                throw new Error(
                    `PRIVATE_LOCAL_MODEL_UNAVAILABLE: could not load local Private model "${localModelId}" from ` +
                    `${env.localModelPath}. Private STT is self-hosted and does not fetch from Hugging Face. ` +
                    `Original: ${localError instanceof Error ? localError.message : String(localError)}`,
                );
            } finally { libraryLoader?.release(); }
            if (superseded()) {
                // Teardown already ran for this lifetime; a successor may own `transcriber`. Release the late pipeline
                // and leave the successor's state alone.
                try {
                    await (loaded as { dispose?: () => Promise<unknown> }).dispose?.();
                } catch (disposeError) {
                    logger.warn({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, err: disposeError },
                        '[TransformersJS] Disposing a pipeline that completed after teardown failed.');
                    // #1858 (Codex P2): the teardown already reported success, so this late failure is the ONLY record that
                    // a pipeline is still alive. It is retained (sticky, like every failed release) and returned as an
                    // ordinary failure, never as a clean cancellation. The successor's `transcriber` is not touched.
                    const failure = new Error('[TransformersJS] init cancelled, and disposing the pipeline that completed after '
                        + `teardown FAILED (release uncertain): ${disposeError instanceof Error ? disposeError.message : String(disposeError)}`);
                    this.recordReleaseFailure(failure);
                    return Result.err(failure);
                }
                return cancelled();
            }
            this.transcriber = loaded;

            const loadTime = performance.now() - loadStart;
            logger.info({
                sId: this.serviceId,
                rId: this.runId,
                eId: this.instanceId,
                event: 'model_loaded',
                model: localModelId,
                load_time_ms: Math.round(loadTime),
                engine: 'transformersjs',
            }, '[TransformersJS] Engine initialized successfully.');

            const warmupStart = performance.now();
            await this.warmUpTranscriber();
            // Teardown during warm-up already released this lifetime; report nothing ready to whoever follows.
            if (superseded()) return cancelled();
            logger.info({
                sId: this.serviceId,
                rId: this.runId,
                eId: this.instanceId,
                event: 'warmup_complete',
                latency_ms: Math.round(performance.now() - warmupStart),
                engine: 'transformersjs',
            }, '[TransformersJS] Engine warm-up complete.');

            if (options.onModelLoadProgress) {
                options.onModelLoadProgress(100);
            }
            if (superseded()) return cancelled();   // the progress callback itself may have torn the engine down

            this.updateHeartbeat();

            if (options.onReady) {
                options.onReady();
            }

            return Result.ok(undefined);
        } catch (error) {
            const e = error instanceof Error ? error : new Error(String(error));
            // A superseded attempt's teardown already ran; the fetch hook, worker and requests now belong to its successor.
            // #1858 (Codex P2 on 703aa9d5): only the teardown's own rejection of this pending load is a cancellation; a
            // genuine worker fault that merely arrived after the teardown is still a failure.
            if (superseded()) return isTeardownRejection(e) ? cancelled() : Result.err(e);
            this.restorePackageFetch?.(); this.restorePackageFetch = null;

            // Check for common SPA 404 error (HTML returned instead of JSON)
            if (e.message.includes("Unexpected token '<'") || e.message.includes("Unexpected token <")) {
                logger.error({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] ❌ Model load failed with "Unexpected token <". This suggests a 404 error where the server returned index.html instead of the model file.');
            }

            logger.error({
                sId: this.serviceId,
                rId: this.runId,
                eId: this.instanceId,
                errorName: e.name,
                errorMessage: e.message,
            }, '[TransformersJS] Failed to initialize engine.');
            const activeWorker = this.worker as Worker | null;
            if (activeWorker) {
                activeWorker.terminate();
                this.worker = null;
            }
            this.pendingWorkerRequests.forEach(({ reject, clearTimers }) => {
                clearTimers();
                reject(e);
            });
            this.pendingWorkerRequests.clear();
            this.activeLoadRequestId = null;
            this.runtimeEvidence = null;
            this.loadedModel = null;
            this.retirePublishedRuntimeEvidence();
            return Result.err(e);
        }
    }

    protected async onStart(_mic?: MicStream, userWords: string[] = []): Promise<void> {
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, userWordsCount: userWords.length }, `[TransformersJS] Engine started at ${new Date().toISOString()}`);
        // #1818: this runs before recording is allowed. Without a working model the take is refused, never recorded and then lost.
        if (this.workerRelease) await this.workerRelease;
        if (this.workerLost) throw new Error('[TransformersJS] The speech model stopped; recording was not started.');
    }

    protected async onStop(): Promise<void> {
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Stopping engine...');
    }

    public async pause(): Promise<void> {
        await this.onPause();
    }

    protected async onPause(): Promise<void> {
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Pausing engine...');
    }

    public async resume(): Promise<void> {
        await this.onResume();
    }

    protected async onResume(): Promise<void> {
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Resuming engine...');
    }

    protected async onDestroy(): Promise<void> {
        this.restorePackageFetch?.(); this.restorePackageFetch = null;
        this.activeLoadRequestId = null;
        this.runtimeEvidence = null;
        this.loadedModel = null;
        this.retirePublishedRuntimeEvidence();
        logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] Destroying engine resources...');
        // App-developer review of 12552563: release the published main-thread pipeline, not only the reference to it. A failed dispose is
        // logged and never fails the teardown (the reference is gone either way).
        const published = this.transcriber as { dispose?: () => Promise<unknown> } | null;
        this.transcriber = null;
        if (published) {
            // A decode or warm-up still running on it keeps the session until it settles; teardown does not wait for it.
            const inFlight = [...this.mainThreadRuns];
            // Release review of 403e2cda: this lifetime's runs leave with it, so a later lifetime's dispose never waits for them.
            this.mainThreadRuns.clear();
            // #1858 (Codex P2 on 703aa9d5): a failed dispose is a failed release. It is retained (sticky) whether it ran
            // inside the teardown or was deferred behind an in-flight warm-up, never only logged; the reference is gone
            // either way, but the session may not be.
            const release = async () => {
                await Promise.allSettled(inFlight);
                try {
                    await published.dispose?.();
                } catch (disposeError) {
                    logger.warn({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, err: disposeError },
                        '[TransformersJS] Disposing the main-thread pipeline at teardown failed.');
                    throw new Error('[TransformersJS] disposing the main-thread pipeline at teardown FAILED (release uncertain): '
                        + (disposeError instanceof Error ? disposeError.message : String(disposeError)));
                }
            };
            if (inFlight.length) {
                this.deferRelease(release);
            } else {
                try { await release(); } catch (failure) { this.recordReleaseFailure(failure as Error); }
            }
        }
        // #1818: a worker that may be stuck in an abandoned pass is ended without waiting for its answer.
        const mayBeStuck = this.workerRelease !== null;
        this.workerRelease = null;
        this.workerLost = false;
        if (this.worker) {
            if (!mayBeStuck) try {
                await this.sendWorkerRequest({ type: 'destroy' });
            } catch (error) {
                logger.warn({
                    sId: this.serviceId,
                    rId: this.runId,
                    eId: this.instanceId,
                    err: error,
                }, '[TransformersJS] Worker destroy request failed.');
            }
            this.worker.terminate();
            this.worker = null;
        }
        this.pendingWorkerRequests.forEach(({ reject, clearTimers }) => {
            clearTimers();
            reject(new TeardownRejectionError('TransformersJS worker destroyed.'));
        });
        this.pendingWorkerRequests.clear();
    }

    /** #1818: the finished transcript with the fillers a second, prompted decode agrees on. Any failure or delay keeps it as it is. */
    private async addSpokenFillers(transcript: string, parts: string[], audio: Float32Array, hint: string, windowSeconds: number, stages?: PrivateFillerStages): Promise<{ text: string; mark: NewFillerMark }> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const again = audio.slice(0);
            const request = this.sendWorkerRequest({ type: 'fillers', audio: again, parts, hint, windowSeconds, budgetMs: FILLER_PASS_BUDGET_MS,
                ...(stages ? { captureEvidence: true, ...(window.__PRIVATE_V2_GAP_CHECK_ONLY__ === true ? { gapCheckOnly: true } : {}) } : {}) }, [again.buffer]);
            const response = await Promise.race([request, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FILLER_PASS_GIVE_UP_MS); })]);
            if (response === null) {
                // Nobody will read its answer: have the worker let go of the model, so the next take does not wait for it.
                this.worker?.postMessage({ id: 0, type: 'stop-fillers' });
                const release: Promise<void> = this.freeWorker(request).finally(() => { if (this.workerRelease === release) this.workerRelease = null; });
                this.workerRelease = release;
            }
            if (stages && response?.type === 'fillers' && response.stages) {
                stages.secondListen = { text: response.stages.agreedText, ms: response.stages.agreedMs };
                stages.gapCheck = { text: response.settled ? response.text : null, ms: response.latencyMs - response.stages.agreedMs };
            }
            // A pass that covered only part of the take is not used: its fillers would count one part of the take and not the rest.
            if (response?.type !== 'fillers' || !response.complete) return { text: transcript, mark: FILLER_MARKS.pauseCutPlain };
            logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, latency_ms: response.latencyMs, added: response.added, complete: response.complete, gapError: response.gapError ?? null },
                '[TransformersJS] Filler pass complete.');
            return { text: response.text, mark: !response.settled ? FILLER_MARKS.agreedOnly : response.agreed ? FILLER_MARKS.agreedAndSettled : FILLER_MARKS.settledOnly };
        } catch (error) {
            logger.warn({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, errorClass: error instanceof Error ? error.name : 'Error' },
                '[TransformersJS] Filler pass failed; the transcript is kept as decoded.');
            return { text: transcript, mark: FILLER_MARKS.pauseCutPlain };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /**
     * #1818: a pass stops itself between tokens, so one stuck inside the runtime never does. Its worker is then ended, and this engine
     * takes no more audio. The app builds a new engine for every take after the first, so none of them ever waits on the stuck one.
     */
    private async freeWorker(abandoned: Promise<unknown>): Promise<void> {
        const stuck = this.worker;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const letGo = await Promise.race([
            abandoned.then(() => true, () => true),
            new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), FILLER_PASS_RELEASE_MS); }),
        ]);
        if (timer) clearTimeout(timer);
        // A teardown already ended it, or it let go in time.
        if (letGo || !stuck || this.worker !== stuck) return;
        logger.warn({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[TransformersJS] The filler pass did not stop; ending its worker.');
        this.endWorker(stuck);
    }

    /**
     * The final decode of a whole take, within its own time. Out of time, its worker is ended: it would go on decoding for nobody
     * while the take is saved. The app builds a new engine for every take after the first (see `freeWorker`).
     */
    private async finalDecode(request: WorkerRequest, audio: Float32Array, budgetMs: number): Promise<WorkerResponse> {
        const worker = this.worker;
        try {
            return await this.sendWorkerRequest(request, [audio.buffer], Math.max(0, budgetMs), new FinalDecodeTimeoutError(budgetMs));
        } catch (error) {
            if (error instanceof FinalDecodeTimeoutError && worker && this.worker === worker) this.endWorker(worker);
            throw error;
        }
    }

    /** The same limit without a Worker. The run can't be ended, so no later take starts on this model (see `workerLost`). */
    private async withinFinalBudget<T>(run: Promise<T>, budgetMs: number): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([run, new Promise<never>((_, reject) => {
                timer = setTimeout(() => { this.workerLost = true; reject(new FinalDecodeTimeoutError(budgetMs)); }, Math.max(0, budgetMs));
            })]);
        } finally {
            clearTimeout(timer);
        }
    }

    private endWorker(worker: Worker): void {
        worker.terminate();
        this.worker = null;
        this.workerLost = true; // `loadedModel` stays: the finished take ran on it, and its save may read it now
        this.rejectPendingRequests(new Error('TransformersJS worker ended.'));
    }

    private rejectPendingRequests(error: Error): void {
        this.pendingWorkerRequests.forEach(({ reject, clearTimers }) => {
            clearTimers();
            reject(error);
        });
        this.pendingWorkerRequests.clear();
    }

    async transcribe(audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean; budgetMs?: number }): Promise<Result<string, Error>> {
        // Counted from the call, so a wait for an earlier pass to let go comes out of the same budget.
        const deadline = options?.final && options.budgetMs !== undefined ? performance.now() + options.budgetMs : null;
        if (this.workerRelease) await this.workerRelease;
        if (!this.transcriber && !this.worker) {
            return { isOk: false, error: new Error('TransformersJS engine not initialized. Call init() first.') };
        }

        this.updateHeartbeat(); // Standard contract: update heartbeat on activity

        /** The worker that keeps what its encoder answered for a filler pass. */
        let keepsForFillers: Worker | null = null;
        try {
            if (this.worker) {
                const workerAudio = audio.slice(0);
                const candidate = (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate
                    ?? effectiveCandidate().candidate;
                const profile = candidate.execution.decode;
                if (profile.kind !== 'whisper') throw new Error('Whisper adapter requires a Whisper decode profile');
                const decodeOptions = buildWhisperDecodeOptions(profile,
                    samplesToSeconds(audio.length, PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ), readPrivateDecodeOptionsOverride());
                const captureEvidence = window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__ === true;
                const fillersFollow = Boolean(options?.final && options.spokenFillers && profile.fillerHint);
                const request = { type: 'transcribe', audio: workerAudio, decodeOptions, captureEvidence,
                    ...(options?.final ? { finalWindowSeconds: profile.windowSeconds } : {}), ...(fillersFollow ? { fillersFollow } : {}) } as const;
                if (fillersFollow) keepsForFillers = this.worker;
                const response = deadline === null
                    ? await this.sendWorkerRequest(request, [workerAudio.buffer])
                    : await this.finalDecode(request, workerAudio, deadline - performance.now());
                if (response.type !== 'result') {
                    throw new Error(`Unexpected TransformersJS worker response: ${response.type}`);
                }

                if (captureEvidence) {
                    if (!response.inputEvidence) {
                        throw new Error('TransformersJS worker evidence was requested but not returned.');
                    }
                    window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__ = {
                        ...response.inputEvidence,
                        audioLengthSeconds: response.audioLengthSeconds,
                        latencyMs: response.latencyMs,
                    };
                }

                logger.info({
                    sId: this.serviceId,
                    rId: this.runId,
                    eId: this.instanceId,
                    event: 'inference_complete',
                    latency_ms: response.latencyMs,
                    audio_length_s: response.audioLengthSeconds,
                    engine: 'transformersjs-worker',
                    result_shape: response.resultShape
                }, '[TransformersJS] Worker transcription complete.');

                if (isPrivateTranscriptTraceEnabled()) {
                    logger.info({
                        sId: this.serviceId,
                        rId: this.runId,
                        eId: this.instanceId,
                        audio_samples: audio.length,
                        audio_length_s: Number(response.audioLengthSeconds.toFixed(3)),
                        extracted_length: response.transcript.length,
                        extracted_trim_length: response.transcript.trim().length,
                        raw_result: {
                            kind: 'worker-result',
                            resultShape: response.resultShape,
                            preview: redactTranscript(response.transcript),
                        },
                    }, '[PRIVATE_DIAG] transformers_worker_result_shape');
                }

                this.currentTranscript = response.transcript;
                this.updateHeartbeat();
                // #1818: not begun without the time to finish or be given up: the take must be saved before the finalize ceiling.
                const timeForPass = deadline === null || deadline - performance.now() >= FILLER_PASS_GIVE_UP_MS + FILLER_PASS_RELEASE_MS;
                delete window.__PRIVATE_V2_FILLER_STAGES__;
                if (options?.final && options.spokenFillers && response.parts && response.transcript.trim()) {
                    const stages: PrivateFillerStages | undefined = captureEvidence
                        ? { plain: { text: response.transcript, ms: response.latencyMs }, secondListen: null, gapCheck: null, mark: FILLER_MARKS.pauseCutPlain } : undefined;
                    if (stages) window.__PRIVATE_V2_FILLER_STAGES__ = stages;
                    if (!timeForPass || !profile.fillerHint) return { isOk: true, data: response.transcript, fillerMark: FILLER_MARKS.pauseCutPlain };
                    const pass = await this.addSpokenFillers(response.transcript, response.parts, audio, profile.fillerHint, profile.windowSeconds, stages);
                    if (stages) stages.mark = pass.mark;
                    this.currentTranscript = pass.text;
                    this.updateHeartbeat();
                    return { isOk: true, data: pass.text, fillerMark: pass.mark };
                }
                return { isOk: true, data: this.currentTranscript };
            }

            const start = performance.now();
            const audioLengthSeconds = samplesToSeconds(audio.length, PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ);
            const candidate = (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate
                ?? effectiveCandidate().candidate;
            const profile = candidate.execution.decode;
            if (profile.kind !== 'whisper') throw new Error('Whisper adapter requires a Whisper decode profile');
            const decodeOptions = buildWhisperDecodeOptions(profile, audioLengthSeconds, readPrivateDecodeOptionsOverride());
            const decode = this.transcriber as (audio: Float32Array, options: Record<string, unknown>) => Promise<string | TranscriptionResult>;
            const textOf = (value: string | TranscriptionResult) => (typeof value === 'string' ? value : value.text ?? value.transcript ?? '');
            // A finished take is cut at its pauses, exactly as in the worker.
            const { windows, audio: whole } = options?.final ? finishedTake(audio, profile.windowSeconds) : { windows: null, audio };
            const run = this.trackMainThreadRun(windows
                ? decodePauseWindows(windows, decodeOptions, async (part, partOptions) => {
                    // Nobody reads the rest of an abandoned take: past its limit, or after teardown, no further window may start.
                    if (this.isTerminated || this.workerLost || (deadline !== null && performance.now() >= deadline)) throw new Error('The take was abandoned.');
                    return textOf(await decode(part, partOptions));
                }).then(joinWindows)
                : decode(whole, decodeOptions));
            const result = deadline === null ? await run : await this.withinFinalBudget(run, deadline - performance.now());

            const latency = performance.now() - start;
            logger.info({
                sId: this.serviceId,
                rId: this.runId,
                eId: this.instanceId,
                event: 'inference_complete',
                latency_ms: Math.round(latency),
                audio_length_s: audioLengthSeconds,
                engine: 'transformersjs',
                result_shape: typeof result === 'string' ? 'string' : Object.keys(result).sort().join(',')
            }, '[TransformersJS] Transcription complete.');

            // Extract transcript from result
            const transcript = textOf(result);

            if (isPrivateTranscriptTraceEnabled()) {
                logger.info({
                    sId: this.serviceId,
                    rId: this.runId,
                    eId: this.instanceId,
                    audio_samples: audio.length,
                    audio_length_s: Number(audioLengthSeconds.toFixed(3)),
                    extracted_length: transcript.length,
                    extracted_trim_length: transcript.trim().length,
                    raw_result: summarizeRawResult(result),
                }, '[PRIVATE_DIAG] transformers_result_shape');
            }

            this.currentTranscript = transcript; // Sync with orchestrator buffer
            this.updateHeartbeat();
            return { isOk: true, data: transcript, ...(windows && options?.spokenFillers && transcript.trim() ? { fillerMark: FILLER_MARKS.pauseCutPlain } : {}) };
        } catch (error) {
            const e = error instanceof Error ? error : new Error(String(error));
            logger.error({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, err: e }, '[TransformersJS] Transcription failed.');
            return { isOk: false, error: e };
        } finally {
            // Always said, because a pass may not have come (no words, no time) or its request may never have left. After one that ran it changes nothing.
            if (keepsForFillers !== null && keepsForFillers === this.worker) {
                try {
                    this.worker.postMessage({ id: 0, type: 'stop-fillers' });
                } catch (error) {
                    logger.warn({ sId: this.serviceId, rId: this.runId, eId: this.instanceId, errorClass: error instanceof Error ? error.name : 'Error' },
                        '[TransformersJS] The worker could not be told to let go of the finished take.');
                }
            }
        }
    }


    /** The worker message handler. Extracted from the constructor closure so it can be driven directly. */
    private handleWorkerMessage(response: WorkerResponse, options: TranscriptionModeOptions): void {
        if (response.type === 'model-assets') {
            if (!this.isTerminated && response.id === this.activeLoadRequestId
                && this.pendingWorkerRequests.has(response.id)) {
                this.pendingWorkerRequests.get(response.id)?.noteSetupActivity?.();
                options.onModelAssetCheckpoint?.(response.checkpoint);
            }
            return;
        }
        if (response.type === 'setup-activity') {
            if (!this.isTerminated && response.id === this.activeLoadRequestId) {
                this.pendingWorkerRequests.get(response.id)?.noteSetupActivity?.(response.downloading ? 'download' : 'startup');
            }
            return;
        }
        if (response.type === 'progress') {
            // During a teardown's round trip to the worker, its progress belongs to no live attempt (review of 29c088e4).
            // Activity only: without every file's size the percent can read 100% too early, so it never ends the download phase.
            if (!this.isTerminated && response.id === this.activeLoadRequestId) {
                this.pendingWorkerRequests.get(response.id)?.noteSetupActivity?.();
            }
            if (!this.isTerminated) options.onModelLoadProgress?.(response.progress);
            return;
        }

        if (response.type === 'loaded') {
                // Loaded precedes ready on the same init request. Receipt presence is irrelevant
                // for cached loads; request ownership and single publication are mandatory.
                if (response.id !== this.activeLoadRequestId ||
                    !this.pendingWorkerRequests.has(response.id) || this.runtimeEvidence !== null) return;
            // The model is loaded: whatever download progress last said, setup is now in its startup phase.
            this.pendingWorkerRequests.get(response.id)?.noteSetupActivity?.('startup');
            // The model key THIS load request's worker reported (owned, published once): saved provenance reads only this.
            this.loadedModel = typeof response.model === 'string' && response.model.trim() ? response.model : null;
            this.runtimeEvidence = {
                initSucceeded: true,
                // The worker reports a legacy short key, not an introspected repository identity.
                modelId: null,
                backend: response.device?.startsWith('wasm') ? 'wasm' : null,
                fallbackOccurred: false,
            };
            // #1259: THE RECEIPT IS CAPTURED HERE, where the worker reports it. The main window's
            // Resource Timing never saw these fetches — they happened on the worker's timeline —
            // so this message is the only observation of the real transfer that exists.
            // ACCEPTED ONLY IF IT IS THIS ATTEMPT'S. A receipt from a superseded load — a candidate
            // switch, a retry after failure, a torn-down worker answering late — describes a
            // different acquisition, and attributing its numbers here is how model selection would
            // be argued from the wrong download. Exactly once, too: a duplicate cannot overwrite.
            const incoming = response.acquisition ?? null;
            if (receiptMatches(incoming, this.activeAttempt) && this.acquisitionReceipt === null) {
                this.acquisitionReceipt = incoming;
            } else if (incoming) {
                logger.warn({
                    sId: this.serviceId,
                    event: 'acquisition_receipt_rejected',
                    reason: this.acquisitionReceipt !== null ? 'duplicate' : 'stale_or_wrong_candidate',
                }, '[TransformersJS] ignoring an acquisition receipt that does not match the active attempt');
            }
            logger.info({
                sId: this.serviceId,
                rId: this.runId,
                eId: this.instanceId,
                event: 'model_loaded',
                model: response.model,
                load_time_ms: response.loadTimeMs,
                engine: 'transformersjs-worker',
                device: response.device,
                requestedThreads: response.requestedThreads,
                configuredThreads: response.configuredThreads,
                workerReportedThreads: response.workerReportedThreads,
                crossOriginIsolated: response.crossOriginIsolated,
            }, '[TransformersJS] Worker engine initialized successfully.');
            const published = {
                model: response.model,
                device: response.device ?? null,
                requestedThreads: response.requestedThreads ?? null,
                configuredThreads: response.configuredThreads ?? null,
                workerReportedThreads: response.workerReportedThreads ?? null,
                crossOriginIsolated: response.crossOriginIsolated === true,
                modelLoadTimeMs: response.loadTimeMs,
            };
            window.__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__ = published;
            this.publishedRuntimeEvidence = published;
            // Model-eval: record the ACTUAL model load time for the A/B download/latency trade-off.
            const loadedModel = this.resolvedModel();
            publishPrivateModelTelemetry({
                model: response.model,
                runtime: 'transformers-js',
                approxMB: loadedModel.approxMB,
                overridden: false,
                selectionSource: 'default',
                loadTimeMs: response.loadTimeMs,
                // Default tiny is bundled (local→remote fallback); candidates are remote-only.
                fallbackPath: 'local-only',
                // Privacy invariant: Private STT never routes to Cloud.
                cloudFallbackAttempted: false,
            });
            return;
        }

        const pending = this.pendingWorkerRequests.get(response.id);
        if (!pending) return;
        this.pendingWorkerRequests.delete(response.id);
        if (response.id === this.activeLoadRequestId) {
            this.activeLoadRequestId = null;
            if (response.type === 'error') { this.runtimeEvidence = null; this.loadedModel = null; this.retirePublishedRuntimeEvidence(); }
        }
        pending.clearTimers();

        if (response.type === 'error') {
            pending.reject(new Error(response.errorMessage));
        } else {
            pending.resolve(response);
        }
    }

    async terminate(): Promise<void> {
        // #1259: teardown retires the attempt too. A worker answering after termination describes an
        // acquisition nobody is waiting for.
        this.activeAttempt = null;
        await this.destroy();
    }

    private shouldUseWorker(): boolean {
        return typeof window !== 'undefined' &&
            typeof Worker !== 'undefined' &&
            typeof navigator !== 'undefined' &&
            !navigator.userAgent.includes('HappyDOM') &&
            !ENV.isTest;
    }

    /** #1259: the worker's own acquisition observation, or null when it could not be taken. */
    private acquisitionReceipt: AcquisitionReceipt | null = null;
    private runtimeEvidence: PrivateRuntimeEvidence | null = null;
    public getRuntimeEvidence(): PrivateRuntimeEvidence | null { return this.runtimeEvidence; }
    private loadedModel: string | null = null;
    public getLoadedModel(): string | null { return this.loadedModel; }
    /** The page-level identity object THIS engine published, so it retires only its own (never a successor's). */
    private publishedRuntimeEvidence: object | null = null;
    private retirePublishedRuntimeEvidence(): void {
        if (this.publishedRuntimeEvidence && window.__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__ === this.publishedRuntimeEvidence) {
            delete window.__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__;
        }
        this.publishedRuntimeEvidence = null;
    }
    /** The attempt currently in flight. Retired the moment the load settles, so a late receipt has
     *  nothing to match against. */
    private activeAttempt: AcquisitionAttempt | null = null;

    /**
     * What the WORKER measured while acquiring the model.
     *
     * Null means no receipt arrived, which is different from a receipt reporting zero: the first is an
     * absent observation, the second is a measured one. The caller must not collapse them.
     */
    public getAcquisitionReceipt(): AcquisitionReceipt | null {
        return this.acquisitionReceipt;
    }

    /** The attempt this engine last minted, so a caller can confirm the receipt is the one it asked for. */
    public getAcquisitionAttempt(): AcquisitionAttempt | null {
        return this.settledAttempt;
    }

    /** Retained after settlement purely so the caller can verify; never used to accept a receipt. */
    private settledAttempt: AcquisitionAttempt | null = null;

    private async initWorker(isMock?: boolean): Promise<void> {
        const options = (this.options || {}) as TranscriptionModeOptions;
        // STT-P6-HUMAN: reject an explicitly-requested-but-unsupported `?privateModel=` flag here,
        // before any worker/model load, instead of silently running tiny (which made invalid model
        // requests look honored). No flag or a valid candidate → no-op (default path unchanged).
        this.worker = new Worker(workerUrl, { type: 'module' });
        // #1259: assigned through a NAMED method so the acceptance decision below is addressable by
        // test. An inline closure can only be exercised by constructing a real Worker, which means the
        // receipt-authority rules could only ever be asserted about the source rather than run.
        const currentWorker = this.worker;
        this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
            if (this.worker !== currentWorker) return;
            this.handleWorkerMessage(event.data, options);
        };
        this.worker.onerror = (event) => {
            if (this.worker !== currentWorker) return;
            const error = new Error(event.message || 'TransformersJS worker failed.');
            this.pendingWorkerRequests.forEach(({ reject, clearTimers }) => {
                clearTimers();
                reject(error);
            });
            this.pendingWorkerRequests.clear();
            this.activeLoadRequestId = null;
            this.runtimeEvidence = null;
            this.loadedModel = null;
            this.retirePublishedRuntimeEvidence();
        };

        // The checked-in candidate selects the local model.
        // A flag-selected candidate is resolved on the main thread and passed to the worker.
        const modelCfg = this.resolvedModel();
        const selectedModel = modelCfg.key;
        publishPrivateModelTelemetry({
            model: selectedModel,
            runtime: 'transformers-js',
            approxMB: modelCfg.approxMB,
            overridden: false,
            selectionSource: 'default',
            loadTimeMs: null,
            fallbackPath: 'local-only',
            cloudFallbackAttempted: false,
        });
        // MINTED BEFORE ANYTHING IS FETCHED, from the candidate frozen at this instant.
        const candidateForAttempt = (this.options as { resolvedCandidate?: Candidate }).resolvedCandidate
            ?? effectiveCandidate().candidate;
        const attempt = mintAcquisitionAttempt(candidateForAttempt.id);
        this.activeAttempt = attempt;
        this.settledAttempt = attempt;
        this.acquisitionReceipt = null;
        this.runtimeEvidence = null;
        let response;
        try {
            response = await this.sendWorkerRequest({
                type: 'init',
                isE2E: Boolean(isMock),
                model: { key: selectedModel, localId: modelCfg.localId, remoteId: modelCfg.remoteId },
                // #1259: the worker measures its OWN acquisition, because the model is fetched there and
                // the main window's Resource Timing cannot see a worker's requests. It needs to know
                // which requests are the model's.
                assetPrefixes: acquisitionScopeFor(candidateForAttempt),
                responsePins: modelResponsePins(candidateForAttempt),
                libraryCache: !candidateForAttempt.modelPackage,
                expectedComponentGroups: acquisitionComponentGroupsFor(candidateForAttempt),
                ...(candidateForAttempt.execution.traceBrowserModelAssets && (this.options as TranscriptionModeOptions).onModelAssetCheckpoint
                    ? { modelAssetFiles: candidateForAttempt.execution.cacheFiles } : {}),
                // The setup timer's "every model file has arrived" (setupActivity). Without it, startup begins at `loaded`.
                ...(candidateForAttempt.execution.cacheFiles ? { setupFiles: candidateForAttempt.execution.cacheFiles } : {}),
                setupFileBytes: setupFileBytes(candidateForAttempt),
                attempt,
            });
        } finally {
            // RETIRED THE MOMENT THE LOAD SETTLES — success, failure or cancellation alike. After this
            // there is no active attempt for a late receipt to match, which is what makes "ignore the
            // stale one" a property of the code rather than of timing luck.
            this.activeAttempt = null;
        }
        // #1259: the receipt is captured in the message handler, not here: the `loaded` message arrives
        // BEFORE `ready`, and `sendWorkerRequest` resolves on `ready`.
        if (response.type !== 'ready') {
            throw new Error(`Unexpected TransformersJS worker init response: ${response.type}`);
        }
    }

    private sendWorkerRequest(
        request: WorkerRequest,
        transfer?: Transferable[],
        timeoutMs = TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS,
        timeoutError?: Error,
    ): Promise<WorkerResponse> {
        if (!this.worker) {
            return Promise.reject(new Error('TransformersJS worker is not available.'));
        }

        const id = ++this.workerRequestId;
        if (request.type === 'init') {
            this.activeLoadRequestId = id;
            this.runtimeEvidence = null;
            this.loadedModel = null;
            // A new initialization supersedes whatever any engine published: until THIS load reports, no model is current.
            delete window.__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__;
            this.publishedRuntimeEvidence = null;
        }
        return new Promise((resolve, reject) => {
            let pending: PendingWorkerRequest;
            const fail = (reason: string) => {
                if (this.pendingWorkerRequests.get(id) !== pending) return;
                this.pendingWorkerRequests.delete(id);
                pending.clearTimers();
                if (this.activeLoadRequestId === id) {
                    this.activeLoadRequestId = null;
                    this.runtimeEvidence = null;
                    this.loadedModel = null;
                    this.retirePublishedRuntimeEvidence();
                }
                reject(timeoutError ?? new Error(`TransformersJS worker request timed out: ${reason} (${request.type}).`));
            };
            if (request.type !== 'init') {
                const timeoutId = setTimeout(() => fail(`no response after ${timeoutMs}ms`), timeoutMs);
                pending = { resolve, reject, clearTimers: () => clearTimeout(timeoutId) };
            } else {
                let startingUp = false;
                const arm = () => setTimeout(() => fail(startingUp
                    ? `model startup did not finish within ${PRIVATE_SETUP_STARTUP_TIMEOUT_MS}ms`
                    : `model download stalled (no progress for ${PRIVATE_SETUP_STALL_TIMEOUT_MS}ms)`),
                startingUp ? PRIVATE_SETUP_STARTUP_TIMEOUT_MS : PRIVATE_SETUP_STALL_TIMEOUT_MS);
                let phaseTimer = arm();
                const armCap = () => setTimeout(() => fail(`model setup exceeded ${PRIVATE_SETUP_MAX_MS}ms`), PRIVATE_SETUP_MAX_MS);
                let capTimer = armCap();
                pending = {
                    resolve,
                    reject,
                    clearTimers: () => { clearTimeout(phaseTimer); clearTimeout(capTimer); },
                    noteSetupActivity: (phase) => {
                        if (phase === 'download') {
                            startingUp = false; // a file is (again) downloading: the stall budget applies
                            clearTimeout(capTimer); // reported only when bytes arrived (setupActivity.ts)
                            capTimer = armCap();
                        } else if (startingUp) {
                            return; // startup is one budget; later non-download messages do not extend it
                        } else if (phase === 'startup') {
                            startingUp = true;
                        }
                        clearTimeout(phaseTimer);
                        phaseTimer = arm();
                    },
                };
            }
            this.pendingWorkerRequests.set(id, pending);
            this.worker?.postMessage({ id, ...request }, transfer ?? []);
        });
    }
}
