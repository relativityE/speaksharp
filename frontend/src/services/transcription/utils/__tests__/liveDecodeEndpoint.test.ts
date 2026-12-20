import { describe, expect, it } from 'vitest';
import { shouldWaitForLiveDecodeEndpoint } from '../liveDecodeEndpoint';

const frame = (size: number, amplitude: number) => new Float32Array(size).fill(amplitude);

describe('shouldWaitForLiveDecodeEndpoint', () => {
  it('waits on a voiced tail without mutating any samples', () => {
    const audio = frame(18000, 0.15);
    audio.fill(0, 17200);
    expect(shouldWaitForLiveDecodeEndpoint(audio)).toBe(true);
    expect(audio[17199]).toBeCloseTo(0.15);
    expect(audio[17200]).toBe(0);
  });

  it('releases when the trailing quiet interval spans enough samples', () => {
    const audio = frame(18000, 0.2);
    audio.fill(0, audio.length - 1920);
    expect(shouldWaitForLiveDecodeEndpoint(audio)).toBe(false);
  });

  it('releases continuous speech and catch-up audio at the bound', () => {
    expect(shouldWaitForLiveDecodeEndpoint(frame(35999, 0.2))).toBe(true);
    expect(shouldWaitForLiveDecodeEndpoint(frame(36000, 0.2))).toBe(false);
    expect(shouldWaitForLiveDecodeEndpoint(frame(96000, 0.2))).toBe(false);
  });
});
