import { describe, expect, it } from 'vitest';
import { PRIV_CLOUD_AUDIO, PRIV_STT_DERIVED } from '../../sttConstants';
import { WORD_SAFE_SEARCH_SECONDS, wordSafeCutIndex } from '../wordSafeCut';

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const MIN_KEEP = PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES;
const at = (seconds: number) => Math.round(seconds * SR);

/** 2.5 s of steady "speech" with an optional low stretch [gapStart, gapEnd) in seconds from the start. */
const piece = (gap?: { start: number; end: number; level?: number }, seconds = 2.5, level = 0.5) => {
  const audio = new Float32Array(at(seconds)).fill(level);
  if (gap) audio.fill(gap.level ?? 0, at(gap.start), at(gap.end));
  return audio;
};

describe('J3.b word-safe live cut', () => {
  it('cuts inside the gap between two words near the end of a voiced piece', () => {
    const audio = piece({ start: 2.3, end: 2.38 });
    const cut = wordSafeCutIndex(audio, MIN_KEEP);
    expect(cut).not.toBeNull();
    expect(cut!).toBeGreaterThanOrEqual(at(2.3));
    expect(cut!).toBeLessThan(at(2.38));
    expect(audio[cut!]).toBe(0);
  });

  it('cuts at the latest pause when there are two, so the fewest words wait', () => {
    const audio = piece({ start: 2.22, end: 2.32 });
    audio.fill(0, at(2.38), at(2.44));
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(cut).toBeGreaterThanOrEqual(at(2.38));
    expect(cut).toBeLessThan(at(2.44));
  });

  it('decodes the piece whole when it has no clear dip (continuous speech is never held back)', () => {
    expect(wordSafeCutIndex(piece(), MIN_KEEP)).toBeNull();
    // A shallow dip (40% of the tail's energy) is not a gap between words.
    expect(wordSafeCutIndex(piece({ start: 2.3, end: 2.38, level: 0.2 }), MIN_KEEP)).toBeNull();
    // Nor is a short silent dip inside a word, like a stop consonant's 30 ms closure.
    expect(wordSafeCutIndex(piece({ start: 2.3, end: 2.33 }), MIN_KEEP)).toBeNull();
  });

  it('decodes the piece whole when it already ends quietly', () => {
    expect(wordSafeCutIndex(piece({ start: 2.2, end: 2.5 }), MIN_KEEP)).toBeNull();
  });

  it('only looks in the last 0.3 s, so at most 0.3 s of audio waits for the next decode', () => {
    // A gap 0.5 s before the end is too early: the piece is decoded whole.
    expect(wordSafeCutIndex(piece({ start: 1.92, end: 2.0 }), MIN_KEEP)).toBeNull();
    const audio = piece({ start: 2.21, end: 2.29 });
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(audio.length - cut).toBeLessThanOrEqual(at(WORD_SAFE_SEARCH_SECONDS));
  });

  it('never cuts below the least audio a decode must hold', () => {
    const short = piece({ start: 0.05, end: 0.12 }, 0.4);
    const cut = wordSafeCutIndex(short, MIN_KEEP);
    expect(cut === null || cut >= MIN_KEEP).toBe(true);
    expect(wordSafeCutIndex(new Float32Array(0), MIN_KEEP)).toBeNull();
  });
});
