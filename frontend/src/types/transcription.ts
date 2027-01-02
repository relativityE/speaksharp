import type { SpokenPauses } from '@/services/objective/meaning/spokenPauses';
import type { FocusCut } from '../services/transcription/utils/focusDetectionPass';
import { TranscriptionMode } from '../services/transcription/TranscriptionPolicy';

// 'warming' = recording has started and the mic is acquiring/warming up, but the pipeline is not
// yet delivering stable frames. The UI must show "Starting…" and NOT invite speech until this
// transitions to 'recording' ("Speak now"). #891 immediate-start readiness contract.
export type SttStatusType = 'idle' | 'initializing' | 'downloading' | 'ready' | 'warming' | 'recording' | 'paused' | 'fallback' | 'error' | 'info' | 'warning' | 'download-required' | 'init-failed';

export interface SttStatus {
    type: SttStatusType;
    message: string;
    detail?: string;
    progress?: number;
    newMode?: TranscriptionMode;
    isFrozen?: boolean;
    /** `warming` only: the microphone is open but no sound at all has arrived from it. */
    noSound?: boolean;
}

export interface HistorySegment {
    mode: TranscriptionMode;
    text: string;
    timestamp: number;
}

export interface TranscriptUpdate {
    serviceId?: string;
    instanceId?: string;
    transcript: {
        partial?: string;
        final?: string;
        speaker?: string;
        /**
         * When true, this `final` is a COMPLETE re-transcription that REPLACES the accumulated
         * rolling transcript — not an incremental segment to append. Set ONLY by Private's post-Stop
         * whole-utterance decode; rolling finals, partials, and Native/Cloud finals must leave it
         * unset. Without it the generic prefix/suffix/append merge concatenates rolling preview +
         * final decode (duplication / inflated WER). An empty/whitespace final never wipes existing
         * text even when this is true. Defaults to append.
         */
        replacesRollingTranscript?: boolean;
      /**
       * J3.b: true once this take's live decoding dropped audio (a slow device's catch-up exceeded the live window). The
       * live text may miss words; the Stop-time final decode still covers the whole recording. Set only by Private's
       * live updates, latched for the take, absent otherwise.
       */
      liveTextIncomplete?: boolean;
      /** Seconds of audio the live text up to this update was heard in (live pace only; see modes/types.ts). */
      heardSeconds?: number;
      /** With a finished Focus Points transcript only: where the speaker paused in it (see modes/types.ts). */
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
    };
    chunks?: { timestamp: [number, number]; text: string }[];
}
