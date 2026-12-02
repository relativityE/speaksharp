import { describe, expect, it } from 'vitest';
import { PRIV_CLOUD_AUDIO, PRIV_STT_DERIVED } from '../../sttConstants';
import { WORD_SAFE_SEARCH_SECONDS, softenContinuingPieceEnd, wordSafeCutIndex } from '../wordSafeCut';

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
    const audio = piece({ start: 2.15, end: 2.23 });
    const cut = wordSafeCutIndex(audio, MIN_KEEP);
    expect(cut).not.toBeNull();
    expect(cut!).toBeGreaterThanOrEqual(at(2.15));
    expect(cut!).toBeLessThan(at(2.23));
    expect(audio[cut!]).toBe(0);
  });

  it('decodes the piece whole when it has no clear dip (continuous speech is never held back)', () => {
    expect(wordSafeCutIndex(piece(), MIN_KEEP)).toBeNull();
    // A shallow dip (40% of the tail's energy) is not a gap between words.
    expect(wordSafeCutIndex(piece({ start: 2.15, end: 2.23, level: 0.2 }), MIN_KEEP)).toBeNull();
    // Nor is a short silent dip inside a word, like a stop consonant's 30 ms closure.
    expect(wordSafeCutIndex(piece({ start: 2.2, end: 2.23 }), MIN_KEEP)).toBeNull();
  });

  it('decodes the piece whole when it already ends quietly', () => {
    expect(wordSafeCutIndex(piece({ start: 2.2, end: 2.5 }), MIN_KEEP)).toBeNull();
  });

  it('only looks in the last 0.6 s, so at most 0.6 s of audio waits for the next decode', () => {
    // A gap 1 s before the end is too early: the piece is decoded whole.
    expect(wordSafeCutIndex(piece({ start: 1.45, end: 1.53 }), MIN_KEEP)).toBeNull();
    const audio = piece({ start: 1.92, end: 2.0 });
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(audio.length - cut).toBeLessThanOrEqual(at(WORD_SAFE_SEARCH_SECONDS));
  });

  it('never cuts below the least audio a decode must hold', () => {
    const short = piece({ start: 0.05, end: 0.12 }, 0.4);
    const cut = wordSafeCutIndex(short, MIN_KEEP);
    expect(cut === null || cut >= MIN_KEEP).toBe(true);
    expect(wordSafeCutIndex(new Float32Array(0), MIN_KEEP)).toBeNull();
  });

  it('drops only the closing sentence mark of a piece cut while speech continues', () => {
    expect(softenContinuingPieceEnd('after that we will pilot the board.')).toBe('after that we will pilot the board');
    expect(softenContinuingPieceEnd('so teammates know who to...')).toBe('so teammates know who to');
    expect(softenContinuingPieceEnd('is it ready?" ')).toBe('is it ready" ');
    expect(softenContinuingPieceEnd('First, a shared board. It assigns')).toBe('First, a shared board. It assigns');
    expect(softenContinuingPieceEnd('owner, deadline,')).toBe('owner, deadline,');
    expect(softenContinuingPieceEnd('')).toBe('');
  });
});
