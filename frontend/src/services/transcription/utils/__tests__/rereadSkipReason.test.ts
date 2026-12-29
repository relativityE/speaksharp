import { describe, expect, it } from 'vitest';
import { FOCUS_REREAD_MAX_MS, rereadSkipReason } from '../focusDetectionPass';

const ready = { tripped: false, newerPasses: 0, predictedMs: 1500, waitingMs: 2000 };
describe('a second listen that was asked for is judged again just before it starts', () => {
  it('starts when nothing is in the way, also after one more live piece', () => {
    expect(rereadSkipReason(ready)).toBeNull();
    expect(rereadSkipReason({ ...ready, newerPasses: 1 })).toBeNull();
  });
  it.each([
    ['an extra decode already ran too long in this take', { tripped: true }, 'off_after_overrun'],
    ['two live pieces were decoded since the cut', { newerPasses: 2 }, 'stale'],
    ['the device has slowed down', { predictedMs: FOCUS_REREAD_MAX_MS + 1 }, 'too_slow'],
    ['the speech waiting would pass the live window', { waitingMs: 6600 }, 'backlog'],
  ])('does not start: %s', (_label, over, reason) => {
    expect(rereadSkipReason({ ...ready, ...over })).toBe(reason);
  });
});
