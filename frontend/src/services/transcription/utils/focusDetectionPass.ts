import { PRIV_CLOUD_AUDIO, PRIV_STT } from '../sttConstants';

/**
 * J3.b overlap marker pass (marker only).
 *
 * A live decode cut that lands inside voiced speech can split a Focus point's words across two live pieces and garble
 * the word at the cut ("one team" decoded as "water." + "team"). The committed transcript keeps that text, so the
 * point is never marked live. The pass decodes the previous piece plus the current one once more, and the Focus rail
 * runs its matcher on that text alone. The text is never shown, saved, scored, quoted or sent to coaching: only the
 * latched marker uses it.
 *
 * The extra decode shares the one Whisper engine with the live transcript, so it must never delay a live decode.
 * After a live decode ends, the next one can start once the fresh buffer (filled since that decode started) holds
 * MIN_TRANSCRIPTION_SECONDS of audio with a quiet tail, and not before POST_TRANSCRIPT_PAINT_GRACE_MS after the emit.
 * The pass runs only when its predicted cost ends before that earliest possible start. Otherwise it is skipped, and a
 * skip is counted so a marker that then falls back to Stop is recorded, never silent.
 */

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;

/** A cut "landed on voiced audio" when the piece's last 0.12 s is at or above the live endpoint's quiet threshold. */
export const FOCUS_DETECT_TAIL_SECONDS = PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS;
export const FOCUS_DETECT_VOICED_RMS = PRIV_STT.LIVE_ENDPOINT_QUIET_RMS;

export function tailIsVoiced(piece: Float32Array): boolean {
  const n = Math.min(piece.length, Math.round(SR * FOCUS_DETECT_TAIL_SECONDS));
  if (n === 0) return false;
  let squared = 0;
  for (let i = piece.length - n; i < piece.length; i++) squared += piece[i] ** 2;
  return Math.sqrt(squared / n) >= FOCUS_DETECT_VOICED_RMS;
}

/** Earliest the next live decode could start, in ms after the current live decode ended. */
export function earliestNextLiveDecodeMs(mainDecodeMs: number): number {
  const minFreshMs = PRIV_STT.MIN_TRANSCRIPTION_SECONDS * 1000;
  return Math.max(minFreshMs - mainDecodeMs, PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS);
}

export type FocusDetectionPlan =
  | { run: true; predictedMs: number; budgetMs: number }
  | { run: false; reason: 'no_previous_piece' | 'previous_cut_quiet' | 'would_delay_live_decode'; predictedMs?: number; budgetMs?: number };

/**
 * Decide whether to run the pass after a live decode of `pieceSamples` that took `mainDecodeMs`. The cost is predicted
 * from that decode, scaled by sqrt(length ratio): Whisper pads every window to 30 s, so cost grows well below linearly
 * with audio length. `safety` widens the prediction (default 1.0; measured detection/main ratio was 1.1-1.3x against a
 * predicted ~1.41x for equal pieces).
 */
export function planFocusDetection(input: {
  previousSamples: number | null;
  previousVoiced: boolean;
  pieceSamples: number;
  mainDecodeMs: number;
  safety?: number;
}): FocusDetectionPlan {
  if (!input.previousSamples || input.pieceSamples <= 0) return { run: false, reason: 'no_previous_piece' };
  if (!input.previousVoiced) return { run: false, reason: 'previous_cut_quiet' };
  const predictedMs = predictedRereadMs(input.previousSamples, input.pieceSamples, input.mainDecodeMs) * (input.safety ?? 1);
  const budgetMs = earliestNextLiveDecodeMs(Math.max(0, input.mainDecodeMs));
  if (predictedMs > budgetMs) return { run: false, reason: 'would_delay_live_decode', predictedMs, budgetMs };
  return { run: true, predictedMs, budgetMs };
}

/**
 * Nightly 52581830652: a word-safe cut leaves a quiet end, so the pass above never hears across it, and Whisper closes each piece
 * with a full stop: "On the board." + "Every task has an owner." is one sentence read as two. Text alone can't tell that from two real
 * sentences, so the page's meaning check says when a point still open may lie across the cut, and only then is that audio heard once more.
 * Unlike the pass above, this one may hold the next live words back, so one predicted to take longer than this is not started.
 */
export const FOCUS_REREAD_MAX_MS = 3000;
/** Live passes that may have run since a cut for it still to be heard again. */
export const FOCUS_REREAD_MAX_NEWER_PASSES = 1;

export function predictedRereadMs(previousSamples: number, pieceSamples: number, mainDecodeMs: number): number {
  return Math.max(0, mainDecodeMs) * Math.sqrt((previousSamples + pieceSamples) / Math.max(1, pieceSamples));
}

/**
 * Why a second listen that was asked for must not start now, or null. It can't be cancelled, so everything is checked just before:
 * an earlier extra decode of this take ran too long; more than one live piece has been decoded since the cut; the device is now too
 * slow; or the speech already waiting plus what is said meanwhile would pass the live window, which drops the oldest words.
 */
export function rereadSkipReason(now: { tripped: boolean; newerPasses: number; predictedMs: number; waitingMs: number }):
  'off_after_overrun' | 'stale' | 'too_slow' | 'backlog' | null {
  if (now.tripped) return 'off_after_overrun';
  if (now.newerPasses > FOCUS_REREAD_MAX_NEWER_PASSES) return 'stale';
  if (now.predictedMs > FOCUS_REREAD_MAX_MS) return 'too_slow';
  return now.waitingMs + now.predictedMs > PRIV_STT.LIVE_DECODE_CATCHUP_MAX_SECONDS * 1000 ? 'backlog' : null;
}

/** The two sides of one cut made mid-speech, for the live meaning check only. */
export interface FocusCut { id: number; before: string; after: string }

/** Numbers only (never text). Read by the J3.b journey receipt to record "marker fell back to Stop". */
export interface FocusDetectionStats {
  runs: number;
  /** Every pass not run although its pieces qualified: `skippedWouldDelay` + `skippedAfterOverrun`. */
  skipped: number;
  skippedWouldDelay: number;
  /** Passes that took longer than their budget. The first one turns the pass off for the rest of the take. */
  overruns: number;
  skippedAfterOverrun: number;
  /** The slowest of these passes. */
  extraMaxMs: number;
  /** The take's ordinary live speech passes: how many, the last one's time and the slowest one's. */
  mainPasses: number;
  mainLastMs: number;
  mainMaxMs: number;
  /** When the live speech pass that is running now started (page clock, ms); null when none is. */
  mainRunningSinceMs: number | null;
  /** Cuts the meaning check asked to hear again: asked for, heard, and not started because it was no longer safe to or a newer one took its place. */
  rereadsAsked: number;
  rereads: number;
  rereadsSkipped: number;
  /** The slowest of them. */
  rereadMaxMs: number;
}

export function emptyFocusDetectionStats(): FocusDetectionStats {
  return { runs: 0, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0, extraMaxMs: 0, mainPasses: 0, mainLastMs: 0, mainMaxMs: 0, mainRunningSinceMs: null, rereadsAsked: 0, rereads: 0, rereadsSkipped: 0, rereadMaxMs: 0 };
}

/**
 * J3.b continued-piece join. `previous` and `next` are two consecutive live pieces of one take. Returns the sentence
 * spoken across the cut between them, for the live Focus check only, or null when the cut is a real sentence break.
 * It joins only when `previous` ends on exactly one full stop (not "?", "!" or an ellipsis) and `next` starts in lower
 * case: Whisper is prompted with the text so far and starts a piece that continues the sentence in lower case, so
 * "pilot the board." + "with one team" reads "pilot the board with one team". A piece that starts with a capital is a
 * new sentence and stays separate. Only the last sentence of `previous` and the first of `next` are joined.
 */
export function joinContinuedPieces(previous: string, next: string): string | null {
  const prev = previous.trim();
  const nxt = next.trim();
  const end = /(?<![.!?])\.["')\]]*$/.exec(prev);
  if (!end || !/^["'([]*[a-z]/.test(nxt)) return null;
  const lastSentence = (prev.slice(0, end.index).split(/(?<=[.!?])\s+/).pop() ?? '').trim();
  const firstSentence = (nxt.split(/(?<=[.!?])\s+/)[0] ?? '').trim();
  return lastSentence && firstSentence ? `${lastSentence} ${firstSentence}` : null;
}
