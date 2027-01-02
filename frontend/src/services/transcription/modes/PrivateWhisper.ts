/**
 * ============================================================================
 * PRIVATE WHISPER TRANSCRIPTION SERVICE
 * ============================================================================
 * 
 * PURPOSE:
 * --------
 * Provides client-side speech-to-text using the PrivateSTT facade.
 * The on-device CPU engine (transformers.js) is the product floor and the only
 * engine on the default path. (whisper-turbo / WebGPU acceleration was retired
 * pre-beta; transformers-js-v4 remains an experimental, explicit opt-in.)
 *
 * ARCHITECTURE:
 * -------------
 * This service uses the PrivateSTT facade which:
 * 1. Detects available hardware capabilities (recorded for telemetry/UX)
 * 2. Initializes the configured CPU engine (transformers.js)
 * 3. Forces transformers.js in CI/test environments
 *
 * PERFORMANCE:
 * ------------
 * - transformers.js: reliable on all hardware; CPU is the guaranteed local floor
 *
 * RELATED FILES:
 * --------------
 * - frontend/src/services/transcription/engines/ - Engine implementations
 * - frontend/public/sw.js - Service Worker cache logic
 * - frontend/src/hooks/useSpeechRecognition/index.ts - Manages loading state
 * 
 * @see docs/ARCHITECTURE.md - "Dual-Engine Private STT"
 */

import type { CountedTranscript } from '@/contracts/fillerMethod';
import logger from '../../../lib/logger';
import { redactTranscript } from '../../../lib/logRedaction';
import { sanitizeTranscriptText } from '../transcriptSanitizer';
import { createCaptureReceipt, type CaptureReceipt } from '../captureReceipt';
import { hasModelComparisonAuthorization } from '../modelComparisonAuthorization';
import { detectRepetitionRisk, trailingNumericLoop } from '../../../utils/repetitionRisk';
import { createPrivateSTT, EngineType } from '../engines';
import { IPrivateSTT } from '../../../contracts/IPrivateSTT';
import type { PrivateSTTInitOptions } from '../../../contracts/IPrivateSTT';
import { FinalDecodeTimeoutError, ITranscriptionEngine, TranscriptionModeOptions, Result } from './types';
import { TranscriptionError } from '../errors';

import { MicStream } from '../utils/types';
import { MicReadinessGate, isCleanAudioFrame } from '../utils/micReadiness';
import { MIC_NO_SOUND_AFTER_MS } from '@/utils/micSilence';
import { shouldWaitForLiveDecodeEndpoint } from '../utils/liveDecodeEndpoint';
import { openMicCut, wordSafeCutIndex } from '../utils/wordSafeCut';
import { holdsSoftSpeech, isLoneWordAudio, LEAD_IN_SAMPLES, needsLeadIn, softSpeechSpan } from '../utils/quietSpeech';
import { emptyFocusDetectionStats, FOCUS_REREAD_MAX_MS, FOCUS_REREAD_MAX_NEWER_PASSES, joinContinuedPieces, planFocusDetection, predictedRereadMs, rereadSkipReason, tailIsVoiced, type FocusDetectionStats } from '../utils/focusDetectionPass';
import { publishTelemetry } from '../../telemetry/sessionTelemetryBus';
import { isShadowMetricsEngineEnabled } from '../../telemetry/shadowMetricsEngine';
import { concatenateFloat32Arrays } from '../utils/AudioProcessor';
import { captureForPcm, inheritPcmSlice, inheritPcmConcat, type PcmBoundaryCapture } from '../pcmBoundaryReceipt';
import { TranscriptUpdate, SttStatus } from '../../../types/transcription';
import { ENV } from '../../../config/TestFlags';
import { PauseDetector } from '../../audio/pauseDetector';
import { findSpokenPauses, type LivePiece } from '@/services/objective/meaning/spokenPauses';
import { PRIV_CLOUD_AUDIO, PRIV_STT, PRIV_STT_DERIVED, SESSION_PAUSE, samplesToSeconds, secondsToSamples } from '../sttConstants';

// Extend Window interface for E2E test flags
declare global {
  interface Window {
    __E2E_MOCK_SESSION__?: boolean;
    __e2eBridgeReady__?: boolean;
    __e2eProfileLoaded__?: boolean;
    __E2E_PLAYWRIGHT__?: boolean;
    __PrivateWhisper_INT_TEST__?: PrivateWhisper;
    __PRIVATE_TRANSCRIPT_TRACE__?: boolean;
    __PRIVATE_INFERENCE_AUDIO_CHUNKS__?: PrivateInferenceAudioCapture[];
    __PRIVATE_UTTERANCE_AUDIO_CHUNKS__?: PrivateInferenceAudioCapture[];
    __PRIVATE_STT_TIMELINE__?: PrivateSttTimelineEvent[];
    /** J3.b overlap marker pass, this take: counts only, never text. Read by the journey receipt. */
    __PRIVATE_FOCUS_DETECT__?: FocusDetectionStats;
    /**
     * Always-on (not trace-gated) summary of Private STT timing for proof harnesses.
     * Diagnostics only — never gates product behavior. See PrivateTimingSummary.
     */
    __PRIVATE_TIMING__?: PrivateTimingSummary;
    /**
     * Model-comparison evaluator only: latest listener receipt (counts and times, never audio or text).
     * Published only in an internal build or under the CDP-installed comparison authorization; a public
     * Production page never defines it.
     */
    __PRIVATE_CAPTURE_RECEIPT__?: () => CaptureReceipt;
  }
}

/** Same predicate as the runtime candidate switch (runtimeCandidateAccessAllowed), read at call time. */
function captureReceiptAllowed(): boolean {
  return import.meta.env.VITE_INTERNAL_BUILD === 'true' || hasModelComparisonAuthorization();
}

/**
 * Private STT timing summary (#Quality-Push Slice 1). All durations are ms.
 * `timeToFirst*` are measured from speech start when available, else stream start.
 * Updated at each milestone and on finalize; read after Stop for the full picture.
 */
export interface PrivateTimingSummary {
  /** ms from speech-start (fallback stream-start) to the first visible draft provisional. */
  timeToFirstProvisionalMs: number | null;
  /** ms from speech-start (fallback stream-start) to the first committed (non-draft) text. */
  timeToFirstFinalMs: number | null;
  /**
   * ms of the whole-utterance MODEL decode only (the privateSTT.transcribe call) —
   * the saved-transcript authority. Decision-tree branch 3 (decode-bound).
   */
  finalizeDecodeMs: number | null;
  /**
   * ms from Stop (onStop entry) to the whole-utterance commit call — engine cleanup
   * + draining any in-flight live decode off the single-threaded worker.
   * Decision-tree branch 1 (in-flight live decode blocking Stop).
   */
  finalizeWaitMs: number | null;
  /**
   * ms inside commitWholeUtteranceTranscript BEFORE the model call — concatenating
   * the full utterance buffer, energy scan, and diagnostic audio capture.
   * Decision-tree branch 2 (finalize preprocessing).
   */
  finalizePrepMs: number | null;
  /** Raw accumulated utterance length, seconds (from utteranceSampleCount), before the silence at either end is trimmed. */
  utteranceSeconds: number;
  /** Decoded/kept audio actually sent to Whisper (post leading/trailing trim), seconds. The AUTHORITATIVE
   *  duration for RTF/accounting — robust to any raw-accumulator over-count. 0 until the utterance commits. */
  decodedUtteranceSeconds: number;
  /** Peak live audio buffered at any point, seconds (unbounded-buffer guard). */
  peakBufferedSeconds: number;
  /** Anchor used for timeToFirst*: 'speech' | 'stream' | null (not started). */
  anchor: 'speech' | 'stream' | null;
  /** performance.now() at last update, for ordering across reads. */
  updatedAtMs: number;
  /**
   * #1848: the take the finalize fields belong to. A page-monotonic number this engine assigns at each
   * recording start; `getFinalizeTakeSeq()` returns the same number, so a reader can bind the summary to
   * the exact take it is stopping. null before the first recording. Diagnostics only.
   */
  takeSeq: number | null;
}

/**
 * Pure builder for the Private timing summary (unit-testable without the engine).
 * `timeToFirst*` are relative to speech-start when available, else stream-start.
 */
export function buildPrivateTimingSummary(p: {
  streamStartAtMs: number | null;
  speechStartAtMs: number | null;
  firstProvisionalAtMs: number | null;
  firstFinalAtMs: number | null;
  finalizeDecodeMs: number | null;
  finalizeWaitMs: number | null;
  finalizePrepMs: number | null;
  utteranceSampleCount: number;
  decodedSampleCount: number;
  peakBufferedSamples: number;
  nowMs: number;
  takeSeq?: number | null;
}): PrivateTimingSummary {
  const anchorMs = p.speechStartAtMs ?? p.streamStartAtMs;
  const anchor: PrivateTimingSummary['anchor'] =
    p.speechStartAtMs != null ? 'speech' : p.streamStartAtMs != null ? 'stream' : null;
  const rel = (t: number | null): number | null =>
    t != null && anchorMs != null ? Number(Math.max(0, t - anchorMs).toFixed(1)) : null;
  return {
    timeToFirstProvisionalMs: rel(p.firstProvisionalAtMs),
    timeToFirstFinalMs: rel(p.firstFinalAtMs),
    finalizeDecodeMs: p.finalizeDecodeMs,
    finalizeWaitMs: p.finalizeWaitMs,
    finalizePrepMs: p.finalizePrepMs,
    utteranceSeconds: Number(samplesToSeconds(p.utteranceSampleCount, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
    decodedUtteranceSeconds: Number(samplesToSeconds(p.decodedSampleCount, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
    peakBufferedSeconds: Number(samplesToSeconds(p.peakBufferedSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
    anchor,
    updatedAtMs: Number(p.nowMs.toFixed(1)),
    takeSeq: p.takeSeq ?? null,
  };
}
// Toast removed from here to centralized UI layer
// import { toast } from '../../../lib/toast';

type Status = 'uninitialized' | 'idle' | 'loading' | 'transcribing' | 'stopped' | 'error';
type PrivateInferenceAudioCapture = {
  createdAt: string;
  samples: number;
  durationSec: number;
  rms: number;
  peak: number;
  wavDataUrl: string;
  transcript?: string;
  error?: string;
  // Optional final-decode diagnostics (whole-utterance captures only).
  speechStartOffsetMs?: number | null;
  retainedPrerollSamples?: number;
  decodeMs?: number;
};

type PrivateSttTimelineEvent = {
  event: string;
  createdAt: string;
  epochMs: number;
  perfMs: number;
  payload?: Record<string, unknown>;
};

type SpeechGateStats = {
  framesSeen: number;
  speechFramesSeen: number;
  resetCount: number;
  candidateResetCount: number;
  maxRms: number;
  maxPeak: number;
  firstSpeechFrameAtMs: number | null;
  lastCandidateSamples: number;
};

const PRIVATE_STT_SAMPLE_RATE = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const MIN_TRANSCRIPTION_SAMPLES = PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES;
const LIVE_DECODE_WINDOW_SAMPLES = PRIV_STT_DERIVED.LIVE_DECODE_WINDOW_SAMPLES;
const LIVE_DECODE_CATCHUP_MAX_SAMPLES = PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES;
const COLD_START_DECODE_MAX_SAMPLES = PRIV_STT_DERIVED.COLD_START_DECODE_MAX_SAMPLES;
// Speech-energy blocks for a cold-start backlog's gates (100 ms, like a mic frame).
const SPEECH_ENERGY_BLOCK_SAMPLES = Math.round(PRIVATE_STT_SAMPLE_RATE * 0.1);
const UTTERANCE_SILENCE_TAIL_SAMPLES = PRIV_STT_DERIVED.UTTERANCE_SILENCE_TAIL_SAMPLES;
const MAX_RETRY_SAMPLES = PRIV_STT_DERIVED.MAX_RETRY_SAMPLES;
const PROCESSING_INTERVAL_MS = PRIV_STT.PROCESSING_INTERVAL_MS;
// Worst-case bound on the post-Stop wait for an in-flight LIVE decode to drain before the
// whole-utterance commit. The live-decode interval is cleared at Stop, so at most ONE decode is in
// flight (typically sub-second) and the normal drain ends naturally when it finishes — this only
// guards a genuinely hung decode. It is NOT a sub-second "proceed anyway" cap: the worker does not
// serialize transcribe() (transformers-js.worker.ts onmessage), so starting the commit decode while
// a live decode still runs would race the shared Whisper pipeline. Going lower safely requires a
// worker-side transcribe queue. (Was 60s; tightened to bound the pathological hang tail.)
const STOP_INFLIGHT_DRAIN_CAP_MS = 5_000;
const SPEECH_START_MIN_SAMPLES = PRIV_STT_DERIVED.SPEECH_START_MIN_SAMPLES;
const SPEECH_START_PREROLL_SAMPLES = PRIV_STT_DERIVED.SPEECH_START_PREROLL_SAMPLES;
const SPEECH_START_RESET_TOLERANCE_SAMPLES = PRIV_STT_DERIVED.SPEECH_START_RESET_TOLERANCE_SAMPLES;
const FORCE_FINAL_MIN_SAMPLES = PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES;
// A decode before the first commit needs at least this much audio to commit (hasFirstTranscriptEmissionSubstance).
const FIRST_TRANSCRIPT_MIN_SAMPLES = secondsToSamples(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS, PRIVATE_STT_SAMPLE_RATE);

const isPrivateTranscriptTraceEnabled = () =>
  typeof window !== 'undefined' && Boolean(window.__PRIVATE_TRANSCRIPT_TRACE__);

function pushPrivateTimeline(event: string, payload?: Record<string, unknown>): void {
  if (!isPrivateTranscriptTraceEnabled()) return;

  window.__PRIVATE_STT_TIMELINE__ = window.__PRIVATE_STT_TIMELINE__ ?? [];
  window.__PRIVATE_STT_TIMELINE__.push({
    event,
    createdAt: new Date().toISOString(),
    epochMs: Date.now(),
    perfMs: typeof performance !== 'undefined' ? Number(performance.now().toFixed(3)) : 0,
    payload,
  });
}

/**
 * Energy of the speech in a long buffer: RMS over the 100 ms blocks that are not silent (block RMS at or
 * above SESSION_PAUSE.SILENCE_RMS_THRESHOLD), and the whole buffer's peak. A cold-start backlog can hold a
 * few seconds of speech among long pauses; averaging the pauses in would put that speech under the
 * first-transcript and retry RMS gates. With no non-silent block it is the plain summary.
 */
function summarizeSpeechEnergy(audio: Float32Array) {
  const whole = summarizeAudioEnergy(audio);
  let sumSquares = 0;
  let samples = 0;
  for (let start = 0; start < audio.length; start += SPEECH_ENERGY_BLOCK_SAMPLES) {
    const block = audio.subarray(start, Math.min(audio.length, start + SPEECH_ENERGY_BLOCK_SAMPLES));
    let blockSquares = 0;
    for (let i = 0; i < block.length; i += 1) blockSquares += block[i] * block[i];
    if (block.length > 0 && Math.sqrt(blockSquares / block.length) >= SESSION_PAUSE.SILENCE_RMS_THRESHOLD) {
      sumSquares += blockSquares;
      samples += block.length;
    }
  }
  // Only a buffer with at least FIRST_TRANSCRIPT_MIN_DURATION_SECONDS of non-silent audio is judged by its
  // speech: a click or a cough in a silent backlog keeps the whole-buffer (diluted) energy and stays held.
  const minSpeechSamples = secondsToSamples(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS, PRIVATE_STT_SAMPLE_RATE);
  return samples >= minSpeechSamples ? { rms: Math.sqrt(sumSquares / samples), peak: whole.peak } : whole;
}

function summarizeAudioEnergy(audio: Float32Array) {
  let sumSquares = 0;
  let peak = 0;

  for (let i = 0; i < audio.length; i += 1) {
    const sample = audio[i] ?? 0;
    const abs = Math.abs(sample);
    sumSquares += sample * sample;
    if (abs > peak) {
      peak = abs;
    }
  }

  return {
    rms: audio.length > 0 ? Math.sqrt(sumSquares / audio.length) : 0,
    peak,
  };
}

function isNonSpeechMetadataOnlyTranscript(text: string): boolean {
  const stripped = text
    .replace(/\[[A-Z_\s]+\]/gi, '')
    .replace(/\([a-z\s]+\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text.trim().length > 0 && stripped.length === 0;
}

function isTinyForcedTailTranscript(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;

  const words = normalized.split(' ').filter(Boolean);
  return words.length <= 1 && normalized.length <= 3;
}

/** A hesitation said on its own. "So", "oh" and "like" are left out: alone, those are as likely to be a scrap of another word. */
const LONE_HESITATION = /^\W*(?:u+m+|u+h+|a+h+)\W*$/i;

function isTinyTranscriptFragment(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;

  const words = normalized.split(' ').filter(Boolean);
  return words.length <= 1 && normalized.length <= 4;
}

const HALLUCINATION_BLOCKLIST: readonly RegExp[] = [
  /^thanks[.!?]?\s*$/i,
  /^thank you[.!?]?\s*$/i,
  /^thanks for watching[.!?]?\s*$/i,
  /^you[.!?]?\s*$/i,
  /^i[.!?]?\s*$/i,
  /^\.+\s*$/,
  /^\s*$/,
];

const NON_SPEECH_MARKER_PATTERN =
  /(?:^|\s)(?:\*[^*]{1,40}\*|\[[^\]]{1,40}\]|\((?:music|laughter|laughing|applause|inaudible|silence|noise|coughing|speaking in foreign language)[^)]*\))/i;

const PRIVATE_DISPLAY_FILLERS = new Set([
  'um',
  'umm',
  'ummm',
  'uh',
  'uhh',
  'uhhh',
  'ah',
  'like',
  'basically',
  'actually',
  'literally',
  'so',
  'oh',
]);

function normalizeTranscriptForGate(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getTranscriptWords(text: string): string[] {
  const normalized = normalizeTranscriptForGate(text);
  return normalized ? normalized.split(' ').filter(Boolean) : [];
}

function isFillerOnlyTranscript(text: string): boolean {
  const words = getTranscriptWords(text);
  return words.length > 0 && words.every((word) => PRIVATE_DISPLAY_FILLERS.has(word));
}

function getStableWordPrefix(previousText: string, currentText: string): string {
  const previousWords = getTranscriptWords(previousText);
  const currentWords = getTranscriptWords(currentText);
  const stableWords: string[] = [];
  const max = Math.min(previousWords.length, currentWords.length);

  for (let i = 0; i < max; i += 1) {
    if (previousWords[i] !== currentWords[i]) break;
    stableWords.push(currentWords[i]);
  }

  return stableWords.join(' ');
}

function isKnownHallucinationTranscript(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return HALLUCINATION_BLOCKLIST.some((pattern) => pattern.test(normalized));
}

function hasUnsafePrivateCandidateMarker(text: string): boolean {
  return NON_SPEECH_MARKER_PATTERN.test(text);
}

function sanitizePrivateTranscriptCandidate(text: string): string {
  return sanitizeTranscriptText(text);
}

function isPurePrivateHallucinationTranscript(text: string): boolean {
  return isKnownHallucinationTranscript(sanitizePrivateTranscriptCandidate(text));
}

function isUnsafePrivateTranscriptCandidate(text: string): boolean {
  return (
    hasUnsafePrivateCandidateMarker(text) ||
    isKnownHallucinationTranscript(text)
  );
}

function wordOverlapRatio(left: string, right: string): number {
  const leftWords = new Set(getTranscriptWords(left));
  const rightWords = getTranscriptWords(right);
  if (leftWords.size === 0 || rightWords.length === 0) return 0;

  const overlap = rightWords.filter((word) => leftWords.has(word)).length;
  return overlap / rightWords.length;
}

// collapseTranscriptRepetitionLoops moved to @/utils/repetitionRisk
// (shared with TranscriptionService's final stop-result guard).

function appendTranscriptWithoutDuplicate(base: string, segment: string): string {
  const baseText = base.replace(/\s+/g, ' ').trim();
  const segmentText = segment.replace(/\s+/g, ' ').trim();
  if (!baseText) return segmentText;
  if (!segmentText) return baseText;

  const baseWords = baseText.split(/\s+/);
  const segmentWords = segmentText.split(/\s+/);
  const normalizedBaseWords = getTranscriptWords(baseText);
  const normalizedSegmentWords = getTranscriptWords(segmentText);

  let overlap = 0;
  const maxOverlap = Math.min(normalizedBaseWords.length, normalizedSegmentWords.length);
  for (let size = 1; size <= maxOverlap; size += 1) {
    const baseTail = normalizedBaseWords.slice(-size).join(' ');
    const segmentHead = normalizedSegmentWords.slice(0, size).join(' ');
    if (baseTail === segmentHead) {
      overlap = size;
    }
  }

  return [baseWords.join(' '), segmentWords.slice(overlap).join(' ')].filter(Boolean).join(' ').trim();
}

function containsContiguousWordSequence(text: string, sequence: string[]): boolean {
  if (sequence.length === 0) return true;

  const words = getTranscriptWords(text);
  if (words.length < sequence.length) return false;

  for (let index = 0; index <= words.length - sequence.length; index += 1) {
    const slice = words.slice(index, index + sequence.length);
    if (slice.every((word, offset) => word === sequence[offset])) {
      return true;
    }
  }

  return false;
}

export function mergeLiveProvisionalTranscript(previous: string, next: string): string {
  const previousWords = getTranscriptWords(previous);
  const nextWords = getTranscriptWords(next);
  if (previousWords.length === 0) return next.trim();
  if (nextWords.length === 0) return previous.trim();

  const overlap = wordOverlapRatio(previous, next);
  const isLikelyShortOpeningSegment = previousWords.length <= 3 && nextWords.length >= 2;
  const isLikelyShortTailSegment = previousWords.length >= 3 && nextWords.length <= 3;
  const isLikelyRevision = previousWords.length > 3 && overlap <= 0.25;

  let merged: string;
  if (isLikelyShortTailSegment) {
    merged = appendTranscriptWithoutDuplicate(previous, next);
  } else if (isLikelyRevision) {
    merged = next.trim();
  } else if (isLikelyShortOpeningSegment || overlap > 0) {
    merged = appendTranscriptWithoutDuplicate(previous, next);
  } else {
    merged = next.trim();
  }

  // NO-SHRINK INVARIANT (Private live cumulative transcript fix):
  // The live provisional must never drop words already shown to the user mid-
  // recording. When the rolling-decode window slides to genuinely NEW speech, the
  // overlap is low and the heuristics above would REPLACE (return `next`), making
  // the visible transcript shrink to just the latest window — the user then sees
  // only one sentence that "resets" as they keep speaking (the full text only
  // appears at Stop). If the chosen merge would lose accumulated words, append the
  // new content instead so the draft only ever grows. This affects the LIVE PARTIAL
  // display ONLY; the authoritative final/saveCandidate is a separate whole-utterance
  // decode and is unaffected.
  const shouldPreserveAccumulatedDraft = previousWords.length > PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS;
  if (
    shouldPreserveAccumulatedDraft &&
    (
      getTranscriptWords(merged).length < previousWords.length ||
      !containsContiguousWordSequence(merged, previousWords)
    )
  ) {
    return appendTranscriptWithoutDuplicate(previous, next);
  }
  return merged;
}

function isUnsupportedPostTranscriptCandidate(candidate: string, currentTranscript: string): boolean {
  const candidateText = candidate.trim();
  const currentText = currentTranscript.trim();
  if (!candidateText || !currentText) return false;
  if (isUnsafePrivateTranscriptCandidate(candidateText)) return true;

  const candidateWords = getTranscriptWords(candidateText);
  if (candidateWords.length < PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS) return false;

  const overlap = wordOverlapRatio(currentText, candidateText);
  return overlap < 0.35 && candidateWords.length >= 5;
}

function canEmitFirstPartial(
  text: string,
  energy: { rms: number },
  hasVisibleProvisional: boolean,
  audio: Float32Array,
): boolean {
  // A repeated number may be a decoder loop: hold the preview back, the audio still decides (see processAudio).
  if (isUnsafePrivateTranscriptCandidate(text) || trailingNumericLoop(text)) return false;

  const words = getTranscriptWords(text);
  if (words.length === 0) return false;

  const relaxedRmsThreshold = SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 0.5;
  if (isFillerOnlyTranscript(text)) return energy.rms >= relaxedRmsThreshold;

  if (hasVisibleProvisional && words.length >= 2) {
    return energy.rms >= relaxedRmsThreshold || holdsSoftSpeech(audio);
  }

  return words.length >= 2 && isHeardSpeech(energy, audio);
}

/**
 * PO 2026-12-30: speech is loud enough, or soft but well clear of its own room. With one fixed loudness alone, a quiet speaker's
 * words were recognized and then hidden for the whole take, while the saved transcript had them all.
 */
function isHeardSpeech(energy: { rms: number }, audio: Float32Array): boolean {
  return energy.rms >= SESSION_PAUSE.SILENCE_RMS_THRESHOLD || holdsSoftSpeech(audio);
}

/** Whether `next` has a word that `previous` does not. */
function addsWords(previous: string, next: string): boolean {
  const words = (text: string) => getTranscriptWords(normalizeTranscriptForGate(text));
  const before = new Set(words(previous));
  return words(next).some((word) => !before.has(word));
}

/** Whether `next` carries `previous` on: it repeats `run` words in a row from it and adds a word it did not have. */
function continuesWords(previous: string, next: string, run: number): boolean {
  const words = (text: string) => getTranscriptWords(normalizeTranscriptForGate(text));
  const before = ` ${words(previous).join(' ')} `;
  const after = words(next);
  if (after.every((word) => before.includes(` ${word} `))) return false;
  return after.some((_, i) => i + run <= after.length && before.includes(` ${after.slice(i, i + run).join(' ')} `));
}

function hasFirstTranscriptEmissionSubstance(
  text: string,
  energy: { rms: number },
  durationSec: number,
): boolean {
  const words = getTranscriptWords(text);

  return (
    words.length >= PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS &&
    durationSec >= PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS &&
    energy.rms >= PRIV_STT.FIRST_TRANSCRIPT_MIN_RMS
  );
}

function getRetryRetentionMinRms(): number {
  return Math.min(
    PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS,
    SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 3,
  );
}

// Minimum fraction of the final's words that must be preserved in a longer
// provisional before we prefer it for length. Below this the provisional has
// DIVERGED from the final (a likely hallucination / corruption rather than a clean
// extension), so length alone must not win. (Review F5.)
export const MIN_FINAL_PRESERVED_TO_PREFER_PROVISIONAL = 0.7;

export function shouldPreferVisibleProvisional(provisional: string, finalCandidate: string): boolean {
  const provisionalText = provisional.trim();
  const finalText = finalCandidate.trim();
  if (!provisionalText || !finalText) return false;
  if (isUnsafePrivateTranscriptCandidate(provisionalText) || trailingNumericLoop(provisionalText)) return false;
  if (isUnsafePrivateTranscriptCandidate(finalText)) return true;

  const provisionalWords = getTranscriptWords(provisionalText);
  const finalWords = getTranscriptWords(finalText);
  if (provisionalWords.length < PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS) return false;

  const provisionalNormalized = normalizeTranscriptForGate(provisionalText);
  const finalNormalized = normalizeTranscriptForGate(finalText);
  if (!provisionalNormalized || provisionalNormalized === finalNormalized) return false;

  // QUALITY GUARD (review F5): preferring a longer provisional purely by length can
  // select a longer hallucinated/corrupted candidate over a clean shorter one. Only
  // prefer the longer provisional if it genuinely EXTENDS the final — i.e. the final's
  // content is substantially preserved in it (wordOverlapRatio = fraction of the
  // final's words present in the provisional). A divergent rewrite is rejected.
  const finalPreservedInProvisional = wordOverlapRatio(provisionalText, finalText);
  if (finalPreservedInProvisional < MIN_FINAL_PRESERVED_TO_PREFER_PROVISIONAL) {
    return false;
  }

  return (
    provisionalWords.length > finalWords.length ||
    (
      provisionalWords.length === finalWords.length &&
      provisionalNormalized.length > finalNormalized.length
    )
  );
}

function encodePcm16WavDataUrl(audio: Float32Array, sampleRate = PRIVATE_STT_SAMPLE_RATE): string {
  const bytesPerSample = 2;
  const dataBytes = audio.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < audio.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, audio[i] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += bytesPerSample;
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return `data:audio/wav;base64,${btoa(binary)}`;
}

function capturePrivateInferenceAudio(audio: Float32Array): number | null {
  if (!isPrivateTranscriptTraceEnabled()) return null;

  const energy = summarizeAudioEnergy(audio);
  window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__ = window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__ ?? [];
  window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__.push({
    createdAt: new Date().toISOString(),
    samples: audio.length,
    durationSec: samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE),
    rms: Number(energy.rms.toFixed(6)),
    peak: Number(energy.peak.toFixed(6)),
    wavDataUrl: encodePcm16WavDataUrl(audio),
  });

  return window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__.length - 1;
}

function capturePrivateUtteranceAudio(
  audio: Float32Array,
  diagnostics?: { speechStartOffsetMs?: number | null; retainedPrerollSamples?: number },
): number | null {
  if (!isPrivateTranscriptTraceEnabled()) return null;

  const energy = summarizeAudioEnergy(audio);
  window.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__ = window.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__ ?? [];
  window.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__.push({
    createdAt: new Date().toISOString(),
    samples: audio.length,
    durationSec: samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE),
    rms: Number(energy.rms.toFixed(6)),
    peak: Number(energy.peak.toFixed(6)),
    wavDataUrl: encodePcm16WavDataUrl(audio),
    speechStartOffsetMs: diagnostics?.speechStartOffsetMs ?? null,
    retainedPrerollSamples: diagnostics?.retainedPrerollSamples,
  });

  return window.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__.length - 1;
}

/**
 * Utility to clear the Whisper model cache from IndexedDB.
 * Used for self-repair when browser locks occur.
 */
export async function clearPrivateSTTCache(): Promise<void> {
  logger.info('[PrivateSTT] Attempting to clear model cache...');

  const clearDB = (name: string) => new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => {
      logger.info(`[PrivateSTT] ${name} IndexedDB cleared.`);
      resolve();
    };
    request.onerror = () => {
      logger.warn(`[PrivateSTT] Failed to clear ${name} IndexedDB.`);
      resolve(); // Resolve anyway to allow other cleanup
    };
    request.onblocked = () => {
      logger.warn(`[PrivateSTT] Clear ${name} blocked. Ensure all tabs are closed.`);
      resolve();
    };
  });

  // Clear the Private (transformers) model cache and wait for completion.
  await clearDB('transformers-cache');
}

/**
 * ARCHITECTURE:
 * TranscriptionService generates a runId (e.g., abc-123) every time you click record. 
 * This identifies the current recording session.
 * The service then creates an engine and passes this runId into the engine's constructor 
 * via the options.instanceId field.
 * Inside the Engine, this ID is stored as this.instanceId.
 */
import { STTEngine } from '../../../contracts/STTEngine';

/**
 * ARCHITECTURE:
 * TranscriptionService generates a runId (e.g., abc-123) every time you click record. 
 * This identifies the current recording session.
 * The service then creates an engine and passes this runId into the engine's constructor 
 * via the options.instanceId field.
 * Inside the Engine, this ID is stored as this.instanceId.
 */
/**
 * #1848: page-monotonic take counter for `__PRIVATE_TIMING__`. Module scope so two engine instances can
 * never hand out the same number on one page.
 */
let privateTimingTakeSeq = 0;
/** Never reset, so a request about an earlier take's cut can't name a later one. */
let focusCutCount = 0;

export default class PrivateWhisper extends STTEngine implements ITranscriptionEngine {
  private frameListenerDisposer: (() => void) | null = null;
  private captureReceipt: ReturnType<typeof createCaptureReceipt> | null = null;
  private onTranscriptUpdate?: (update: TranscriptUpdate) => void;
  private onModelLoadProgress?: (progress: number | null) => void;
  public onReady?: () => void;
  private onAudioData?: (data: Float32Array) => void;
  private pcmReceiptCapture?: PcmBoundaryCapture;
  private onStatusChange?: (status: SttStatus) => void;
  /** #1089: one-shot signal that the capture backstop was hit (see TranscriptionModeOptions). */
  private onCaptureLimitReached?: (info: { bufferedSeconds: number; limitSeconds: number }) => void;
  /** #1089: guarantees the backstop signal fires exactly once per recording. */
  private captureLimitSignalled = false;
  // #891 immediate-start readiness gate. Fires once, when the mic delivers stable clean frames,
  // to flip the UI cue from "Starting…" to "Speak now". Capture-from-start buffers underneath.
  private micReadinessGate: MicReadinessGate | null = null;
  private micNoSoundTimer: ReturnType<typeof setTimeout> | null = null;
  private status: Status;
  private privateSTT: IPrivateSTT;

  /**
   * #1259: FORWARD THE ACQUISITION TRIGGER TO THE FACADE THAT EMITS IT.
   *
   * `TranscriptionService` names the trigger on the STRATEGY — that is the object it holds. The
   * telemetry lives on `PrivateSTT`, which this strategy owns, so without this hop the service's
   * optional call landed on a method that did not exist and silently no-opped. Every acquisition
   * would have gone on reporting `explicit-setup`, including the cached warm-ups the distinction
   * exists to separate, and nothing would have failed to say so.
   */
  public setAcquisitionTrigger(trigger: 'warmup' | 'explicit-setup'): void {
    (this.privateSTT as { setAcquisitionTrigger?: (t: 'warmup' | 'explicit-setup') => void })
      .setAcquisitionTrigger?.(trigger);
  }
  private engineType: EngineType | null = null;
  private mic: MicStream | null = null;
  private audioChunks: Float32Array[] = [];
  private bufferedSampleCount: number = 0;
  // Focus Point 1 cold start: set when the mic's replay burst at subscription held more than one live
  // window; it ends at the take's first commit or after PRIV_STT.COLD_START_MAX_DECODES live decodes.
  private coldStartBacklog: boolean = false;
  private coldStartDecodes: number = 0;
  // J3.b: latched for the rest of the take once any live decode window drops audio (slow device catch-up or the
  // cold-start backlog bound). The live text can then miss words; the Stop-time final decode still hears them all.
  // Reset only in start(), so it never carries into the next take.
  private liveTextIncomplete: boolean = false;
  /** Microphone audio this take has received, and how much of it the live text so far covers. Live pace divides by the second. */
  private takeSamples = 0;
  private heardSamples = 0;
  /** This Focus Points take's committed live pieces, only to find the speaker's pauses again in the finished transcript. */
  private livePieces: LivePiece[] = [];
  // J3.b overlap marker pass (marker only, see utils/focusDetectionPass.ts): the last committed live piece and whether
  // its cut ended on voiced audio. Reset in start(). The pass's text goes only to `focusDetectionText` updates.
  // `focusDetectPrevPiece` is kept only while the audio after it is still contiguous: any live audio dropped without being
  // carried into the next decode clears it (`settleFocusDetectChain`), so the pass never joins pieces with a gap.
  private focusDetectPrevPiece: Float32Array | null = null;
  private focusDetectPrevVoiced: boolean = false;
  // J3.b continued-piece join (marker only): the text of the last committed live piece, kept on the same terms as
  // `focusDetectPrevPiece`. Reset in start(); never read by any transcript, history, save or coaching path.
  private focusJoinPrevText: string | null = null;
  /** Whether the previous Focus piece's audio ended mid-speech (a word-safe cut or a voiced tail): the only boundary a join may cross. */
  private focusJoinPrevEndedMidSpeech: boolean = false;
  /**
   * Samples at the head of the live buffer carried by a word-safe cut: words already spoken that no decode has heard yet.
   * 0 when the buffer holds no carry.
   */
  private wordSafeCarrySamples: number = 0;
  /**
   * #2174: the numbers a live piece's decode ended in when it looked like a decoder loop ("with 1,2,3,3,3,3"), while that
   * piece waits in the retry buffer to be decoded once more at the front of the next one, and the words before them. Null otherwise.
   */
  private numericLoopRetry: { numbers: readonly string[]; before: string } | null = null;
  private focusDetectStats: FocusDetectionStats = emptyFocusDetectionStats();
  /**
   * The cuts offered to the meaning check, oldest first, each with its own audio, and the one it asked to hear again. All end with the
   * take. The check may still be deciding about the last cut when the next one is offered, so a cut is kept for as long as it could
   * still be heard again: one newer live pass (`rereadSkipReason`), so never more than two.
   */
  private focusCuts: { id: number; audio: Float32Array; pieceSamples: number; pass: number; takeSeq: number | null }[] = [];
  private focusRereadAsked: { id: number; audio: Float32Array; pieceSamples: number; pass: number; takeSeq: number | null } | null = null;
  // Circuit breaker: set for the rest of the take once a pass overruns its budget (an overrun delays the next live decode).
  private focusDetectTripped: boolean = false;
  // Set by the service before each start(): true only for a Focus Points take with points. Open Mic takes never run the
  // marker pass, keep no previous piece and leave its stats untouched. Not reset in start(), which runs after it is set.
  private focusDetectEnabled: boolean = false;
  private prerollAudioChunks: Float32Array[] = [];
  private prerollSampleCount: number = 0;
  private speechStartAudioChunks: Float32Array[] = [];
  private consecutiveSpeechSamples: number = 0;
  private speechStartQuietSamples: number = 0;
  private hasDetectedSpeech: boolean = false;
  private retryAudioBuffer: Float32Array | null = null;
  private isProcessing: boolean = false;
  // True from the moment Stop is requested until finalization completes. While set,
  // in-flight LIVE decodes must not emit (their stale partials would otherwise paint
  // over the "Processing speech locally…" finalizing state). The whole-utterance
  // commit emit is exempt — it is the authoritative final.
  private isStopping: boolean = false;
  private processingInterval: NodeJS.Timeout | null = null;
  private pauseDetector: PauseDetector;
  private lastTranscriptEmitAtMs: number = 0;
  private preTranscriptMetadataRetryCount: number = 0;
  private pendingFirstTranscript: string | null = null;
  private bestVisibleProvisionalTranscript: string = '';
  private liveProvisionalTranscript: string = '';
  private firstTranscriptAgreementRounds: number = 0;
  /** Held-back live decodes of this take that heard speech and repeated words of the decode before them. */
  private firstTranscriptHeldDecodes: number = 0;
  private lastHeldDecodeText: string = '';
  private utteranceAudioChunks: Float32Array[] = [];
  private utteranceSampleCount: number = 0;
  // #891 duration accounting: the sample count ACTUALLY decoded (post leading/trailing trim) at commit —
  // the authoritative duration/RTF basis, robust to any raw utteranceSampleCount over-count. 0 until commit.
  private lastDecodedUtteranceSampleCount: number = 0;
  // #891 fix: pre-onset SPEECH demoted on a speech-gate RESET (a soft opening word + micro-gap before
  // speech confirms) must NOT be lost to the 300ms-capped pre-roll. It is retained here (silence is
  // not) and prepended to the utterance buffer at confirmation, so the final whole-utterance decode
  // keeps the opening clause. Bounded by RETAINED_PREONSET_SPEECH_MAX_SAMPLES to avoid unbounded growth.
  private retainedPreonsetSpeechChunks: Float32Array[] = [];
  private retainedPreonsetSpeechSamples: number = 0;
  // Sample offset of the END of the last real-speech frame in the utterance buffer.
  // Used to trim ONLY trailing silence at finalize (Fix A intent) without dropping
  // mid-utterance soft speech.
  private utteranceLastRealSpeechSamples: number = 0;
  // #891 capture-from-start: index of the FIRST non-pure-silence frame, used for the conservative
  // leading-silence trim at finalize (-1 = none seen yet).
  private utteranceFirstAudibleSamples: number = -1;
  // #891: index of the FIRST loud-speech frame; a long quiet run before it = room tone to trim.
  private utteranceFirstLoudSamples: number = -1;
  private wholeUtteranceTranscript: string = '';
  /** #1818: the committed transcript of this take, with how its fillers were found; null when the finished decode did not say. */
  private countedTranscript: CountedTranscript | null = null;
  /** The final decode ran out of time: this take's text is only what was decoded while speaking. */
  private finalDecodeTimedOut = false;
  /** The final decode ended in an error, out of time included. */
  private finalDecodeFailed = false;
  // Timing anchors (diagnostics only) for explaining first-text / final-decode
  // latency. performance.now() ms; null until set this recording.
  private streamStartAtMs: number | null = null;
  private speechStartAtMs: number | null = null;
  // Slice 1 timing telemetry (window.__PRIVATE_TIMING__). Diagnostics only.
  private firstProvisionalAtMs: number | null = null;
  private firstFinalAtMs: number | null = null;
  private finalizeDecodeMs: number | null = null;
  private finalizeWaitMs: number | null = null;
  private finalizePrepMs: number | null = null;
  private stopRequestedAtMs: number | null = null;
  // #1848: which take the finalize fields above belong to (see PrivateTimingSummary.takeSeq).
  private finalizeTakeSeq: number | null = null;
  private peakBufferedSamples: number = 0;
  private retainedUtterancePrerollSamplesAtStart: number = 0;
  private speechGateStats: SpeechGateStats = {
    framesSeen: 0,
    speechFramesSeen: 0,
    resetCount: 0,
    candidateResetCount: 0,
    maxRms: 0,
    maxPeak: 0,
    firstSpeechFrameAtMs: null,
    lastCandidateSamples: 0,
  };
  private noiseFloor: number = 0.002;
  private currentThreshold: number = PRIV_STT.SPEECH_START_RMS_THRESHOLD;

  public get type(): EngineType {
    return (this.privateSTT.getEngineType() as EngineType) || 'transformers-js';
  }

  /**
   * #1045/#1033: expose the underlying PrivateSTT engine's durable identity through the wrapper.
   * `TranscriptionService.getMetadata()` asks the OUTER strategy (this wrapper); without this
   * delegation the wrapper had no `getMetadata`, so metadata fell back to null and every Private
   * session was recorded with `attribution_status='unverified'` — making it ineligible for Progress.
   * The engine already returns a complete tuple (engineVersion / modelName / deviceType='browser').
   */
  public getMetadata(): ReturnType<IPrivateSTT['getMetadata']> {
    // Return type is DERIVED from the engine's, not restated. A hand-copied narrower signature here
    // would type-strip `candidateId`/`modelIdentity` on the way out — the outer strategy is what
    // TranscriptionService asks, so the resolved-model identity would never reach the saved session
    // row even though the engine computed it correctly.
    return this.privateSTT.getMetadata();
  }

  /** The model declared to attestation as EXPECTED before recording (intention, never saved provenance). */
  public getDeclaredModel(): string | null {
    return this.privateSTT.getDeclaredModel?.() ?? null;
  }

  /**
   * Diagnostics only: recompute + publish window.__PRIVATE_TIMING__ (Slice 1).
   * Always on (not trace-gated) so any proof can read it; never gates behavior.
   */
  private publishPrivateTiming(): void {
    if (typeof window === 'undefined') return;
    window.__PRIVATE_TIMING__ = buildPrivateTimingSummary({
      streamStartAtMs: this.streamStartAtMs,
      speechStartAtMs: this.speechStartAtMs,
      firstProvisionalAtMs: this.firstProvisionalAtMs,
      firstFinalAtMs: this.firstFinalAtMs,
      finalizeDecodeMs: this.finalizeDecodeMs,
      finalizeWaitMs: this.finalizeWaitMs,
      finalizePrepMs: this.finalizePrepMs,
      utteranceSampleCount: this.utteranceSampleCount,
      decodedSampleCount: this.lastDecodedUtteranceSampleCount,
      peakBufferedSamples: this.peakBufferedSamples,
      nowMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      takeSeq: this.finalizeTakeSeq,
    });
  }

  /**
   * #1848: the take number this engine stamps on `__PRIVATE_TIMING__` for the current recording. The
   * controller reads it at Stop entry and emits the finalize breakdown only for a summary carrying it.
   */
  public getFinalizeTakeSeq(): number | null {
    return this.finalizeTakeSeq;
  }

  /** Record the first visible draft provisional time once per recording. */
  private markFirstProvisional(): void {
    if (this.firstProvisionalAtMs == null) {
      this.firstProvisionalAtMs = performance.now();
      this.publishPrivateTiming();
    }
  }

  /** Record the first committed (non-draft) transcript time once per recording. */
  private markFirstFinal(): void {
    if (this.firstFinalAtMs == null) {
      this.firstFinalAtMs = performance.now();
      this.publishPrivateTiming();
    }
  }

  private emitProvisionalPartial(text: string, reason: string): void {
    const partial = text.trim();
    if (!partial || !this.onTranscriptUpdate) return;
    // After Stop, do not paint stale live partials over the finalizing state.
    if (this.isStopping) return;
    if (isUnsafePrivateTranscriptCandidate(partial) || trailingNumericLoop(partial)) {
      pushPrivateTimeline('first_transcript_provisional_partial_rejected', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        textLength: partial.length,
        preview: redactTranscript(partial),
        reason,
      });
      return;
    }
    // #1405s — SNAPSHOT vs INCREMENTAL. A snapshot engine sends the complete transcript each time, so
    // accumulating them duplicates text. Worse, a snapshot that REVISES an earlier word shares no
    // boundary with the previous one, so overlap trimming finds nothing and the whole thing is appended:
    // "hello word" + "hello world again" -> "hello word hello world again". A snapshot therefore
    // replaces the visible draft outright. v2/v4 declare nothing and keep the incremental merge.
    const liveResultKind = (this.privateSTT as { getLiveResultKind?: () => 'incremental' | 'snapshot' })
        .getLiveResultKind?.() ?? 'incremental';
    const visiblePartial = liveResultKind === 'snapshot'
        ? partial
        : mergeLiveProvisionalTranscript(this.liveProvisionalTranscript, partial);
    this.liveProvisionalTranscript = visiblePartial;
    if (liveResultKind === 'snapshot') {
      // #1405s RETURN — SNAPSHOT SEMANTICS MUST REACH THE BEST-STATE TOO.
      //
      // Replacing only the live callback left `bestVisibleProvisionalTranscript` holding whichever
      // snapshot was LONGEST. Finalization prefers that value over a shorter final candidate, so a
      // snapshot the engine had retracted could come back and be SAVED: the user watches the correct
      // text appear, then sees words they never said restored at the end.
      //
      // For a snapshot engine the latest accepted snapshot IS the whole truth, so it replaces the best
      // state outright. "Longer" is not "better" when each result supersedes the last.
      this.bestVisibleProvisionalTranscript = visiblePartial;
    } else if (shouldPreferVisibleProvisional(visiblePartial, this.bestVisibleProvisionalTranscript)) {
      this.bestVisibleProvisionalTranscript = visiblePartial;
    } else if (!this.bestVisibleProvisionalTranscript.trim()) {
      this.bestVisibleProvisionalTranscript = visiblePartial;
    }
    pushPrivateTimeline('first_transcript_provisional_partial_emit', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      textLength: visiblePartial.length,
      preview: redactTranscript(visiblePartial),
      rawPreview: redactTranscript(partial),
      reason,
      emittedToUi: true,
    });
    this.lastTranscriptEmitAtMs = performance.now();
    this.onTranscriptUpdate({ transcript: { partial: visiblePartial, ...this.heardMark(), ...this.liveIncompleteMark() } });
    this.markFirstProvisional();
  }

  constructor(options: TranscriptionModeOptions, privateSTT?: IPrivateSTT) {
    super(options);
    this.onTranscriptUpdate = options.onTranscriptUpdate;
    this.onModelLoadProgress = options.onModelLoadProgress;
    this.onReady = options.onReady;
    this.onAudioData = options.onAudioData;
    this.onStatusChange = options.onStatusChange;
    this.onCaptureLimitReached = options.onCaptureLimitReached;

    // Set base properties manually for immediate construction logging
    // init() will override these based on callbacks, but constructor runs first
    this.serviceId = options.serviceId || 'unknown';
    this.runId = options.runId || 'unknown';

    this.status = 'uninitialized';
    this.currentTranscript = '';
    this.wholeUtteranceTranscript = '';
    this.countedTranscript = null;
    this.finalDecodeTimedOut = false;
    this.finalDecodeFailed = false;
    this.utteranceAudioChunks = [];
    this.utteranceSampleCount = 0;
    this.captureLimitSignalled = false; // #1089: one signal per recording
    this.lastDecodedUtteranceSampleCount = 0;
    this.retainedPreonsetSpeechChunks = [];
    this.retainedPreonsetSpeechSamples = 0;
    this.utteranceLastRealSpeechSamples = 0;
    this.utteranceFirstAudibleSamples = -1;
    this.utteranceFirstLoudSamples = -1;
    this.privateSTT = (privateSTT as IPrivateSTT) || (createPrivateSTT(options as PrivateSTTInitOptions) as IPrivateSTT);
    this.pauseDetector = new PauseDetector();
    this.lastHeartbeat = Date.now();

    // Check for E2E environment and expose instance for verification
    if (ENV.isE2E) {
      logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[PrivateWhisper] 🧪 Exposing instance for E2E testing');
      window.__PrivateWhisper_INT_TEST__ = this;
    }

    logger.info({ sId: this.serviceId, rId: this.runId, eId: this.instanceId }, '[PrivateWhisper] Initialized (dual-engine facade).');
  }

  /**
   * DELEGATED, because the consent lives on the engine and the caller holds this wrapper.
   *
   * `TranscriptionService` records consent with `strategy.grantModelConsent?.()`, and `strategy` is this
   * mode wrapper — which did not have the method. The optional call resolved to `undefined` and did
   * nothing, so the receipt was never written and Moonshine asked for consent again on every single
   * attempt: the user granted it, the download started, and the next session asked once more.
   *
   * Exactly the `destroy?.()` shape from the engine work — an optional call to a method that does not
   * exist on the object at hand, silently succeeding. It sits right beside `checkAvailability`, which
   * delegates the very question this answers.
   */
  public grantModelConsent(): void {
    const engine = this.privateSTT as { grantModelConsent?: () => void };
    if (typeof engine.grantModelConsent !== 'function') {
      // THROWS, because returning void is not failing closed. Logging and continuing let
      // `TranscriptionService` proceed to initialise the model as though consent had been recorded —
      // the download runs, nothing is persisted, and the next session asks again. The user is trapped
      // in a loop that reports success at every step, which is precisely the shape the original defect
      // had: a call that appears to work and records nothing.
      //
      // A missing consent recorder is a build that cannot honour a decision the user made. Stopping is
      // the only honest response.
      logger.error({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] PrivateSTT facade does not expose grantModelConsent');
      throw new Error('STT_CONSENT_AUTHORITY_MISSING: consent cannot be recorded, so initialization must not proceed');
    }
    engine.grantModelConsent();
  }

  public async checkAvailability(): Promise<import('../STTStrategy').AvailabilityResult> {
    if (typeof this.privateSTT.checkAvailability === 'function') {
      return this.privateSTT.checkAvailability();
    }

    logger.error({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] PrivateSTT facade does not expose checkAvailability');
    return {
      isAvailable: false,
      reason: 'UNKNOWN',
      message: 'Private STT availability could not be checked before setup.',
    };
  }

  protected async onInit(timeoutMs?: number): Promise<Result<void, Error>> {
    if (this.status === 'idle' || this.status === 'transcribing') {
      logger.info({ sId: this.serviceId, rId: this.instanceId }, `[PrivateWhisper] Already ${this.status}, skipping init.`);
      if (this.onReady) {
        this.onReady();
      }
      return Result.ok(undefined);
    }
    logger.info({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] 🔄 init() START - Dual-Engine Mode');
    this.status = 'loading';
    this.updateHeartbeat();

    try {
      // Trigger initial progress
      if (this.onModelLoadProgress) {
        this.onModelLoadProgress(0);
      }

      // Initialize the PrivateSTT facade (auto-selects best engine)
      const initPromise = this.privateSTT.init(timeoutMs);

      const result = await initPromise;

      if (result.isOk === false) {
        throw result.error;
      }

      this.engineType = this.privateSTT.getEngineType() as EngineType;
      this.status = 'idle';
      this.updateHeartbeat();
      logger.info({ sId: this.serviceId, rId: this.instanceId, engineType: this.engineType }, '[PrivateWhisper] ✅ Engine initialized');

      // ✅ EXPLICIT READINESS SIGNAL FOR TESTS (Engine Variant)
      if (typeof document !== 'undefined') {
        document.body.setAttribute('data-engine-variant', this.engineType || 'unknown');
      }

      logger.info({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] Model ready! Using on-device CPU mode.');

      // ✅ EXPLICIT READINESS SIGNAL. An event only: it leaves no page-visible key. A window flag written here (no reader)
      // read as an injected test key to the strict release-surface guards on every production page once the model was ready.
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('stt-engine-ready'));
      }

      // Notify that the service is ready
      if (this.onReady) {
        this.onReady();
      }
      return Result.ok(undefined);
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Extract CACHE_MISS for specialized UI handling
      if (error.message.includes('not found in cache') || error.message.includes('CACHE_MISS')) {
        logger.warn({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] 📥 Cache miss detected during init.');
        this.status = 'error';
        throw TranscriptionError.cacheMiss();
      }

      logger.error({ sId: this.serviceId, rId: this.instanceId, err: error }, '[PrivateWhisper] ❌ Init failed');
      this.status = 'error';

      throw error;
    }
  }

  protected async onStart(mic?: MicStream): Promise<void> {
    if (!mic) {
      logger.error('[PrivateWhisper CRITICAL] onStart called with null/undefined mic!');
      throw new Error('MicStream is required for PrivateWhisper');
    }
    this.mic = mic;
    if (typeof this.mic.onFrame !== 'function') {
      logger.error({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper CRITICAL] MicStream missing onFrame method!');
      throw new Error('Invalid MicStream: missing onFrame method');
    }

    logger.info({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] start() called.');
    if (this.status !== 'idle') {
      logger.warn({ sId: this.serviceId, rId: this.instanceId, status: this.status }, `[PrivateWhisper] Unexpected status: ${this.status}, expected 'idle'`);
    }
    this.status = 'transcribing';
    this.clearAudioBuffer();
    this.clearRetryAudioBuffer();
    this.coldStartBacklog = false;
    this.coldStartDecodes = 0;
    this.liveTextIncomplete = false;
    this.takeSamples = 0;
    this.heardSamples = 0;
    this.livePieces = [];
    this.focusDetectPrevPiece = null;
    this.focusDetectPrevVoiced = false;
    this.focusJoinPrevText = null;
    this.focusJoinPrevEndedMidSpeech = false;
    this.focusDetectTripped = false;
    this.focusCuts = [];
    this.focusRereadAsked = null;
    this.focusDetectStats = emptyFocusDetectionStats();
    this.publishFocusDetectStats();
    this.clearSpeechStartState();
    this.noiseFloor = 0.002;
    this.currentThreshold = PRIV_STT.SPEECH_START_RMS_THRESHOLD;
    this.currentTranscript = '';
    this.wholeUtteranceTranscript = '';
    this.countedTranscript = null;
    this.finalDecodeTimedOut = false;
    this.finalDecodeFailed = false;
    this.utteranceAudioChunks = [];
    this.utteranceSampleCount = 0;
    this.captureLimitSignalled = false; // #1089: one signal per recording
    this.lastDecodedUtteranceSampleCount = 0;
    this.retainedPreonsetSpeechChunks = [];
    this.retainedPreonsetSpeechSamples = 0;
    this.utteranceLastRealSpeechSamples = 0;
    this.utteranceFirstAudibleSamples = -1;
    this.utteranceFirstLoudSamples = -1;
    this.lastTranscriptEmitAtMs = 0;
    this.preTranscriptMetadataRetryCount = 0;
    this.pendingFirstTranscript = null;
    this.bestVisibleProvisionalTranscript = '';
    this.liveProvisionalTranscript = '';
    this.firstTranscriptAgreementRounds = 0;
    this.firstTranscriptHeldDecodes = 0;
    this.lastHeldDecodeText = '';
    this.isStopping = false;
    // #1848: this take's number, and its empty finalize intervals, are set BEFORE the engine-start await,
    // so an older stop still finalizing on this instance stops writing the moment this take begins.
    this.finalizeDecodeMs = null;
    this.finalizeWaitMs = null;
    this.finalizePrepMs = null;
    this.finalizeTakeSeq = ++privateTimingTakeSeq;
    // START THE ENGINE'S OWN SESSION. This was never called, so a streaming engine never opened its
    // live stream and every decode used a fresh standalone one -- the root cause beneath the whole
    // finality effort. v2/v4 `onStart` is a log-only no-op, so delegating changes nothing for them.
    try {
      await this.privateSTT.start(mic, []);
    } catch (error) {
      logger.error({ error, sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] Engine start failed');
      throw error;
    }
    this.streamStartAtMs = performance.now();
    this.speechStartAtMs = null;
    this.retainedUtterancePrerollSamplesAtStart = 0;
    // Reset Slice 1 timing telemetry for the new recording.
    this.firstProvisionalAtMs = null;
    this.firstFinalAtMs = null;
    this.stopRequestedAtMs = null;
    this.peakBufferedSamples = 0;
    this.publishPrivateTiming();
    this.updateHeartbeat();
    pushPrivateTimeline('stream_start', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      minTranscriptionSamples: MIN_TRANSCRIPTION_SAMPLES,
      minTranscriptionSeconds: PRIV_STT.MIN_TRANSCRIPTION_SECONDS,
      processingIntervalMs: PROCESSING_INTERVAL_MS,
      postTranscriptPaintGraceMs: PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS,
      speechStartMinSamples: SPEECH_START_MIN_SAMPLES,
      speechStartMinMs: PRIV_STT.SPEECH_START_MIN_MS,
      speechStartPrerollSamples: SPEECH_START_PREROLL_SAMPLES,
      speechStartPrerollMs: PRIV_STT.SPEECH_START_PREROLL_MS,
      speechStartResetToleranceSamples: SPEECH_START_RESET_TOLERANCE_SAMPLES,
      speechStartResetToleranceMs: PRIV_STT.SPEECH_START_RESET_TOLERANCE_MS,
    });

    // #891 immediate-start readiness gate: hold the user "Speak now" cue until the mic delivers
    // N consecutive clean frames (warmup is over). Until then the UI shows "Starting…". The final
    // capture buffer still accumulates from frame 1 below — we gate the CUE, never the buffer.
    this.micReadinessGate = new MicReadinessGate({
      minConsecutiveCleanFrames: PRIV_STT.MIC_READY_MIN_CONSECUTIVE_FRAMES,
      minWarmupMs: PRIV_STT.MIC_READY_MIN_WARMUP_MS,
      maxWarmupMs: PRIV_STT.MIC_READY_MAX_WARMUP_MS,
      stabilityWindowFrames: PRIV_STT.MIC_READY_STABILITY_WINDOW_FRAMES,
      rmsStabilityBand: PRIV_STT.MIC_READY_RMS_STABILITY_BAND,
    });
    this.onStatusChange?.({ type: 'warming', message: 'Starting…' });

    // Subscribe to microphone frames
    this.cleanupFrameListener(); // CRITICAL: Clean up previous listener before adding new one
    // A muted microphone sends only zeros, which never release the gate: say so instead of "getting ready" for ever. The
    // take begins by itself when sound arrives. A timer, not a frame count: an unavailable one can send no frames at all.
    const gateForThisTake = this.micReadinessGate;
    let noSoundSaid = false;
    this.micNoSoundTimer = setTimeout(() => {
      this.micNoSoundTimer = null;
      if (gateForThisTake.heardSound) return;
      noSoundSaid = true;
      this.discardSilentLeadIn();
      this.onStatusChange?.({ type: 'warming', message: 'Starting…', noSound: true });
    }, MIC_NO_SOUND_AFTER_MS);
    this.pcmReceiptCapture = undefined;
    // #1760 evaluator binding: one receipt per capture, gated; the listener holds its own receipt so a retired
    // listener can never count frames into a successor capture. Ungated pages allocate nothing.
    // Diagnostic only: an identity lookup that throws must never stop a recording, so it degrades to null.
    let receiptCandidateId: string | null = null;
    if (captureReceiptAllowed()) { try { receiptCandidateId = this.getMetadata()?.candidateId ?? null; } catch { receiptCandidateId = null; } }
    const captureReceipt = captureReceiptAllowed() ? createCaptureReceipt({
      captureId: crypto.randomUUID(),
      candidateId: receiptCandidateId,
      sampleRateHz: this.mic.sampleRate,
    }) : null;
    this.captureReceipt = captureReceipt;
    if (captureReceipt && typeof window !== 'undefined') window.__PRIVATE_CAPTURE_RECEIPT__ = captureReceipt.read;

    // #891 Phase 5.6 (SHADOW): resolve the dev-gate ONCE here, not per frame, so production does zero
    // per-frame work for the passive diagnostic.
    const publishShadowFrames = isShadowMetricsEngineEnabled();

    const listener = (frame: Float32Array) => {
      captureReceipt?.receive(frame.length, performance.now());
      // Copy the frame to avoid buffer detachment issues
      const receiptCapture = captureForPcm(frame);
      if (receiptCapture) {
        if (this.pcmReceiptCapture && this.pcmReceiptCapture !== receiptCapture) this.pcmReceiptCapture.incomplete('capture-changed');
        this.pcmReceiptCapture ??= receiptCapture;
        receiptCapture.listener(frame);
      }
      const clonedFrame = inheritPcmSlice(frame, frame.slice(0), 0, 'listener-copy');
      // Still nothing but digital silence after the notice: it is no part of the take, which has not begun.
      if (noSoundSaid && !gateForThisTake.heardSound && !isCleanAudioFrame(clonedFrame)) return;

      // Track silence per-frame for accurate pause metrics (analytics only)
      this.pauseDetector.processAudioFrame(clonedFrame);
      const energy = summarizeAudioEnergy(clonedFrame);

      // #891 capture-from-start: the FINAL whole-utterance buffer accumulates EVERY frame from
      // mic-start, decoupled from the speech-start gate. The gate below governs only LIVE PARTIALS
      // (when to show draft text) — it no longer decides what audio is eligible for the SAVED
      // transcript. This makes the opening impossible to lose to a delayed/missed speech-start
      // confirmation (soft onset, low measured RMS on loud speech, listener-attach delay, gate
      // reset, …). Leading/trailing pure silence is trimmed conservatively at finalize.
      this.appendFrameToUtteranceAudio(clonedFrame, energy);
      this.takeSamples += clonedFrame.length;

      // #891 immediate-start gate: the buffer captured this frame above; now decide whether the
      // mic is warm enough to invite speech. Fires exactly once -> flip "Starting…" to "Speak now".
      if (this.micReadinessGate && this.micReadinessGate.observe(clonedFrame, performance.now())) {
        const gate = this.micReadinessGate;
        // Measured warmup profile (tunes the band + PROVES the warmup gap on real devices):
        // timeToFirstFrame = mic delivery latency; warmupMsAtFire = added settle margin.
        const timeToFirstFrameMs =
          this.streamStartAtMs == null || gate.firstFrameAtMs == null
            ? null
            : Number((gate.firstFrameAtMs - this.streamStartAtMs).toFixed(1));
        pushPrivateTimeline('mic_ready_to_speak', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          sinceStreamStartMs:
            this.streamStartAtMs == null ? null : Number((performance.now() - this.streamStartAtMs).toFixed(1)),
          timeToFirstFrameMs,
          warmupMsAtFire: gate.warmupMsAtFire,
          fireReason: gate.fireReason,
        });
        this.onStatusChange?.({ type: 'recording', message: 'Speak now' });
      }

      if (!this.hasDetectedSpeech) {
        if (energy.rms < PRIV_STT.SPEECH_START_RMS_THRESHOLD) {
          this.noiseFloor = this.noiseFloor * 0.95 + energy.rms * 0.05;
        }
        this.currentThreshold = Math.max(0.003, Math.min(PRIV_STT.SPEECH_START_RMS_THRESHOLD, this.noiseFloor * 2.0));
      }
      const isSpeechFrame = energy.rms >= this.currentThreshold;

      if (!this.hasDetectedSpeech) {
        this.recordSpeechGateFrame(energy, isSpeechFrame);

        if (isSpeechFrame) {
          this.speechStartAudioChunks.push(clonedFrame);
          this.consecutiveSpeechSamples += clonedFrame.length;
          this.speechStartQuietSamples = 0;
        } else if (
          this.consecutiveSpeechSamples > 0 &&
          this.speechStartQuietSamples + clonedFrame.length <= SPEECH_START_RESET_TOLERANCE_SAMPLES
        ) {
          this.speechStartAudioChunks.push(clonedFrame);
          this.speechStartQuietSamples += clonedFrame.length;
        } else {
          this.recordSpeechGateReset();
          this.preserveSpeechStartCandidateAsPreroll();
          this.speechStartAudioChunks = [];
          this.consecutiveSpeechSamples = 0;
          this.speechStartQuietSamples = 0;
          this.addPrerollFrame(clonedFrame);
        }

        if (this.consecutiveSpeechSamples >= SPEECH_START_MIN_SAMPLES) {
          this.hasDetectedSpeech = true;
          // Timing diagnostics: when speech crossed the gate, and how much pre-onset
          // preroll was retained into the buffers at that moment.
          this.speechStartAtMs = performance.now();
          this.retainedUtterancePrerollSamplesAtStart = this.prerollSampleCount;
          const speechStartOffsetMs = this.streamStartAtMs == null
            ? null
            : Number((this.speechStartAtMs - this.streamStartAtMs).toFixed(1));
          const speechStartBufferedSamples = this.speechStartAudioChunks.reduce(
            (sum, chunk) => sum + chunk.length,
            0,
          );
          this.audioChunks = [
            ...this.retainedPreonsetSpeechChunks.map((chunk) => inheritPcmSlice(chunk, chunk.slice(0), 0, 'speech-confirm')),
            ...this.prerollAudioChunks.map((chunk) => inheritPcmSlice(chunk, chunk.slice(0), 0, 'speech-confirm')),
            ...this.speechStartAudioChunks.map((chunk) => inheritPcmSlice(chunk, chunk.slice(0), 0, 'speech-confirm')),
          ];
          this.bufferedSampleCount =
            this.retainedPreonsetSpeechSamples + this.prerollSampleCount + speechStartBufferedSamples;
          // #891: the FINAL buffer is fed from mic-start now — do NOT seed it from the gate buffers
          // here (that would double-count). this.audioChunks remains the LIVE-decode buffer (partials).
          this.retainedPreonsetSpeechChunks = [];
          this.retainedPreonsetSpeechSamples = 0;
          this.prerollAudioChunks = [];
          this.prerollSampleCount = 0;
          this.speechStartAudioChunks = [];

          pushPrivateTimeline('speech_start_detected', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            bufferedSamples: this.bufferedSampleCount,
            bufferedSeconds: Number(samplesToSeconds(this.bufferedSampleCount, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
            consecutiveSpeechSamples: this.consecutiveSpeechSamples,
            speechStartBufferedSamples,
            speechStartMinSamples: SPEECH_START_MIN_SAMPLES,
            prerollSamples: SPEECH_START_PREROLL_SAMPLES,
            toleratedQuietSamples: this.speechStartQuietSamples,
            // Diagnostics: latency from mic-start to speech detection, and the
            // pre-onset preroll actually retained into the buffers.
            speechStartOffsetMs,
            retainedPrerollSamples: this.retainedUtterancePrerollSamplesAtStart,
            retainedPrerollMs: Number((samplesToSeconds(this.retainedUtterancePrerollSamplesAtStart, PRIVATE_STT_SAMPLE_RATE) * 1000).toFixed(1)),
            speechGateStats: this.getSpeechGateStatsSnapshot(),
          });

          if (isPrivateTranscriptTraceEnabled()) {
            logger.info({
              sId: this.serviceId,
              rId: this.instanceId,
              bufferedSamples: this.bufferedSampleCount,
              speechStartMinSamples: SPEECH_START_MIN_SAMPLES,
              prerollSamples: SPEECH_START_PREROLL_SAMPLES,
            }, '[PRIVATE_TRACE] speech_start_detected_with_preroll');
          }
        }
      } else {
        this.audioChunks.push(clonedFrame);
        this.bufferedSampleCount += clonedFrame.length;
        if (this.bufferedSampleCount > this.peakBufferedSamples) {
          this.peakBufferedSamples = this.bufferedSampleCount;
        }
        // #891: the final buffer already captured this frame at the top (capture-from-start).
      }

      if (isPrivateTranscriptTraceEnabled()) {
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          frameSamples: clonedFrame.length,
          frameRms: Number(energy.rms.toFixed(6)),
          isSpeechFrame,
          hasDetectedSpeech: this.hasDetectedSpeech,
          bufferedChunks: this.audioChunks.length,
          bufferedSamples: this.bufferedSampleCount,
          prerollSamples: this.prerollSampleCount,
        }, '[PRIVATE_TRACE] audio_frame_in');
      }

      // Pass raw audio to analysis hooks (Pause Detection)
      if (this.onAudioData) {
        this.onAudioData(clonedFrame);
      }

      // #891 Phase 5.6 (SHADOW, PASSIVE): observe LAST — after every real decode/analysis step — so the
      // diagnostic can never delay transcription. No-op in production (cached flag = false → zero cost).
      if (publishShadowFrames && this.mic) {
        publishTelemetry({ type: 'audio.frame', mode: 'private', t: performance.now(), sampleRate: this.mic.sampleRate, frame: clonedFrame.slice(0) });
      }
    };

    // Store the disposer returned by onFrame
    this.frameListenerDisposer = this.mic.onFrame(listener);
    // The mic replays its buffered frames synchronously to a late subscriber (issue 960). A replay longer than
    // one live window means speech was captured while the model loaded: a cold-start backlog.
    this.coldStartBacklog = this.bufferedSampleCount > LIVE_DECODE_WINDOW_SAMPLES;
    if (this.coldStartBacklog) {
      pushPrivateTimeline('cold_start_backlog', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        bufferedSamples: this.bufferedSampleCount,
        bufferedSeconds: Number(samplesToSeconds(this.bufferedSampleCount, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      });
    }

    // Poll frequently; the sample threshold gates expensive model inference.
    this.processingInterval = setInterval(() => {
      void this.processAudio();
    }, PROCESSING_INTERVAL_MS);

    logger.info({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] Streaming started.');
  }

  private async processAudio({ force = false }: { force?: boolean } = {}): Promise<void> {
    this.updateHeartbeat();
    if (this.isProcessing) {
      return; // Already processing, skip
    }
    if (this.audioChunks.length === 0) {
      return; // No audio to process
    }
    if (!force && !this.hasDetectedSpeech) {
      return; // Do not let initial room silence become the first Whisper chunk.
    }
    if (!force && this.bufferedSampleCount < MIN_TRANSCRIPTION_SAMPLES) {
      return; // Avoid repeated concatenation copies until there is enough audio.
    }
    if (
      !force &&
      this.currentTranscript.trim().length > 0 &&
      this.lastTranscriptEmitAtMs > 0 &&
      performance.now() - this.lastTranscriptEmitAtMs < PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS
    ) {
      pushPrivateTimeline('paint_grace_skip', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        elapsedSinceEmitMs: Number((performance.now() - this.lastTranscriptEmitAtMs).toFixed(2)),
        graceMs: PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS,
        bufferedSamples: this.bufferedSampleCount,
      });
      return;
    }

    this.isProcessing = true;
    const tStart = performance.now();
    // The take this decode belongs to (`start()` advances it first). A decode stuck past Stop's drain cap can return after
    // Retry started a new take on this instance, when `status` is 'transcribing' again: its result belongs to no live take.
    const liveTakeSeq = this.finalizeTakeSeq;
    // J3.b overlap marker pass: the live piece this call consumed, whether its window was capped, and whether the pass
    // took it. Any other outcome settles the pass's chain in `finally`.
    let focusPiece: Float32Array | null = null;
    let focusPieceCapped = false;
    let focusPieceEndedMidSpeech = false;
    let focusPieceTaken = false;

    try {
      // Concatenate all chunks using shared utility
      const liveAudio = inheritPcmConcat(concatenateFloat32Arrays(this.audioChunks), this.audioChunks, 'live-concat');
      let concatenated = this.retryAudioBuffer
        ? inheritPcmConcat(concatenateFloat32Arrays([this.retryAudioBuffer, liveAudio]), [this.retryAudioBuffer, liveAudio], 'retry-concat')
        : liveAudio;
      // J3.b word-safe cut at Stop's forced decode. A carry is audio cut off the end of a live piece: on the uncut path it
      // was decoded inside that piece and never met Stop's forced-tail guards. So the guards judge only the audio that
      // arrived after the carry, exactly as they judged a tail before. When they would drop that audio (under 2 s, or low
      // energy), only the carry is decoded; otherwise the whole buffer is, as before. The hallucination guard still applies.
      let forcedCarryOnly = false;
      // A live decode led by a carry holds words already spoken. The live silence and tiny-fragment gates judged them as
      // part of a voiced piece on the uncut path, so they don't drop them here; the hallucination guard still applies.
      const liveCarrySamples = !force && !this.retryAudioBuffer && this.currentTranscript.trim() ? this.wordSafeCarrySamples : 0;
      const firstDecodeLoop = !force && this.retryAudioBuffer !== null ? this.numericLoopRetry : null;
      const carrySamples = force && !this.retryAudioBuffer && this.currentTranscript.trim() ? this.wordSafeCarrySamples : 0;
      if (carrySamples > 0 && carrySamples <= liveAudio.length) {
        const freshSamples = liveAudio.length - carrySamples;
        const freshTailDropped = freshSamples < FORCE_FINAL_MIN_SAMPLES
          || summarizeAudioEnergy(liveAudio.subarray(carrySamples)).rms < SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 3;
        if (freshTailDropped) {
          forcedCarryOnly = true;
          concatenated = inheritPcmSlice(liveAudio, liveAudio.slice(0, carrySamples), 0, 'live-cap');
          if (freshSamples > 0) {
            pushPrivateTimeline('force_tail_drop', {
              serviceId: this.serviceId,
              runId: this.instanceId,
              samples: freshSamples,
              durationSec: Number(samplesToSeconds(freshSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
              forceFinalMinSamples: FORCE_FINAL_MIN_SAMPLES,
              forceFinalMinSeconds: PRIV_STT.FORCE_FINAL_MIN_SECONDS,
              keptWordSafeCarrySamples: carrySamples,
            });
          }
        }
      }
      if (
        !force &&
        this.currentTranscript.trim() &&
        !this.retryAudioBuffer &&
        shouldWaitForLiveDecodeEndpoint(liveAudio)
      ) {
        // Keep the fresh buffer intact. This changes only when a live decode starts,
        // not its inputs, delivery, or the full-utterance authority on Stop.
        return;
      }
      const processorEnergy = summarizeAudioEnergy(concatenated);
      pushPrivateTimeline('process_audio_ready', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        force,
        chunks: this.audioChunks.length,
        liveSamples: liveAudio.length,
        retrySamples: this.retryAudioBuffer?.length ?? 0,
        samples: concatenated.length,
        durationSec: Number(samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
        rms: Number(processorEnergy.rms.toFixed(6)),
        peak: Number(processorEnergy.peak.toFixed(6)),
      });
      if (isPrivateTranscriptTraceEnabled()) {
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          force,
          chunks: this.audioChunks.length,
          liveSamples: liveAudio.length,
          retrySamples: this.retryAudioBuffer?.length ?? 0,
          samples: concatenated.length,
          durationSec: Number(samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          rms: Number(processorEnergy.rms.toFixed(6)),
          peak: Number(processorEnergy.peak.toFixed(6)),
        }, '[PRIVATE_TRACE] processor_output');
      }

      if (!force && concatenated.length < MIN_TRANSCRIPTION_SAMPLES) {
        this.bufferedSampleCount = concatenated.length;
        return;
      }
      if (
        force &&
        this.currentTranscript.trim().length > 0 &&
        concatenated.length < FORCE_FINAL_MIN_SAMPLES &&
        !forcedCarryOnly
      ) {
        pushPrivateTimeline('force_tail_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: concatenated.length,
          durationSec: Number(samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          forceFinalMinSamples: FORCE_FINAL_MIN_SAMPLES,
          forceFinalMinSeconds: PRIV_STT.FORCE_FINAL_MIN_SECONDS,
        });
        this.clearAudioBuffer();
        this.clearRetryAudioBuffer();
        this.clearSpeechStartState();
        return;
      }

      // A cold-start backlog is judged by the energy of its speech, not diluted by its pauses (Focus Point 1).
      const energy = this.isColdStartBacklogActive()
        ? summarizeSpeechEnergy(concatenated)
        : summarizeAudioEnergy(concatenated);
      const isBufferSilent = energy.rms < SESSION_PAUSE.SILENCE_RMS_THRESHOLD;
      const isMeaningfullySilent = this.pauseDetector.isMeaningfullySilent();
      const hasTranscript = this.currentTranscript.trim().length > 0;
      const isLowEnergy = energy.rms < SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 3;
      // U08: a soft sentence is decoded like any other; only what doesn't stand out from the room is held or dropped.
      const isSoftSpeech = !force && hasTranscript && isLowEnergy && holdsSoftSpeech(concatenated);
      const isLowEnergyPauseTail = isMeaningfullySilent && isLowEnergy && !isSoftSpeech;
      const isPostTranscriptLowEnergy = hasTranscript && isLowEnergy && !isSoftSpeech;
      pushPrivateTimeline('silence_gate_decision', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        force,
        samples: concatenated.length,
        durationSec: Number(samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
        rms: Number(energy.rms.toFixed(6)),
        peak: Number(energy.peak.toFixed(6)),
        silenceThreshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
        lowEnergyPauseTailThreshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 3,
        isBufferSilent,
        isMeaningfullySilent,
        isLowEnergyPauseTail,
        isPostTranscriptLowEnergy,
      });
      if (isPrivateTranscriptTraceEnabled()) {
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          force,
          samples: concatenated.length,
          durationSec: Number(samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          rms: Number(energy.rms.toFixed(6)),
          peak: Number(energy.peak.toFixed(6)),
          silenceThreshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
          isBufferSilent,
          isPauseDetectorSilent: isMeaningfullySilent,
          isLowEnergyPauseTail,
          isPostTranscriptLowEnergy,
        }, '[PRIVATE_TRACE] silence_gate_decision');
      }

      // Gate transcription on the audio buffer that would be sent to Whisper.
      // A current meaningful pause means the speech run ended. Clear tail audio
      // and require a fresh speech-start gate so room noise cannot be sent as
      // another Whisper chunk.
      const isFirstChunk = this.currentTranscript.trim() === '';
      if (!force && isPostTranscriptLowEnergy && !isBufferSilent && !isLowEnergyPauseTail && !isFirstChunk) {
        pushPrivateTimeline('post_transcript_low_energy_tail_deferred', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          isBufferSilent,
          isMeaningfullySilent,
          isLowEnergyPauseTail,
          isPostTranscriptLowEnergy,
        });
        logger.debug({
          sId: this.serviceId,
          rId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          threshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
        }, '[PrivateWhisper] Deferring low-energy post-transcript tail for later speech or stop');
        return;
      }

      // Audio held for its second numeric decode is speech already heard once: the pause after it must not discard it.
      if (!force && ((isBufferSilent && !isSoftSpeech) || isLowEnergyPauseTail) && !isFirstChunk && liveCarrySamples === 0 && !firstDecodeLoop) {
        pushPrivateTimeline('silence_gate_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          isBufferSilent,
          isMeaningfullySilent,
          isLowEnergyPauseTail,
          isPostTranscriptLowEnergy,
        });
        logger.debug({
          sId: this.serviceId,
          rId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          threshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
          isMeaningfullySilent,
          isLowEnergyPauseTail,
        }, '[PrivateWhisper] 🤫 Silent buffer detected — skipping transcription');
        this.clearAudioBuffer();
        this.clearRetryAudioBuffer();
        this.clearSpeechStartState();
        this.breakFocusDetectChain();
        return;
      }

      if (force && hasTranscript && !forcedCarryOnly && (isBufferSilent || isLowEnergyPauseTail || isPostTranscriptLowEnergy)) {
        pushPrivateTimeline('force_low_energy_tail_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          isBufferSilent,
          isMeaningfullySilent,
          isLowEnergyPauseTail,
          isPostTranscriptLowEnergy,
        });
        logger.debug({
          sId: this.serviceId,
          rId: this.instanceId,
          samples: concatenated.length,
          rms: Number(energy.rms.toFixed(6)),
          threshold: SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
          isMeaningfullySilent,
          isLowEnergyPauseTail,
        }, '[PrivateWhisper] Dropping low-energy forced tail before Whisper inference');
        this.clearAudioBuffer();
        this.clearRetryAudioBuffer();
        this.clearSpeechStartState();
        return;
      }

      if (this.currentTranscript.length === 0) {
        const expectedDurationSec = samplesToSeconds(concatenated.length, PRIVATE_STT_SAMPLE_RATE);
        logger.info({ sId: this.serviceId, rId: this.instanceId, samples: concatenated.length, expectedDurationSec }, '[PrivateWhisper] 🎤 Processing chunk');
      }

      const firstCommitPiece = !this.currentTranscript.trim();
      const warmPiece = !firstCommitPiece && !this.retryAudioBuffer;
      const cuttable = !force && (firstCommitPiece || warmPiece);
      const minKeep = firstCommitPiece ? Math.max(MIN_TRANSCRIPTION_SAMPLES, FIRST_TRANSCRIPT_MIN_SAMPLES) : MIN_TRANSCRIPTION_SAMPLES;
      let cut: number | null = null;
      // Focus Points takes wait only once the first words are up: waiting for those too held them back by a second or more.
      const waitsForPause = cuttable && (!this.focusDetectEnabled || !firstCommitPiece);
      if (waitsForPause) {
        // U08: the piece may wait for a real pause (see openMicCut). Decided before the live cap, which counts the
        // cold-start decodes and marks dropped audio, so a wait costs neither. It covers the cold-start window too: that is a
        // new user's first take. Audio held from a decode that did not commit was heard already.
        const heard = this.retryAudioBuffer?.length ?? 0;
        const found = openMicCut(concatenated, heard > 0 ? MIN_TRANSCRIPTION_SAMPLES : minKeep, heard);
        if (found === 'wait') return; // Mid-word. Nothing is taken from the buffer, so Stop still decodes all of it.
        cut = found;
      }
      const coldStartWindow = this.isColdStartBacklogActive();
      let wordSafeCarry = null as Float32Array | null;
      const carryFrom = (audio: Float32Array, at: number) => {
        wordSafeCarry = inheritPcmSlice(audio, audio.slice(at), at, 'live-cap');
        pushPrivateTimeline('live_decode_word_safe_cut', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          inputSamples: concatenated.length,
          decodedSamples: at,
          carriedSamples: audio.length - at,
        });
        return inheritPcmSlice(audio, audio.slice(0, at), 0, 'live-cap');
      };
      const heardPiece = cut === null ? concatenated : carryFrom(concatenated, cut);
      let processedAudio = force ? concatenated : this.capLiveDecodeWindow(heardPiece);
      // J3.b word-safe cut: a live piece that ends on voiced audio is cut at the gap between
      // words near its end, and the rest is kept for the next live decode (see utils/wordSafeCut.ts). Stop's final
      // decode is never cut.
      // #2174: this includes the decodes before the first commit. On a slow device the first commit is a long held window
      // (retried audio plus new audio), and an uncut one ends inside a word of Focus point 1 ("Updates" read as "update
      // the" + "StatesGet"), so point 1 marked only at Stop. The cut keeps the order whole: the decoded head is what a held
      // decode retains for its retry, and the carry leads the live buffer right after it. A head shorter than the first
      // commit's minimum is never cut. After the first commit, a piece led by retried audio is still decoded whole.
      // Both slices carry the existing 'live-cap' PCM lineage label: like the other live caps, they trim the live decode window.
      if (cuttable && !waitsForPause && !coldStartWindow && processedAudio.length === concatenated.length) {
        const at = wordSafeCutIndex(processedAudio, minKeep);
        if (at !== null) processedAudio = carryFrom(processedAudio, at);
      }
      if (!force) {
        focusPiece = processedAudio;
        // Capped means audio was dropped. A word-safe cut drops nothing: its carry leads the next live decode, so the
        // piece still follows the previous one and is followed by the next, and the marker pass may still join them.
        focusPieceCapped = processedAudio.length + (wordSafeCarry?.length ?? 0) !== concatenated.length;
        // Speech went on past this piece's end only when it was cut word-safe or its tail is still voiced.
        focusPieceEndedMidSpeech = wordSafeCarry !== null || tailIsVoiced(processedAudio);
      }

      // The whole live buffer is the end of the take, so what came just before it is still in the take.
      const wholeBuffer = !force && !this.retryAudioBuffer && processedAudio.length + (wordSafeCarry?.length ?? 0) === concatenated.length;
      const before = wholeBuffer ? this.takeAudioBefore(concatenated.length, LEAD_IN_SAMPLES) : null;
      const decodedAudio = before && needsLeadIn(processedAudio, before)
        ? inheritPcmConcat(concatenateFloat32Arrays([before, processedAudio]), [before, processedAudio], 'live-concat')
        : processedAudio;

      // Atomically capture and clear live frames in the same synchronous tick.
      // New frames that arrive while inference is running will be appended to a
      // fresh buffer by the mic listener and processed on a later interval.
      this.clearAudioBuffer();
      if (wordSafeCarry) {
        // The audio after a word-safe cut leads the next live decode, ahead of any frame that arrives meanwhile.
        this.audioChunks.push(wordSafeCarry);
        this.bufferedSampleCount = wordSafeCarry.length;
        this.wordSafeCarrySamples = wordSafeCarry.length;
      }
      // Everything received so far, except a carry left for the next piece, is what the text up to this piece was heard in.
      const heardThroughSamples = this.takeSamples - (wordSafeCarry?.length ?? 0);

      // Perform transcription using the PrivateSTT facade
      if (isPrivateTranscriptTraceEnabled()) {
        const energy = summarizeAudioEnergy(processedAudio);
        pushPrivateTimeline('model_inference_start', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: processedAudio.length,
          durationSec: Number(samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          rms: Number(energy.rms.toFixed(6)),
          peak: Number(energy.peak.toFixed(6)),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          samples: processedAudio.length,
          rms: Number(energy.rms.toFixed(6)),
          peak: Number(energy.peak.toFixed(6)),
        }, '[PRIVATE_TRACE] model_inference_start');
      }
      const capturedAudioIndex = capturePrivateInferenceAudio(decodedAudio);
      // `force` IS the finality signal: `processAudio({ force: true })` is the stop-commit and every
      // other call is a live window. Passing it through is what lets a streaming engine finalize once
      // instead of guessing -- and guessing closed the session stream on the first live decode.
      this.pcmReceiptCapture?.decode(decodedAudio, force);
      const mainDecodeStartedAtMs = performance.now();
      const takeStats = this.focusDetectStats; // this take's own: a pass that outlives its take never touches the next one's
      if (this.focusDetectEnabled && !force) { takeStats.mainRunningSinceMs = Date.now(); this.publishFocusDetectStats(); }
      const result = await this.privateSTT.transcribe(decodedAudio, { final: force }).finally(() => {
        if (takeStats.mainRunningSinceMs === null || force) return;
        takeStats.mainRunningSinceMs = null;
        if (takeStats === this.focusDetectStats) this.publishFocusDetectStats();
      });
      const mainDecodeMs = performance.now() - mainDecodeStartedAtMs;
      if (this.status !== 'transcribing' || liveTakeSeq !== this.finalizeTakeSeq) {
        pushPrivateTimeline(liveTakeSeq !== this.finalizeTakeSeq ? 'model_inference_result_ignored_stale_take' : 'model_inference_result_ignored_after_stop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          ok: result.isOk,
        });
        return;
      }
      this.heardSamples = heardThroughSamples;
      if (this.focusDetectEnabled && !force) {
        const stats = this.focusDetectStats;
        stats.mainPasses += 1;
        stats.mainLastMs = Math.round(mainDecodeMs);
        stats.mainMaxMs = Math.max(stats.mainMaxMs, stats.mainLastMs);
        this.publishFocusDetectStats();
      }
      pushPrivateTimeline('model_inference_result', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        ok: result.isOk,
        textLength: result.isOk ? (result.data || '').length : 0,
        trimLength: result.isOk ? (result.data || '').trim().length : 0,
        preview: result.isOk ? redactTranscript(result.data || '') : null,
        error: result.isOk ? null : result.error?.message,
      });
      if (isPrivateTranscriptTraceEnabled()) {
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          ok: result.isOk,
          textLength: result.isOk ? (result.data || '').length : 0,
          trimLength: result.isOk ? (result.data || '').trim().length : 0,
          preview: result.isOk ? redactTranscript(result.data || '') : null,
          error: result.isOk ? null : result.error?.message,
        }, '[PRIVATE_TRACE] model_inference_result');
      }

      if (result.isOk === false) {
        if (capturedAudioIndex !== null) {
          const captured = window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__?.[capturedAudioIndex];
          if (captured) captured.error = result.error?.message;
        }
        throw result.error;
      }

      // Append new text to transcript (incremental)
      const heard = result.data || '';
      // A second numeric decode that hears no speech confirms no number: only the words before the numbers stay.
      const newText = firstDecodeLoop && (!heard.trim() || isNonSpeechMetadataOnlyTranscript(heard)) ? firstDecodeLoop.before : heard;
      let textToEmit = newText;
      if (capturedAudioIndex !== null) {
        const captured = window.__PRIVATE_INFERENCE_AUDIO_CHUNKS__?.[capturedAudioIndex];
        if (captured) captured.transcript = newText;
      }

      if (isNonSpeechMetadataOnlyTranscript(newText)) {
        if (this.currentTranscript.trim()) {
          this.clearRetryAudioBuffer();
          // A word-safe carry is audio this decode never heard: it leads the next live decode. Closing the speech gate
          // now would let the next speech start replace the live buffer and lose the carried words, so the gate stays
          // open until that decode has run. The carry is cleared with the live buffer, so this holds for one decode.
          const keptWordSafeCarrySamples = this.wordSafeCarrySamples;
          if (keptWordSafeCarrySamples === 0) this.clearSpeechStartState();
          pushPrivateTimeline('metadata_tail_drop', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            preview: redactTranscript(newText),
            keptWordSafeCarrySamples,
          });
          logger.info({
            sId: this.serviceId,
            rId: this.instanceId,
            preview: redactTranscript(newText),
          }, '[PrivateWhisper] Dropping post-transcript metadata chunk as tail noise');
          return;
        }

        this.preTranscriptMetadataRetryCount += 1;
        pushPrivateTimeline('metadata_pre_transcript_retain', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          metadataRetryCount: this.preTranscriptMetadataRetryCount,
          metadataRetryLimit: PRIV_STT.PRE_TRANSCRIPT_METADATA_RETRY_LIMIT,
        });

        if (this.preTranscriptMetadataRetryCount > PRIV_STT.PRE_TRANSCRIPT_METADATA_RETRY_LIMIT) {
          pushPrivateTimeline('metadata_pre_transcript_retry_limit_drop', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            preview: redactTranscript(newText),
            metadataRetryCount: this.preTranscriptMetadataRetryCount,
            metadataRetryLimit: PRIV_STT.PRE_TRANSCRIPT_METADATA_RETRY_LIMIT,
            droppedRetrySamples: this.retryAudioBuffer?.length ?? 0,
          });
          logger.info({
            sId: this.serviceId,
            rId: this.instanceId,
            preview: redactTranscript(newText),
            retryCount: this.preTranscriptMetadataRetryCount,
          }, '[PrivateWhisper] Dropping repeated pre-transcript metadata context');
          this.clearRetryAudioBuffer();
          this.preTranscriptMetadataRetryCount = 0;
          return;
        }

        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
          retryCount: this.preTranscriptMetadataRetryCount,
        }, '[PrivateWhisper] Retaining non-speech metadata chunk for retry context');
        this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'metadata_pre_transcript');
        return;
      }

      if (!this.currentTranscript.trim() && isKnownHallucinationTranscript(newText)) {
        pushPrivateTimeline('first_transcript_hallucination_retain', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          samples: processedAudio.length,
          durationSec: Number(samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          rms: Number(energy.rms.toFixed(6)),
          peak: Number(energy.peak.toFixed(6)),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
        }, '[PrivateWhisper] Holding known Whisper hallucination pattern before first transcript');
        this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'known_hallucination_first_transcript');
        return;
      }

      if (!this.currentTranscript.trim() && hasUnsafePrivateCandidateMarker(newText)) {
        pushPrivateTimeline('first_transcript_unsafe_marker_retain', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          samples: processedAudio.length,
          durationSec: Number(samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          rms: Number(energy.rms.toFixed(6)),
          peak: Number(energy.peak.toFixed(6)),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
        }, '[PrivateWhisper] Holding unsafe non-speech marker before first transcript');
        this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'unsafe_marker_first_transcript');
        return;
      }

      if (!this.currentTranscript.trim() && newText.trim()) {
        const processedDurationSec = samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE);
        const canEmitPartial = canEmitFirstPartial(
          newText,
          energy,
          Boolean(this.liveProvisionalTranscript.trim()),
          processedAudio,
        );
        const canPromoteToFinal = hasFirstTranscriptEmissionSubstance(newText, energy, processedDurationSec);
        // PO human test 2026-12-27: a whole take stayed a draft until Stop, so it had no closed-tab checkpoint and Focus Points
        // had no confirmed live words. Two decodes must open with the same words, but once the held audio passes the live
        // window's cap the window slides and every decode opens elsewhere; a quiet voice never reaches the loudness bar at
        // all. After this many held decodes of real words the draft already on screen is confirmed. Live text only: the
        // saved transcript is decoded from the whole take at Stop. Words invented over noise must never be confirmed this way,
        // so a decode counts only when its newest second is at speech level (older speech in the window does not vouch for it)
        // and it carries the decode before it on, repeating a run of its words and adding new ones, as a sliding window over real
        // speech does. A phrase the model invents again and again adds nothing, so it is never confirmed here.
        const newestSecond = processedAudio.slice(-PRIVATE_STT_SAMPLE_RATE);
        const heldSpeech = !force && canEmitPartial
          && processedDurationSec >= PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS
          && summarizeAudioEnergy(newestSecond).rms >= SESSION_PAUSE.SILENCE_RMS_THRESHOLD
          && continuesWords(this.lastHeldDecodeText, newText, PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS);
        // A soft piece is under the level kept for a second hearing, so the next one is all new audio and can't repeat its words.
        // It counts when it holds speech of its own, clear of its room, and says something the piece before did not.
        const softPiece = !force && canEmitPartial && this.retryAudioBuffer === null && energy.rms < getRetryRetentionMinRms()
          && holdsSoftSpeech(processedAudio) && addsWords(this.lastHeldDecodeText, newText);
        this.lastHeldDecodeText = newText;
        if (heldSpeech || softPiece) this.firstTranscriptHeldDecodes += 1;
        const holdSpent = (heldSpeech || softPiece) && this.firstTranscriptHeldDecodes >= PRIV_STT.FIRST_TRANSCRIPT_MAX_HELD_DECODES;

        if (!canPromoteToFinal && !holdSpent) {
          pushPrivateTimeline('first_transcript_substance_retain', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            preview: redactTranscript(newText),
            wordCount: getTranscriptWords(newText).length,
            minWords: PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS,
            rms: Number(energy.rms.toFixed(6)),
            minRms: PRIV_STT.FIRST_TRANSCRIPT_MIN_RMS,
            samples: processedAudio.length,
            durationSec: Number(processedDurationSec.toFixed(3)),
            minDurationSec: PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS,
            canEmitPartial,
          });
          logger.info({
            sId: this.serviceId,
            rId: this.instanceId,
            preview: redactTranscript(newText),
            wordCount: getTranscriptWords(newText).length,
            rms: Number(energy.rms.toFixed(6)),
            durationSec: Number(processedDurationSec.toFixed(3)),
          }, '[PrivateWhisper] Holding first transcript until it has speech-like substance');
          if (canEmitPartial) {
            this.emitProvisionalPartial(newText, 'pre_final_threshold');
          }
          this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'first_transcript_substance');
          return;
        }

        const previousCandidate = this.pendingFirstTranscript;
        const stablePrefix = previousCandidate ? getStableWordPrefix(previousCandidate, newText) : '';

        if (previousCandidate && stablePrefix) {
          this.firstTranscriptAgreementRounds += 1;
        } else {
          this.pendingFirstTranscript = newText;
          this.firstTranscriptAgreementRounds = 1;
        }

        if (this.firstTranscriptAgreementRounds < PRIV_STT.FIRST_TRANSCRIPT_LOCAL_AGREEMENT_ROUNDS && !holdSpent) {
          pushPrivateTimeline('first_transcript_local_agreement_retain', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            preview: redactTranscript(newText),
            previousPreview: previousCandidate ? redactTranscript(previousCandidate) : null,
            stablePrefix: redactTranscript(stablePrefix),
            agreementRounds: this.firstTranscriptAgreementRounds,
            requiredAgreementRounds: PRIV_STT.FIRST_TRANSCRIPT_LOCAL_AGREEMENT_ROUNDS,
            samples: processedAudio.length,
            durationSec: Number(samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
          });
          logger.info({
            sId: this.serviceId,
            rId: this.instanceId,
            preview: redactTranscript(newText),
            previousPreview: previousCandidate ? redactTranscript(previousCandidate) : null,
            stablePrefix: redactTranscript(stablePrefix),
          }, '[PrivateWhisper] Holding first transcript until local agreement confirms it');
          if (canEmitPartial) {
            this.emitProvisionalPartial(newText, 'local_agreement_pending');
          }
          this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'first_transcript_local_agreement');
          return;
        }

        if (holdSpent) {
          textToEmit = mergeLiveProvisionalTranscript(this.liveProvisionalTranscript, newText);
          pushPrivateTimeline('first_transcript_hold_spent_emit', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            heldDecodes: this.firstTranscriptHeldDecodes,
            textLength: textToEmit.length,
          });
        } else if (stablePrefix && normalizeTranscriptForGate(stablePrefix) !== normalizeTranscriptForGate(newText)) {
          const stablePrefixWordCount = getTranscriptWords(stablePrefix).length;
          if (stablePrefixWordCount < PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS) {
            pushPrivateTimeline('first_transcript_local_agreement_prefix_too_short', {
              serviceId: this.serviceId,
              runId: this.instanceId,
              preview: redactTranscript(newText),
              stablePrefix: redactTranscript(stablePrefix),
              stablePrefixWordCount,
              minWords: PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS,
              agreementRounds: this.firstTranscriptAgreementRounds,
            });
            logger.info({
              sId: this.serviceId,
              rId: this.instanceId,
              stablePrefix: redactTranscript(stablePrefix),
              stablePrefixWordCount,
              minWords: PRIV_STT.FIRST_TRANSCRIPT_MIN_WORDS,
            }, '[PrivateWhisper] Holding first transcript because stable prefix is too short');
            if (canEmitPartial) {
              this.emitProvisionalPartial(newText, 'stable_prefix_too_short');
            }
            this.pendingFirstTranscript = newText;
            this.firstTranscriptAgreementRounds = 1;
            this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'first_transcript_stable_prefix_too_short');
            return;
          }

          textToEmit = stablePrefix;
          pushPrivateTimeline('first_transcript_local_agreement_emit_stable_prefix', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            preview: redactTranscript(newText),
            stablePrefix: redactTranscript(stablePrefix),
            agreementRounds: this.firstTranscriptAgreementRounds,
          });
          logger.info({
            sId: this.serviceId,
            rId: this.instanceId,
            stablePrefix: redactTranscript(stablePrefix),
          }, '[PrivateWhisper] Emitting locally agreed first transcript prefix');
        }
      }

      if (force && !forcedCarryOnly && this.currentTranscript.trim() && isTinyForcedTailTranscript(newText)) {
        this.clearRetryAudioBuffer();
        this.clearSpeechStartState();
        pushPrivateTimeline('tiny_force_tail_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
        }, '[PrivateWhisper] Dropping tiny forced final tail fragment');
        return;
      }

      if (force && isUnsupportedPostTranscriptCandidate(newText, this.currentTranscript)) {
        this.clearRetryAudioBuffer();
        this.clearSpeechStartState();
        pushPrivateTimeline('unsafe_force_tail_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          currentPreview: redactTranscript(this.currentTranscript),
          overlapRatio: Number(wordOverlapRatio(this.currentTranscript, newText).toFixed(3)),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
          currentPreview: redactTranscript(this.currentTranscript),
        }, '[PrivateWhisper] Dropping unsupported forced final candidate');
        return;
      }

      if (!force && (liveCarrySamples > 0 || firstDecodeLoop) && isUnsafePrivateTranscriptCandidate(newText)) {
        pushPrivateTimeline('unsafe_word_safe_carry_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
        });
        if (firstDecodeLoop) this.clearRetryAudioBuffer();
        return;
      }

      // #2174: a live piece that decodes to a repeated number ("pilot the board with 1,2,3,3,3,3") is either speech Whisper
      // misread at the piece's end or a number the person really repeated ("7, 7, 7, 7"). The text can't tell, so its audio
      // is decoded once more at the front of the next piece. Two decodes that give the same numbers are speech and are
      // kept. Two that differ are a decoder loop, and only the words before it are kept. This shapes live text only: the
      // transcript saved at Stop is decoded from the whole take and keeps its numbers.
      const loop = !force ? trailingNumericLoop(newText) : null;
      if (loop && !firstDecodeLoop) {
        pushPrivateTimeline('unsafe_word_safe_carry_retry', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          samples: processedAudio.length,
        });
        this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'unsafe_word_safe_carry_numeric_loop');
        if (this.retryAudioBuffer !== null) {
          this.numericLoopRetry = { numbers: loop.numbers, before: loop.before };
          return;
        }
        // Too quiet to keep for a second decode: nothing contradicts the text, so it stays.
      }
      if (loop && firstDecodeLoop && !firstDecodeLoop.numbers.every((number, index) => loop.numbers[index] === number)) {
        pushPrivateTimeline('unsafe_word_safe_carry_retry_trimmed', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
          keptPreview: redactTranscript(loop.before),
        });
        if (!loop.before || isUnsafePrivateTranscriptCandidate(loop.before)) {
          this.clearRetryAudioBuffer();
          return;
        }
        textToEmit = loop.before;
      }

      if (!force && liveCarrySamples === 0 && this.currentTranscript.trim() && isTinyTranscriptFragment(newText)
        // A lone "um" is what this app is for: it shows live like any other word.
        && !LONE_HESITATION.test(newText)
        // So does a lone "Yes" with a pause on both sides. What is dropped here is a scrap of a word that was cut.
        && !isLoneWordAudio(decodedAudio)) {
        pushPrivateTimeline('tiny_post_transcript_fragment_drop', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          preview: redactTranscript(newText),
        });
        logger.info({
          sId: this.serviceId,
          rId: this.instanceId,
          preview: redactTranscript(newText),
        }, '[PrivateWhisper] Dropping tiny post-transcript fragment');
        return;
      }

      if (textToEmit.trim()) {
        this.clearRetryAudioBuffer();
        this.preTranscriptMetadataRetryCount = 0;
        this.pendingFirstTranscript = null;
        this.firstTranscriptAgreementRounds = 0;
        if (!this.currentTranscript.trim() && shouldPreferVisibleProvisional(newText, textToEmit)) {
          pushPrivateTimeline('first_transcript_final_candidate_replaced_by_current_inference', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            finalPreview: redactTranscript(textToEmit),
            inferencePreview: redactTranscript(newText),
          });
          textToEmit = newText;
        } else if (!this.currentTranscript.trim() && shouldPreferVisibleProvisional(this.bestVisibleProvisionalTranscript, textToEmit)) {
          pushPrivateTimeline('first_transcript_final_candidate_replaced_by_visible_provisional', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            finalPreview: redactTranscript(textToEmit),
            provisionalPreview: redactTranscript(this.bestVisibleProvisionalTranscript),
          });
          textToEmit = this.bestVisibleProvisionalTranscript;
        }

        if (!this.currentTranscript.trim() && isUnsafePrivateTranscriptCandidate(textToEmit)) {
          if (shouldPreferVisibleProvisional(this.bestVisibleProvisionalTranscript, textToEmit)) {
            pushPrivateTimeline('first_transcript_unsafe_final_replaced_by_visible_provisional', {
              serviceId: this.serviceId,
              runId: this.instanceId,
              finalPreview: redactTranscript(textToEmit),
              provisionalPreview: redactTranscript(this.bestVisibleProvisionalTranscript),
            });
            textToEmit = this.bestVisibleProvisionalTranscript;
          } else {
            pushPrivateTimeline('first_transcript_unsafe_final_retain', {
              serviceId: this.serviceId,
              runId: this.instanceId,
              preview: redactTranscript(textToEmit),
            });
            this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'unsafe_first_transcript_final');
            return;
          }
        }

        logger.info({ sId: this.serviceId, rId: this.instanceId, newText: redactTranscript(textToEmit), latencyMs: (performance.now() - tStart).toFixed(2) }, '[PrivateWhisper] ✨ Transcription success');
        this.currentTranscript = this.currentTranscript ? `${this.currentTranscript} ${textToEmit}` : textToEmit;
        this.markFirstFinal();
        this.bestVisibleProvisionalTranscript = '';
        this.liveProvisionalTranscript = '';
        // Suppress in-flight live finals once Stop is requested; the whole-utterance
        // commit is the authoritative final from here on.
        if (this.onTranscriptUpdate && !this.isStopping) {
          pushPrivateTimeline('transcript_callback_emit', {
            serviceId: this.serviceId,
            runId: this.instanceId,
            textLength: textToEmit.length,
            preview: redactTranscript(textToEmit),
            processLatencyMs: Number((performance.now() - tStart).toFixed(2)),
          });
          this.lastTranscriptEmitAtMs = performance.now();
          if (isPrivateTranscriptTraceEnabled()) {
            logger.info({
              sId: this.serviceId,
              rId: this.instanceId,
              textLength: textToEmit.length,
            }, '[PRIVATE_TRACE] transcript_callback_emit');
          }
          this.onTranscriptUpdate({ transcript: { final: textToEmit, ...this.heardMark(), ...this.liveIncompleteMark() } });
          if (!force) {
            focusPieceTaken = true;
            if (this.focusDetectEnabled) {
              // A piece cut inside a silence ended at a pause too, though its carry makes it look like speech that went on. The
              // cut sits in the middle of the quiet, so a quiet end means as much quiet again after it.
              this.livePieces.push({ text: textToEmit, heardSeconds: this.heardMark().heardSeconds ?? NaN, endedAtPause: !focusPieceCapped && !tailIsVoiced(processedAudio) });
            }
            const before = this.focusJoinPrevEndedMidSpeech ? this.focusJoinPrevText : null;
            const previous = this.focusDetectPrevPiece;
            this.emitContinuedPieceJoin(textToEmit, !focusPieceCapped, focusPieceEndedMidSpeech);
            const heardAcross = await this.runFocusDetectionPass(processedAudio, mainDecodeMs, !focusPieceCapped);
            if (!heardAcross && !focusPieceCapped && before && previous && liveTakeSeq === this.finalizeTakeSeq) {
              this.offerFocusCut(before, textToEmit, previous, processedAudio, mainDecodeMs);
            }
          }
        }
      } else {
        pushPrivateTimeline('empty_transcript_retain', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          samples: processedAudio.length,
          durationSec: Number(samplesToSeconds(processedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
        });
        this.retainSpeechLikeAudioForRetry(processedAudio, energy, 'empty_transcript');
      }

    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({
        sId: this.serviceId,
        rId: this.instanceId,
        err: error,
        audioChunks: this.audioChunks.length,
        retrySamples: this.retryAudioBuffer?.length ?? 0,
        hasDetectedSpeech: this.hasDetectedSpeech,
        consecutiveSpeechSamples: this.consecutiveSpeechSamples,
        currentTranscript: this.currentTranscript,
      }, '[PrivateWhisper] Transcription processing failed; preserving diagnostic state for STT trace review');
    } finally {
      if (focusPiece && !focusPieceTaken) this.settleFocusDetectChain(focusPiece, focusPieceCapped);
      // The flag is this instance's one decode slot, not a take's: while an older take's decode still holds it, a newer
      // take's processAudio returns early, so clearing it here can never release a decode another take has in flight.
      this.isProcessing = false;
      if (!force) void this.runAskedReread();
    }
  }

  public async pause(): Promise<void> {
    await super.pause();
  }

  protected async onPause(): Promise<void> {
    logger.info({ sId: this.serviceId, rId: this.runId }, '[PrivateWhisper] ⏸️ Internal processing loop paused');
    if (this.processingInterval) {
      clearInterval(this.processingInterval);
      this.processingInterval = null;
    }
  }

  public async resume(): Promise<void> {
    await super.resume();
  }

  protected async onResume(): Promise<void> {
    logger.info({ sId: this.serviceId, rId: this.runId }, '[PrivateWhisper] ▶️ Internal processing loop resumed');
    if (!this.processingInterval && this.status === 'transcribing') {
      this.processingInterval = setInterval(() => {
        void this.processAudio();
      }, PROCESSING_INTERVAL_MS);
    }
  }

  protected async onStop(): Promise<void> {
    this.stopRequestedAtMs = performance.now();
    // #1848: the take this stop finalizes. If a later recording has started on this instance by the time
    // a finalize interval is measured, the value belongs to this (older) take and is not written into
    // the newer take's summary.
    const stoppingTakeSeq = this.finalizeTakeSeq;
    logger.info({ sId: this.serviceId, rId: this.runId }, '[PrivateWhisper] 🛑 Stopping engine...');
    pushPrivateTimeline('stop_requested', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      bufferedSamples: this.bufferedSampleCount,
      audioChunks: this.audioChunks.length,
      retrySamples: this.retryAudioBuffer?.length ?? 0,
      hasDetectedSpeech: this.hasDetectedSpeech,
      currentTranscriptLength: this.currentTranscript.length,
    });

    if (this.processingInterval) {
      clearInterval(this.processingInterval);
      this.processingInterval = null;
    }

    if (this.mic) {
      this.mic = null;
    }

    this.cleanupFrameListener();

    // Path C (UX honesty): the whole-utterance stop-commit re-decodes the full
    // utterance and can take several seconds on CPU. Surface the explicit
    // "processing speech" state IMMEDIATELY at Stop — BEFORE waiting for any
    // in-flight live decode to drain — so the user is not staring at stale/blank
    // text for the duration of that wait. Mark the engine stopping so in-flight
    // live emits are suppressed (see emitProvisionalPartial / live-final guard).
    // Only signal when there is actually audio to decode.
    this.isStopping = true;
    this.focusCuts = [];
    this.focusRereadAsked = null;
    const hasUtteranceToFinalize =
      this.utteranceSampleCount >= MIN_TRANSCRIPTION_SAMPLES || this.audioChunks.length > 0;
    if (hasUtteranceToFinalize) {
      this.onStatusChange?.({
        type: 'info',
        message: 'Processing speech locally…',
        detail: 'Finishing your transcript on this device.',
      });
    }

    const waitStartedAt = performance.now();
    const wasProcessingAtStop = this.isProcessing;
    while (this.isProcessing && performance.now() - waitStartedAt < STOP_INFLIGHT_DRAIN_CAP_MS) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const drainWaitMs = Number((performance.now() - waitStartedAt).toFixed(1));
    // True only if the cap fired while a decode was still running (a hung live decode) — surfaced
    // so the stop-budget proof can flag the rare proceed-while-busy case.
    const drainCappedStillProcessing = this.isProcessing;
    // Break down the Stop -> decode-start overhead so a proof can attribute it to
    // the in-flight-live-decode drain (single-threaded worker) vs cleanup, rather
    // than inferring it from raw timeline events.
    pushPrivateTimeline('stop_predecode_breakdown', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      wasProcessingAtStop,
      drainWaitMs,
      drainCappedStillProcessing,
      drainCapMs: STOP_INFLIGHT_DRAIN_CAP_MS,
      sinceStopMs: this.stopRequestedAtMs == null
        ? null
        : Number((performance.now() - this.stopRequestedAtMs).toFixed(1)),
    });

    try {
      // PERF: the whole-utterance decode is the saved-transcript authority and
      // re-decodes the entire utterance. Run it FIRST. The old order ran a forced
      // rolling decode of the (usually blank/low-energy) tail first — a full extra
      // CPU inference of ~3-4s on the critical path whose result the whole-utterance
      // commit then overwrote. Now the forced tail decode runs only as a fallback
      // when the whole-utterance commit produced nothing, cutting post-Stop latency.
      pushPrivateTimeline('stop_whole_utterance_decode_start', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        utteranceSamples: this.utteranceSampleCount,
      });
      const finalizeStartedAtMs = performance.now();
      // Branch 1 (drain + cleanup): Stop entry -> whole-utterance commit call.
      if (stoppingTakeSeq === this.finalizeTakeSeq) {
        this.finalizeWaitMs = this.stopRequestedAtMs == null
          ? null
          : Number((finalizeStartedAtMs - this.stopRequestedAtMs).toFixed(1));
      }
      this.publishPrivateTiming();
      // Branch 2 (finalizePrepMs) + branch 3 (finalizeDecodeMs) are set inside the commit.
      await this.commitWholeUtteranceTranscript(stoppingTakeSeq);
      this.publishPrivateTiming();

      // Out of time, there is none left for another decode and no worker to run it: what was decoded while speaking is kept.
      // Nor is a newer take's audio decoded for the older one.
      if (stoppingTakeSeq === this.finalizeTakeSeq && !this.wholeUtteranceTranscript.trim() && !this.finalDecodeTimedOut) {
        pushPrivateTimeline('stop_force_tail_fallback', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          reason: 'whole_utterance_commit_empty',
        });
        await this.processAudio({ force: true });
      } else {
        pushPrivateTimeline('stop_force_tail_skipped', {
          serviceId: this.serviceId,
          runId: this.instanceId,
          reason: stoppingTakeSeq !== this.finalizeTakeSeq ? 'stale_take' : this.finalDecodeTimedOut ? 'final_decode_timed_out' : 'whole_utterance_commit_succeeded',
        });
      }
    } finally {
      // This take's live drafts were only for finding its pauses, so they go however its final decode ended.
      if (stoppingTakeSeq === this.finalizeTakeSeq) this.livePieces = [];
      // CLOSE THE ENGINE'S SESSION, after the terminal commit has finalized it. In the `finally` because
      // a stream must not be left open when the commit throws. Ordering matters: the commit is the
      // transcript authority and `finalizeSession` is idempotent, so this tears down without decoding
      // again. Never called before, which is why a streaming engine's session was neither opened nor
      // closed and the finality work could not take effect.
      try {
        await this.privateSTT.stop();
      } catch (error) {
        logger.warn({ error, sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] Engine stop failed');
      }
      if (hasUtteranceToFinalize) {
        this.onStatusChange?.({ type: 'ready', message: 'Ready to record' });
      }
    }
    pushPrivateTimeline('stop_force_processing_complete', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      currentTranscriptLength: this.currentTranscript.length,
      wholeUtteranceTranscriptLength: this.wholeUtteranceTranscript.length,
    });

    this.status = 'stopped';
  }

  public override async getTranscript(): Promise<string> {
    return this.wholeUtteranceTranscript.trim() || this.currentTranscript.trim();
  }

  /** #1818: read beside `getTranscript()`, so the save can tell which way its fillers were counted. */
  public getCountedTranscript(): CountedTranscript | null {
    return this.countedTranscript;
  }

  /** Read beside `getTranscript()`: true when that text may be missing words. The final decode ran out of time, or it failed or
   * gave no words and the text is only what was decoded while speaking, which leaves out very quiet speech and words still held at Stop. */
  public isTranscriptIncomplete(): boolean {
    return this.finalDecodeTimedOut || (!this.wholeUtteranceTranscript.trim() && this.currentTranscript.trim().length > 0);
  }

  /**
   * Seconds of this take's kept audio from its first loud sound on; 0 before any. On a first take the audio is kept from the moment the
   * microphone opens, while the take's clock starts only once the engine has, so the saved words can begin before the clock. Counted in
   * samples, not arrival times: audio held back while the engine started can arrive all at once. Each microphone frame is added once, by
   * the take's one listener, so this is the length of the very audio the final transcript is made from.
   */
  public getKeptSpeechSeconds(): number {
    return this.utteranceFirstLoudSamples < 0 ? 0
      : samplesToSeconds(this.utteranceSampleCount - this.utteranceFirstLoudSamples, PRIVATE_STT_SAMPLE_RATE);
  }

  /** Read beside `getTranscript()`: true when the final decode ended in an error, so having no words says nothing about the speaker. */
  public didFinalDecodeFail(): boolean {
    return this.finalDecodeFailed;
  }

  protected async onDestroy(): Promise<void> {
    logger.info({ sId: this.serviceId, rId: this.instanceId }, '[PrivateWhisper] Terminating service...');
    if (this.processingInterval) {
      clearInterval(this.processingInterval);
      this.processingInterval = null;
    }

    this.cleanupFrameListener();
    this.isProcessing = false;
    this.clearAudioBuffer();
    this.clearRetryAudioBuffer();
    this.clearSpeechStartState();
    this.livePieces = [];

    // Strict cleanup of the underlying engine
    await this.privateSTT.destroy();
    if (typeof document !== 'undefined') {
      document.body.removeAttribute('data-engine-variant');
    }
    this.status = 'stopped';
  }

  async transcribe(audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean }): Promise<Result<string, Error>> {
    return this.privateSTT.transcribe(audio, options);
  }

  /** Drops what was buffered before any sound arrived (zeros only), so a long wait on a muted microphone costs the take nothing. */
  private discardSilentLeadIn(): void {
    this.clearAudioBuffer();
    this.clearSpeechStartState();
    this.utteranceAudioChunks = [];
    this.utteranceSampleCount = 0;
    this.takeSamples = 0;
  }

  private cleanupFrameListener(): void {
    if (this.micNoSoundTimer !== null) {
      clearTimeout(this.micNoSoundTimer);
      this.micNoSoundTimer = null;
    }
    this.captureReceipt?.stop();
    this.pcmReceiptCapture?.closeListener();
    if (this.frameListenerDisposer) {
      this.frameListenerDisposer();
      this.frameListenerDisposer = null;
    }
  }

  private clearAudioBuffer(): void {
    this.audioChunks.length = 0;
    this.bufferedSampleCount = 0;
    this.wordSafeCarrySamples = 0;
  }

  private clearRetryAudioBuffer(): void {
    this.retryAudioBuffer = null;
    this.numericLoopRetry = null;
  }

  /** True while this take's cold-start backlog may still reach a live decode (see coldStartBacklog). */
  private isColdStartBacklogActive(): boolean {
    if (!this.coldStartBacklog) return false;
    if (this.currentTranscript.trim().length > 0 || this.coldStartDecodes >= PRIV_STT.COLD_START_MAX_DECODES) {
      this.coldStartBacklog = false;
      return false;
    }
    return true;
  }

  /**
   * Latch the take as live-incomplete. The first time, report it at once on its own (no text), so the notice appears
   * even when the capped decode yields no text and the user stops before any further live text.
   */
  private markLiveTextIncomplete(): void {
    if (this.liveTextIncomplete) return;
    this.liveTextIncomplete = true;
    this.onTranscriptUpdate?.({ transcript: { liveTextIncomplete: true } });
  }

  /** Spread into live updates: present (true) only after this take dropped live audio. */
  /** J3.b: the service sets this before each start(); only a Focus Points take with points runs the marker pass. */
  public setFocusDetection(enabled: boolean): void {
    this.focusDetectEnabled = enabled;
  }

  /**
   * J3.b overlap marker pass. Runs inside the live decode's isProcessing window, after its text was emitted, so the next
   * live decode cannot interleave with it; `planFocusDetection` skips it whenever it could end after the earliest moment
   * that next decode could start. Shipping transformers.js (v2) only: other engines keep per-take decoder state.
   * The decoded text leaves only as `{ focusDetectionText }`, which no transcript, history, save or coaching path reads.
   */
  private async runFocusDetectionPass(piece: Float32Array, mainDecodeMs: number, complete: boolean): Promise<boolean> {
    // Open Mic (or a Focus take without points): no extra decode, no previous piece kept, stats untouched.
    if (!this.focusDetectEnabled) return false;
    // A capped window dropped part of its input, so it neither follows the previous piece nor is followed by the next one.
    const previous = complete ? this.focusDetectPrevPiece : null;
    const previousVoiced = this.focusDetectPrevVoiced;
    this.focusDetectPrevPiece = complete ? piece : null;
    this.focusDetectPrevVoiced = complete && tailIsVoiced(piece);
    if (this.engineType !== 'transformers-js' || !this.onTranscriptUpdate || this.isStopping) return false;
    const plan = planFocusDetection({ previousSamples: previous?.length ?? null, previousVoiced, pieceSamples: piece.length, mainDecodeMs });
    if (plan.run && this.focusDetectTripped) {
      this.focusDetectStats.skipped += 1;
      this.focusDetectStats.skippedAfterOverrun += 1;
      this.publishFocusDetectStats();
      pushPrivateTimeline('focus_detect_skipped', { serviceId: this.serviceId, runId: this.instanceId, reason: 'off_after_overrun' });
      return false;
    }
    if (!plan.run) {
      if (plan.reason === 'would_delay_live_decode') {
        this.focusDetectStats.skipped += 1;
        this.focusDetectStats.skippedWouldDelay += 1;
        this.publishFocusDetectStats();
        pushPrivateTimeline('focus_detect_skipped', { serviceId: this.serviceId, runId: this.instanceId, reason: plan.reason,
          predictedMs: Math.round(plan.predictedMs ?? 0), budgetMs: Math.round(plan.budgetMs ?? 0) });
      }
      return false;
    }
    const joined = concatenateFloat32Arrays([previous!, piece]);
    this.focusDetectStats.runs += 1;
    this.publishFocusDetectStats();
    // The take this pass belongs to. `start()` advances `finalizeTakeSeq` before anything else of a new take runs, so a
    // pass still in flight when Stop then Retry start a new take on this instance sees the change after its await.
    const takeSeq = this.finalizeTakeSeq;
    const startedAtMs = performance.now();
    const result = await this.privateSTT.transcribe(joined, { final: false });
    const tookMs = performance.now() - startedAtMs;
    if (takeSeq !== this.finalizeTakeSeq) {
      // An older take's pass: its text, its counters and its breaker must not reach the take that replaced it.
      pushPrivateTimeline('focus_detect_stale_take', { serviceId: this.serviceId, runId: this.instanceId, ms: Math.round(tookMs) });
      return true;
    }
    this.focusDetectStats.extraMaxMs = Math.max(this.focusDetectStats.extraMaxMs, Math.round(tookMs));
    this.publishFocusDetectStats();
    if (tookMs > plan.budgetMs) {
      // A v2 decode can't be cancelled, so this overrun already delayed the next live decode. Allow it once per take.
      this.focusDetectTripped = true;
      this.focusDetectStats.overruns += 1;
      this.publishFocusDetectStats();
    }
    pushPrivateTimeline('focus_detect_done', { serviceId: this.serviceId, runId: this.instanceId, ok: result.isOk,
      ms: Math.round(tookMs), predictedMs: Math.round(plan.predictedMs), budgetMs: Math.round(plan.budgetMs), tripped: this.focusDetectTripped });
    if (this.status !== 'transcribing' || this.isStopping || !result.isOk) return true;
    const text = (result.data || '').trim();
    if (text) this.onTranscriptUpdate?.({ transcript: { focusDetectionText: text } });
    return true;
  }

  /** Nightly 52581830652: a cut made mid-speech that nothing has heard across. Both sides go to the meaning check, which may ask for it. */
  private offerFocusCut(before: string, after: string, previous: Float32Array, piece: Float32Array, mainDecodeMs: number): void {
    if (!this.focusDetectEnabled || this.engineType !== 'transformers-js' || !this.onTranscriptUpdate || this.isStopping || this.status !== 'transcribing') return;
    if (this.focusDetectTripped || predictedRereadMs(previous.length, piece.length, mainDecodeMs) > FOCUS_REREAD_MAX_MS) return;
    const id = ++focusCutCount;
    const pass = this.focusDetectStats.mainPasses;
    this.focusCuts = [...this.focusCuts.filter((cut) => pass - cut.pass <= FOCUS_REREAD_MAX_NEWER_PASSES),
      { id, audio: concatenateFloat32Arrays([previous, piece]), pieceSamples: piece.length, pass, takeSeq: this.finalizeTakeSeq }];
    this.onTranscriptUpdate({ transcript: { focusCut: { id, before, after } } });
  }

  /** The meaning check found an open point that may lie across this cut. It is heard as soon as the engine is free, once. */
  public requestFocusReread(cutId: number): void {
    const cut = this.focusCuts.find((offered) => offered.id === cutId);
    if (!cut || this.isStopping || this.status !== 'transcribing') return;
    // Cuts are judged in order, so the older ones are settled; a newer one may still be asked for.
    this.focusCuts = this.focusCuts.filter((offered) => offered.id > cutId);
    // One waits at a time, and the newest wins: the live decode an older one is waiting for would make it too old anyway.
    if (this.focusRereadAsked) {
      this.focusDetectStats.rereadsSkipped += 1;
      pushPrivateTimeline('focus_reread_skipped', { serviceId: this.serviceId, runId: this.instanceId, reason: 'replaced_by_newer' });
    }
    this.focusRereadAsked = cut;
    this.focusDetectStats.rereadsAsked += 1;
    this.publishFocusDetectStats();
    if (!this.isProcessing) void this.runAskedReread();
  }

  /** Holds the engine's one decode slot, like a live decode, so nothing runs beside it and Stop waits for it the same way. */
  private async runAskedReread(): Promise<void> {
    const asked = this.focusRereadAsked;
    if (!asked || this.isProcessing) return;
    this.focusRereadAsked = null;
    const current = () => asked.takeSeq === this.finalizeTakeSeq && this.status === 'transcribing' && !this.isStopping;
    if (!current()) return;
    // Judged again now, not when the cut was offered: a live decode may have run since, slower than the last, and speech has gathered.
    const predictedMs = predictedRereadMs(asked.audio.length - asked.pieceSamples, asked.pieceSamples, this.focusDetectStats.mainLastMs);
    const waitingMs = samplesToSeconds(this.bufferedSampleCount + (this.retryAudioBuffer?.length ?? 0), PRIVATE_STT_SAMPLE_RATE) * 1000;
    const skip = rereadSkipReason({ tripped: this.focusDetectTripped, newerPasses: this.focusDetectStats.mainPasses - asked.pass, predictedMs, waitingMs });
    if (skip) {
      this.focusDetectStats.rereadsSkipped += 1;
      this.publishFocusDetectStats();
      pushPrivateTimeline('focus_reread_skipped', { serviceId: this.serviceId, runId: this.instanceId, reason: skip, predictedMs: Math.round(predictedMs), waitingMs: Math.round(waitingMs) });
      return;
    }
    this.isProcessing = true;
    const startedAtMs = performance.now();
    try {
      const result = await this.privateSTT.transcribe(asked.audio, { final: false });
      const tookMs = Math.round(performance.now() - startedAtMs);
      pushPrivateTimeline('focus_reread_done', { serviceId: this.serviceId, runId: this.instanceId, ok: result.isOk, ms: tookMs, predictedMs: Math.round(predictedMs) });
      if (asked.takeSeq !== this.finalizeTakeSeq) return;
      if (tookMs > FOCUS_REREAD_MAX_MS) {
        // It can't be cancelled, so this one already held the live words back too long. No extra decode of either kind follows in this take.
        this.focusDetectTripped = true;
        this.focusDetectStats.overruns += 1;
        this.publishFocusDetectStats();
      }
      if (!current()) return;
      this.focusDetectStats.rereads += 1;
      this.focusDetectStats.rereadMaxMs = Math.max(this.focusDetectStats.rereadMaxMs, tookMs);
      this.publishFocusDetectStats();
      const text = result.isOk ? (result.data || '').trim() : '';
      if (text) this.onTranscriptUpdate?.({ transcript: { focusDetectionText: text } });
    } catch (err: unknown) {
      logger.warn({ sId: this.serviceId, rId: this.instanceId, err }, '[PrivateWhisper] Second listen failed; the live transcript is unaffected');
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * J3.b continued-piece join, for the live Focus check only. Whisper ends every live piece with a full stop, even when
   * the speaker is mid-sentence, and the live Focus check reads sentence by sentence, so a point spoken across a cut is
   * split in two and can't match until Stop. When the next piece starts in lower case (Whisper, prompted with the text so
   * far, reads it as the rest of that sentence), the sentence across the cut goes out as a `focusDetectionText`. The
   * visible transcript keeps every mark as decoded, a new sentence that starts with a capital is never joined, and it
   * costs no decode. Lower case alone is never enough: the join crosses only a boundary where the speaker was still
   * talking (the previous piece was cut word-safe or ended on voiced audio), so a real sentence break after a pause is
   * never joined, however Whisper capitalized it. Open Mic takes never join. A gap in the audio (a capped window or
   * dropped audio) breaks the chain.
   */
  private emitContinuedPieceJoin(text: string, complete: boolean, endedMidSpeech: boolean): void {
    if (!this.focusDetectEnabled) return;
    const previous = complete && this.focusJoinPrevEndedMidSpeech ? this.focusJoinPrevText : null;
    this.focusJoinPrevText = complete ? text : null;
    this.focusJoinPrevEndedMidSpeech = complete && endedMidSpeech;
    if (previous === null || !this.onTranscriptUpdate || this.isStopping) return;
    const joined = joinContinuedPieces(previous, text);
    if (!joined) return;
    pushPrivateTimeline('focus_join_emitted', { serviceId: this.serviceId, runId: this.instanceId, length: joined.length });
    this.onTranscriptUpdate({ transcript: { focusDetectionText: joined } });
  }

  /**
   * A live decode consumed `piece` but its text was not emitted (dropped, retained for retry, failed or ignored). The
   * previous piece still joins the next decode only if this piece's audio was carried forward whole: the retry buffer
   * now holds all of it, so the next decode's input begins exactly where the previous piece ended.
   */
  private settleFocusDetectChain(piece: Float32Array, capped: boolean): void {
    if (!capped && this.retryAudioBuffer !== null && this.retryAudioBuffer.length === piece.length) return;
    this.breakFocusDetectChain();
  }

  private breakFocusDetectChain(): void {
    this.focusDetectPrevPiece = null;
    this.focusDetectPrevVoiced = false;
    this.focusJoinPrevText = null;
    this.focusJoinPrevEndedMidSpeech = false;
  }

  private publishFocusDetectStats(): void {
    if (typeof window !== 'undefined') window.__PRIVATE_FOCUS_DETECT__ = { ...this.focusDetectStats };
  }

  private heardMark(): { heardSeconds?: number } {
    return this.heardSamples > 0 ? { heardSeconds: samplesToSeconds(this.heardSamples, PRIVATE_STT_SAMPLE_RATE) } : {};
  }

  private liveIncompleteMark(): { liveTextIncomplete?: true } {
    return this.liveTextIncomplete ? { liveTextIncomplete: true } : {};
  }

  private capLiveDecodeWindow(audio: Float32Array): Float32Array {
    const hasCommittedTranscript = this.currentTranscript.trim().length > 0;
    // Cold start: a take that began with a replayed backlog keeps the backlog from its start (the oldest
    // COLD_START_DECODE_MAX_SAMPLES) in each live decode until its first transcript commits or its decode
    // budget is spent, so the opening spoken while the model loaded (Focus Point 1) is decoded live and the
    // held rounds compare the same opening words. Audio past that bound is still in the Stop-time final
    // decode. Warm takes keep the normal window.
    const isColdStartBacklog = this.isColdStartBacklogActive();
    if (isColdStartBacklog) {
      this.coldStartDecodes += 1;
      if (audio.length <= COLD_START_DECODE_MAX_SAMPLES) return audio;
      const oldest = inheritPcmSlice(audio, audio.slice(0, COLD_START_DECODE_MAX_SAMPLES), 0, 'live-cap');
      this.markLiveTextIncomplete();
      pushPrivateTimeline('live_decode_window_capped', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        inputSamples: audio.length,
        outputSamples: oldest.length,
        windowSeconds: PRIV_STT.COLD_START_DECODE_MAX_SECONDS,
        hasCommittedTranscript,
        isColdStartBacklog,
        keptOldest: true,
      });
      return oldest;
    }
    // The input is the audio gathered since the previous decode (the live buffer is cleared at every decode), plus
    // any audio held for a first-transcript retry. Keep all of it up to the catch-up cap: dropping its older part
    // skipped live speech on slow devices, before and after the first commit (J3.b, live run 45144884602).
    const maxLiveSamples = Math.max(
      LIVE_DECODE_CATCHUP_MAX_SAMPLES,
      secondsToSamples(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS, PRIVATE_STT_SAMPLE_RATE),
    );

    if (audio.length <= maxLiveSamples) return audio;

    const cappedAudio = inheritPcmSlice(audio, audio.slice(audio.length - maxLiveSamples), audio.length - maxLiveSamples, 'live-cap');
    this.markLiveTextIncomplete();
    pushPrivateTimeline('live_decode_window_capped', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      inputSamples: audio.length,
      inputDurationSec: Number(samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      outputSamples: cappedAudio.length,
      outputDurationSec: Number(samplesToSeconds(cappedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      windowSeconds: Number(samplesToSeconds(maxLiveSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      hasCommittedTranscript,
      isColdStartBacklog,
    });

    if (isPrivateTranscriptTraceEnabled()) {
      logger.info({
        sId: this.serviceId,
        rId: this.instanceId,
        inputSamples: audio.length,
        outputSamples: cappedAudio.length,
        outputDurationSec: Number(samplesToSeconds(cappedAudio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      }, '[PRIVATE_TRACE] live_decode_window_capped');
    }

    return cappedAudio;
  }

  private addPrerollFrame(frame: Float32Array): void {
    inheritPcmSlice(frame, frame, 0, 'preroll');
    this.prerollAudioChunks.push(frame);
    this.prerollSampleCount += frame.length;

    while (this.prerollSampleCount > SPEECH_START_PREROLL_SAMPLES && this.prerollAudioChunks.length > 0) {
      const first = this.prerollAudioChunks[0];
      const overflow = this.prerollSampleCount - SPEECH_START_PREROLL_SAMPLES;

      if (first.length <= overflow) {
        this.prerollSampleCount -= first.length;
        this.prerollAudioChunks.shift();
      } else {
        this.prerollAudioChunks[0] = inheritPcmSlice(first, first.slice(overflow), overflow, 'preroll');
        this.prerollSampleCount -= overflow;
      }
    }
  }

  // #891: non-evicting retention of pre-onset SPEECH (vs the 300ms pre-roll which evicts). Bounded
  // at ~5s so pathological input can't grow unbounded; a normal opening clause is well under that.
  private retainPreonsetSpeechFrame(frame: Float32Array): void {
    inheritPcmSlice(frame, frame, 0, 'preonset');
    const RETAINED_PREONSET_SPEECH_MAX_SAMPLES = PRIVATE_STT_SAMPLE_RATE * 5;
    this.retainedPreonsetSpeechChunks.push(frame);
    this.retainedPreonsetSpeechSamples += frame.length;

    while (
      this.retainedPreonsetSpeechSamples > RETAINED_PREONSET_SPEECH_MAX_SAMPLES &&
      this.retainedPreonsetSpeechChunks.length > 0
    ) {
      const first = this.retainedPreonsetSpeechChunks[0];
      const overflow = this.retainedPreonsetSpeechSamples - RETAINED_PREONSET_SPEECH_MAX_SAMPLES;
      if (first.length <= overflow) {
        this.retainedPreonsetSpeechSamples -= first.length;
        this.retainedPreonsetSpeechChunks.shift();
      } else {
        this.retainedPreonsetSpeechChunks[0] = inheritPcmSlice(first, first.slice(overflow), overflow, 'preonset');
        this.retainedPreonsetSpeechSamples -= overflow;
      }
    }
  }

  private resetSpeechGateStats(): void {
    this.speechGateStats = {
      framesSeen: 0,
      speechFramesSeen: 0,
      resetCount: 0,
      candidateResetCount: 0,
      maxRms: 0,
      maxPeak: 0,
      firstSpeechFrameAtMs: null,
      lastCandidateSamples: 0,
    };
  }

  private recordSpeechGateFrame(
    energy: ReturnType<typeof summarizeAudioEnergy>,
    isSpeechFrame: boolean,
  ): void {
    this.speechGateStats.framesSeen += 1;
    this.speechGateStats.maxRms = Math.max(this.speechGateStats.maxRms, energy.rms);
    this.speechGateStats.maxPeak = Math.max(this.speechGateStats.maxPeak, energy.peak);

    if (isSpeechFrame) {
      this.speechGateStats.speechFramesSeen += 1;
      this.speechGateStats.firstSpeechFrameAtMs ??= performance.now();
    }
  }

  private recordSpeechGateReset(): void {
    this.speechGateStats.resetCount += 1;
    if (this.consecutiveSpeechSamples > 0) {
      this.speechGateStats.candidateResetCount += 1;
      this.speechGateStats.lastCandidateSamples = this.consecutiveSpeechSamples;
      pushPrivateTimeline('speech_gate_candidate_reset', {
        serviceId: this.serviceId,
        runId: this.instanceId,
      candidateSamples: this.consecutiveSpeechSamples,
      candidateSeconds: Number(samplesToSeconds(this.consecutiveSpeechSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      toleratedQuietSamples: this.speechStartQuietSamples,
      toleratedQuietSeconds: Number(samplesToSeconds(this.speechStartQuietSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      speechStartMinSamples: SPEECH_START_MIN_SAMPLES,
      speechStartMinSeconds: Number(samplesToSeconds(SPEECH_START_MIN_SAMPLES, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      resetToleranceSamples: SPEECH_START_RESET_TOLERANCE_SAMPLES,
      speechGateStats: this.getSpeechGateStatsSnapshot(),
    });
    }
  }

  private preserveSpeechStartCandidateAsPreroll(): void {
    if (this.speechStartAudioChunks.length === 0) return;

    let preservedSamples = 0;
    for (const chunk of this.speechStartAudioChunks) {
      // #891 Fix 2: retain EVERY candidate frame, including sub-threshold ones. A soft/quiet word
      // onset ("My main point…") produces low-RMS frames the gate has not yet confirmed as speech;
      // filtering them by currentThreshold here permanently dropped real opening words (the variable
      // 0/3/8-word loss). Over-retain and let the finalize trailing-silence trim + Whisper handle
      // genuine quiet — under-retaining loses words irrecoverably. The buffer is non-evicting
      // (retainPreonsetSpeechFrame) and bounded.
      this.retainPreonsetSpeechFrame(inheritPcmSlice(chunk, chunk.slice(0), 0, 'preonset'));
      preservedSamples += chunk.length;
    }

    if (preservedSamples > 0) {
      pushPrivateTimeline('speech_gate_candidate_preserved_as_preroll', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        preservedSamples,
        preservedSeconds: Number(samplesToSeconds(preservedSamples, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
        prerollSamples: this.prerollSampleCount,
        prerollSeconds: Number(samplesToSeconds(this.prerollSampleCount, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      });
    }
  }

  private getSpeechGateStatsSnapshot(): Record<string, unknown> {
    return {
      framesSeen: this.speechGateStats.framesSeen,
      speechFramesSeen: this.speechGateStats.speechFramesSeen,
      resetCount: this.speechGateStats.resetCount,
      candidateResetCount: this.speechGateStats.candidateResetCount,
      maxRms: Number(this.speechGateStats.maxRms.toFixed(6)),
      maxPeak: Number(this.speechGateStats.maxPeak.toFixed(6)),
      firstSpeechFrameAtMs: this.speechGateStats.firstSpeechFrameAtMs === null
        ? null
        : Number(this.speechGateStats.firstSpeechFrameAtMs.toFixed(3)),
      lastCandidateSamples: this.speechGateStats.lastCandidateSamples,
      threshold: PRIV_STT.SPEECH_START_RMS_THRESHOLD,
      resetToleranceSamples: SPEECH_START_RESET_TOLERANCE_SAMPLES,
      resetToleranceSeconds: Number(samplesToSeconds(SPEECH_START_RESET_TOLERANCE_SAMPLES, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
    };
  }

  private clearSpeechStartState(): void {
    this.prerollAudioChunks = [];
    this.prerollSampleCount = 0;
    this.speechStartAudioChunks = [];
    this.consecutiveSpeechSamples = 0;
    this.speechStartQuietSamples = 0;
    this.hasDetectedSpeech = false;
    this.resetSpeechGateStats();
  }

  private appendUtteranceAudio(chunks: Float32Array[]): void {
    for (const chunk of chunks) {
      if (chunk.length === 0) continue;
      this.utteranceAudioChunks.push(inheritPcmSlice(chunk, chunk.slice(0), 0, 'utterance-copy'));
      this.utteranceSampleCount += chunk.length;
    }
  }

  /** The `length` samples of the take that end `fromEnd` samples before its end. Empty when the take is shorter than that. */
  private takeAudioBefore(fromEnd: number, length: number): Float32Array {
    const kept: Float32Array[] = [];
    let held = 0;
    for (let i = this.utteranceAudioChunks.length - 1; i >= 0 && held < fromEnd + length; i -= 1) {
      kept.unshift(this.utteranceAudioChunks[i]);
      held += this.utteranceAudioChunks[i].length;
    }
    if (held < fromEnd + length) return new Float32Array(0);
    const audio = inheritPcmConcat(concatenateFloat32Arrays(kept), kept, 'live-concat');
    const at = held - fromEnd - length;
    return inheritPcmSlice(audio, audio.slice(at, at + length), at, 'live-cap');
  }

  /** Fire the one-shot capture-limit signal (status + callback + diagnostics) exactly once per recording. */
  private signalCaptureLimitOnce(): void {
    if (this.captureLimitSignalled) return;
    this.captureLimitSignalled = true;
    const bufferedSeconds = samplesToSeconds(this.utteranceSampleCount, PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ);
    // Non-PII diagnostics: why the guard fired + the ACTUAL buffered duration.
    pushPrivateTimeline('capture_limit_reached', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      bufferedSeconds: Number(bufferedSeconds.toFixed(2)),
      limitSeconds: PRIV_STT.MAX_UTTERANCE_SECONDS,
    });
    this.onStatusChange?.({
      type: 'info',
      message: 'Maximum recording length reached. Saving what you recorded…',
      detail: 'We stopped the recording so nothing you already said is lost.',
    });
    this.onCaptureLimitReached?.({
      bufferedSeconds: Number(bufferedSeconds.toFixed(2)),
      limitSeconds: PRIV_STT.MAX_UTTERANCE_SECONDS,
    });
  }

  private appendFrameToUtteranceAudio(
    frame: Float32Array,
    energy: ReturnType<typeof summarizeAudioEnergy>,
  ): void {
    // Fix A v2 (trailing-silence bound, applied at FINALIZE — see
    // commitWholeUtteranceTranscript). ALWAYS keep the frame here so that
    // mid-utterance soft speech is never dropped: the previous per-frame drop
    // deleted any continuous sub-FIRST_TRANSCRIPT_PARTIAL_MIN_RMS run longer than
    // UTTERANCE_SILENCE_TAIL, so a softly-spoken second half of a sentence was lost
    // from the buffer (-> content loss / Whisper hallucinating the gap). Instead we
    // only record where the last REAL-speech frame ends; only the silence AFTER that
    // (the genuine trailing tail / h1_6 chatter) is trimmed when the buffer is decoded.
    // #891/#1089 capture-from-start: bound the ungated final buffer. The buffer must NEVER exceed
    // MAX_UTTERANCE_SAMPLES. A frame can begin BELOW the cap and cross it, so checking only the current
    // count would accept the whole crossing frame and overshoot the advertised hard ceiling. Instead we
    // CLAMP the crossing frame to the remaining head (keep the opening, drop the overrun), then signal once
    // and stop — audio recorded before the cap is untouched and still finalizes normally. Previously this
    // returned silently; now the one-shot signal drives a controlled stop so nothing already said is lost.
    const remainingCapacity = PRIV_STT_DERIVED.MAX_UTTERANCE_SAMPLES - this.utteranceSampleCount;
    if (remainingCapacity <= 0) {
      this.signalCaptureLimitOnce();
      return;
    }
    const crossesCap = frame.length > remainingCapacity;
    if (crossesCap) {
      frame = inheritPcmSlice(frame, frame.subarray(0, remainingCapacity), 0, 'utterance-cap'); // accept at most the remaining samples — never exceed MAX
    }
    this.appendUtteranceAudio([frame]);
    // First non-pure-silence frame anchors the conservative leading-silence trim (under-trim bias:
    // LEADING_SILENCE_TRIM_RMS is far below soft speech, so opening words are never the trim anchor).
    if (this.utteranceFirstAudibleSamples < 0 && energy.rms >= PRIV_STT.LEADING_SILENCE_TRIM_RMS) {
      this.utteranceFirstAudibleSamples = this.utteranceSampleCount - frame.length;
    }
    if (energy.rms >= PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS) {
      if (this.utteranceFirstLoudSamples < 0) {
        this.utteranceFirstLoudSamples = this.utteranceSampleCount - frame.length;
      }
      this.utteranceLastRealSpeechSamples = this.utteranceSampleCount;
    }
    if (crossesCap) {
      // The clamped head brought the buffer exactly to MAX — signal once and accept nothing further.
      this.signalCaptureLimitOnce();
    }
  }

  private async commitWholeUtteranceTranscript(takeSeq: number | null = this.finalizeTakeSeq): Promise<void> {
    const commitEnteredAtMs = performance.now();
    if (this.utteranceAudioChunks.length === 0 || this.utteranceSampleCount < MIN_TRANSCRIPTION_SAMPLES) {
      pushPrivateTimeline('whole_utterance_commit_skip', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        reason: 'insufficient_audio',
        samples: this.utteranceSampleCount,
      });
      return;
    }

    // #891 capture-from-start finalize trim: the buffer now holds EVERYTHING from mic-start, so trim
    // ONLY true leading/trailing near-silence. Leading edge uses the conservative
    // LEADING_SILENCE_TRIM_RMS anchor (~10x below FIRST_TRANSCRIPT_PARTIAL_MIN_RMS, below soft speech)
    // plus a 0.5s keep-margin, so opening WORDS are never trimmed (under-trim bias). Trailing uses the
    // existing real-speech bound. Mid-utterance soft speech is fully retained.
    const fullUtteranceAudio = inheritPcmConcat(concatenateFloat32Arrays(this.utteranceAudioChunks), this.utteranceAudioChunks, 'utterance-concat');
    // U09: "real speech" here means loud. On a soft microphone one louder moment used to cut everything said more than a second
    // after it, so an ending that still holds soft speech is kept to its own end.
    let trailingCap = fullUtteranceAudio.length;
    if (this.utteranceLastRealSpeechSamples > 0) {
      const loudEnd = Math.min(fullUtteranceAudio.length, this.utteranceLastRealSpeechSamples + UTTERANCE_SILENCE_TAIL_SAMPLES);
      const softEnd = softSpeechSpan(fullUtteranceAudio, loudEnd, fullUtteranceAudio.length)?.end;
      trailingCap = softEnd === undefined ? loudEnd : Math.min(fullUtteranceAudio.length, softEnd + UTTERANCE_SILENCE_TAIL_SAMPLES);
    }
    let leadStartRaw = this.utteranceFirstAudibleSamples >= 0
      ? Math.max(0, this.utteranceFirstAudibleSamples - PRIV_STT_DERIVED.LEADING_TRIM_KEEP_MARGIN_SAMPLES)
      : 0;
    // Long-quiet-lead-in guard: if a quiet run precedes the first loud-speech frame by more than
    // LEADING_MAX_QUIET_SECONDS (room tone, not a soft opening — that threshold is well beyond the
    // longest observed soft onset), trim it to ~1s before that onset so Whisper does not hallucinate
    // a prefix on extended low-energy audio. Verified: 30s room tone hallucinated "(crowd murmuring)".
    if (this.utteranceFirstLoudSamples > PRIV_STT_DERIVED.LEADING_MAX_QUIET_SAMPLES) {
      // U09: the same for the opening. Only the room before the first soft words is trimmed, never the words themselves.
      const quietEnd = this.utteranceFirstLoudSamples - PRIV_STT_DERIVED.LEADING_QUIET_KEEP_SAMPLES;
      const softStart = softSpeechSpan(fullUtteranceAudio, leadStartRaw, quietEnd)?.start;
      leadStartRaw = Math.max(leadStartRaw, softStart === undefined ? quietEnd : softStart - PRIV_STT_DERIVED.LEADING_QUIET_KEEP_SAMPLES);
    }
    // Defensive: never let the leading trim cross the trailing bound.
    const leadStart = leadStartRaw < trailingCap ? leadStartRaw : 0;
    const audio = (leadStart > 0 || trailingCap < fullUtteranceAudio.length)
      ? inheritPcmSlice(fullUtteranceAudio, fullUtteranceAudio.slice(leadStart, trailingCap), leadStart, 'utterance-trim')
      : fullUtteranceAudio;
    // #891 duration accounting: record the TRUE decoded-audio length (what Whisper transcribes) so
    // __PRIVATE_TIMING__.decodedUtteranceSeconds is an authoritative ruler independent of the raw accumulator.
    this.lastDecodedUtteranceSampleCount = audio.length;
    if (audio.length < fullUtteranceAudio.length) {
      pushPrivateTimeline('whole_utterance_silence_trimmed', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        fullSamples: fullUtteranceAudio.length,
        keptSamples: audio.length,
        leadingTrimmedSamples: leadStart,
        trailingTrimmedSamples: fullUtteranceAudio.length - trailingCap,
        firstAudibleSamples: this.utteranceFirstAudibleSamples,
        lastRealSpeechSamples: this.utteranceLastRealSpeechSamples,
      });
    }
    const energy = summarizeAudioEnergy(audio);
    const speechStartOffsetMs = this.streamStartAtMs == null || this.speechStartAtMs == null
      ? null
      : Number((this.speechStartAtMs - this.streamStartAtMs).toFixed(1));
    pushPrivateTimeline('whole_utterance_commit_start', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      samples: audio.length,
      durationSec: Number(samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      rms: Number(energy.rms.toFixed(6)),
      peak: Number(energy.peak.toFixed(6)),
      // Final-decode timing diagnostics (explains why final lands well after Stop).
      decodeInputDurationMs: Number((samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE) * 1000).toFixed(1)),
      speechStartOffsetMs,
      retainedPrerollSamples: this.retainedUtterancePrerollSamplesAtStart,
      currentPreview: redactTranscript(this.currentTranscript),
    });

    const capturedAudioIndex = capturePrivateUtteranceAudio(audio, {
      speechStartOffsetMs,
      retainedPrerollSamples: this.retainedUtterancePrerollSamplesAtStart,
    });
    const decodeStartedAtMs = performance.now();
    // Branch 2: finalize preprocessing (concat + energy + audio capture) before the model call.
    // #1848: written only while this commit's take is still the current one.
    if (takeSeq === this.finalizeTakeSeq) {
      this.finalizePrepMs = Number((decodeStartedAtMs - commitEnteredAtMs).toFixed(1));
    }
    this.publishPrivateTiming();
    // THE PRIMARY TERMINAL COMMIT. `onStop()` calls this first; `processAudio({ force: true })` runs
    // only as a FALLBACK when this produces an empty transcript. Marking finality on the fallback alone
    // meant the normal path never requested it: a streaming engine returned its interim, this stored it,
    // and -- being non-empty -- the fallback was skipped and the authoritative final pass never ran.
    // Trailing speech stayed missing on every ordinary take.
    //
    // Finality is a property of THIS call, not of the `force` flag on an unrelated one.
    this.pcmReceiptCapture?.decode(audio, true);
    // #1818: only this whole-take decode asks for spoken fillers; the forced fallback covers part of a take and stays plain.
    // Its time is counted from Stop, so the text is always handed over before the finalize ceiling (sttConstants).
    const sinceStopMs = this.stopRequestedAtMs === null ? 0 : decodeStartedAtMs - this.stopRequestedAtMs;
    const budgetMs = PRIV_STT.FINALIZE_DECODE_BUDGET_MS - sinceStopMs;
    const result = await this.privateSTT.transcribe(audio, { final: true, spokenFillers: true, budgetMs });
    const decodeMs = Number((performance.now() - decodeStartedAtMs).toFixed(1));
    // Branch 3: the model decode itself.
    if (takeSeq === this.finalizeTakeSeq) this.finalizeDecodeMs = decodeMs;
    this.publishPrivateTiming();
    const rawText = result.isOk ? result.data : '';
    if (capturedAudioIndex !== null) {
      const captured = window.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__?.[capturedAudioIndex];
      if (captured) {
        captured.decodeMs = decodeMs;
        if (result.isOk) captured.transcript = rawText;
        else captured.error = result.error?.message;
      }
    }

    // A newer take has started on this instance: this answer belongs to the older one, so neither its words nor its failure land here.
    if (takeSeq !== this.finalizeTakeSeq) {
      pushPrivateTimeline('whole_utterance_commit_ignored_stale_take', { serviceId: this.serviceId, runId: this.instanceId, ok: result.isOk });
      return;
    }

    if (!result.isOk) {
      this.finalDecodeTimedOut = result.error instanceof FinalDecodeTimeoutError;
      this.finalDecodeFailed = true;
      pushPrivateTimeline('whole_utterance_commit_error', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        error: result.error?.message,
      });
      return;
    }

    // #891 data-integrity (FLAG-ONLY): do NOT mutate the saved transcript. Repetition loops are a
    // known Private/Whisper artifact, but a hallucinated loop cannot be reliably distinguished from
    // genuine repeated speech (emphasis/correction), so we PRESERVE the raw model output and only
    // FLAG repetition risk via the non-mutating detector into diagnostics. This replaces the prior
    // collapse, which silently altered saved user speech. v4 loop behavior stays internal/targeted
    // only until genuinely fixed — it is NOT masked here.
    const transcript = sanitizePrivateTranscriptCandidate(rawText);
    const repetitionRisk = detectRepetitionRisk(transcript);
    if (!transcript || isPurePrivateHallucinationTranscript(transcript)) {
      pushPrivateTimeline('whole_utterance_commit_reject', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        reason: !transcript ? 'empty' : 'pure_hallucination',
        rawPreview: redactTranscript(rawText),
        preview: redactTranscript(transcript),
        currentPreview: redactTranscript(this.currentTranscript),
      });
      return;
    }

    this.markFirstFinal();
    const replacedRollingTranscript = this.currentTranscript;
    this.wholeUtteranceTranscript = transcript;
    this.countedTranscript = result.fillerMark ? { text: transcript, mark: result.fillerMark } : null;
    this.currentTranscript = transcript;
    pushPrivateTimeline('whole_utterance_commit_accept', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      textLength: transcript.length,
      rawPreview: redactTranscript(rawText),
      preview: redactTranscript(transcript),
      replacedRollingPreview: redactTranscript(replacedRollingTranscript),
      // Final-decode wall-clock: time the model spent on the whole-utterance buffer.
      decodeMs,
      // #891 flag-only: repetition risk recorded as NON-MUTATING metadata; saved text is untouched.
      repetitionRisk: repetitionRisk.repetitionRisk,
      repetitionRiskReason: repetitionRisk.repetitionRiskReason,
      repeatedSpanSummary: repetitionRisk.repeatedSpanSummary,
    });

    // AUTHORITATIVE whole-utterance re-transcription: this single final REPLACES the rolling
    // streaming preview, it is NOT an incremental segment to append. Without replacesRollingTranscript
    // the downstream merges (TranscriptionService.mergeFinalTranscriptUpdate +
    // SpeechRuntimeController.pushTranscriptToStore) concatenate the garbled streaming pass with this
    // clean final decode → duplicated/inflated saved transcript (regression guard for #87/#88).
    const pauses = findSpokenPauses(transcript, this.livePieces);
    this.onTranscriptUpdate?.({ transcript: { final: transcript, replacesRollingTranscript: true, ...(pauses ? { pauses } : {}) } });
  }

  private retainAudioForRetry(audio: Float32Array): void {
    if (audio.length === 0) {
      this.clearRetryAudioBuffer();
      return;
    }

    // A held first decode of a cold-start backlog keeps the whole backlog for its retry, so the opening
    // (Focus Point 1) is not cut to the newest MAX_RETRY_SAMPLES before the first transcript commits.
    // The decode budget is checked here too, so the last budgeted decode's retry falls back to the normal tail.
    const start = this.isColdStartBacklogActive() ? 0 : Math.max(0, audio.length - MAX_RETRY_SAMPLES);
    this.retryAudioBuffer = inheritPcmSlice(audio, audio.slice(start), start, 'retry-tail');
    pushPrivateTimeline('retain_audio_for_retry', {
      serviceId: this.serviceId,
      runId: this.instanceId,
      inputSamples: audio.length,
      retainedSamples: this.retryAudioBuffer.length,
      retainedDurationSec: Number(samplesToSeconds(this.retryAudioBuffer.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
    });

    if (isPrivateTranscriptTraceEnabled()) {
      logger.info({
        sId: this.serviceId,
        rId: this.instanceId,
        samples: this.retryAudioBuffer.length,
        durationSec: Number(samplesToSeconds(this.retryAudioBuffer.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
      }, '[PRIVATE_TRACE] retained_empty_result_audio');
    }
  }

  private retainSpeechLikeAudioForRetry(
    audio: Float32Array,
    energy: { rms: number; peak: number },
    reason: string,
  ): void {
    const minRetryRms = getRetryRetentionMinRms();
    if (energy.rms < minRetryRms) {
      pushPrivateTimeline('retry_audio_low_rms_drop', {
        serviceId: this.serviceId,
        runId: this.instanceId,
        reason,
        samples: audio.length,
        durationSec: Number(samplesToSeconds(audio.length, PRIVATE_STT_SAMPLE_RATE).toFixed(3)),
        rms: Number(energy.rms.toFixed(6)),
        peak: Number(energy.peak.toFixed(6)),
        minRms: minRetryRms,
        droppedRetrySamples: this.retryAudioBuffer?.length ?? 0,
      });
      this.clearRetryAudioBuffer();
      return;
    }

    this.retainAudioForRetry(audio);
  }
}
