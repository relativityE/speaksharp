import { describe, expect, it } from 'vitest';
import { PRIV_CLOUD_AUDIO, PRIV_STT, PRIV_STT_DERIVED } from '../../sttConstants';
import { OPEN_MIC_MAX_WAIT_SECONDS, WORD_SAFE_SEARCH_SECONDS, openMicCut, wordSafeCutIndex } from '../wordSafeCut';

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

  it('cuts at the longest pause, not the latest one: a long word can hold a short quiet stretch, sentences sit a longer one apart', () => {
    const audio = piece({ start: 1.4, end: 1.55 });
    audio.fill(0, at(2.3), at(2.36));
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(cut).toBeGreaterThanOrEqual(at(1.4));
    expect(cut).toBeLessThan(at(1.55));
  });

  it('cuts at the later of two equally long pauses, so the fewest words wait', () => {
    const audio = piece({ start: 1.4, end: 1.5 });
    audio.fill(0, at(2.2), at(2.3));
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(cut).toBeGreaterThanOrEqual(at(2.2));
    expect(cut).toBeLessThan(at(2.3));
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

  it('only looks in its search window, so at most that much audio waits for the next decode', () => {
    const seconds = 4.5;
    const oldest = seconds - WORD_SAFE_SEARCH_SECONDS;
    // A pause just before the window is too early: the piece is decoded whole.
    expect(wordSafeCutIndex(piece({ start: oldest - 0.2, end: oldest - 0.1 }, seconds), MIN_KEEP)).toBeNull();
    const audio = piece({ start: oldest + 0.05, end: oldest + 0.15 }, seconds);
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(cut).toBeGreaterThanOrEqual(at(oldest));
    expect(audio.length - cut).toBeLessThanOrEqual(at(WORD_SAFE_SEARCH_SECONDS));
  });

  it('holds back no more than the room left under the live decode cap, so a slow device never drops what was held back', () => {
    // 6.5 s gathered leaves 1.5 s: the long pause 2.5 s before the end is passed over for the shorter one inside that room.
    const audio = piece({ start: 3.9, end: 4.1 }, 6.5);
    audio.fill(0, at(5.6), at(5.7));
    const cut = wordSafeCutIndex(audio, MIN_KEEP)!;
    expect(cut).toBeGreaterThanOrEqual(at(5.6));
    expect((audio.length - cut) / SR + 6.5).toBeLessThanOrEqual(PRIV_STT.LIVE_DECODE_CATCHUP_MAX_SECONDS);
    // At the cap there is no room left; only the last 0.3 s is searched, as it always was.
    expect(wordSafeCutIndex(piece({ start: 7.3, end: 7.5 }, 8), MIN_KEEP)).toBeNull();
    expect(wordSafeCutIndex(piece({ start: 7.75, end: 7.85 }, 8), MIN_KEEP)).not.toBeNull();
  });

  it('never cuts below the least audio a decode must hold', () => {
    const short = piece({ start: 0.05, end: 0.12 }, 0.4);
    const cut = wordSafeCutIndex(short, MIN_KEEP);
    expect(cut === null || cut >= MIN_KEEP).toBe(true);
    expect(wordSafeCutIndex(new Float32Array(0), MIN_KEEP)).toBeNull();
  });
});

describe('U08 Open Mic live cut', () => {
  it('waits while speech goes on, and cuts as soon as there is a real pause with a second of speech before it', () => {
    expect(openMicCut(piece(), MIN_KEEP)).toBe('wait');
    const cut = openMicCut(piece({ start: 1.6, end: 1.9 }), MIN_KEEP) as number;
    expect(cut).toBeGreaterThanOrEqual(at(1.6));
    expect(cut).toBeLessThan(at(1.9));
  });

  it('does not take a 60 ms quiet stretch inside a phrase for a pause while it can still wait', () => {
    const audio = piece({ start: 2.2, end: 2.26 });
    expect(wordSafeCutIndex(audio, MIN_KEEP)).not.toBeNull(); // the ordinary cut would split the phrase here
    expect(openMicCut(audio, MIN_KEEP)).toBe('wait');
  });

  it('does not decode a word or two alone, or the silence before the first word', () => {
    expect(openMicCut(piece({ start: 0.5, end: 1.9 }), MIN_KEEP)).toBe('wait');
    expect(openMicCut(piece({ start: 0, end: 2 }), MIN_KEEP)).toBe('wait');
  });

  it('never waits past its limit: it takes the ordinary cut, or decodes the piece whole', () => {
    const long = OPEN_MIC_MAX_WAIT_SECONDS + 0.1;
    expect(openMicCut(piece(undefined, long), MIN_KEEP)).toBeNull();
    const audio = piece({ start: long - 0.3, end: long - 0.24 }, long);
    expect(openMicCut(audio, MIN_KEEP)).toBe(wordSafeCutIndex(audio, MIN_KEEP));
  });

  it('decodes a piece that already ends quietly at once', () => {
    expect(openMicCut(piece({ start: 2.3, end: 2.5 }), MIN_KEEP)).toBeNull();
  });
});
