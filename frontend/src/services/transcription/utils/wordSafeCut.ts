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
 * else. It returns the index at the middle of the longest such pause, because a long word can hold a 50 ms quiet stretch
 * too and the pause between sentences is longer; of equally long ones the latest wins, so the fewest words wait. The audio
 * after the cut is kept for the next live decode, so nothing is dropped, reordered or decoded twice. A buffer that already
 * ends quietly, or that has no pause in its search window, is decoded whole. The Stop-time final decode, which replaces
 * the live text with the whole take, never uses this. Open Mic takes use `openMicCut` below.
 */

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
/**
 * How far back from the end to look, and so the most audio that can wait for the next decode: far enough to reach the
 * pause between two sentences. It shrinks to the room left under the live decode cap, because the audio held back is
 * decoded with what arrives meanwhile, and past that cap the oldest audio is dropped from the live text. It never
 * shrinks below the minimum.
 */
export const WORD_SAFE_SEARCH_SECONDS = 3;
export const WORD_SAFE_SEARCH_MIN_SECONDS = 0.3;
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
export function wordSafeCutIndex(audio: Float32Array, minKeepSamples: number, minPauseSeconds = WORD_SAFE_MIN_PAUSE_SECONDS): number | null {
  const tail = Math.min(audio.length, Math.round(SR * PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS));
  if (tail === 0) return null;
  const tailRms = rms(audio, audio.length - tail, audio.length);
  if (tailRms < PRIV_STT.LIVE_ENDPOINT_QUIET_RMS) return null; // Already a quiet cut.
  const quiet = tailRms * WORD_SAFE_PAUSE_RATIO;
  const minFrames = Math.round(minPauseSeconds / 0.01);
  const room = PRIV_STT.LIVE_DECODE_CATCHUP_MAX_SECONDS - audio.length / SR;
  const searchSeconds = Math.min(WORD_SAFE_SEARCH_SECONDS, Math.max(WORD_SAFE_SEARCH_MIN_SECONDS, room));
  const from = Math.max(minKeepSamples, audio.length - Math.round(SR * searchSeconds));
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

/** The shortest quiet stretch an Open Mic piece is cut at while it can still wait: 50 ms can fall inside a phrase ("is to | win back"). */
export const OPEN_MIC_MIN_PAUSE_SECONDS = 0.12;
/** The least speech before that pause: a word or two decoded alone is where the model invents text. */
export const OPEN_MIC_MIN_SPEECH_SECONDS = 1;
/** Past this much audio an Open Mic piece stops waiting and takes the ordinary cut, so live text is never held for long. */
export const OPEN_MIC_MAX_WAIT_SECONDS = 4;
const VOICED_FRAME_RMS = 0.01;

/** How much of `audio` is loud enough to be speech, in seconds. */
function voicedSeconds(audio: Float32Array): number {
  let frames = 0;
  for (let at = 0; at + FRAME_SAMPLES <= audio.length; at += FRAME_SAMPLES) if (rms(audio, at, at + FRAME_SAMPLES) > VOICED_FRAME_RMS) frames += 1;
  return (frames * FRAME_SAMPLES) / SR;
}

/**
 * U08: where to cut an Open Mic live piece, null to decode it whole, or 'wait' to leave the audio buffered for the next
 * check. A piece that ends mid-word made the model write words nobody said ("people complain about" + "plane about most").
 * Focus Points takes keep the ordinary cut: their markers have a time limit that waiting would eat into.
 *
 * `heardSamples` is audio at the start that was already decoded once and is held to confirm the first words. Only what
 * came after it is searched: a cut at the same pause again would "confirm" the words against the same audio.
 */
export function openMicCut(piece: Float32Array, minKeepSamples: number, heardSamples = 0): number | null | 'wait' {
  const audio = piece.subarray(heardSamples);
  const whole = (cut: number | null) => (cut === null ? null : heardSamples + cut);
  const tail = audio.subarray(Math.max(0, audio.length - Math.round(SR * PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS)));
  if (tail.length === 0 || rms(tail, 0, tail.length) < PRIV_STT.LIVE_ENDPOINT_QUIET_RMS) return null; // Already a quiet end.
  const pause = wordSafeCutIndex(audio, minKeepSamples, OPEN_MIC_MIN_PAUSE_SECONDS);
  if (pause !== null) {
    if (voicedSeconds(audio.subarray(0, pause)) >= OPEN_MIC_MIN_SPEECH_SECONDS) return whole(pause);
  }
  return audio.length < OPEN_MIC_MAX_WAIT_SECONDS * SR ? 'wait' : whole(wordSafeCutIndex(audio, minKeepSamples));
}
