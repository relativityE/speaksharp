import { PRIV_CLOUD_AUDIO, SESSION_PAUSE } from '../sttConstants';

/**
 * U08: is there speech in this live audio, judged against the room and not against one fixed loudness?
 *
 * A soft sentence is far above the room it is spoken in, but averaged with the pauses around it, it is under the loudness the
 * live gates ask for, so it was held back and then thrown away at the next pause. Each 10 ms frame is compared with the
 * quietest part of the same audio. Speech keeps dropping back to that level between words and syllables; a steady noise
 * (a fan, a hum, hiss) never rises clear of its own, however loud it is. Live text only: Stop decodes the whole take.
 */
const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const FRAME = Math.round(SR * 0.01);
/** The room's level: this share of the frames is at or below it. */
const ROOM_SHARE = 0.1;
/** A frame is speech at four times the room (12 dB above it). */
const ABOVE_ROOM = 4;
/** Least speech for a piece to be a soft sentence, not the end of a word already heard. */
const SOFT_SPEECH_SECONDS = 0.6;
/** A single word said on its own: at least this much sound, with this much quiet before and after it. */
const LONE_WORD_SECONDS = 0.15;
const LONE_WORD_QUIET_SECONDS = 0.1;

/** How much of the quiet before a lone word is given back to it. */
export const LEAD_IN_SAMPLES = Math.round(SR * 0.2);

function speechFrames(audio: Float32Array): boolean[] {
  const levels: number[] = [];
  for (let at = 0; at + FRAME <= audio.length; at += FRAME) {
    let squared = 0;
    for (let i = at; i < at + FRAME; i += 1) squared += audio[i] ** 2;
    levels.push(Math.sqrt(squared / FRAME));
  }
  const room = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * ROOM_SHARE)] ?? 0;
  const speech = Math.max(SESSION_PAUSE.SILENCE_RMS_THRESHOLD, ABOVE_ROOM * room);
  return levels.map((level) => level >= speech);
}
const seconds = (frames: readonly boolean[]): number => (frames.filter(Boolean).length * FRAME) / SR;

export const holdsSoftSpeech = (audio: Float32Array): boolean => seconds(speechFrames(audio)) >= SOFT_SPEECH_SECONDS;

/**
 * Live pieces are taken on a timer, so one can begin right at a word: its quiet went to the piece before. Without it "Um." is
 * heard as "on.", and a lone "Yes." looks like a scrap of a cut word. True when `audio` is one short sound that starts at once
 * and `before`, the audio just ahead of it, is quiet.
 */
export function needsLeadIn(audio: Float32Array, before: Float32Array): boolean {
  if (before.length < LEAD_IN_SAMPLES) return false;
  const joined = new Float32Array(before.length + audio.length);
  joined.set(before);
  joined.set(audio, before.length);
  const frames = speechFrames(joined);
  const starts = before.length / FRAME;
  const spoken = seconds(frames);
  return spoken >= LONE_WORD_SECONDS && spoken < SOFT_SPEECH_SECONDS
    && !frames.slice(0, starts).some(Boolean)
    && frames.slice(starts, starts + Math.round((LONE_WORD_QUIET_SECONDS * SR) / FRAME)).some(Boolean);
}

/** One short sound with quiet on both sides ("Yes."), so it can't be a scrap of a word that was cut. */
export function isLoneWordAudio(audio: Float32Array): boolean {
  const frames = speechFrames(audio);
  const edge = Math.round((LONE_WORD_QUIET_SECONDS * SR) / FRAME);
  return seconds(frames) >= LONE_WORD_SECONDS && !frames.slice(0, edge).some(Boolean) && !frames.slice(-edge).some(Boolean);
}
