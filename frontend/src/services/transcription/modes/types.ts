import type { SpokenPauses } from '@/services/objective/meaning/spokenPauses';
import { Session } from '@supabase/supabase-js';
import { NavigateFunction } from 'react-router-dom';
// Unused import removed
import { SttStatus } from '../../../types/transcription';
import type { NewFillerMark } from '@/contracts/fillerMethod';
import type { TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import type { FocusCut } from '../utils/focusDetectionPass';
import { STTStrategy } from '../STTStrategy';
import { TranscriptionError } from '../errors';
import type { ModelAssetCheckpoint } from '../privateModelStartupMilestones';

/**
 * The final decode of a whole take used up its time, so the take keeps only the text decoded while the person was speaking, which
 * can have gaps. Its own type, because the user is told so; any other failed decode is not known to have left words out.
 */
export class FinalDecodeTimeoutError extends Error {
  constructor(ms: number) {
    super(`The final decode did not finish within ${Math.round(ms)}ms`);
    this.name = 'FinalDecodeTimeoutError';
  }
}

/** `fillerMark` (#1818): how the fillers in this finished text were found. Absent on every other text. */
export type Result<T, E = Error> = { isOk: true; data: T; fillerMark?: NewFillerMark } | { isOk: false; error: E };

export const Result = {
  ok: <T>(data: T): Result<T, never> => ({ isOk: true, data }),
  err: <E>(error: E): Result<never, E> => ({ isOk: false, error })
};

export interface Transcript {
  partial?: string;
  final?: string;
  speaker?: string;
  /**
   * When true, this `final` is an AUTHORITATIVE whole-utterance re-transcription that REPLACES the
   * accumulated rolling transcript rather than being appended. Set ONLY by Private's post-Stop
   * whole-utterance decode; without it the downstream merges concatenate the garbled streaming
   * preview with the clean final decode (duplication / inflated WER). Mirrors
   * {@link TranscriptUpdate}. A blank/whitespace final never wipes existing text. Defaults to append.
   */
  replacesRollingTranscript?: boolean;
  /**
   * J3.b: true once this take's live decoding dropped audio (a slow device's catch-up exceeded the live window). The
   * live text may miss words; the Stop-time final decode still covers the whole recording. Set only by Private's
   * live updates, latched for the take, absent otherwise.
   */
  liveTextIncomplete?: boolean;
  /**
   * Seconds of this take's audio that the live text up to this update was heard in. Live text arrives several seconds after it is
   * spoken, so words divided by the take's clock reads far too slow; words divided by this does not. A number only, for live pace.
   */
  heardSeconds?: number;
  /** With a finished Focus Points transcript only: where the speaker paused in it. For the meaning check after Stop; numbers, never words. */
  pauses?: SpokenPauses;
  /**
   * J3.b overlap marker pass: a re-decode of the last two live pieces, for the Focus rail's matcher ONLY. It is never
   * transcript text: no transcript, chunk, history, save, quote, highlight, metric or coaching path may read it.
   * Set only by Private's live engine, alone (no partial/final in the same update).
   */
  focusDetectionText?: string;
  /**
   * Nightly 52581830652: two consecutive live pieces with a cut made while the speaker was still talking. The meaning check reads
   * both sides and may ask, by `id`, for that audio to be heard once more. Never transcript text, on the same terms as `focusDetectionText`.
   */
  focusCut?: FocusCut;
}

// TranscriptionError definition removed (Moved to consolidated errors.ts)

export interface TranscriptionModeOptions {
  onTranscriptUpdate: (update: { transcript: Transcript }) => void;
  /**
   * #1089: the capture buffer reached its hard memory backstop (MAX_UTTERANCE_SECONDS). Fired ONCE per
   * recording. The engine has stopped accepting new audio, so the app MUST stop the recording and
   * finalize what was captured — continuing to display "Recording" while audio is discarded is a
   * data-integrity defect. Everything captured BEFORE the guard remains intact and is finalized normally.
   */
  onCaptureLimitReached?: (info: { bufferedSeconds: number; limitSeconds: number }) => void;

  onModelAssetCheckpoint?: (checkpoint: ModelAssetCheckpoint) => void;
  onModelLoadProgress?: (progress: number | null) => void;
  onReady: () => void;
  onError?: (error: TranscriptionError) => void;
  session?: Session | null;
  navigate?: NavigateFunction;
  getAssemblyAIToken?: () => Promise<string | null>;
  userWords?: string[];
  onConnectionStateChange?: (state: 'connected' | 'reconnecting' | 'disconnected' | 'error') => void;
  onAudioData?: (data: Float32Array) => void;
  onModeChange?: (mode: TranscriptionMode | null) => void;
  onStatusChange?: (status: SttStatus) => void;
  serviceId?: string;
  runId?: string;
}

export interface ITranscriptionEngine extends STTStrategy {
  init(timeoutMs?: number): Promise<Result<void, Error>>;
  
  // These are now inherited from STTStrategy, but we can override or specialize if needed.
  // The base STTStrategy covers start, stop, terminate, getTranscript, getLastHeartbeatTimestamp, getEngineType.
  
  onReady?: () => void;
}

export type { TranscriptionMode };
