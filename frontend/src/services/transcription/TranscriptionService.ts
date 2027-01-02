import type { IPrivateSTT } from '../../contracts/IPrivateSTT';
import type { CountedTranscript } from '@/contracts/fillerMethod';
import { Session } from '@supabase/supabase-js';
import { NavigateFunction } from 'react-router-dom';
import { isEqual } from 'lodash-es';
import { TranscriptionModeOptions, Transcript } from '@/services/transcription/modes/types';
import { detectRepetitionRisk } from '@/utils/repetitionRisk';

import { TranscriptionError } from './errors';
import { STTStrategy } from './STTStrategy';
import { STTStrategyFactory } from './STTStrategyFactory';
import { STTNegotiator } from './STTNegotiator';
import logger from '@/lib/logger';
import { redactTranscript } from '@/lib/logRedaction';
import { toast } from '@/lib/toast';
import {
  TranscriptionPolicy,
  TranscriptionMode,
  resolveMode,
  PROD_FREE_POLICY,
} from './TranscriptionPolicy';
import { useSessionStore } from '@/stores/useSessionStore';
import { calculateTranscriptStats, TranscriptStats } from '@/utils/fillerWordUtils';
import { TranscriptionFSM, TranscriptionState } from './TranscriptionFSM';
import { syncForensicAnchors, mapToRuntimeState, syncEngineReady } from '../../lib/forensicAnchors';
import { createMicStream } from './utils/audioUtils';
import { CaptureWithheldError } from './captureWithheld';
import { pushE2EEvent, isBridgeActive } from '@/lib/e2eProbe';
import { FailureManager } from './FailureManager';
import { publishTelemetry } from '../telemetry/sessionTelemetryBus';
import { isShadowMetricsEngineEnabled } from '../telemetry/shadowMetricsEngine';
import { MicStream } from './utils/types';
import { STT_CONFIG } from '@/config';
import { privatePreparationBudgetMs } from './preparationBudget';
import { ENV } from '@/config/TestFlags';
import { PRIV_CLOUD_AUDIO } from './sttConstants';
import { sessionManager } from './SessionManager';
import { DistributedLock } from '@/lib/DistributedLock';
import type { TranscriptUpdate, HistorySegment, SttStatus } from '@/types/transcription';
import type { LifecycleToken } from '../SpeechRuntimeController';
export { sanitizeTranscriptText } from './transcriptSanitizer';
import { sanitizeTranscriptText } from './transcriptSanitizer';
import { pausesAfterTidying } from '@/services/objective/meaning/spokenPauses';
import { pageModelStatus, pageModelStatusGeneration, publishPageModelStatus, type PageModelLoadSource } from './pageModelStatus';

import {
  saveSession,
  heartbeatSession,
  completeSession,
} from '@/lib/storage';

declare global {
  interface Window {
    __TRANSCRIPTION_SERVICE_INTERNAL__?: TranscriptionService;
    __PRIVATE_TRANSCRIPT_TRACE__?: boolean;
    __SS_TRANSCRIPT_TRACE__?: Array<Record<string, unknown>>;
    __SS_TRANSCRIPT_TRACE_SEQ__?: number;
  }
}

// Singleton managed via SessionManager
const isPrivateTranscriptTraceEnabled = () =>
  typeof window !== 'undefined' && Boolean(window.__PRIVATE_TRANSCRIPT_TRACE__);

const pushTranscriptLifecycleTrace = (stage: string, payload: Record<string, unknown> = {}) => {
  if (typeof window === 'undefined') return;
  window.__SS_TRANSCRIPT_TRACE__ = window.__SS_TRANSCRIPT_TRACE__ ?? [];
  window.__SS_TRANSCRIPT_TRACE_SEQ__ = (window.__SS_TRANSCRIPT_TRACE_SEQ__ ?? 0) + 1;
  window.__SS_TRANSCRIPT_TRACE__.push({
    sequence: window.__SS_TRANSCRIPT_TRACE_SEQ__,
    t: Number(performance.now().toFixed(1)),
    stage,
    timestamp: Date.now(),
    ...payload,
  });
  if (window.__SS_TRANSCRIPT_TRACE__.length > 1000) {
    window.__SS_TRANSCRIPT_TRACE__.shift();
  }
};

const normalizeTranscriptForMerge = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\w\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const appendTranscriptSegment = (base: string, segment: string): string => {
  const baseText = base.replace(/\s+/g, ' ').trim();
  const segmentText = segment.replace(/\s+/g, ' ').trim();
  if (!baseText) return segmentText;
  if (!segmentText) return baseText;

  const baseWords = baseText.split(/\s+/);
  const segmentWords = segmentText.split(/\s+/);
  const normalizedBaseWords = normalizeTranscriptForMerge(baseText).split(/\s+/).filter(Boolean);
  const normalizedSegmentWords = normalizeTranscriptForMerge(segmentText).split(/\s+/).filter(Boolean);

  let overlap = 0;
  const maxOverlap = Math.min(normalizedBaseWords.length, normalizedSegmentWords.length);
  for (let size = 1; size <= maxOverlap; size += 1) {
    const baseTail = normalizedBaseWords.slice(-size).join(' ');
    const segmentHead = normalizedSegmentWords.slice(0, size).join(' ');
    if (baseTail === segmentHead) overlap = size;
  }

  return [baseWords.join(' '), segmentWords.slice(overlap).join(' ')].filter(Boolean).join(' ').trim();
};

export const mergeFinalTranscriptUpdate = (currentTranscript: string, nextFinal: string): string => {
  const currentText = currentTranscript.trim();
  const nextText = nextFinal.trim();
  if (!currentText) return nextText;
  if (!nextText) return currentText;

  const currentNormalized = normalizeTranscriptForMerge(currentText);
  const nextNormalized = normalizeTranscriptForMerge(nextText);

  if (currentNormalized === nextNormalized || currentNormalized.endsWith(nextNormalized)) {
    return currentText;
  }

  if (nextNormalized.startsWith(currentNormalized)) {
    return nextText;
  }

  return appendTranscriptSegment(currentText, nextText);
};

/**
 * The transcript Stop saves: the engine's own transcript, unless the visible one (what the service has shown) is longer.
 * Streaming providers can expose useful live text as partial turns until the final turn arrives, so Stop/save must keep
 * that visible transcript instead of treating a missing provider final as an empty session.
 */
export const selectStopTranscript = (visibleTranscript: string, strategyTranscript: string): string => {
  const visible = visibleTranscript.trim();
  const strategy = strategyTranscript.trim();
  return visible.length > strategy.length ? visible : strategy || visible;
};

/**
 * @deprecated Use SpeechRuntimeController as the sole manager of service instances.
 * This is preserved only for the Controller's internal initialization.
 */
export function getTranscriptionService(options: Partial<TranscriptionServiceOptions> = {}, lock?: DistributedLock): TranscriptionService {
  return sessionManager.getOrCreateService(options, lock);
}

export const resetTranscriptionService = async (): Promise<void> => {
  await sessionManager.destroySession();
  syncForensicAnchors('IDLE', null);
};

// Types moved to src/types/transcription.ts

export interface TranscriptionServiceOptions {
  onTranscriptUpdate: (update: { transcript: Transcript }) => void;
  onModelLoadProgress: (progress: number | null) => void;
  onReady: () => void;
  onHistoryUpdate?: (history: HistorySegment[]) => void;
  session: Session | null;
  navigate: NavigateFunction;
  getAssemblyAIToken: () => Promise<string | null>;
  userWords?: string[];
  policy?: TranscriptionPolicy;
  mockMic?: MicStream;
  onModeChange?: (mode: TranscriptionMode | null) => void;
  onStatusChange?: (status: SttStatus) => void;
  /** #1089: capture backstop hit — the app must stop and finalize (see TranscriptionModeOptions). */
  onCaptureLimitReached?: (info: { bufferedSeconds: number; limitSeconds: number }) => void;
  /** The take's microphone was unplugged, switched off or refused by the browser mid-take: the app must stop and save what was said. */
  onMicrophoneLost?: () => void;
  onAudioData?: (data: Float32Array) => void;
  onError?: (error: Error) => void;
  watchdogIntervalMs?: number;
  watchdogTimeoutMs?: number;
}

/**
 * ARCHITECTURE:
 * TranscriptionService serves as a Facade (GoF Pattern).
 * It orchestrates between FSM (State), Factory (Creation), and FailureManager (Resilience).
 * 
 * Goal: Low cognitive load, high testability, single responsibility.
 */
/**
 * #1476 PM RETURN on the c4fd77b2 fix — WHICH ENGINES MAY STILL BE RUNNING IN THIS TAB. A service joins when its
 * engine is started for a take and leaves only when that engine is PROVEN done: a completed normal stop, or a
 * `destroy()` whose `strategy.terminate()` RESOLVED. The FSM's TERMINATED state is not that proof — `destroy()` enters it
 * before stopping the mic and awaiting termination — and neither is a detached reference. A rejected or never-settling
 * termination leaves the service here: its teardown is unconfirmed, and the account lease must be kept.
 */
const enginesNotConfirmedStopped = new Set<object>();

/** Stops a microphone, then its tracks one by one if any is left on, and reads back whether every track ended. Never throws. */
function stopMicAndConfirm(mic: MicStream): boolean {
  let stopped = true;
  try {
    mic.stop();
  } catch (error) {
    stopped = false;
    logger.warn({ error }, '[TranscriptionService] microphone stop failed; stopping its tracks');
  }
  let tracks: MediaStreamTrack[] = [];
  try {
    tracks = mic._mediaStream?.getTracks() ?? [];
  } catch { /* unreadable: only the stop call can answer */ }
  for (const track of tracks) {
    if (track.readyState !== 'live') continue;
    try {
      track.stop();
    } catch (error) {
      logger.warn({ error }, '[TranscriptionService] microphone track stop failed');
    }
  }
  return tracks.length > 0 ? tracks.every((track) => track.readyState !== 'live') : stopped;
}

export function hasEngineNotConfirmedStopped(): boolean {
    return enginesNotConfirmedStopped.size > 0;
}

/**
 * #1593 (live RWT cases 13/14; Browser PM counterexample 3) — the service whose Private model status the page shows.
 * A live state (setup, download, ready, recording, failure) makes its service the owner; a teardown (CLEANING_UP,
 * TERMINATED, IDLE) publishes only for the owner, so a late teardown of an old service never overwrites a successor's.
 */
let modelStatusOwner: string | null = null; // the owning service's `serviceId`
const TEARDOWN_STATES = new Set<TranscriptionState>(['IDLE', 'CLEANING_UP', 'TERMINATED']);

export default class TranscriptionService {
  public readonly serviceId: string;
  public fsm: TranscriptionFSM;
  private failureManager: FailureManager;
  public strategy: STTStrategy | null = null;
  /** J3.b: whether the current take runs the engine's overlap marker pass (Focus Points takes with points only). */
  private focusDetectionForTake = false;
  private mic: MicStream | null = null;
  private micFrameDisposer: (() => void) | null = null;
  private micFramePumpCount: number = 0;
  private micError: Error | null = null;
  // Diagnostic-only leaf of a failed start (mic / AudioWorklet / AudioContext / engine-init). Held
  // SEPARATELY from `lastError` on purpose: `lastError` drives the user-facing FAILED status copy, which
  // must stay safe/generic — the raw leaf (e.g. "Unable to load a worklet's module.") is exposed ONLY via
  // getStartError() for the controller to attach as the wrapper error's `cause` (→ Sentry), never to the UI.
  private startError: Error | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private isFrozen: boolean = false;

  private policy: TranscriptionPolicy;
  private options: TranscriptionServiceOptions;

  private lifecycleVersion: number = 0;
  private commandQueue: Promise<void> = Promise.resolve();
  private activeTasks: Set<LifecycleToken> = new Set();
  private negotiator: STTNegotiator;

  private startTimestamp: number = 0;
  private lastTranscriptTime: number = 0;
  private sessionId: string | null = null;
  private runId: string | null = null;
  private emissionsEnabled: boolean = false;
  private pendingTranscriptQueue: TranscriptUpdate[] = [];
  private startTime: number | null = null;
  private metadata: { engineVersion: string; modelName: string; deviceType: string } | null = null;

  private transcriptHistory: HistorySegment[] = [];

  private strategyCallbacks: TranscriptionModeOptions;
  private mode: TranscriptionMode | null = null;
  /** #891 Phase 5.6: monotonic sequence for shadow transcript telemetry (Private/Cloud). */
  private telemetrySeq = 0;
  private activeStrategyId: string | null = null;
  private strategyVersion: number = 0;

  /**
   * The user's setup decision, held for THIS facade only.
   *
   * It exists because a decision we could not write down is still a decision the user made. When the
   * receipt fails to persist (blocked site data, quota, a read-back that comes back empty) the session
   * continues on this flag instead of refusing, and the user is told plainly that it was not saved.
   *
   * Deliberately per-instance and never persisted: a new facade has no record to read, so it asks
   * again — which is the truth. A successful `recordConsent` writes the real receipt, and that is what
   * suppresses the prompt for the next facade; this flag never does that job.
   */
  private consentGrantedThisSession = false;
  private isModeLocked: boolean = false;
  private lastError: TranscriptionError | null = null;
  private idempotencyKey: string | null = null;

  private destroyPromise: Promise<void> | null = null;
  private readonly MIN_RECORDING_DURATION_MS = 100;
  private downloadController: AbortController | null = null;
  private modelLoadingProgress: number | null = 0;
  // MAXDEPTH Part 3: last integer percent pushed to the store, for source-level dedupe in
  // processModelLoadProgress (suppress duplicate-percent progress events). -1 = nothing emitted yet
  // (distinct from both null "reset" and 0..100), so the first real event always passes.
  private lastProcessedPercent: number | null = -1;
  private privateModelReady: boolean = false;
  // #891 immediate-start gate: false while the Private mic is warming after Record (UI shows
  // "Starting…"), flipped true when PrivateWhisper confirms stable frames (UI shows "Speak now").
  private privateMicReadyToSpeak: boolean = false;
  private privateDownloadAlternativeToastShown: boolean = false;
  private activeSubscriberId: string | null = null;
  private isTerminated: boolean = false;
  private isDestroyed: boolean = false;
  /**
   * #1593 (live RWT cases 13/14; Browser PM counterexamples 1-2): this service's setup FAILED (INIT_FAILED / FAILED) and
   * nothing has recovered it. Its own teardown — destroy() or reset() — must not project an ordinary `idle` / "Ready"
   * over that failure: the person would lose the failure and its Retry. Cleared only by an owned recovery (this service
   * re-entering a live state, e.g. Retry's re-initialization) or by a successor service taking the page.
   */
  private unresolvedSetupFailure = false;
  /**
   * J7.a — A REFUSED MICROPHONE IS NOT A FAILED MODEL.
   * Mic acquisition runs before any model work, so a denied/missing/busy microphone says nothing about Private setup.
   * Publishing it as model `error` made MicCard offer only "Retry Private setup", which re-runs setup and never records:
   * once the person allowed the microphone they needed a second press. Instead the page keeps the model status it showed
   * before the press (`ready` → Start, `download-required` → Download & start), so ONE press re-asks and records. The
   * actionable mic copy still comes from the start error. A genuine setup failure (INIT_FAILED, or FAILED after the mic
   * was acquired) is unchanged and keeps its Retry.
   */
  private micAcquisitionRefused = false;
  private modelStatusBeforeMic: string | null = null;
  /** #11 — where the engine load being prepared comes from; published with `loading` (see `pageModelStatus`). */
  private modelLoadSource: PageModelLoadSource | null = null;
  /**
   * J7.a (Sam ownership) — the page-status publication generation this attempt last saw: at the press, then after each of
   * its own publications. A refusal that arrives after anything else published (a newer service, or another writer such
   * as the foreground-return Retry) is LATE: it restores nothing and claims nothing, so it never overwrites a newer
   * attempt's status. Read from application state (`pageModelStatus`), never from the `data-model-status` signal.
   */
  private expectedModelStatusGeneration = 0;
  /** J7.a — the restored pre-press status is on the page; this service's own teardown must not project `idle` over it. */
  private micRefusalShown = false;
  /**
   * #1258 RWT round 2 finding A (run 38876581848) — a NEXT-TAKE preparation (`SpeechRuntimeController.prepareNextTake`)
   * builds and warms this service while the saved review is on screen. Its warm-up is not the user's: published, it
   * turned the cached model into `data-model-status=loading`, which disabled Start and read "Downloading private
   * transcription…". While this is set the service still runs its whole lifecycle, but publishes nothing to the page
   * (model/runtime status, stt status, load progress). The Start (or explicit download) that claims it clears the flag,
   * and the service then publishes its CURRENT state once — `ready`, or a genuine failure, truthfully.
   */
  private backgroundPreparation: boolean = false;
  /** The latest outcome a background preparation produced, handed to the page by the claim (review 6215165137). */
  private deferredStatus: SttStatus | null = null;
  private deferredError: Error | null = null;
  private deferredReady: boolean = false;
  private currentTranscript: string = '';
  private partialTranscript: string = '';

  public getFailureManager(): FailureManager {
    return this.failureManager;
  }

  public setBackgroundPreparation(on: boolean): void {
    if (this.backgroundPreparation === on) return;
    this.backgroundPreparation = on;
    if (on) return;
    const deferredStatus = this.deferredStatus;
    const deferredError = this.deferredError;
    const deferredReady = this.deferredReady;
    this.deferredStatus = null;
    this.deferredError = null;
    this.deferredReady = false;
    if (this.isDestroyed) return; // a disposed preparation hands nothing to anyone
    const state = this.fsm.getState();
    if (this.mode !== null) syncForensicAnchors(mapToRuntimeState(state), this.mode);
    else syncForensicAnchors(mapToRuntimeState(state));
    // The genuine latest outcome, now the user's — in the order a foreground warm-up publishes it.
    if (state === 'INIT_FAILED') this.markPrivateModelInitFailed(deferredError);
    this.handleStateChange(state);
    if (deferredError) {
      this.options.onError?.(deferredError);
      return;
    }
    if (state === 'READY' && this.privateModelReady) this.markPrivateModelReady();
    else if (state !== 'INIT_FAILED' && deferredStatus) this.options.onStatusChange?.(deferredStatus);
    if (deferredReady) this.options.onReady?.();
  }

  /** #1258 A — the one door for a status reaching the page: held (latest wins) while preparing in the background. */
  private emitStatus(status: SttStatus): void {
    if (this.backgroundPreparation) {
      this.deferredStatus = status;
      return;
    }
    this.options.onStatusChange?.(status);
  }

  /** #1258 A — the one door for an error reaching the controller: held while preparing in the background. */
  private emitError(error: Error): void {
    if (this.backgroundPreparation) {
      this.deferredError = error;
      return;
    }
    this.options.onError?.(error);
  }

  public isBackgroundPreparation(): boolean {
    return this.backgroundPreparation;
  }

  private setEngineReady(ready: boolean): void {
    syncEngineReady(ready);
  }

  private markPrivateModelReady(): void {
    if (this.mode !== 'private') return;

    this.privateModelReady = true;
    this.privateDownloadAlternativeToastShown = false;
    this.modelLoadingProgress = 100;
    // #1258 A — a background preparation's ready state, toast and delayed progress clear belong to the claim.
    if (this.backgroundPreparation) return;

    const state = (useSessionStore as unknown as {
      getState: () => {
        setModelLoadingProgress: (p: number | null) => void;
        setSTTStatus: (status: SttStatus) => void;
      }
    }).getState?.();

    if (state) {
      state.setModelLoadingProgress(100);
      state.setSTTStatus({
        type: 'ready',
        message: 'Private ready. Audio stays on this device; your transcript is saved with the session.',
        detail: 'On-device transcription is initialized for this browser tab.',
        progress: 100
      });
    }

    toast.success('Private ready. Audio stays on this device; your transcript is saved with the session.', {
      id: 'private-model-ready',
      duration: 5000,
    });

    setTimeout(() => {
      const currentState = (useSessionStore as unknown as {
        getState: () => {
          modelLoadingProgress: number | null;
          setModelLoadingProgress: (p: number | null) => void;
        }
      }).getState?.();
      if (currentState && currentState.modelLoadingProgress === 100) {
        currentState.setModelLoadingProgress(null);
      }
    }, 5000);
  }

  private markPrivateModelInitFailed(_error: unknown): void {
    if (this.mode !== 'private') return;

    this.privateModelReady = false;
    this.modelLoadingProgress = null;
    if (this.backgroundPreparation) return; // #1258 A — published by the claim
    this.setEngineReady(false);

    const state = (useSessionStore as unknown as {
      getState: () => {
        setModelLoadingProgress: (p: number | null) => void;
        setSTTStatus: (status: SttStatus) => void;
      }
    }).getState?.();

    if (state) {
      state.setModelLoadingProgress(null);
      state.setSTTStatus({
        type: 'init-failed',
        message: 'Private transcription could not finish setup.',
        detail: 'Check your internet connection, microphone permission and browser storage, then retry setup. Your audio stays on your machine.'
      });
    }
  }


  /**
   * Serializes async operations to prevent concurrent initialization races.
   */
  private async enqueue<T>(task: (token: LifecycleToken) => Promise<T>): Promise<T> {
    const token: LifecycleToken = { version: this.lifecycleVersion, cancelled: false };
    this.activeTasks.add(token);

    const wrapped = async (): Promise<T> => {
      try {
        if (token.cancelled || token.version !== this.lifecycleVersion) {
          return undefined as unknown as T;
        }
        return await task(token);
      } finally {
        this.activeTasks.delete(token);
      }
    };

    const next = this.commandQueue.then(wrapped);
    this.commandQueue = next.then(() => { }, () => { });
    return next;
  }

  /**
   * Atomic Readiness Gate
   * Ensures the STT strategy is initialized within a serialized queue.
   */
  public async ensureReady(expectedVersion: number): Promise<void> {
    return this.enqueue(async () => {
      if (this.lifecycleVersion !== expectedVersion) {
        logger.debug({ current: this.lifecycleVersion, expected: expectedVersion }, '[TranscriptionService] ensureReady ABORTED: lifecycleVersion mismatch');
        return;
      }

      // 1. Resolve strategy (Atomic)
      const strategy = STTNegotiator.negotiate(this.policy, this.options.onModeChange ? null : undefined);

      const newStrategy = STTStrategyFactory.create(strategy.mode, this.strategyCallbacks, this.policy);
      this.strategy = newStrategy;
      this.terminationConfirmed = false; // Sam (#1668): a new engine generation — an earlier stop proof never vouches for it
      this.engineProvenStopped = false;
      this.engineEpoch += 1;
      this.activeStrategyId = (newStrategy as unknown as { instanceId: string }).instanceId ?? Math.random().toString(36);

      // 2. Initialize
      await this.strategy.init();
    });
  }

  // Handlers populated via injection
  private dbHandlers?: {
    initDbSession: (mode: string, idempotencyKey: string, metadata: Record<string, unknown>) => Promise<string | null>;
    heartbeatSession: (sessionId: string) => Promise<void>;
    completeSession: (sessionId: string, transcript: string, duration: number) => Promise<void>;
  };

  private lock: DistributedLock;

  constructor(
    options: Partial<TranscriptionServiceOptions> = {},
    lock?: DistributedLock,
    private watchdogIntervalMs: number = 2000,
    private watchdogTimeoutMs: number = STT_CONFIG.HEARTBEAT_TIMEOUT_MS
  ) {
    logger.debug('[TranscriptionService] Initializing service');
    this.serviceId = Math.random().toString(36).substring(7);
    this.fsm = new TranscriptionFSM();
    this.negotiator = new STTNegotiator();
    this.setEngineReady(false);

    // 🛡️ Forensic Bridge (v0.7.0): Synchronous DOM signaling
    // Fired in the same tick as every FSM transition.
    this.fsm.subscribe((state: TranscriptionState) => {
      if (this.backgroundPreparation) return; // #1258 A — published once, on the claim
      const runtimeState = mapToRuntimeState(state);
      if (this.mode !== null) {
        syncForensicAnchors(runtimeState, this.mode);
      } else {
        syncForensicAnchors(runtimeState);
      }
    });

    // T=0 Signal: Ensure IDLE is written before any async transitions
    syncForensicAnchors('IDLE');
    this.failureManager = new FailureManager() as FailureManager;
    this.lock = lock || new DistributedLock();
    this.policy = (options.policy || PROD_FREE_POLICY) as TranscriptionPolicy;

    // 1. Initial stable options to avoid undefined closure crashes
    this.options = {
      onTranscriptUpdate: options.onTranscriptUpdate || (() => { }),
      onModelLoadProgress: options.onModelLoadProgress || (() => { }),
      onReady: options.onReady || (() => { }),
      session: options.session || null,
      navigate: options.navigate || ((() => { }) as unknown as NavigateFunction),
      getAssemblyAIToken: options.getAssemblyAIToken || (async () => null),
      userWords: options.userWords || [],
      policy: this.policy,
      mockMic: options.mockMic,
      onModeChange: options.onModeChange,
      onStatusChange: options.onStatusChange,
      onAudioData: options.onAudioData,
      onError: options.onError,
      onHistoryUpdate: options.onHistoryUpdate,
      onCaptureLimitReached: options.onCaptureLimitReached,
      onMicrophoneLost: options.onMicrophoneLost,
    };

    // 2. stable strategyCallbacks
    this.strategyCallbacks = {
      onTranscriptUpdate: (data) => {
        if (this.isTerminated) return;
        pushTranscriptLifecycleTrace('engine:emit', {
          engine: this.mode,
          type: data.transcript.final ? 'final' : 'partial',
          textLength: (data.transcript.final || data.transcript.partial || '').length,
          preview: redactTranscript(data.transcript.final || data.transcript.partial),
        });
        if (isPrivateTranscriptTraceEnabled()) {
          logger.info({
            serviceId: this.serviceId,
            mode: this.mode,
            isFinal: Boolean(data.transcript.final),
            hasPartial: Boolean(data.transcript.partial),
            textLength: (data.transcript.final || data.transcript.partial || '').length,
          }, '[PRIVATE_TRACE] service_transcript_callback');
        }
        // Capture intent BEFORE processTranscript (which sanitizes/merges and may blank the raw fields).
        const hadFinal = typeof data.transcript.final === 'string' && data.transcript.final.trim().length > 0;
        const hadPartial = typeof data.transcript.partial === 'string';
        // Deliver the transcript to the app FIRST — the shadow diagnostic below never precedes it.
        this.processTranscript(data);
        // #891 Phase 5.6/5.7 (SHADOW, PASSIVE): AFTER the app-facing emission, mirror the APP-FACING
        // committed transcript for the app-mic modes (Native self-publishes in NativeBrowser). We publish
        // `this.currentTranscript` — the post sanitize/merge/dedupe text the store sees, NOT the raw
        // segment — marked replacesRollingTranscript so TranscriptProcessor REPLACES (never re-accumulates
        // overlapping finals → no double-count). Gated on the shadow flag; publishTelemetry swallows errors.
        if (isShadowMetricsEngineEnabled() && this.mode === 'private') {
          if (hadFinal) {
            publishTelemetry({ type: 'transcript.final', mode: this.mode, t: performance.now(), text: this.currentTranscript, sequence: this.telemetrySeq++, replacesRollingTranscript: true });
          } else if (hadPartial) {
            publishTelemetry({ type: 'transcript.partial', mode: this.mode, t: performance.now(), text: this.partialTranscript, sequence: this.telemetrySeq++ });
          }
        }
      },
      onModelLoadProgress: (p) => {
        if (this.isTerminated) return;
        this.processModelLoadProgress(p);
      },
      onReady: () => {
        if (this.isTerminated) return;
        if (this.mode === 'private' && this.modelLoadingProgress !== null) {
          this.processModelLoadProgress(100);
        }
        if (this.backgroundPreparation) {
          this.deferredReady = true; // #1258 A — delivered by the claim
          return;
        }
        this.options.onReady?.();
      },
      onStatusChange: (status) => {
        if (this.isTerminated) return;
        if (typeof status.progress === 'number') {
          this.processModelLoadProgress(status.progress);
        }
        this.emitStatus(status);
      },
      onError: (error) => {
        if (this.isTerminated) return;
        this.idempotencyKey = null; // Reset on failure

        // #1320: Native/Web-Speech is retired — there is no cross-engine fallback. Private's only internal
        // fallback (v2 <-> v4) is handled downstream, so a strategy error is terminal.
        this.fsm.transition({ type: 'ERROR_OCCURRED', error });
        this.emitError(error);
      },
      // Private's engine owns the mic frames (the service pump skips analysis for Private), so its frames reach
      // pause/mic-level analysis only through here. Read options at call time: the controller attaches via subscribe().
      onAudioData: (data) => {
        if (this.isTerminated) return;
        this.options.onAudioData?.(data);
      },
      onConnectionStateChange: (s) => {
        // Connection state is usually global to the strategy/service
        this.emitStatus({ type: s === 'connected' ? 'ready' : 'info', message: `Connection ${s}` });
      },
      session: options.session || null,
      navigate: options.navigate || ((() => { }) as unknown as NavigateFunction),
      getAssemblyAIToken: options.getAssemblyAIToken || (async () => null),
      userWords: options.userWords || [],
      serviceId: this.serviceId,
      runId: this.runId || 'unknown'
    };

    // Expose callbacks for deterministic probing
    if (isBridgeActive()) {
      const win = window as unknown as Record<string, { _activeCallbacks?: TranscriptionModeOptions }>;
      if (win.__SS_E2E__) {
        win.__SS_E2E__._activeCallbacks = this.strategyCallbacks;
      }
    }

    this.fsm.subscribe(state => this.handleStateChange(state));

    // DB Persistence Wiring
    this.dbHandlers = {
      initDbSession: async (mode, idempotencyKey, metadata) => {
        // Record only if session is bound and policy permits persistence
        if (!this.options.session?.user) return null;
        // Map to saveSession contract
        const result = await saveSession(
          { user_id: this.options.session.user.id, mode } as unknown as never,
          { id: this.options.session.user.id } as unknown as never,
          mode,
          idempotencyKey,
          metadata as unknown as never
        );
        if (result.status === 'usage_exceeded') throw new Error('Usage limit exceeded');
        if (result.status === 'failed') throw new Error('Failed to create session');
        return result.session.id;
      },
      heartbeatSession: async (sessionId) => {
        await heartbeatSession(sessionId);
      },
      completeSession: async (sessionId, _transcript, duration) => {
        // #1306: the persistence interface is transcript-free. This legacy adapter carries no derived metrics
        // or next action, so it can only finalize duration — never fabricate a completed metrics-only session.
        void _transcript;
        await completeSession(sessionId, { duration });
      }
    };
  }



  /**
   * Explicitly initiates model download at user request.
   * Resets DOWNLOAD_REQUIRED gate via FSM so normal initialization proceeds.
   * Do not call from automatic warm-up pulses — use warmUp() for those.
   */
  public async initiateDownload(mode?: TranscriptionMode): Promise<void> {
    const targetMode = mode || this.mode || 'private';
    const { mode: negotiatedMode, isMock } = STTNegotiator.negotiate(this.policy, targetMode);

    // 🛡️ RACECONDITION FIX: Clear idempotency key to allow re-initialization
    // after a background pulse has gated.
    this.idempotencyKey = null;

    await this.initializeStrategy(negotiatedMode, isMock, true);
  }

  public async warmUp(mode: TranscriptionMode): Promise<void> {
    const { mode: negotiatedMode, isMock } = STTNegotiator.negotiate(this.policy, mode);
    try {
      await this.initializeStrategy(negotiatedMode, isMock, false); // Background pulse — stop at DOWNLOAD_REQUIRED
    } catch (error) {
      logger.debug({ error, mode: negotiatedMode }, '[TranscriptionService] Warm-up failed (ignoring)');
    }
  }

  /**
   * Mode-Neutral Strategy Initialization.
   * Probes availability, handles BLOCKED states, and prepares strategy.
   */
  private async initializeStrategy(mode: TranscriptionMode, isMock: boolean = false, forceExplicit: boolean = false): Promise<void> {
    // 🛡️ RE-ENTRY GUARD: Prevent redundant initialization for the SAME mode
    if (this.fsm.is('ENGINE_INITIALIZING') && this.mode === mode) {
      logger.warn({ mode, isMock }, '[TranscriptionService] initializeStrategy already in progress for this mode — skipping');
      return;
    }

    logger.debug('[TRACE] STRATEGY_RESOLVE_START');

    /**
     * Engine Mode Validation Invariant.
     * Prevents unplanned mode switches after a strategy has been explicitly requested.
     * A mode can ONLY be switched to if it is the explicitly requested user mode
     * (from policy.preferredMode) or if preferredMode is completely unset.
     */
    // 🛡️ Engine Mode Validation Invariant
    if (this.policy.preferredMode && mode !== this.policy.preferredMode && mode !== 'mock') {
      throw new Error(`[Invariant Violation] Implicit mode switch detected: negotiated mode '${mode}' does not match explicit user preference '${this.policy.preferredMode}'`);
    }

    // 🛡️ 1. Mode Lock Guard: Block mid-session pivots (Security Invariant)
    if (this.isModeLocked && this.mode !== null && this.mode !== mode) {
      throw TranscriptionError.modeLocked(this.mode, mode);
    }

    // 🛡️ 2. Session Isolation: Purge old strategy BEFORE persisting new mode (Zombie prevention)
    if (this.strategy && this.mode !== mode) {
      this.strategyVersion++;
      try { await this.strategy.terminate(); } catch (e) { logger.warn({ e }, '[TranscriptionService] Strategy terminate failed during mode switch'); }
      this.strategy = null;
      this.activeStrategyId = null;
    }

    // 🏁 3. Persist Identity: Secure identity BEFORE engine creation (Logic Tier Fix)
    this.idempotencyKey = this.idempotencyKey || Math.random().toString(STT_CONFIG.ALPHANUMERIC_RADIX).substring(7);
    this.mode = mode;
    if (!this.backgroundPreparation) syncForensicAnchors(mapToRuntimeState(this.fsm.getState()), this.mode);

    // Sam (#1668): preparing an engine — a new instance OR the preserved one — is a new engine generation; an earlier
    // stop's proof never vouches for it until it is itself proven off.
    this.terminationConfirmed = false;
    this.engineProvenStopped = false;
    this.engineEpoch += 1;

    // 🏗️ 4. Strategy Lifecycle: Instantiate or Preserve
    if (!this.strategy) {
      logger.debug('[TRACE] FACTORY_CREATE_START');

      const tempId = Math.random().toString(36).substring(7);
      this.activeStrategyId = tempId;

      const isolatedCallbacks: TranscriptionModeOptions = {
        ...this.strategyCallbacks,
        onTranscriptUpdate: (data) => {
          if (this.activeStrategyId !== tempId) return;
          if (!this.emissionsEnabled) {
            this.pendingTranscriptQueue.push(data);
            return;
          }
          this.strategyCallbacks.onTranscriptUpdate(data);
        },
        onReady: () => {
          if (this.activeStrategyId !== tempId) return;
          this.strategyCallbacks.onReady();
        },
        onModelLoadProgress: (p) => {
          if (this.activeStrategyId !== tempId) return;
          this.strategyCallbacks.onModelLoadProgress?.(p);
        },
        onStatusChange: (status) => {
          if (this.activeStrategyId !== tempId) return;
          // #891: Private drives the warming->recording (Speak now) cue from real mic readiness.
          // Track it so the FSM status mapping doesn't revert "Speak now" back to "Starting…".
          if (mode === 'private') {
            if (status.type === 'warming') this.privateMicReadyToSpeak = false;
            else if (status.type === 'recording') this.privateMicReadyToSpeak = true;
          }
          this.strategyCallbacks.onStatusChange?.(status);
        },
        onCaptureLimitReached: (info) => {
          if (this.activeStrategyId !== tempId) return;
          this.options.onCaptureLimitReached?.(info);
        },
        onAudioData: (data) => {
          if (this.activeStrategyId !== tempId) return;
          this.strategyCallbacks.onAudioData?.(data);
        },
        onError: (err) => {
          if (this.activeStrategyId !== tempId) return;
          if (mode === 'private') {
            this.failureManager.recordPrivateFailure();
          }
          this.strategyCallbacks.onError?.(err);
        }
      };

      const newStrategy = STTStrategyFactory.create(mode, isolatedCallbacks, this.policy);
      this.strategy = newStrategy;
      logger.debug('[TRACE] FACTORY_CREATE_END');
    }

    // 🛡️ 2. Availability Probe (Heartbeat Guard)
    let availability = typeof this.strategy.checkAvailability === 'function'
      ? await this.strategy.checkAvailability()
      : { isAvailable: true };

    // #1259: captured at METHOD scope so the acquisition trigger below reads the same value the
    // availability gates used. Recomputing it later would ask a state machine that has since moved on.
    let isExplicitInit = forceExplicit;

    // Skip availability gating for 'mock' mode
    if (mode !== 'mock') {
      isExplicitInit = this.fsm.is('ENGINE_INITIALIZING') || forceExplicit;

      // Gate 1: the user has to be ASKED, and must be able to answer.
      //
      // CONSENT_REQUIRED used to fall through to Gate 2 and become a hard engine failure, so a Moonshine
      // selection was permanently unstartable: the consent machinery could refuse but nothing could ever
      // grant. An unanswerable question is worse than no question — it reads to the user as the product
      // being broken.
      //
      // It joins the download-consent path because that path already IS the consent interaction: the
      // user is shown what will be downloaded and clicks to proceed. The click arrives here as an
      // explicit init, which is where the receipt is recorded.
      // A consent already granted in THIS session is not asked again, saved or not. Without this, a
      // second init after an unsaved grant re-enters the download prompt mid-session.
      if (!availability.isAvailable && availability.reason === 'CONSENT_REQUIRED' && this.consentGrantedThisSession) {
        availability = { isAvailable: true };
      }
      const needsUserDecision = availability.reason === 'CACHE_MISS' || availability.reason === 'CONSENT_REQUIRED';
      if (!availability.isAvailable && needsUserDecision) {
        if (!this.fsm.is('DOWNLOAD_REQUIRED') && !isExplicitInit
          && !this.fsm.is('READY') && !this.fsm.is('RECORDING')) {
          this.fsm.transition({ type: 'DOWNLOAD_REQUIRED' });
        }

        this.emitStatus({
          type: 'download-required',
          message: 'Private model needs a one-time download.',
          // The consent copy is the STRATEGY'S, not a generic line: it names the real maximum for the
          // selected model and says the download may need to happen again if storage is cleared. The
          // generic sentence claimed the download happens "once", which for a runtime whose cache we
          // cannot inspect is a promise we are not in a position to make.
          detail: availability.reason === 'CONSENT_REQUIRED' && availability.message
            ? availability.message
            : 'Download once to use offline transcription in this browser.',
          progress: 0
        });

        if (!isExplicitInit) return; // background pulse — stop here

        // THE AFFIRMATIVE ACT. Reaching here on an explicit init means the user saw the size and chose
        // to continue, so the receipt is recorded before initialisation rather than after: a load that
        // fails partway still consumed their bandwidth with their agreement, and re-asking on the next
        // attempt would punish them for our failure.
        const strategy = this.strategy as { grantModelConsent?: () => void };
        if (availability.reason === 'CONSENT_REQUIRED') {
          // REQUIRED, NOT OPTIONAL. `strategy.grantModelConsent?.()` no-ops when the method is absent,
          // so a strategy without a consent recorder proceeded to initialise the model as though the
          // decision had been saved: the download ran, nothing was persisted, and the next session asked
          // again. Every step reported success while the user was stuck in a loop.
          //
          // A build that cannot record a decision the user just made must stop, visibly and by name.
          if (typeof strategy.grantModelConsent !== 'function') {
            const error = TranscriptionError.engineFailure(
              mode,
              'STT_CONSENT_AUTHORITY_MISSING: consent cannot be recorded, so initialization must not proceed',
            );
            logger.error({ mode }, '[TranscriptionService] Strategy cannot record model consent; refusing to initialize');
            this.fsm.transition({ type: 'ERROR_OCCURRED', error });
            this.emitStatus({ type: 'error', message: 'Private model consent could not be saved.' });
            throw error;
          }
          try {
            // Persisted. The RECEIPT is what stops the next facade asking — deliberately not the
            // in-memory flag, which is per-instance and could never reach another facade. Setting it
            // here was dead code: a successful write makes `checkAvailability` report available, so the
            // flag was never read on this path. No mutant could kill it, which is how it was found.
            strategy.grantModelConsent();
          } catch (cause) {
            // STORAGE FAILURE MUST NOT MAKE PRIVATE STT UNUSABLE. Refusing here was worse than the bug
            // it replaced: a user with blocked site data clicked "Set up Private" and could never
            // transcribe at all, when the honest outcome is that their setup works NOW and may be asked
            // for again later. The user's decision is real — only our record of it failed.
            //
            // So: warn, do not claim it was saved, and let this session proceed. The grant is held in
            // memory for THIS facade only, which is exactly the truth — nothing was written, so a new
            // facade legitimately asks again.
            logger.warn({ mode, cause }, '[TranscriptionService] Consent could not be persisted; continuing this session unsaved');
            this.consentGrantedThisSession = true;
            this.emitStatus({
              type: 'warning',
              message: 'Setup couldn\u2019t be saved. You may be asked to set up Private again next time.',
            });
          }
          // RE-ASK, DO NOT REUSE. The result above was computed BEFORE the grant, and the gate below
          // still reads it: recording consent and then failing on the stale pre-consent answer left a
          // first-time user unable to start at all — they clicked the button, we saved their decision,
          // and then told them it had failed. The receipt exists now, so the honest thing is to ask the
          // strategy again rather than reason about what the old answer would have become.
          availability = typeof this.strategy.checkAvailability === 'function'
            ? await this.strategy.checkAvailability()
            : { isAvailable: true };
          // When the receipt could not be written, the strategy still answers CONSENT_REQUIRED — it has
          // no record to read. Asking again inside the same live session would show the setup prompt a
          // second time for a decision the user already made, so the in-memory grant stands in for the
          // receipt HERE ONLY, and never across facades.
          if (!availability.isAvailable && availability.reason === 'CONSENT_REQUIRED' && this.consentGrantedThisSession) {
            availability = { isAvailable: true };
          }
          if (availability.isAvailable) {
            this.emitStatus({ type: 'download-required', message: 'Preparing the private model…', progress: 0 });
          }
        }
        // explicit init — fall through to strategy.init()
      }

      // Gate 2: General availability failure.
      //
      // Recomputed from the CURRENT availability, not the one Gate 1 saw. Hard-coding `!== 'CACHE_MISS'`
      // here is what let CONSENT_REQUIRED fall through to a hard failure even after the user had granted
      // it: a second reason meaning "ask the user" existed, and only one of the two gates knew.
      const stillNeedsUserDecision =
        availability.reason === 'CACHE_MISS' || availability.reason === 'CONSENT_REQUIRED';
      if (!availability.isAvailable && !stillNeedsUserDecision) {
        const error = TranscriptionError.engineFailure(mode, availability.message || 'Strategy unavailable');
        logger.error({ mode, reason: availability.reason }, '[TranscriptionService] Strategy NOT AVAILABLE. Gating execution.');
        this.fsm.transition({ type: 'ERROR_OCCURRED', error });
        this.emitStatus({
          type: 'error',
          message: availability.message || 'Strategy blocked'
        });
        throw error;
      }
      // If isExplicitInit and !isAvailable due to CACHE_MISS — falls through to init()
    }

    // 4. Prepare Strategy (PREPARING state)
    // #11 — this load is a download only when the probe just found the model missing; a load from the cache, or one the
    // probe could not see into, is "Preparing", never "Downloading" (`pageModelStatus` holds the rule).
    this.modelLoadSource = !availability.isAvailable && availability.reason === 'CACHE_MISS' ? 'download' : null;
    this.fsm.transition({ type: 'ENGINE_INIT_REQUESTED' });
    try {
      const version = this.strategyVersion;
      const strategy = this.strategy;
      if (!strategy) return;

      logger.debug('[TRACE] ENGINE_INIT_START');
      // #1259: NAME WHY THIS LOAD IS HAPPENING, from the authority that knows. `isExplicitInit` is
      // already the distinction between a user act and a background pulse; without passing it the
      // acquisition telemetry reported every load as `explicit-setup`, including warm-ups that found
      // the model cached and initialised it — the cheapest loads there are, averaged into the
      // population that measures what a user actually waits for.
      const acquiring = this.strategy as { setAcquisitionTrigger?: (t: 'warmup' | 'explicit-setup') => void };
      acquiring.setAcquisitionTrigger?.(isExplicitInit ? 'explicit-setup' : 'warmup');
      const initResult = await this.strategy.init(privatePreparationBudgetMs(mode,isMock), isMock);

      if (version !== this.strategyVersion) {
        logger.debug('[TranscriptionService] initializeStrategy aborted: strategy version mismatch');
        return;
      }

      if (!initResult.isOk) {
        const error = (initResult as { isOk: false; error: Error }).error;
        throw error || new Error('STRATEGY_INIT_FAILURE');
      }

      // Final READY transition
      if (this.fsm.is('ENGINE_INITIALIZING') || this.fsm.is('DOWNLOADING')) {
        logger.info({ runId: this.runId, mode: this.mode }, '[TranscriptionService] Strategy initialized. Transitioning to READY.');
        this.fsm.transition({ type: 'ENGINE_INIT_SUCCESS' });
        this.markPrivateModelReady();
        pushE2EEvent('ENGINE_READY', { serviceId: this.serviceId, source: 'TranscriptionService', sessionId: this.sessionId });
      }
    } catch (error: unknown) {
      logger.error({ error }, '[DIAGNOSTIC HEARTBEAT ERROR]');
      const err = error as { code?: string; message?: string };
      // CACHE_MISS can be thrown or returned during init
      if (err?.code === 'CACHE_MISS' || err?.message?.includes('CACHE_MISS')) {
        logger.warn({ mode }, '[TranscriptionService] Model CACHE_MISS detected during init. transitioning to DOWNLOAD_REQUIRED.');
        if (!this.fsm.is('READY') && !this.fsm.is('RECORDING')) {
          this.fsm.transition({ type: 'DOWNLOAD_REQUIRED' });
        }
        this.emitStatus({
          type: 'download-required',
          message: 'Private model needs a one-time download.',
          detail: 'Download once to use offline transcription in this browser.',
          progress: 0
        });
        return;
      }

      if (mode === 'private') {
        this.failureManager.recordPrivateFailure();
        logger.warn({
          errorName: err?.constructor?.name,
          errorMessage: err?.message,
          errorCode: err?.code,
        }, '[TranscriptionService] Private model setup failed. Restoring explicit retry state.');

        this.markPrivateModelInitFailed(error);
        if (this.fsm.is('ENGINE_INITIALIZING') || this.fsm.is('DOWNLOADING') || this.fsm.is('DOWNLOAD_COMPLETE')) {
          this.fsm.transition({ type: 'INIT_FAILED', error: error as Error });
          return;
        }

        if (!this.fsm.is('READY') && !this.fsm.is('RECORDING')) {
          this.fsm.transition({ type: 'DOWNLOAD_REQUIRED' });
        }

        this.emitStatus({
          type: 'download-required',
          message: 'Private model setup did not complete.',
          detail: 'Retry the local model setup. Check browser storage if setup fails again. Your audio stays on your machine.',
          progress: 0
        });
        return;
      }

      // #1320: no Native fallback — a failed Private init is terminal (v2<->v4 retry is handled downstream).
      logger.error({ mode, error }, '[TranscriptionService] Strategy preparation failed');
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      throw error;
    }
  }

  /**
   * Primary Entry Point: Pre-warms the microphone stream.
   */
  public async init(): Promise<{ success: boolean }> {
    if (this.fsm.is('READY') || this.fsm.is('RECORDING') || this.fsm.is('ENGINE_INITIALIZING')) {
      return { success: true };
    }

    if (this.fsm.is('TERMINATED')) {
      this.fsm.transition({ type: 'RESET_REQUESTED' });
      this.destroyPromise = null; // Reset lock to allow future destruction
    }

    if (!this.fsm.is('IDLE') && !this.fsm.is('FAILED')) {
      logger.debug({ state: this.fsm.getState() }, '[TranscriptionService] init() called in unexpected state');
    }

    // #891: re-arm the immediate-start gate for this recording so a stale value from a prior
    // session can't let the FSM emit "Speak now" before the mic has warmed up.
    this.privateMicReadyToSpeak = false;
    this.assertMayCapture();
    this.modelStatusBeforeMic = pageModelStatus();
    this.expectedModelStatusGeneration = pageModelStatusGeneration();
    this.fsm.transition({ type: 'START_REQUESTED' });

    // 1. Mic Acquisition
    try {
      if (this.options.mockMic) {
        this.mic = this.options.mockMic;
      } else {
        this.mic = await createMicStream();
      }
      this.watchMicrophone(this.mic);
      this.fsm.transition({ type: 'MIC_ACQUIRED' });
    } catch (error) {
      this.micError = error as Error;
      this.micAcquisitionRefused = true; // J7.a — see `micAcquisitionRefused`
      // #P1-observability: keep the diagnostic leaf so the controller can attach it as the wrapper's
      // cause. logger.error surfaces it to the CONSOLE for live debugging (console breadcrumbs are
      // dropped from Sentry by design — logRedaction — so this cannot leak transcript/PII there).
      // Deliberately does NOT set lastError → user-facing FAILED copy stays safe/generic.
      this.startError = error as Error;
      logger.error(
        { errName: (error as Error)?.name, errMessage: (error as Error)?.message },
        '[TranscriptionService] mic/worklet acquisition failed during init — recording start will fail',
      );
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      return { success: false };
    }
    this.assertMayCapture(); // the person can take minutes to answer the prompt

    // 2. Unified Strategy Enrollment (Authoritative Gate - Consolidates Task 5.1.1)
    const requestedMode = this.policy.preferredMode || 'private';
    const { mode, isMock } = STTNegotiator.negotiate(this.policy, requestedMode);

    try {
      await this.initializeStrategy(mode, isMock);

      // ✅ READINESS RESTORATION: Ensure we settle in READY (Authoritative for Task 5.1.1)
      if (this.fsm.is('ENGINE_INITIALIZING')) {
        this.fsm.transition({ type: 'ENGINE_INIT_SUCCESS' });
        pushE2EEvent('ENGINE_READY', { serviceId: this.serviceId, source: 'TranscriptionService', sessionId: this.sessionId });
      }

      return { success: true };
    } catch (error) {
      // initializeStrategy already transitions FSM to ERROR_OCCURRED and logs
      return { success: false };
    }
  }

  private captureWithheld: (() => string | null) | null = null;

  /** Asked right before and after every microphone request, before the engine starts and once it has: a reason stops the take. */
  public setCaptureGuard(captureWithheld: (() => string | null) | null): void {
    this.captureWithheld = captureWithheld;
  }

  private assertMayCapture(): void {
    const reason = this.captureWithheld?.() ?? null;
    if (reason !== null) throw new CaptureWithheldError(reason);
  }

  /**
   * Unified Entry Point for starting transcription.
   */
  public async startTranscription(
    runtimePolicy?: TranscriptionPolicy,
    userWords: string[] = [],
    takeOptions: { focusDetection?: boolean } = {},
  ): Promise<void> {
    logger.debug('[TRACE] START_TRANSCRIPTION');
    this.assertAlive();
    this.options.userWords = userWords;
    // J3.b: decided per take by the caller (a Focus Points take with points). Off unless said otherwise.
    this.focusDetectionForTake = takeOptions.focusDetection === true;
    this.assertMayCapture();
    if (runtimePolicy) await this.updatePolicy(runtimePolicy);
    // #P1-observability: fresh diagnostic slate per start attempt so a stale leaf from a prior failed
    // start can never be misattributed as the cause of a later, unrelated failure.
    this.startError = null;

    if (this.fsm.is('CLEANING_UP')) {
      logger.warn('[TranscriptionService] startTranscription rejected - still cleaning up');
      throw new Error('TRANSCRIPTION_SERVICE_CLEANING_UP');
    }

    // 1. Session Isolation: Clear existing session if active
    if (this.fsm.is('RECORDING') || this.fsm.is('ENGINE_INITIALIZING') || this.fsm.is('PAUSED')) {
      logger.info('[TranscriptionService] Interrupting active session for new request');
      await this.destroy();
    }

    // 2. Auto-init mic if needed
    if (this.fsm.is('IDLE') || this.fsm.is('FAILED') || this.fsm.is('TERMINATED')) {
      const ok = await this.init();
      if (!ok.success) {
        if ((this.fsm.is('DOWNLOAD_REQUIRED') || this.fsm.is('FAILED')) && this.mode !== 'mock') return;
        if (this.strategy && this.fsm.is('ENGINE_INITIALIZING')) {
          this.fsm.transition({ type: 'ENGINE_INIT_SUCCESS' });
        }
      }
    }

    const requestedMode = this.policy.preferredMode || 'private';
    const { mode, isMock } = STTNegotiator.negotiate(this.policy, requestedMode);

    const hasMic = await this.ensureMicReadyForStart();
    if (!hasMic) {
      if ((this.fsm.is('DOWNLOAD_REQUIRED') || this.fsm.is('FAILED')) && this.mode !== 'mock') return;
      throw this.micError || new Error('MIC_STREAM_UNAVAILABLE');
    }

    this.runId = Math.random().toString(36).substring(7);
    this.idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);

    logger.info({ serviceId: this.serviceId, runId: this.runId, mode }, '[TranscriptionService] 🚀 Start requested');
    this.pendingTranscriptQueue = [];
    this.emissionsEnabled = false;

    try {
      // 3. Initialize Strategy (Handles Availability & Preparation)
      logger.debug({ runId: this.runId, mode }, '[TranscriptionService] Calling initializeStrategy');
      await this.initializeStrategy(mode, isMock, true);

      // 4. Start Strategy Execution
      logger.debug({ runId: this.runId, mode }, '[TranscriptionService] Calling executeStrategy');
      await this.executeStrategy(mode, userWords);
    } catch (error) {
      logger.error({ mode, runId: this.runId, error }, '[TranscriptionService] startTranscription FAILED');
      // FSM and UI status already updated in initializeStrategy/executeStrategy
      throw error;
    }
  }

  private async executeStrategy(mode: TranscriptionMode, userWords: string[] = []): Promise<void> {
    logger.debug('[TRACE] STRATEGY_RESOLVE_END');
    this.options.userWords = userWords;
    if (!this.strategy) return;

    // 🛡️ Step 3: Block premature start
    if (this.fsm.is('READY')) {

      this.startTimestamp = Date.now();
    } else {
      logger.warn({ state: this.fsm.getState() }, '[TranscriptionService] executeStrategy aborted: FSM not in READY state');
      throw new Error(`TRANSCRIPTION_START_BLOCKED_STATE:${this.fsm.getState()}`);
    }

    this.assertMayCapture();
    const runId = this.runId; // 🛡️ Step 4: Capture runId for async coupling

    try {
      logger.info({
        runId,
        engine: this.strategy.getEngineType(),
        strategyObj: this.strategy?.constructor?.name
      }, '[TranscriptionService] 🚦 Executing strategy start...');

      this.attachMicFramePump(mode);
      // #1476: from here the engine may be running — it counts as live until a proven stop (a start that throws too).
      enginesNotConfirmedStopped.add(this);
      this.terminationConfirmed = false; // a new run: an earlier proof never vouches for this engine
      this.engineProvenStopped = false;
      this.engineEpoch += 1;
      this.strategy.setFocusDetection?.(this.focusDetectionForTake);
      await this.strategy.start(this.mic!, this.options.userWords ?? []);
      this.assertMayCapture();

      // 🛡️ Step 4: Strict Success Coupling
      if (this.runId !== runId) {
        logger.warn({ runId, current: this.runId }, '[TranscriptionService] Start settled after runId changed; preserving successful engine transition.');
      }

      this.fsm.transition({ type: 'ENGINE_STARTED' });
      this.emissionsEnabled = true;
      this.flushPendingTranscripts();
      logger.info({ runId }, '[TranscriptionService] Strategy started successfully');
      this.startTime = Date.now();
      this.options.onModeChange?.(mode);
      this.startWatchdog();

      const state = (useSessionStore as unknown as { getState: () => { setActiveEngine: (mode: string) => void } }).getState?.();
      if (state) {
        state.setActiveEngine(mode);
      }

      this.isModeLocked = true; // 🔒 Lock intent upon successful engine start
    } catch (error) {
      if (this.runId !== runId) return; // Ignore failures from stale runs
      if (error instanceof CaptureWithheldError) throw error; // not a failure of this engine: its caller retires it

      logger.error({ runId, error }, '[TranscriptionService] Strategy execution FAILED');
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      throw error;
    }
  }

  private attachMicFramePump(mode: TranscriptionMode): void {
    this.detachMicFramePump();

    if (!this.mic || typeof this.mic.onFrame !== 'function') return;

    const strategy = this.strategy as (STTStrategy & { processAudio?: (data: Float32Array) => void }) | null;
    const shouldForwardToStrategy = false;
    const shouldAnalyzeFrames = mode !== 'private';

    if (!shouldForwardToStrategy && !shouldAnalyzeFrames) return;

    // #891 Phase 5.6 (SHADOW): resolve the dev-gate ONCE here, not per frame, so production does zero
    // per-frame work for the passive Cloud audio diagnostic. Native never emits production audio.frame.
    const publishShadowFrames = false;

    this.micFramePumpCount = 0;
    this.micFrameDisposer = this.mic.onFrame((frame: Float32Array) => {
      const clonedFrame = frame.slice(0);
      this.micFramePumpCount++;

      if (shouldForwardToStrategy && (this.micFramePumpCount === 1 || this.micFramePumpCount % 25 === 0)) {
        logger.info({
          sId: this.serviceId,
          rId: this.runId,
          mode,
          frames: this.micFramePumpCount,
          samples: clonedFrame.length,
        }, '[TranscriptionService] cloud mic frame forwarded');
      }

      if (shouldAnalyzeFrames) {
        this.options.onAudioData?.(clonedFrame);
      }

      if (shouldForwardToStrategy) {
        strategy?.processAudio?.(clonedFrame);
      }

      // #891 Phase 5.6 (SHADOW, PASSIVE): observe LAST — after the real cloud forwarding/analysis — so the
      // diagnostic can never delay transcription. No-op in production (cached flag = false → zero cost).
      if (publishShadowFrames && this.mic) {
        publishTelemetry({ type: 'audio.frame', mode: 'cloud', t: performance.now(), sampleRate: this.mic.sampleRate, frame: clonedFrame.slice(0) });
      }
    });
  }

  /** Tracks already watched, so a microphone reused by a later take is heard once. */
  private readonly watchedTracks = new WeakSet<object>();

  /**
   * A track fires `ended` only when the browser ends it (unplugged, switched off, permission taken back), never for our own `stop()`.
   * Without this the engine keeps receiving silence and the page keeps saying "Recording".
   */
  private watchMicrophone(mic: MicStream): void {
    const lost = () => {
      if (this.mic !== mic) return; // already released, or replaced by a later take's microphone
      logger.warn({ sId: this.serviceId, state: this.fsm.getState() }, '[TranscriptionService] the microphone disconnected');
      this.options.onMicrophoneLost?.();
    };
    for (const track of mic._mediaStream?.getAudioTracks?.() ?? []) {
      // It ended before anyone was listening, and `ended` never fires twice.
      if (track.readyState === 'ended') { lost(); return; }
      if (this.watchedTracks.has(track) || typeof track.addEventListener !== 'function') continue;
      this.watchedTracks.add(track);
      track.addEventListener('ended', lost, { once: true });
    }
  }

  /** This service's own microphones that were told to stop and still read as live. Kept so a later release can try again. */
  private readonly unsettledMics = new Set<MicStream>();

  /**
   * Turns this take's microphone off. Each step stands alone, so a device that throws costs the take neither its transcript nor its
   * teardown, and the other tracks still end. A microphone that isn't confirmed off is kept, tried again by the next release
   * (teardown is one), and until then this service counts as not confirmed stopped. Only this service's own microphones.
   */
  private releaseMicrophone(): void {
    this.detachMicFramePump();
    const retrying = this.unsettledMics.size > 0;
    if (this.mic) this.unsettledMics.add(this.mic);
    this.mic = null;
    for (const mic of this.unsettledMics) if (stopMicAndConfirm(mic)) this.unsettledMics.delete(mic);
    if (this.unsettledMics.size === 0) {
      // A retry that ends the last track publishes the proof the engine ALREADY earned; it never vouches for an engine by itself.
      if (retrying && this.engineProvenStopped) this.confirmStopped();
      return;
    }
    this.terminationConfirmed = false;
    enginesNotConfirmedStopped.add(this);
    logger.error({ sId: this.serviceId, live: this.unsettledMics.size }, '[TranscriptionService] the microphone is not confirmed off');
  }

  /** The engine is proven done. The service is confirmed stopped only if its microphone is off too. */
  private confirmStopped(): void {
    this.engineProvenStopped = true;
    if (this.unsettledMics.size > 0) return;
    enginesNotConfirmedStopped.delete(this);
    this.terminationConfirmed = true;
  }

  private detachMicFramePump(): void {
    const detach = this.micFrameDisposer;
    this.micFrameDisposer = null;
    try {
      detach?.();
    } catch (error) {
      logger.warn({ error, sId: this.serviceId }, '[TranscriptionService] detaching the microphone listener failed');
    }
  }

  private async ensureMicReadyForStart(): Promise<boolean> {
    // One unplugged since it was opened would record only silence: let it go and open the one available now.
    const held = this.mic?._mediaStream?.getAudioTracks?.() ?? [];
    if (held.length > 0 && held.every((track) => track.readyState === 'ended')) this.releaseMicrophone();
    if (this.mic) return true;

    this.assertMayCapture();
    this.modelStatusBeforeMic = pageModelStatus();
    this.expectedModelStatusGeneration = pageModelStatusGeneration();
    try {
      if (this.options.mockMic) {
        this.mic = this.options.mockMic;
      } else if (ENV.isE2E) {
        this.mic = this.createE2EMockMic();
      } else {
        this.mic = await createMicStream();
      }
      this.watchMicrophone(this.mic);
    } catch (error) {
      this.micError = error as Error;
      this.micAcquisitionRefused = true; // J7.a — see `micAcquisitionRefused`
      // #P1-observability: see init()'s catch above — keep the diagnostic leaf + console-log it, without
      // touching lastError (user-facing copy stays generic).
      this.startError = error as Error;
      logger.error(
        { errName: (error as Error)?.name, errMessage: (error as Error)?.message },
        '[TranscriptionService] mic/worklet stream creation failed — recording start will fail',
      );
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      return false;
    }
    this.assertMayCapture();
    return true;
  }

  private createE2EMockMic(): MicStream {
    const mediaStream = typeof MediaStream !== 'undefined' ? new MediaStream() : ({} as MediaStream);
    return {
      state: 'ready',
      sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
      onFrame: () => () => { },
      offFrame: () => { },
      stop: () => { },
      close: () => { },
      _mediaStream: mediaStream
    };
  }

  private flushPendingTranscripts(): void {
    while (this.pendingTranscriptQueue.length > 0 && this.emissionsEnabled) {
      const update = this.pendingTranscriptQueue.shift();
      if (update) {
        this.strategyCallbacks.onTranscriptUpdate(update);
      }
    }
  }

  /**
   * Stop transcription and calculate stats.
   */
  public async stopTranscription(): Promise<{ success: boolean; transcript: string; stats: TranscriptStats; countedTranscript?: CountedTranscript | null; transcriptIncomplete?: boolean; finalDecodeFailed?: boolean; keptSpeechSeconds?: number } | null> {
    logger.debug('[TRACE] STOP_TRANSCRIPTION');
    logger.info({
      sId: this.serviceId,
      rId: this.runId,
      mode: this.mode,
      fsmState: this.fsm.getState(),
      hasStrategy: Boolean(this.strategy),
      currentTranscriptLength: this.currentTranscript.length,
      partialTranscriptLength: this.partialTranscript.length,
    }, '[DEBUG-STOP] TranscriptionService.stopTranscription entry');
    if (!this.fsm.is('RECORDING') && !this.fsm.is('PAUSED') && !this.fsm.is('ENGINE_INITIALIZING')) {
      logger.warn({
        sId: this.serviceId,
        rId: this.runId,
        mode: this.mode,
        fsmState: this.fsm.getState(),
        currentTranscriptLength: this.currentTranscript.length,
        partialTranscriptLength: this.partialTranscript.length,
      }, '[DEBUG-STOP] TranscriptionService.stopTranscription returning null: non-stoppable state');
      return null;
    }

    this.stopWatchdog();

    // Handle early stop during initialization
    if (this.fsm.is('ENGINE_INITIALIZING')) {
      logger.info({ sId: this.serviceId, rId: this.runId }, '[TranscriptionService] Early stop during initialization. Terminating strategy.');
      this.modelLoadingProgress = null;
      const state = (useSessionStore as unknown as { getState: () => { setModelLoadingProgress: (p: number | null) => void } }).getState?.();
      if (state) state.setModelLoadingProgress(null);

      this.fsm.transition({ type: 'STOP_REQUESTED' });
      // CRITICAL: Call destroy() to purge the initializing strategy/workers
      await this.destroy();

      return { success: true, transcript: '', stats: calculateTranscriptStats([], [], '', 0) };
    }

    this.fsm.transition({ type: 'STOP_REQUESTED' });

    try {
      let transcript = '';
      let countedTranscript: CountedTranscript | null = null; // #1818
      let transcriptIncomplete = false;
      let finalDecodeFailed = false;
      let keptSpeechSeconds = 0;
      // The engine takes its audio in the synchronous start of stop(), so the microphone goes off right after it: not after the
      // final decode, which can take many seconds, fail or never end (PO 2026-12-24).
      // `finally`: an engine whose stop() throws before returning a promise must not leave the microphone on.
      let engineStopping: Promise<unknown> | undefined;
      try {
        engineStopping = this.strategy?.stop();
        // Read at once: the engine has just let go of the microphone, so no more audio can join this take and no later take can have begun.
        keptSpeechSeconds = this.keptSpeechSeconds();
      } finally {
        this.releaseMicrophone();
      }
      if (this.strategy) {
        await engineStopping;
        const strategyTranscript = (await this.strategy.getTranscript()).trim();
        countedTranscript = (this.strategy as { getCountedTranscript?: () => CountedTranscript | null }).getCountedTranscript?.() ?? null;
        const engineSaysIncomplete = (this.strategy as { isTranscriptIncomplete?: () => boolean }).isTranscriptIncomplete?.();
        finalDecodeFailed = (this.strategy as { didFinalDecodeFail?: () => boolean }).didFinalDecodeFail?.() === true;
        const visibleTranscript = (this.currentTranscript || this.partialTranscript).trim();
        transcript = selectStopTranscript(visibleTranscript, strategyTranscript);
        // An engine that reports this has no text of its own: any words kept are only the preview, never a finished transcript.
        transcriptIncomplete = engineSaysIncomplete === true || (engineSaysIncomplete === false && !strategyTranscript && transcript.length > 0);
        // #891 data-integrity (FLAG-ONLY): preserve the saved transcript. We previously collapsed
        // repetition loops here for "saved-transcript integrity", but a hallucinated loop cannot be
        // reliably distinguished from genuine repeated speech, so we keep the raw authoritative text
        // and only FLAG repetition risk (non-mutating). Engine-agnostic. v4 loop behavior stays
        // internal/targeted only until genuinely fixed — it is NOT masked by rewriting saved text.
        const repetitionRisk = detectRepetitionRisk(transcript);
        logger.info({
          sId: this.serviceId,
          rId: this.runId,
          mode: this.mode,
          strategyTranscriptLength: strategyTranscript.length,
          currentTranscriptLength: this.currentTranscript.length,
          partialTranscriptLength: this.partialTranscript.length,
          selectedTranscriptLength: transcript.length,
          repetitionRisk: repetitionRisk.repetitionRisk,
          repetitionRiskReason: repetitionRisk.repetitionRiskReason,
          repeatedSpanSummary: repetitionRisk.repeatedSpanSummary,
        }, '[DEBUG-STOP] TranscriptionService.stopTranscription transcript selected');
      }

      const duration = this.startTime ? (Date.now() - this.startTime) / 1000 : 0;
      const stats = calculateTranscriptStats([{ transcript }], [], '', duration);
      logger.info({
        sId: this.serviceId,
        rId: this.runId,
        mode: this.mode,
        duration,
        transcriptLength: transcript.length,
        totalWords: stats.total_words,
        accuracy: stats.accuracy,
      }, '[DEBUG-STOP] TranscriptionService.stopTranscription returning result');

      this.fsm.transition({ type: 'STOP_COMPLETED' });
      // Codex P2 r4315983017 (#1668): a normal stop is affirmative proof the engine is off — a later redundant terminate()
      // that rejects inside destroy() must not erase it.
      this.confirmStopped();
      this.isModeLocked = false; // 🔓 Release lock
      const state = (useSessionStore as unknown as { getState: () => { setActiveEngine: (m: string | null) => void; setModelLoadingProgress: (p: number | null) => void } }).getState?.();
      if (state) {
        state.setActiveEngine(null);
        state.setModelLoadingProgress(null);
      }

      return { success: true, transcript, stats, countedTranscript, ...(transcriptIncomplete ? { transcriptIncomplete } : {}), ...(finalDecodeFailed ? { finalDecodeFailed } : {}), ...(keptSpeechSeconds > 0 ? { keptSpeechSeconds } : {}) };
    } catch (error: unknown) {
      logger.error({ mode: this.mode, error: error as Error }, '[TranscriptionService] stopTranscription failed');
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      this.emitError(error as Error);
      this.startTime = null;
      this.isModeLocked = false; // 🔓 Release lock always on completion
      return { success: false, transcript: '', stats: { transcript: '', total_words: 0, accuracy: 0, duration: 0 } };
    }
  }

  /**
   * Pause transcription.
   */
  public async pauseTranscription(): Promise<void> {
    if (!this.fsm.is('RECORDING')) {
      logger.warn({ state: this.fsm.getState() }, '[TranscriptionService] pauseTranscription ignored: not in RECORDING state');
      return;
    }

    logger.info({ sId: this.serviceId, rId: this.runId }, '[TranscriptionService] ⏸️ Pausing transcription...');
    this.fsm.transition({ type: 'PAUSE_REQUESTED' });

    try {
      if (this.strategy) {
        await this.strategy.pause();
      }
      this.fsm.transition({ type: 'PAUSE_COMPLETED' });
      this.emitStatus({ type: 'paused', message: 'Paused' });
    } catch (error) {
      logger.error({ error }, '[TranscriptionService] pauseTranscription failed');
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      throw error;
    }
  }

  /** The live meaning check asks for one cut's audio to be heard again; only while recording. */
  public requestFocusReread(cutId: number): void {
    if (this.fsm.is('RECORDING')) this.strategy?.requestFocusReread?.(cutId);
  }

  /**
   * Resume transcription.
   */
  public async resumeTranscription(): Promise<void> {
    if (!this.fsm.is('PAUSED')) {
      logger.warn({ state: this.fsm.getState() }, '[TranscriptionService] resumeTranscription ignored: not in PAUSED state');
      return;
    }

    logger.info({ sId: this.serviceId, rId: this.runId }, '[TranscriptionService] ▶️ Resuming transcription...');
    this.fsm.transition({ type: 'RESUME_REQUESTED' });

    try {
      if (this.strategy) {
        await this.strategy.resume();
      }
      this.fsm.transition({ type: 'RESUME_COMPLETED' });
      this.emitStatus({ type: 'recording', message: 'Recording' });
    } catch (error) {
      logger.error({ error }, '[TranscriptionService] resumeTranscription failed');
      this.fsm.transition({ type: 'ERROR_OCCURRED', error: error as Error });
      throw error;
    }
  }

  /**
   * Cleanup resources.
   */
  /* Cleanup status tracked via FSM state 'CLEANING_UP' */

  /**
   * NUCLEAR CLEANUP: Forceful termination of all resources.
   * Idempotent and safe against concurrent calls.
   */
  /**
   * #1593 case 4 (Sam RETURN on 77780845): whether this service AFFIRMATIVELY proved its current engine off — a normal stop
   * completed (Codex P2 r4315983017), or strategy.terminate() resolved, or there was never an engine. A rejected termination
   * is caught inside destroy(), so a resolved destroy() alone is not that proof, and neither is the live-engine registry (a
   * preparing engine is not in it). Bound to the engine generation: cleared whenever a new strategy is created (preparation)
   * and when a run starts its engine.
   */
  private terminationConfirmed = false;
  /** This engine generation's own termination was proven, whether or not the microphone was off yet. Cleared with the generation. */
  private engineProvenStopped = false;
  /**
   * Sam (#1668 advisory): a monotonic engine epoch, advanced whenever an engine is prepared or started on this service. A
   * delayed termination of an EARLIER engine may only publish its proof, or clear this service's live-engine entry, while
   * no later engine has been prepared or started since — never on behalf of a successor.
   */
  private engineEpoch = 0;

  public didConfirmTermination(): boolean {
    return this.terminationConfirmed;
  }

  public async destroy(): Promise<void> {
    this.isDestroyed = true;
    logger.info({ sId: this.serviceId, state: this.fsm.getState() }, '[TranscriptionService] destroy() invoked');

    if (this.destroyPromise) return this.destroyPromise;

    this.destroyPromise = (async () => {
      if (this.fsm.is('TERMINATED')) {
        // Already terminal — ensure lock is released if it somehow wasn't
        this.lock.release();
        this.releaseMicrophone(); // a microphone not yet confirmed off is tried again here too
        if (!this.strategy) this.confirmStopped(); // nothing left to terminate
        return;
      }

      this.isModeLocked = false;
      this.fsm.transition({ type: 'TERMINATE_REQUESTED' }); // → CLEANING_UP (or TERMINATED for IDLE/FAILED)
      this.stopWatchdog();

      this.releaseMicrophone();

      if (this.strategy) {
        try {
          logger.debug('[TranscriptionService] Calling strategy.terminate()');
          await this.strategy.terminate(); // ← awaited; this is the only async gate
          logger.debug('[TranscriptionService] strategy.terminate() completed');
          this.confirmStopped(); // termination RESOLVED: the engine is proven done
        } catch (error: unknown) {
          logger.error({ mode: this.mode, error: error as Error }, '[TranscriptionService] Strategy termination failed');
        }
        this.strategy = null;
        this.activeStrategyId = null;
      } else {
        this.confirmStopped(); // no engine to terminate; the microphone is stopped above
      }

      this.runId = null;
      this.isTerminated = true;

      // Only transition to TERMINATED if we went through CLEANING_UP
      if (this.fsm.is('CLEANING_UP')) {
        this.fsm.transition({ type: 'TERMINATE_COMPLETED' }); // → TERMINATED
      }

      // Sync lock metadata with FSM state before release
      this.lock.updateState('TERMINATED');
      // ✅ Lock released HERE and only HERE — state is now guaranteed TERMINATED
      this.lock.release();

      this.reset('TERMINATED');
      logger.info({ sId: this.serviceId }, '[TranscriptionService] ✅ destroy() complete, lock released');
    })();

    return this.destroyPromise;
  }

  private assertAlive(): void {
    if (this.isTerminated) {
      throw new Error(`[Invariant Violation] ENGINE_ALREADY_TERMINATED (ID: ${this.serviceId})`);
    }
  }

  public isServiceDestroyed(): boolean {
    return this.fsm.is('TERMINATED');
  }

  /**
   * ✅ STRUCTURAL FIX: Explicit Unsubscribe Contract.
   * Enforces a single active subscriber to prevent listener leakage across remounts.
   */
  public subscribe(newOptions: Partial<TranscriptionServiceOptions>, subscriberId: string = 'unknown'): () => void {
    pushE2EEvent('SUBSCRIBE', { id: subscriberId, source: 'TranscriptionService', sessionId: this.sessionId });
    logger.debug({ id: subscriberId, serviceId: this.serviceId, timestamp: Date.now() }, '[SUBSCRIBE]');
    logger.info({}, '[TRACE] SUBSCRIBE');
    this.assertAlive();

    // 🛡️ STEP 3: Single Subscriber Invariant
    if (this.activeSubscriberId && this.activeSubscriberId !== subscriberId) {
      logger.error({ current: this.activeSubscriberId, requested: subscriberId }, '[TranscriptionService] 🛡️ Guard: SUBSCRIBER_ALREADY_ATTACHED');
      throw new Error('SUBSCRIBER_ALREADY_ATTACHED');
    }

    this.activeSubscriberId = subscriberId;
    this.updateCallbacks(newOptions);

    // 🛡️ REHYDRATION BRIDGE: Synchronously project the current ground truth state 
    // to new subscribers. This eliminates the 'Visibility Gap' during React 
    // StrictMode remounts where a new observer would otherwise see a blank state.
    if (this.currentTranscript || this.partialTranscript) {
      logger.debug(`[TRACE] REHYDRATE_TRANSCRIPT_PULSE ${!!this.currentTranscript}`);
      newOptions.onTranscriptUpdate?.({
        transcript: {
          final: this.currentTranscript,
          partial: this.partialTranscript
        }
      });
    }

    if (this.transcriptHistory.length > 0) {
      logger.debug(`[TRACE] REHYDRATE_HISTORY Segments: ${this.transcriptHistory.length}`);
      logger.info({ segments: this.transcriptHistory.length }, '[TranscriptionService] 🔄 Rehydrating new subscriber with history');
      newOptions.onHistoryUpdate?.(this.transcriptHistory);
    }

    // Project current FSM state to sync UI status (Step 5: SSOT)
    const currentState = this.fsm.getState();
    logger.debug({ state: currentState }, '[TranscriptionService] 🔄 Projecting current state to new subscriber');
    this.handleStateChange(currentState);

    return () => {
      pushE2EEvent('UNSUBSCRIBE', { id: subscriberId, source: 'TranscriptionService', sessionId: this.sessionId });
      logger.debug({ id: subscriberId, serviceId: this.serviceId }, '[UNSUBSCRIBE]');
      logger.debug({}, '[TRACE] UNSUBSCRIBE');
      if (this.activeSubscriberId === subscriberId) {
        logger.debug({ subscriberId }, '[TranscriptionService] Unsubscribing');
        this.activeSubscriberId = null;
        this.updateCallbacks({
          onTranscriptUpdate: () => { },
          onHistoryUpdate: undefined,
          onError: undefined,
          onStatusChange: undefined
        });
      }
    };
  }

  /**
   * INTERNAL: Updates the current callback closure.
   */
  public updateCallbacks(newOptions: Partial<TranscriptionServiceOptions>): void {
    this.options = { ...this.options, ...newOptions };

    this.strategyCallbacks.session = this.options.session;
    this.strategyCallbacks.navigate = this.options.navigate;
    this.strategyCallbacks.getAssemblyAIToken = this.options.getAssemblyAIToken;
    this.strategyCallbacks.userWords = this.options.userWords ?? [];
    const updateableStrategy = this.strategy as (STTStrategy & { updateOptions?: (options: Partial<TranscriptionModeOptions>) => void }) | null;
    updateableStrategy?.updateOptions?.({
      session: this.options.session,
      navigate: this.options.navigate,
      getAssemblyAIToken: this.options.getAssemblyAIToken,
      userWords: this.options.userWords ?? [],
    });

    // Project current FSM state to sync UI status (Step 5: SSOT)
    if (isBridgeActive()) {
      const win = window as unknown as Record<string, { _activeCallbacks?: TranscriptionModeOptions }>;
      if (win.__SS_E2E__) {
        win.__SS_E2E__._activeCallbacks = this.strategyCallbacks;
      }
    }
  }

  /**
   * Updates the transcription policy dynamically (e.g., after subscription upgrade).
   * 
   * @param newPolicy - The new policy to apply
   */
  public async updatePolicy(newPolicy: TranscriptionPolicy): Promise<void> {
    const nextMode = resolveMode(newPolicy);
    if (isEqual(this.policy, newPolicy) && this.mode === nextMode) return;

    const oldPolicy = this.policy;
    this.policy = newPolicy;
    this.options.policy = newPolicy;

    logger.info({
      policy: newPolicy,
      from: oldPolicy.executionIntent,
      mode: nextMode,
      to: newPolicy.executionIntent
    }, '[TranscriptionService] 🔄 Policy updated');

    this.setEngineReady(true);
  }

  public getSessionId(): string | null { return this.sessionId; }

  public getState(): TranscriptionState { return this.fsm.getState(); }

  /**
   * The diagnostic leaf error of the most recent failed start (mic / worklet / engine-init), or null.
   * Read by SpeechRuntimeController to attach as the `cause` of the TRANSCRIPTION_START_DID_NOT_RECORD
   * wrapper so the app-layer Sentry capture surfaces the root cause. NOT user-facing.
   */
  public getStartError(): Error | null { return this.startError; }
  public getMode(): TranscriptionMode | null { return this.mode; }
  public getPolicy(): TranscriptionPolicy { return this.policy; }
  public getTranscriptHistory(): HistorySegment[] { return this.transcriptHistory; }

  /**
   * ✅ E2E HOOK: Retrieves the current transcript from the strategy.
   */
  public async getTranscript(): Promise<string> {
    if (this.isDestroyed || !this.strategy) {
      return this.currentTranscript || this.partialTranscript || '';
    }
    const strategyTranscript = await this.strategy.getTranscript();
    return strategyTranscript || this.currentTranscript || this.partialTranscript || '';
  }

  /**
   * NUCLEAR RESET: authoritative clearing of all session state.
   * @param targetState - The state to transition the FSM to after clearing (default: 'IDLE')
   */
  public reset(targetState: TranscriptionState = 'IDLE'): void {
    logger.info({ sId: this.serviceId, targetState }, '[TranscriptionService] ☢️ NUCLEAR RESET: Clearing all async state and buffers');

    this.stopWatchdog();
    this.detachMicFramePump();

    // Clear ephemeral session state
    this.mode = null;
    this.isModeLocked = false;
    this.lastError = null;
    this.startError = null;
    this.failureManager.resetFailureCount();

    this.sessionId = null;
    this.idempotencyKey = null;
    this.startTime = null;
    this.startTimestamp = 0;
    this.runId = null;

    // Clear buffers
    this.transcriptHistory = [];
    this.currentTranscript = '';
    this.partialTranscript = '';
    this.pendingTranscriptQueue = [];
    this.modelLoadingProgress = null;

    // Clear strategy and mic
    if (this.strategy) {
      this.strategyVersion++;
      // Note: termination is usually handled by destroy() before calling reset()
      this.strategy = null;
      this.activeStrategyId = null;
    }
    this.releaseMicrophone();

    // Reset FSM
    if (targetState === 'IDLE') {
      this.fsm.reset();
    } else {
      this.fsm.setState(targetState);
    }

    // Sync UI — only for the page's owner. A background preparation disposed unclaimed (#1258 A, review 6215165137)
    // never touched the page, so its teardown must not overwrite the page's own state either.
    const state = (useSessionStore as unknown as {
      getState: () => {
        setActiveEngine: (m: unknown) => void;
        setSTTMode: (m: unknown) => void;
        setModelLoadingProgress: (p: unknown) => void;
        setSTTStatus: (s: unknown) => void;
      }
    }).getState?.();

    // #1593 (Codex P2 on #1663): a late teardown of a service that no longer owns the page writes none of the page's
    // shared state — not the live successor's engine identity, download progress or status.
    const ownsPage = modelStatusOwner === null || modelStatusOwner === this.serviceId;
    if (state && !this.backgroundPreparation && ownsPage) {
      state.setActiveEngine(null);
      state.setModelLoadingProgress(null);
      // #1593 (Browser PM counterexample 2): a reset is not a recovery. An unresolved setup failure keeps its status
      // (and the page its Retry).
      if (!this.unresolvedSetupFailure && !this.micRefusalShown) {
        state.setSTTStatus({ type: 'idle', message: 'Ready' });
      }
    }
  }

  /**
   * ✅ EXPERT FIX: Hard reset for test isolation.
   * Clears all ephemeral state but preserves WASM engine warm-up.
   */
  public resetEphemeralState(): void {
    logger.info('[TranscriptionService] 🧪 Resetting ephemeral state for isolation');
    this.detachMicFramePump();

    this.policy = PROD_FREE_POLICY;
    this.mode = null;
    this.isModeLocked = false;
    this.lastError = null;
    this.startError = null;
    this.failureManager.resetFailureCount();

    // Clear Session State
    this.sessionId = null;
    this.idempotencyKey = null;
    this.startTime = null;
    this.startTimestamp = 0;
    this.runId = null;
    this.transcriptHistory = [];
    this.currentTranscript = '';
    this.partialTranscript = '';
    this.pendingTranscriptQueue = [];

    // Reset FSM to IDLE
    this.fsm.reset();


    this.modelLoadingProgress = null;

    // Clear strategy reference
    if (this.strategy) {
      this.strategyVersion++;
      const terminatedEpoch = this.engineEpoch;
      void this.strategy.terminate().then(
        () => {
          // Only for THIS engine: if a successor was prepared or started since, its live entry and its (absent) proof are
          // its own — an earlier engine's late termination neither clears the entry nor vouches for it.
          if (this.engineEpoch !== terminatedEpoch) return;
          this.confirmStopped();
        },
        (e) => logger.warn({ e }, '[TranscriptionService] Strategy terminate failed during reset'),
      );
      this.strategy = null;
      this.activeStrategyId = null;
    }
    this.releaseMicrophone();

    const state = (useSessionStore as unknown as {
      getState: () => {
        setActiveEngine: (m: unknown) => void;
        setSTTMode: (m: unknown) => void;
        setModelLoadingProgress: (p: unknown) => void;
        modelLoadingProgress: number | null;
      }
    }).getState?.();
    if (state) {
      state.setModelLoadingProgress(null);
    }
  }

  /**
   * Abandons a pending download and clears associated state.
   */
  public async abandonDownload(): Promise<void> {
    logger.info('[TranscriptionService] Download abandoned');

    // Clear progress synchronously
    this.modelLoadingProgress = null;
    const state = (useSessionStore as unknown as {
      getState: () => {
        setActiveEngine: (m: unknown) => void;
        setSTTMode: (m: unknown) => void;
        setModelLoadingProgress: (p: unknown) => void;
        modelLoadingProgress: number | null;
      }
    }).getState?.();
    if (state) {
      state.setModelLoadingProgress(null);
    }

    // Cancel the download if in flight
    if (this.downloadController) {
      this.downloadController.abort();
      this.downloadController = null;
    }

    // Transition FSM
    this.fsm.transition({ type: 'STOP_REQUESTED' });
  }


  /**
   * Heartbeat Access:
   * Returns the last monotonic heartbeat from the active engine.
   */
  public getLastHeartbeatTimestamp(): number {
    if (this.isDestroyed || !this.strategy) return Date.now();
    return this.strategy.getLastHeartbeatTimestamp();
  }

  /**
   * Explicit Failure Escalation:
   * Called by the watchdog when an engine freeze is detected.
   */
  public handleHeartbeatFailure(error: Error): void {
    logger.error({ error, serviceId: this.options.session?.user?.id }, '[TranscriptionService] 🚨 Heartbeat Failure Escalated');
    this.emitError(error);
  }

  private startWatchdog(): void {
    this.stopWatchdog();

    const timeout = this.watchdogTimeoutMs;

    this.watchdogTimer = setInterval(() => {
      if (!this.strategy) return;
      const lastHeartbeat = this.strategy.getLastHeartbeatTimestamp();
      const drift = Date.now() - lastHeartbeat;

      if (drift > timeout) {
        if (!this.isFrozen) {
          this.isFrozen = true;
          // Private has a continuous heartbeat expected, so real drift is worth a calm, actionable notice.
          this.emitStatus({
            type: 'warning',
            message: 'Transcription is taking longer than expected. You can keep recording.',
            isFrozen: true
          });
        }
      } else if (this.isFrozen) {
        this.isFrozen = false;
        this.emitStatus({
          type: 'info',
          message: 'Speech recognition recovered',
          isFrozen: false
        });
      }
    }, this.watchdogIntervalMs);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.isFrozen = false;
  }


  /**
   * Mandatory Transcript Processing Pipeline.
   * Ensures sanitation cannot be bypassed by configuration mistakes.
   */
  private processTranscript(update: TranscriptUpdate): void {
    logger.debug(`[TRACE] ENGINE_DATA ${!!update.transcript.final}`);
    pushTranscriptLifecycleTrace('service:receive', {
      engine: this.mode,
      type: update.transcript.final ? 'final' : 'partial',
      textLength: (update.transcript.final || update.transcript.partial || '').length,
      preview: redactTranscript(update.transcript.final || update.transcript.partial),
    });

    if (this.fsm.is('TERMINATED') || this.fsm.is('CLEANING_UP') || this.isTerminated) {
      logger.debug('[TranscriptionService] 🛡️ Guard: Dropping transcript update because service is terminated');
      return;
    }

    if (!this.emissionsEnabled) {
      this.pendingTranscriptQueue.push(update);
      return;
    }

    if (this.fsm.is('PAUSED')) {
      logger.debug('[TranscriptionService] Ignoring transcript update while PAUSED');
      return;
    }
    const transcript = update.transcript;
    logger.debug({ final: transcript.final?.length, partial: transcript.partial?.length }, '[TranscriptionService] Processing transcript');

    const heardFinal = transcript.final ?? '';
    if (transcript.final) {
      transcript.final = this.sanitizeTranscript(transcript.final);
    }
    if (transcript.partial) {
      transcript.partial = this.sanitizeTranscript(transcript.partial);
    }

    // E2E partials can be projected immediately for deterministic UI checks.
    // Finals must still flow through the controller so the chunk-backed live
    // transcript remains the single visible source of truth.
    if (isBridgeActive() && transcript.partial && !transcript.final) {
      const store = useSessionStore.getState();
      store.updateTranscript(store.transcript.transcript, transcript.partial);
    }

    if (transcript.final) {
      // replacesRollingTranscript: an AUTHORITATIVE whole-utterance re-transcription (Private
      // post-Stop decode) REPLACES the rolling transcript outright. Otherwise the clean final
      // decode is append-merged onto the garbled streaming preview (it is not a forward prefix),
      // doubling the saved transcript via service_result. A blank final never wipes existing text.
      this.currentTranscript = transcript.replacesRollingTranscript && transcript.final.trim()
        ? transcript.final
        : mergeFinalTranscriptUpdate(this.currentTranscript, transcript.final);
      this.partialTranscript = '';
      const pauses = pausesAfterTidying(transcript.pauses, heardFinal, this.currentTranscript);
      this.options.onTranscriptUpdate?.({
        transcript: {
          final: this.currentTranscript,
          replacesRollingTranscript: transcript.replacesRollingTranscript,
          ...(pauses ? { pauses } : {}),
          ...(transcript.liveTextIncomplete ? { liveTextIncomplete: true } : {}),
          ...(transcript.heardSeconds === undefined ? {} : { heardSeconds: transcript.heardSeconds }),
        }
      });
    }

    if (transcript.partial) {
      this.partialTranscript = transcript.partial;
      this.options.onTranscriptUpdate?.({
        transcript: { partial: this.partialTranscript, ...(transcript.liveTextIncomplete ? { liveTextIncomplete: true } : {}),
          ...(transcript.heardSeconds === undefined ? {} : { heardSeconds: transcript.heardSeconds }) }
      });
    }

    if (!transcript.final && !transcript.partial) {
      if (typeof transcript.focusDetectionText === 'string' && transcript.focusDetectionText.trim()) {
        // J3.b overlap marker pass: forwarded alone, after the same guards as text, and never merged into
        // currentTranscript, so neither the service result nor the saved transcript can contain it.
        this.options.onTranscriptUpdate?.({ transcript: { focusDetectionText: transcript.focusDetectionText } });
        return;
      }
      if (transcript.focusCut) {
        this.options.onTranscriptUpdate?.({ transcript: { focusCut: transcript.focusCut } });
        return;
      }
      if (transcript.liveTextIncomplete === true) {
        // J3.b: the engine reports a live-text gap on its own when the capped decode yielded no text. Forward the
        // flag alone (after the same terminated/queued/paused guards as text) so the take's notice still appears.
        this.options.onTranscriptUpdate?.({ transcript: { liveTextIncomplete: true } });
        return;
      }
      logger.warn('[TranscriptionService] Transcript EMPTY after sanitization; dropping.');
    }
  }

  /**
   * Centralized State Mutation.
   * Manages model progress with deterministic cleanup.
   */
  private processModelLoadProgress(progress: number | null): void {
    const percent = progress !== null ? Math.max(0, Math.min(100, Math.round(progress))) : null;
    // MAXDEPTH FIX (Part 3, root cause from the trace): the worker emits ~hundreds of
    // progress events during base.en download but only ~100 DISTINCT integer percents.
    // Without this guard every event wrote modelLoadingProgress (directly, bypassing the
    // controller coalescing) AND a NEW sttStatus object — flooding the store (~423 + ~429
    // mutations measured) and driving the React render storm / "Maximum update depth".
    // Emit only when the integer percent actually changes (null transitions always pass),
    // capping both fields to <=101 writes and eliminating duplicate-percent churn.
    if (percent === this.lastProcessedPercent) return;
    this.lastProcessedPercent = percent;
    this.modelLoadingProgress = percent; // Keep internal state in sync
    if (this.backgroundPreparation) return; // #1258 A — a background preparation shows no progress
    this.options.onModelLoadProgress(percent);
    const state = (useSessionStore as unknown as {
      getState: () => {
        setActiveEngine: (m: unknown) => void;
        setSTTMode: (m: unknown) => void;
        setModelLoadingProgress: (p: unknown) => void;
        setSTTStatus: (status: SttStatus) => void;
        modelLoadingProgress: number | null;
      }
    }).getState?.();
    if (state) {
      state.setModelLoadingProgress(percent);
      if (percent !== null) {
        if (percent >= 100) {
          state.setSTTStatus({
            type: 'initializing',
            message: 'Download complete. Preparing Private model...',
            detail: 'Keep this tab open while the local model finishes initializing.',
            progress: 100
          });
        } else {
          // Only a real download needs the tab kept open; a model already on this device loads without this message.
          if (this.modelLoadSource === 'download' && !this.privateDownloadAlternativeToastShown && percent > 0) {
            this.privateDownloadAlternativeToastShown = true;
            toast.info('Private transcription is setting up in this browser. Keep this tab open; your audio stays on your machine.', {
              id: 'private-model-alternative-stt',
              duration: 5000,
            });
          }
          state.setSTTStatus({
            type: 'downloading',
            message: `Downloading first-time setup files... ${percent}%`,
            detail: 'Keep this tab open until the local model is cached. Your audio stays on your machine.',
            progress: percent
          });
        }
      }
    }

    // Progress 100 means the bytes are present. It does not mean the model is
    // usable; markPrivateModelReady() owns the user-visible ready transition.
  }

  /**
   * Internal helpers
   */

  public getStrategy(): STTStrategy | null {
    return this.strategy;
  }

  private getProxyOptions(): TranscriptionModeOptions {
    return this.strategyCallbacks;
  }

  /**
   * Whisper Garbage Filter (Optimization)
   * Strips raw tokens like [BLANK_AUDIO] and collapses redundant spaces.
   */
  private sanitizeTranscript(raw: string): string {
    // 🔴 PARETO FIX: Robust Sanitization (Bug #3)
    // Instead of a hardcoded list, we use generic regex to remove bracketed/parenthetical metadata tags.
    return sanitizeTranscriptText(raw);
  }

  private handleStateChange(state: TranscriptionState): void {
    logger.debug(`[TRACE] STATE_TRANSITION ${state}`);
    if (this.backgroundPreparation) return; // #1258 A — a background preparation publishes nothing until claimed
    // #1593 — who may publish this state, and whether a teardown would erase an unresolved failure.
    const teardown = TEARDOWN_STATES.has(state);
    // J7.a — a FAILED reached by a refused microphone restores the pre-press model status and is not a setup failure.
    const micRefused = state === 'FAILED' && this.micAcquisitionRefused;
    this.micAcquisitionRefused = false;
    // Sam ownership: a refusal is late when another service owns the page or the page no longer shows what this attempt left.
    const lateRefusal = micRefused && ((modelStatusOwner !== null && modelStatusOwner !== this.serviceId)
      || pageModelStatusGeneration() !== this.expectedModelStatusGeneration);
    if (micRefused) {
      // The model is untouched: keep whatever setup failure (if any) was already unresolved.
      this.micRefusalShown = true;
    } else if (state === 'INIT_FAILED' || state === 'FAILED') {
      this.unresolvedSetupFailure = true;
      this.micRefusalShown = false;
    } else if (!teardown) {
      this.unresolvedSetupFailure = false; // an owned recovery: setup, download or ready again
      this.micRefusalShown = false;
    }
    if (state !== 'ENGINE_INITIALIZING') this.modelLoadSource = null; // a source describes one load, never the next
    if (!teardown && !lateRefusal) modelStatusOwner = this.serviceId;
    const keepsPage = this.unresolvedSetupFailure || this.micRefusalShown;
    const publish = (!teardown && !lateRefusal) || (teardown && (modelStatusOwner === null || modelStatusOwner === this.serviceId) && !keepsPage);
    // A clean teardown by the owner releases the page; a failed or mic-refused one keeps it until a successor.
    if (teardown && state === 'TERMINATED' && modelStatusOwner === this.serviceId && !keepsPage) modelStatusOwner = null;
    if (publish) {
      const modelStatus: Record<TranscriptionState, string> = {
        IDLE: 'idle',
        ACTIVATING_MIC: 'loading',
        READY: 'ready',
        ENGINE_INITIALIZING: 'loading',
        RECORDING: 'ready',
        PAUSED: 'ready',
        STOPPING: 'ready',
        CLEANING_UP: 'idle',
        DOWNLOAD_REQUIRED: 'download-required',
        DOWNLOADING: 'loading',
        DOWNLOAD_COMPLETE: 'loading',
        INIT_FAILED: 'init-failed',
        FAILED: 'error',
        TERMINATED: 'idle',
      };
      const restored = this.modelStatusBeforeMic && this.modelStatusBeforeMic !== 'loading' ? this.modelStatusBeforeMic : 'idle';
      const loadSource = state === 'DOWNLOADING' ? 'download' : state === 'ENGINE_INITIALIZING' ? this.modelLoadSource : null;
      publishPageModelStatus(micRefused ? restored : modelStatus[state], loadSource); // state first; the signal is its projection
      this.expectedModelStatusGeneration = pageModelStatusGeneration();
    }

    let status: SttStatus;
    switch (state) {
      case 'IDLE':
      case 'TERMINATED': status = { type: 'idle', message: 'Ready' }; break;
      case 'ACTIVATING_MIC': status = { type: 'initializing', message: 'Mic requested...' }; break;
      case 'READY': status = { type: 'ready', message: 'Mic ready' }; break;
      case 'ENGINE_INITIALIZING': status = { type: 'initializing', message: 'Initializing engine...' }; break;
      case 'RECORDING': {
        // #891 immediate-start gate: Private holds at "Starting…" (warming) until the engine
        // confirms the mic is delivering stable frames, then PrivateWhisper emits 'recording'
        // ("Speak now"). Prevents the opening clause being lost to mic/AudioContext warmup.
        if (this.mode === 'private' && !this.privateMicReadyToSpeak) {
          status = { type: 'warming', message: 'Starting…' };
        } else {
          status = { type: 'recording', message: 'Recording active' };
        }
        break;
      }
      case 'DOWNLOAD_REQUIRED': status = {
        type: 'download-required',
        message: 'Private model needs a one-time download.',
        detail: 'Download once to use offline transcription in this browser.'
      }; break;
      case 'DOWNLOADING': status = {
        type: 'downloading',
        message: 'Downloading first-time setup files...',
        detail: 'Keep this tab open until the model is cached.'
      }; break;
      case 'DOWNLOAD_COMPLETE': status = {
        type: 'initializing',
        message: 'Download complete. Preparing Private model...',
        detail: 'Keep this tab open while the local model finishes initializing.'
      }; break;
      case 'INIT_FAILED': status = {
        type: 'init-failed',
        message: 'Private transcription could not finish setup.',
        detail: 'Check your internet connection, microphone permission and browser storage, then retry setup. Your audio stays on your machine.'
      }; break;
      case 'FAILED': status = { type: 'error', message: this.lastError?.message || 'Recording could not start. Check microphone permission and try again.' }; break;
      case 'STOPPING':
      case 'CLEANING_UP': status = { type: 'idle', message: 'Stopping...' }; break;
      default: status = { type: 'idle', message: 'Ready' };
    }

    // Propagate status to store and callbacks
    const store = useSessionStore?.getState?.() ?? null;
    if (store) {
      const currentProgress = store.modelLoadingProgress;
      if (currentProgress !== null && state !== 'TERMINATED') {
        status.progress = currentProgress;
      }
    }

    this.options.onStatusChange?.(status);
    if (store && publish) {
      const currentStatus = store.sttStatus;
      // 🛡️ SSOT GUARD: Never overwrite active recording or controller-managed errors with service-level pulses
      const recoveryStatusTypes = new Set<SttStatus['type']>(['download-required', 'downloading', 'ready', 'initializing', 'init-failed']);
      if (currentStatus?.type === 'recording' || currentStatus?.type === 'error') {
        if (status.type !== 'recording' && status.type !== 'error' && !recoveryStatusTypes.has(status.type)) {
          return;
        }
      }
      store.setSTTStatus(status);
    }
  }


  public getStartTime(): number | null { return this.startTime; }
  /** How long the take is at `atMs`: its clock, or the speech it kept when that began before the clock. Pace divides the saved words by this. */
  public getTakeSeconds(atMs: number): number {
    if (!this.startTime) return 0;
    return Math.max(0, (atMs - this.startTime) / 1000, this.keptSpeechSeconds());
  }
  private keptSpeechSeconds(): number {
    return (this.strategy as { getKeptSpeechSeconds?: () => number } | null)?.getKeptSpeechSeconds?.() ?? 0;
  }
  public getIdempotencyKey(): string | null { return this.idempotencyKey; }
  public getMetadata() {
    // The cast must stay as WIDE as the engine's real return, or `candidateId`/`modelIdentity` survive
    // at runtime while being invisible to every typed consumer — the identity would reach the row only
    // by accident, and any code trying to read it would fail to compile.
    const strategyMetadata = (this.strategy as unknown as {
      getMetadata?: () => ReturnType<IPrivateSTT['getMetadata']> | null;
    })?.getMetadata?.();
    return strategyMetadata || this.metadata;
  }
  /** The model the active strategy declares as EXPECTED to attestation (intention, never saved provenance), or null. */
  public getDeclaredModel(): string | null {
    return (this.strategy as unknown as { getDeclaredModel?: () => string | null })?.getDeclaredModel?.() ?? null;
  }
  /** Resolved engine type of the active strategy (e.g. 'transformers-js' | 'transformers-js-v4'). */
  public getEngineType(): string | null {
    return (this.strategy as unknown as { getEngineType?: () => string | null })?.getEngineType?.() ?? null;
  }
  public setSessionId(id: string | null) { this.sessionId = id; }
}
