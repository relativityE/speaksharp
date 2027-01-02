import { MicStream } from './utils/types';
import { Result } from './modes/types';

/**
 * ARCHITECTURE: STTStrategy
 * This interface defines the mandatory contract for all Speech-to-Text strategies.
 * It ensures that the TranscriptionService can orchestrate any mode (Private, Cloud, Native)
 * without knowing its internal implementation details.
 */

export interface AvailabilityResult {
  isAvailable: boolean;
  /**
   * `CONSENT_REQUIRED` is deliberately distinct from `CACHE_MISS`. CACHE_MISS asserts the assets are
   * absent, which for an engine that manages its own storage we cannot observe — reusing it would put a
   * claim about the disk in front of the user that nothing verified. CONSENT_REQUIRED says only that we
   * do not hold the user's agreement to a possible download of this exact asset set.
   */
  reason?: 'CACHE_MISS' | 'CONSENT_REQUIRED' | 'NO_API_KEY' | 'OFFLINE' | 'PERMISSION_DENIED' | 'UNSUPPORTED' | 'UNKNOWN';
  message?: string;
  sizeMB?: number;
}

export interface STTStrategy {
  /**
   * Probes the current environment to determine if the strategy can run.
   * Returns a detailed result including potential blocking reasons.
   */
  checkAvailability(): Promise<AvailabilityResult>;
  init(timeoutMs?: number, isMock?: boolean): Promise<Result<void, Error>>;


  /**
   * Starts the actual transcription stream.
   */
  start(mic?: MicStream, userWords?: string[]): Promise<void>;

  /**
   * J3.b: whether the take about to start is a Focus Points take with points. Set before every `start()`.
   * An engine with an overlap marker pass runs it only when this is true, so Open Mic takes pay nothing for it.
   * Engines without such a pass ignore it.
   */
  setFocusDetection?(enabled: boolean): void;

  /** The live meaning check asks for the audio across one cut (`focusCut.id`) to be heard once more. A cut more than one live piece old, or a take that is over, is ignored. */
  requestFocusReread?(cutId: number): void;

  /**
   * Stops the transcription stream and performs necessary cleanup.
   */
  stop(): Promise<void>;

  /**
   * Resumes the transcription stream.
   */
  resume(): Promise<void>;

  /**
   * Pauses the transcription stream.
   */
  pause(): Promise<void>;

  /**
   * Nuclear cleanup of all resources (threads, sockets, caches).
   */
  terminate(): Promise<void>;

  /**
   * Returns the current partial or final transcript.
   */
  getTranscript(): Promise<string>;

  /**
   * Returns the timestamp of the last successful activity for watchdog monitoring.
   */
  getLastHeartbeatTimestamp(): number;

  /**
   * Returns the underlying engine type identifier.
   */
  getEngineType(): string;
}
