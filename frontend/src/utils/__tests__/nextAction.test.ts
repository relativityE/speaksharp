import { describe, it, expect } from 'vitest';
import { flattenToFillerCounts, deriveNextActionSignal, CANONICAL_FILLER_KEYS } from '@/utils/nextAction';
import { validateNextActionSignal } from '@/contracts/nextActionSignal';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import { countedFillerTotal } from '@/utils/fillerTiers';

const fc = (o: Record<string, number>): FillerCounts => {
  const out: FillerCounts = { total: { count: 0, color: '' } } as FillerCounts;
  for (const [k, v] of Object.entries(o)) out[k] = { count: v, color: '' };
  return out;
};

describe('#1306 flattenToFillerCounts — strict flat standard-key map', () => {
  it('maps display keys to canonical tokens and drops total/custom/non-standard', () => {
    const flat = flattenToFillerCounts(fc({ um: 3, 'You Know': 2, 'I Mean': 1, myBrandName: 9, total: 6 }));
    expect(flat).toEqual({ um: 3, you_know: 2, i_mean: 1 });
    // Every produced key is in the canonical (firewall) set.
    for (const k of Object.keys(flat)) expect(CANONICAL_FILLER_KEYS as readonly string[]).toContain(k);
  });

  it('drops negative / non-finite / non-numeric counts and truncates to integers', () => {
    const flat = flattenToFillerCounts(fc({ um: -1, uh: 2.9, ah: Number.NaN }));
    expect(flat).toEqual({ uh: 2 });
  });

  it('is content-free on null/garbage input', () => {
    expect(flattenToFillerCounts(null)).toEqual({});
    expect(flattenToFillerCounts(undefined)).toEqual({});
  });
});

describe('#1306 deriveNextActionSignal — one valid, contract-conformant action', () => {
  const base = { durationSeconds: 120, wordCount: 200, wpm: 140, countedFillerTotal: 0, clarityScore: 80 };

  it('too little speech → establish baseline', () => {
    const s = deriveNextActionSignal({ ...base, wordCount: 2 });
    expect(s.reasonCode).toBe('ESTABLISH_BASELINE');
    expect(s.comparator).toBe('no_baseline');
  });

  it('R7: a high counted filler rate (4/min) no longer chooses a filler action — on track', () => {
    const s = deriveNextActionSignal({ ...base, countedFillerTotal: 8 }); // 8 / 2min = 4/min
    expect(s.reasonCode).toBe('ON_TRACK');
    expect(s.metric).toBe('none');
  });

  it('too fast (> 150 wpm) → slow down', () => {
    expect(deriveNextActionSignal({ ...base, wpm: 180 }).reasonCode).toBe('PACE_TOO_FAST');
  });

  it('too slow (< 130 wpm) → speed up', () => {
    expect(deriveNextActionSignal({ ...base, wpm: 90 }).reasonCode).toBe('PACE_TOO_SLOW');
  });

  it('within targets → maintain', () => {
    expect(deriveNextActionSignal(base).reasonCode).toBe('ON_TRACK');
  });

  it('#1306: a measured-zero filler count does NOT drive a filler-based next action', () => {
    const s = deriveNextActionSignal({ ...base, countedFillerTotal: 0 });
    expect(s.reasonCode).not.toBe('HIGH_FILLER_RATE');
    expect(s.actionCode).not.toBe('REDUCE_FILLERS');
  });

  it('every branch returns a signal that passes the strict contract validator', () => {
    const inputs = [
      { ...base, wordCount: 1 },
      { ...base, countedFillerTotal: 10 },
      { ...base, wpm: 200 },
      { ...base, wpm: 80 },
      base,
    ];
    for (const i of inputs) expect(validateNextActionSignal(deriveNextActionSignal(i)).ok).toBe(true);
  });
});

describe('#1593 UX-1 — the next action rates the same counted fillers as the headline', () => {
  // The counted total is fillerTiers.countedFillerTotal: true fillers + user words + custom words, and discourse
  // markers only when opted in — the number the headline, chips and clarity already use. The per-key map below is
  // what the session saved; only its counted total may drive the filler-rate decision.
  const minute = { durationSeconds: 60, wordCount: 200, wpm: 140, clarityScore: 80 };
  const discourseOnly = { so: 3, like: 2 }; // 5 per minute, but 0 counted unless opted in

  it('discourse markers alone, not opted in: headline 0, so the next action is not REDUCE_FILLERS', () => {
    const counted = countedFillerTotal(discourseOnly);
    expect(counted).toBe(0);
    const s = deriveNextActionSignal({ ...minute, countedFillerTotal: counted! });
    expect(s.reasonCode).not.toBe('HIGH_FILLER_RATE');
    expect(s.actionCode).not.toBe('REDUCE_FILLERS');
    expect(s.reasonCode).toBe('ON_TRACK');
  });

  it('the same markers with discourse opted in: counted 5/min, still not REDUCE_FILLERS (R7 lower bound)', () => {
    const counted = countedFillerTotal(discourseOnly, { includeDiscourseMarkers: true });
    expect(counted).toBe(5);
    const s = deriveNextActionSignal({ ...minute, countedFillerTotal: counted! });
    expect(s).toMatchObject({ reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none' });
  });

  it('true fillers still count toward the headline (um×3 = 3) but never choose the action (R7)', () => {
    const counted = countedFillerTotal({ um: 3 });
    expect(counted).toBe(3);
    const s = deriveNextActionSignal({ ...minute, countedFillerTotal: counted! });
    expect(s).toMatchObject({ reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none' });
  });

  it('a non-finite or negative counted total never fabricates a filler judgement', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -4]) {
      expect(deriveNextActionSignal({ ...minute, countedFillerTotal: bad }).reasonCode).not.toBe('HIGH_FILLER_RATE');
    }
  });
});

describe('R7 — filler counts are a lower bound, so they never choose the next action', () => {
  // The on-device model misses many real "uh"/"um" (0/11 on annotated meeting audio), so a filler count is "at
  // least N", not a measurement precise enough to coach on. Until a filler detector qualifies, pace or on-track wins.
  const base = { durationSeconds: 120, wordCount: 200, wpm: 140, clarityScore: 80 };

  it('pace in band and a high counted filler rate → on track, never a filler target', () => {
    const s = deriveNextActionSignal({ ...base, countedFillerTotal: 8 }); // 4/min, above the old 3/min trigger
    expect(s.actionCode).not.toBe('REDUCE_FILLERS');
    expect(s.metric).not.toBe('filler_rate');
    expect(s).toMatchObject({ reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none' });
  });

  it('a pace problem still wins when fillers are also high', () => {
    expect(deriveNextActionSignal({ ...base, wpm: 180, countedFillerTotal: 20 }).reasonCode).toBe('PACE_TOO_FAST');
  });

  it('no counted filler total, however large, yields a filler-based action', () => {
    for (const total of [3, 6, 60, 600]) {
      const s = deriveNextActionSignal({ ...base, durationSeconds: 60, countedFillerTotal: total });
      expect(s.metric).not.toBe('filler_rate');
      expect(s.reasonCode).not.toBe('HIGH_FILLER_RATE');
    }
  });
});
