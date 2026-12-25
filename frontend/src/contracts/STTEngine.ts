import { IPrivateSTTEngine, EngineType, EngineCallbacks } from './IPrivateSTTEngine';
import { ITranscriptionEngine, TranscriptionModeOptions, Result } from '@/services/transcription/modes/types';
import { AvailabilityResult } from '@/services/transcription/STTStrategy';
import logger from '../lib/logger';
import { MicStream } from '@/services/transcription/utils/types';

/**
 * ARCHITECTURE:
 * STTEngine is the Mandatory Base Class for all Speech-to-Text engines.
 * 
 * DESIGN RATIONALE:
 * By using an abstract base class instead of just an interface, we can:
 * 1. Enforce common telemetry (heartbeats).
 * 2. Provide a unified logging foundation.
 * 3. Ensure deterministic lifecycle management (init -> start -> stop).
 */

/**
 * Run-time Guard: Verifies that an engine instance conforms to the structural contract.
 * Rationale: instanceof is unreliable in sharded environments.
 */
export function validateEngine(engine: unknown): asserts engine is IPrivateSTTEngine {
  if (!engine || typeof engine !== 'object') {
    throw new Error('STT_ENGINE_INVALID: Engine must be an object');
  }

  const required: Array<keyof IPrivateSTTEngine> = [
    'init', 'start', 'stop'
  ];

  // Optional lifecycle methods are defaulted before validation so lightweight
  // adapters can still satisfy the runtime contract.
  const record = engine as Record<string, unknown>;
  if (typeof record.terminate !== 'function') {
    record.terminate = async () => { logger.debug('STT_ENGINE_TERMINATE_NOOP: Using default no-op'); };
  }
  if (typeof record.destroy !== 'function') {
    record.destroy = async () => { logger.debug('STT_ENGINE_DESTROY_NOOP: Using default no-op'); };
  }
  if (typeof record.pause !== 'function') {
    record.pause = async () => { logger.debug('STT_ENGINE_PAUSE_NOOP: Using default no-op'); };
  }
  if (typeof record.resume !== 'function') {
    record.resume = async () => { logger.debug('STT_ENGINE_RESUME_NOOP: Using default no-op'); };
  }

  /**
   * Prototype-Safe Method Check:
   * Ensures methods are identified even if they live on the prototype chain.
   */
  const hasMethod = (obj: unknown, method: string): boolean => {
    if (!obj || typeof obj !== 'object') return false;
    let current = obj as Record<string, unknown>;
    while (current && current !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(current, method)) {
        return typeof current[method] === 'function';
      }
      current = Object.getPrototypeOf(current) as Record<string, unknown>;
    }
    // Final check for class-style methods that might not be detected by hasOwnProperty on the instance
    return typeof (obj as Record<string, unknown>)[method] === 'function';
  };

  for (const method of required) {
    if (!hasMethod(engine, method as string)) {
      // Robust diagnostic: Crawl prototype chain to find what's actually there
      const methods: string[] = [];
      let obj: unknown = engine;
      while (obj && obj !== Object.prototype) {
        methods.push(...Object.getOwnPropertyNames(obj));
        obj = Object.getPrototypeOf(obj);
      }
      throw new Error(
        `STT_ENGINE_INVALID: Engine missing required method '${method}'. ` +
        `Detected methods in entire chain: ${methods.join(', ')}`
      );
    }
  }

}

/**
 * An init abandoned because a destroy/terminate began while it was in flight (the user left the page). Not a load failure:
 * telemetry reports it as a cancelled acquisition, never `private_model_acquisition_failure` (AHT-01/04, 2026-11-14).
 * Typed so every engine's cancel is recognised structurally, not by matching message text.
 */
export class InitCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InitCancelledError';
  }
}

/** Structural check (by name, not `instanceof`): holds across duplicated module instances and worker boundaries. */
export function isInitCancelledError(err: unknown): boolean {
  return err instanceof Error && err.name === 'InitCancelledError';
}

/**
 * #1858 (Codex P2 on 703aa9d5): the rejection a teardown hands to a still-pending worker request ("worker destroyed").
 * Typed so a superseded load can tell its own teardown apart from a genuine worker fault, which stays a failure.
 */
export class TeardownRejectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeardownRejectionError';
  }
}

export function isTeardownRejection(err: unknown): boolean {
  return err instanceof Error && err.name === 'TeardownRejectionError';
}

export abstract class STTEngine implements IPrivateSTTEngine, ITranscriptionEngine {

  public abstract readonly type: EngineType;
  public readonly instanceId: string;

  protected lastHeartbeat: number = 0;
  protected isInitialized: boolean = false;
  protected serviceId: string = 'unknown';
  protected runId: string = 'unknown';
  protected currentTranscript: string = '';
  protected isTerminated: boolean = false;
  protected isStopped: boolean = true;
  /**
   * #1635: advanced at the ENTRY of every destroy/terminate. An init settles only for the generation that
   * started it, so a destroy (or destroy then re-init) while a load is in flight can never be revived by it.
   */
  protected lifecycleGeneration: number = 0;
  /** #1635: the one init in flight; concurrent callers join it instead of starting a second acquisition. */
  private initInFlight: Promise<Result<void, Error>> | null = null;
  /** #1635: the teardown in progress. A fresh init waits for it, so an old teardown can never act on a new engine. */
  private teardownInFlight: Promise<void> | null = null;
  /**
   * #1635: the last settled teardown of this terminated instance. A later destroy/terminate replays its outcome,
   * so a failed release is never followed by a silent success; a fresh init clears it.
   */
  private lastTeardown: Promise<void> | null = null;
  /**
   * #1635: set when a teardown FAILED. Its release is uncertain, so this instance never initialises again; a caller
   * that needs the engine back must create a new one. A genuinely successful teardown never sets it.
   */
  private teardownFailure: Error | null = null;
  /**
   * #1858: releases a teardown started but deliberately did not wait for (e.g. a pipeline disposed only after an in-flight
   * warm-up settles). A failure is retained like any failed release; `teardownReleaseOutcome` waits for every one.
   */
  private readonly deferredReleases = new Set<Promise<void>>();

  protected options: TranscriptionModeOptions | EngineCallbacks = {};

  constructor(options?: TranscriptionModeOptions | EngineCallbacks) {
    this.instanceId = Math.random().toString(36).substring(7);
    this.options = options || {};

    // Propagate owning-service identity to EVERY engine at construction so init
    // logs are attributable. Leaf engines (TransformersJS/V4/WhisperTurbo) call
    // super(options) but previously never copied serviceId/runId, so they always
    // logged serviceId='unknown' — making one decorator-chain init (facade + leaf)
    // look like multiple orphan/"probe" engines. The facade passes its full
    // options (which carry serviceId/runId) to the leaf, so reading them here
    // attributes every layer to the same service. Pure observability; no behavior
    // change (subclass onInit assignments remain and resolve to the same values).
    const identity = options as { serviceId?: string; runId?: string } | undefined;
    if (identity?.serviceId) this.serviceId = identity.serviceId;
    if (identity?.runId) this.runId = identity.runId;
  }

  /**
   * STTStrategy Requirement: Probes environment for availability.
   * Default implementation for engines.
   */
  public async checkAvailability(): Promise<AvailabilityResult> {
    return { isAvailable: true };
  }


  /**
   * Common Initialization Logic
   */
  async init(timeoutMs?: number, isMock?: boolean): Promise<Result<void, Error>> {
    // #1635: join an in-flight init BEFORE touching the termination fence, so a second caller can neither
    // start a second acquisition nor un-terminate a destroy that is cancelling the first.
    if (this.initInFlight) return this.initInFlight;
    // PUBLISH the attempt before any work runs: onInit starts synchronously, and a hook that re-enters init()
    // from inside it must join this attempt rather than start a second acquisition.
    let resolveAttempt!: (result: Result<void, Error>) => void;
    let rejectAttempt!: (error: unknown) => void;
    const attempt = new Promise<Result<void, Error>>((resolve, reject) => { resolveAttempt = resolve; rejectAttempt = reject; });
    this.initInFlight = attempt;
    // Settles `attempt`, which every caller awaits; the chain itself has both handlers.
    void this.initAfterTeardown(this.lifecycleGeneration, timeoutMs, isMock).then(resolveAttempt, rejectAttempt);
    try {
      return await attempt;
    } finally {
      // Cleared on success, Result failure and thrown rejection alike; a newer init is never cleared.
      if (this.initInFlight === attempt) this.initInFlight = null;
    }
  }

  /**
   * #1635: a fresh init starts only after any teardown in progress has settled, and only if no destroy/terminate
   * was requested meanwhile. With no teardown pending it runs synchronously into onInit, as before.
   */
  private async initAfterTeardown(generation: number, timeoutMs?: number, isMock?: boolean): Promise<Result<void, Error>> {
    while (this.teardownInFlight) {
      try { await this.teardownInFlight; } catch { /* a teardown failure is reported to its own caller */ }
    }
    if (generation !== this.lifecycleGeneration) {
      return Result.err(new InitCancelledError(`[STTEngine] ${this.type} init cancelled by destroy/terminate.`));
    }
    // Settling is not success: an init that waited on a FAILED teardown must not proceed as if the release worked.
    if (this.teardownFailure) {
      return Result.err(new Error(
        `[STTEngine] ${this.type} cannot initialise: its previous teardown failed (release uncertain); create a new engine. ${this.teardownFailure.message}`,
      ));
    }
    this.lastTeardown = null;
    this.isTerminated = false;
    return this.initForGeneration(generation, timeoutMs, isMock);
  }

  private async initForGeneration(generation: number, timeoutMs?: number, isMock?: boolean): Promise<Result<void, Error>> {
    logger.info({
      type: this.type,
      instanceId: this.instanceId,
      serviceId: this.serviceId
    }, `[STTEngine] Initializing ${this.type}...`);

    const result = await this.onInit(timeoutMs, isMock);

    // A destroy/terminate that began while this init awaited owns the engine now: never mark it initialised.
    if (generation !== this.lifecycleGeneration || this.isTerminated) {
      // Keep a subclass's own, more precise failure (e.g. an uncertain release); only a success is replaced.
      return result.isOk ? Result.err(new InitCancelledError(`[STTEngine] ${this.type} init cancelled by destroy/terminate.`)) : result;
    }
    // A release failure recorded WHILE this init was pending (e.g. a stale acquisition whose cleanup failed): the
    // facade's release is uncertain, so it must not newly become ready.
    if (result.isOk && this.teardownFailure) {
      return Result.err(new Error(
        `[STTEngine] ${this.type} cannot become ready: a previous engine release failed (release uncertain). ${this.teardownFailure.message}`,
      ));
    }
    if (result.isOk) {
      this.isInitialized = true;
      this.updateHeartbeat();
    }

    return result;
  }

  /**
   * #1635: invalidate at the ENTRY of destroy/terminate, before any awaited child teardown, so an init that
   * settles during that teardown sees it. EVERY call advances the generation (a destroy that arrives while an
   * init is waiting cancels it); it returns false when a termination already began, so its work runs once.
   */
  protected beginTermination(): boolean {
    this.lifecycleGeneration += 1;
    this.isInitialized = false;
    this.initInFlight = null;
    if (this.isTerminated) return false;
    this.isTerminated = true;
    return true;
  }

  /** #1635: run teardown work as THE teardown in progress; a fresh init waits until it settles. */
  protected runTeardown(work: () => Promise<void>): Promise<void> {
    // PUBLISH the teardown before `work()` runs: its hooks start synchronously, and a re-entrant destroy/terminate
    // or init from inside them must see this teardown (wait for it, or share its outcome), never a missing latch.
    const settle: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const teardown = new Promise<void>((resolve, reject) => { settle.resolve = resolve; settle.reject = reject; });
    this.teardownInFlight = teardown;
    this.lastTeardown = teardown;
    // Every caller awaits (or replays) this promise; this handler only keeps a failure from being reported as
    // unhandled before the first awaiter attaches. It does not swallow it for them.
    teardown.catch(() => undefined);
    void (async () => {
      try {
        await work();
        // Owned cleanup was still attempted, but a RETAINED release failure (e.g. a replaced engine whose release
        // failed earlier) means the facade's release is still uncertain: never report that as a confirmed release.
        if (this.teardownFailure) throw this.teardownFailure;
        settle.resolve?.();
      } catch (error) {
        this.teardownFailure ??= error instanceof Error ? error : new Error(String(error));
        settle.reject?.(error);
      } finally {
        // Synchronously after settling, before any awaiter resumes; a newer teardown is never cleared.
        if (this.teardownInFlight === teardown) this.teardownInFlight = null;
      }
    })();
    return teardown;
  }

  /**
   * #1635: an engine release that FAILED outside a teardown (e.g. retiring a replaced engine) is as uncertain as a
   * failed teardown: it is sticky, and every later init refuses without acquiring anything.
   */
  protected recordReleaseFailure(error: Error): void {
    this.teardownFailure ??= error;
  }

  /** #1635: the retained release failure, if any; an init still pending when it was recorded must not adopt. */
  protected retainedReleaseFailure(): Error | null {
    return this.teardownFailure;
  }

  /** #1635: a destroy/terminate that found a termination already begun still waits for its teardown. */
  protected async awaitTeardown(): Promise<void> {
    // The shared outcome: every concurrent or later waiter sees the same success or the same failure.
    const teardown = this.teardownInFlight ?? this.lastTeardown;
    if (teardown) await teardown;
    // A release failure retained AFTER that teardown settled (e.g. a cancelled acquisition whose release failed)
    // still makes a later destroy/terminate uncertain.
    if (this.teardownFailure) throw this.teardownFailure;
  }

  /**
   * #1858: the release outcome of the teardown that cancelled an init — null only when that teardown settled with every
   * release confirmed; otherwise the failure (a rejected teardown, or a release failure retained before or during it).
   * An init cancelled by destroy/terminate cannot see its engine's release from inside its own continuation: callers
   * (e.g. TranscriptionService.destroy) may swallow the teardown's rejection, so the init must observe it here.
   */
  public async teardownReleaseOutcome(): Promise<Error | null> {
    const teardown = this.teardownInFlight ?? this.lastTeardown;
    if (teardown) {
      try {
        await teardown;
      } catch (error) {
        return this.teardownFailure ?? (error instanceof Error ? error : new Error(String(error)));
      }
    }
    // A release the teardown deferred is still this teardown's release: its outcome is known only once it settles.
    await Promise.allSettled([...this.deferredReleases]);
    return this.teardownFailure;
  }

  /** #1858: run a release the teardown does not wait for; a failure is retained (sticky) instead of being logged away. */
  protected deferRelease(release: () => Promise<void>): void {
    const settled: Promise<void> = release().then(
      () => undefined,
      (error: unknown) => { this.recordReleaseFailure(error instanceof Error ? error : new Error(String(error))); },
    ).finally(() => { this.deferredReleases.delete(settled); });
    this.deferredReleases.add(settled);
  }

  /**
   * Abstract hook for engine-specific initialization
   */
  protected abstract onInit(timeoutMs?: number, isMock?: boolean): Promise<Result<void, Error>>;

  /**
   * High-level Start command (Contract Requirement)
   */
  async start(mic?: MicStream, userWords: string[] = []): Promise<void> {
    if (!this.isInitialized) {
      throw new Error(`[STTEngine] Cannot start ${this.type} - not initialized.`);
    }
    this.isTerminated = false;
    this.isStopped = false;
    this.updateHeartbeat();
    await this.onStart(mic, userWords);
  }

  /**
   * Internal start hook for concrete engines
   */
  protected abstract onStart(mic: MicStream | undefined, userWords?: string[]): Promise<void>;

  /**
   * High-level Stop command (Contract Requirement)
   */
  async stop(): Promise<void> {
    if (this.isStopped) {
      logger.debug({ type: this.type }, '[STTEngine] stop() called but already stopped, skipping.');
      return;
    }
    await this.onStop();
    this.isStopped = true;
    this.updateHeartbeat();
  }

  protected abstract onStop(): Promise<void>;

  /**
   * High-level Pause command (Contract Requirement)
   */
  async pause(): Promise<void> {
    await this.onPause();
    this.updateHeartbeat();
  }

  protected async onPause(): Promise<void> {
    // Default no-op
  }

  /**
   * High-level Resume command (Contract Requirement)
   */
  async resume(): Promise<void> {
    await this.onResume();
    this.updateHeartbeat();
  }

  protected async onResume(): Promise<void> {
    // Default no-op
  }

  /**
   * Implementation of transcribe from IPrivateSTTEngine
   */
  abstract transcribe(audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean; budgetMs?: number }): Promise<Result<string, Error>>;

  /**
   * Implementation of destroy from IPrivateSTTEngine
   */
  async destroy(): Promise<void> {
    if (!this.beginTermination()) return this.awaitTeardown(); // INVALIDATE IMMEDIATELY; TEAR DOWN ONCE
    await this.runTeardown(async () => {
      await this.stop();
      await this.onDestroy();
    });
  }

  protected abstract onDestroy(): Promise<void>;

  /**
   * Update engine options at runtime.
   * Default implementation allows re-wiring callbacks.
   */
  public updateOptions(options: Partial<Record<string, unknown>>): void {
    this.options = { ...(this.options || {}), ...options } as TranscriptionModeOptions;
  }

  /**
   * Optional Nuclear Termination (Contract Requirement)
   * Hardened to ensure settlement by calling destroy().
   */
  async terminate(): Promise<void> {
    // #1635: always routed through destroy(), so a terminate that arrives while an init waits on an earlier
    // teardown still cancels that init.
    if (!this.isTerminated) {
      logger.info({ type: this.type, instanceId: this.instanceId }, `[STTEngine] 🛑 Nuclear termination requested for ${this.type}`);
    }
    await this.destroy();
  }

  /**
   * Heartbeat Monitoring (Contract Requirement)
   */
  public getLastHeartbeatTimestamp(): number {
    return this.lastHeartbeat;
  }

  /** @internal */
  public updateHeartbeat(): void {
    this.lastHeartbeat = Date.now();
  }

  public async getTranscript(): Promise<string> {
    return this.currentTranscript;
  }

  public getEngineType(): string {
    return this.type;
  }

  /**
   * 🛡️ E2E BRIDGE HOOK (v0.6.16)
   * Deterministically injects a transcript update into the engine's callback pipeline.
   * This is the authoritative entry point for Playwright/Browser injection.
   */
  public emitTranscript(text: string, isFinal: boolean = true): void {
    if (this.isStopped) {
      logger.debug({ type: this.type }, '[STTEngine] 🛡️ Guard: Dropping emitTranscript because engine is stopped.');
      return;
    }
    if (this.options && 'onTranscriptUpdate' in this.options) {
      const updateCallback = this.options.onTranscriptUpdate as (update: { transcript: { partial?: string; final?: string } }) => void;
      updateCallback({
        transcript: isFinal ? { final: text } : { partial: text }
      });
    } else {
      logger.warn({ type: this.type }, '[STTEngine] ⚠️ emitTranscript called but no onTranscriptUpdate callback is registered.');
    }
  }

}

/**
 * A DECODING engine, specifically.
 *
 * `validateEngine` above is also applied to the SERVICE, which drives recording through
 * `startTranscription`/`stopTranscription` and legitimately has no `transcribe`. Requiring the method
 * there would reject a correct object, so the stricter check lives here and is applied only where a
 * concrete engine is constructed.
 *
 * It exists because `MoonshineStreamingEngine` shipped without `transcribe` at all. The engine passed
 * `validateEngine`, passed every initialisation test, and would have thrown "not a function" at the
 * first real commit decode — which a user experiences as a recording that silently produced nothing.
 * Construction is the right moment to find that: the alternative is finding it mid-session, after the
 * audio is already gone.
 */
export function assertEngineCanDecode(engine: unknown, engineType: string): void {
  const record = engine as Record<string, unknown> | null;
  if (!record || typeof record.transcribe !== 'function') {
    throw new Error(
      `STT_ENGINE_CANNOT_DECODE: ${engineType} has no transcribe(audio) method, so a committed `
      + 'utterance could never be decoded. Refusing to construct it.',
    );
  }
}
