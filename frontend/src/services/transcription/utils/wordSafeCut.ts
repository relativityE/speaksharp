import { PRIV_CLOUD_AUDIO, PRIV_STT } from '../sttConstants';

/**
 * J3.b word-safe live cut.
 *
 * A live decode takes all the audio gathered since the previous decode. When the device is slow, that buffer is past
 * the endpoint batch target by the time the engine is free, so the endpoint wait never applies and the cut lands
 * wherever the previous decode happened to end: often inside a word ("one team" decoded as "water." + "team").
 *
 * When the buffer ends on voiced audio, this looks near its end for a pause between two words: a run of at least
 * 50 ms in which every 10 ms frame is under a tenth of the voiced tail's energy. Short dips inside a word (a stop
 * consonant's closure lasts 10–40 ms) don't qualify, because a cut there garbles the word as badly as a cut anywhere
 * else. It returns the index at the middle of the longest such pause (the latest one on a tie). The audio after the cut
 * is kept for the next live decode, so nothing is dropped, reordered or decoded twice. A buffer that already ends
 * quietly, or that has no pause near its end, is decoded whole, as before. The Stop-time final decode never uses this.
 */

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
export const WORD_SAFE_SEARCH_SECONDS = 0.6;
const FRAME_SAMPLES = Math.round(SR * 0.01);
/** The shortest run of quiet 10 ms frames that counts as a pause between words. */
export const WORD_SAFE_MIN_PAUSE_SECONDS = 0.05;
/** A frame is quiet when its energy is at most this fraction of the voiced tail's energy. */
export const WORD_SAFE_PAUSE_RATIO = 0.1;

const rms = (audio: Float32Array, start: number, end: number): number => {
  let squared = 0;
  for (let i = start; i < end; i++) squared += audio[i] ** 2;
  return end > start ? Math.sqrt(squared / (end - start)) : 0;
};

/**
 * Index to cut a live piece at, or null to decode it whole. `minKeepSamples` is the least audio the decoded head
 * must hold.
 */
export function wordSafeCutIndex(audio: Float32Array, minKeepSamples: number): number | null {
  const tail = Math.min(audio.length, Math.round(SR * PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS));
  if (tail === 0) return null;
  const tailRms = rms(audio, audio.length - tail, audio.length);
  if (tailRms < PRIV_STT.LIVE_ENDPOINT_QUIET_RMS) return null; // Already a quiet cut.
  const quiet = tailRms * WORD_SAFE_PAUSE_RATIO;
  const minFrames = Math.round(WORD_SAFE_MIN_PAUSE_SECONDS / 0.01);
  const from = Math.max(minKeepSamples, audio.length - Math.round(SR * WORD_SAFE_SEARCH_SECONDS));
  let bestStart = -1;
  let bestFrames = 0;
  let runStart = -1;
  let runFrames = 0;
  const close = () => {
    if (runFrames >= minFrames && runFrames >= bestFrames) { bestStart = runStart; bestFrames = runFrames; }
    runStart = -1;
    runFrames = 0;
  };
  for (let start = from; start + FRAME_SAMPLES <= audio.length; start += FRAME_SAMPLES) {
    if (rms(audio, start, start + FRAME_SAMPLES) <= quiet) {
      if (runStart < 0) runStart = start;
      runFrames += 1;
    } else {
      close();
    }
  }
  close();
  if (bestStart < 0) return null;
  const cut = bestStart + Math.floor((bestFrames * FRAME_SAMPLES) / 2);
  return cut >= minKeepSamples && cut < audio.length ? cut : null;
}

/**
 * Whisper ends every decoded piece with a full stop, even when the speaker is mid-sentence. A live piece cut while
 * speech continues (a word-safe cut, or a voiced tail with no pause to cut at) therefore splits a sentence in two
 * ("pilot the board." + "with one team"), and the live Focus check, which reads sentence by sentence, can't match a
 * point that spans the cut. This drops that one trailing sentence mark (keeping any closing quote or bracket) so the
 * live transcript reads as one sentence across the cut. Commas and marks inside the piece are unchanged, and the
 * Stop-time final decode, which replaces the live transcript, is never touched.
 */
export function softenContinuingPieceEnd(text: string): string {
  return text.replace(/(?<![.!?])[.!?]+(["')\]]*)(\s*)$/, '$1$2');
}
