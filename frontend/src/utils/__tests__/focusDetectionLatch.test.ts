import { describe, it, expect } from 'vitest';
import { deriveFocusCoverage, latchDetectionCoverage, markCoveredTokens, mergeDetectionLatch, type FocusCoverageRow } from '../focusCoverage';

const POINTS = [
  'Updates get lost across scattered tools.',
  'A shared board assigns an owner and deadline.',
  'Pilot the board with one team for two weeks.',
  'Measure missed deadlines and time spent on status requests.',
];
// The committed live text at the J3.b failing offset (8.64): the cut at 18.37 s garbled "one" and its full stop split point 3.
const LIVE = 'Here is our plan for a better weekly handoff. First, updates get lost across scattered tools. People cannot tell which changes matter. Second, a shared board assigns an owner and deadline to every task, so teammates know who to contact for help. After that we will pilot the board with water. team before anyone else uses it.';
const DETECTION = 'After that we will pilot the board with one team before anyone else uses it.';

describe('J3.b overlap marker pass: the detection latch raises markers and nothing else', () => {
  it('the committed text alone leaves point 3 unmarked (the defect)', () => {
    const cov = deriveFocusCoverage(POINTS, LIVE, 20, new Map(), false);
    expect(cov.rows.map((r) => r.status)).toEqual(['covered', 'covered', 'missing', 'missing']);
  });

  it('the detection text marks point 3 with status only: no quote, no time; point 4 stays unmarked', () => {
    const latch = new Map<number, FocusCoverageRow>();
    expect(latchDetectionCoverage(POINTS, [DETECTION], 0, latch)).toBe(1);
    expect([...latch.keys()]).toEqual([2]);
    expect(latch.get(2)).toMatchObject({ status: 'partial', quote: null, coveredAtSec: null });
    const merged = mergeDetectionLatch(new Map(), latch);
    const cov = deriveFocusCoverage(POINTS, LIVE, 20, merged, false);
    expect(cov.rows.map((r) => r.status)).toEqual(['covered', 'covered', 'partial', 'missing']);
    // Nothing from the detection text can be highlighted or quoted: the only quotes come from the visible text.
    for (const q of cov.coveredQuotes) expect(LIVE).toContain(q);
    expect(cov.coveredQuotes.join(' ')).not.toContain('one team');
    const tokens = LIVE.split(' ').map((text) => ({ text }));
    expect(markCoveredTokens(tokens as never, cov.coveredQuotes).map((t: { text: string }) => t.text).join(' ')).toBe(LIVE);
  });

  it('consumes each text once and never lowers a status', () => {
    const latch = new Map<number, FocusCoverageRow>();
    let consumed = latchDetectionCoverage(POINTS, [DETECTION, 'pilot the board with one team for two weeks'], 0, latch);
    expect(latch.get(2)?.status).toBe('covered');
    consumed = latchDetectionCoverage(POINTS, [DETECTION, 'pilot the board with one team for two weeks', 'nothing relevant here'], consumed, latch);
    expect(consumed).toBe(3);
    expect(latch.get(2)?.status).toBe('covered');
  });

  it('only a strictly stronger detection status overrides the transcript latch', () => {
    const transcriptRow: FocusCoverageRow = { label: POINTS[2], status: 'covered', covered: true, coveredAtSec: 18, quote: 'pilot the board' };
    const detectionRow: FocusCoverageRow = { label: POINTS[2], status: 'partial', covered: true, coveredAtSec: null, quote: null };
    const merged = mergeDetectionLatch(new Map([[2, transcriptRow]]), new Map([[2, detectionRow]]));
    expect(merged.get(2)).toBe(transcriptRow);
  });

  it('contract: a strictly stronger latched row comes back by reference, so the rail can keep detection rows out of the transcript latch', () => {
    const latch = new Map<number, FocusCoverageRow>();
    latchDetectionCoverage(POINTS, [DETECTION], 0, latch);
    const merged = mergeDetectionLatch(new Map(), latch);
    const cov = deriveFocusCoverage(POINTS, LIVE, 20, merged, false);
    // Point 3: the transcript alone is missing, so the detection row wins and is the same object.
    expect(cov.rows[2]).toBe(latch.get(2));
    // The rail's guard (SessionOverhaulView): copy into the transcript latch only rows that are not detection rows.
    const coveredLatch = new Map<number, FocusCoverageRow>();
    cov.rows.forEach((row, index) => { if (row.status !== 'missing' && latch.get(index) !== row) coveredLatch.set(index, row); });
    expect([...coveredLatch.keys()]).toEqual([0, 1]);
    expect([...coveredLatch.values()].every((r) => r.quote !== null)).toBe(true);
  });

  it('contract: an equal or weaker latched row is not returned, so a transcript row with its quote wins a tie', () => {
    const tie: FocusCoverageRow = { label: POINTS[0], status: 'covered', covered: true, coveredAtSec: null, quote: null };
    const cov = deriveFocusCoverage(POINTS, LIVE, 20, new Map([[0, tie]]), false);
    expect(cov.rows[0]).not.toBe(tie);
    expect(cov.rows[0].quote).not.toBeNull();
  });

  it('no detection for a point whose phrase is absent (the negative recording)', () => {
    const latch = new Map<number, FocusCoverageRow>();
    latchDetectionCoverage(POINTS, ['Here is our plan for a better weekly handoff. People cannot tell which changes matter.', 'So teammates know who to contact for help. Thanks for listening.'], 0, latch);
    expect(latch.size).toBe(0);
  });
});
