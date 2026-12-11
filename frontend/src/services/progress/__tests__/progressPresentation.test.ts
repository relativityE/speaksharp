import { describe, it, expect } from 'vitest';
import { deriveNextActionSignal } from '@/utils/nextAction';
import { renderNextActionCopy } from '@/contracts/nextActionSignal';
import {
    describeDirection,
    buildTakeaways,
    takeawaysWithinLimits,
    MEANINGFUL_MOVEMENT_POINTS,
    PRACTICE_THIS_NEXT_LABEL,
} from '../progressPresentation';
import { buildProgressEvaluation, type SessionEvidence, type ProgressEvaluation } from '../buildProgressEvaluation';

/**
 * #1045 PR-C — the presentation layer is a Level-1 user-trust surface. These tests pin what must NEVER
 * appear (grades, rankings, absolute scores, fabricated positives) as hard as what must.
 */

const BASE: SessionEvidence = {
    sessionId: 's1', userId: 'u1', status: 'completed',
    durationSeconds: 120, wordCount: 300, hasTranscript: true,
    fillerCount: 6, errorMarkerCount: 0, wpm: 140,
    engine: 'private', engineVersion: 'v2', modelName: 'whisper-base.en',
    attributionStatus: 'verified',
    practiceMode: 'freeform',
};
const mk = (over: Partial<SessionEvidence> = {}) => buildProgressEvaluation({ ...BASE, ...over });
/** Force an exact unrounded clarity value so direction arithmetic is deterministic. */
const withClarity = (e: ProgressEvaluation, clarityRaw: number): ProgressEvaluation => ({ ...e, clarityRaw });

describe('#1045 describeDirection — neutral, non-evaluative movement (§6)', () => {
    it('the first eligible session establishes a baseline, never a fabricated zero', () => {
        const r = describeDirection(mk(), null);
        expect(r.direction).toBe('baseline');
        expect(r.deltaPoints).toBeNull();
        expect(r.text).toContain('Baseline established');
        expect(r.text).not.toMatch(/0%|0 points/);
    });

    it('improvement reads as movement, not praise', () => {
        const r = describeDirection(withClarity(mk(), 84), withClarity(mk({ sessionId: 's0' }), 80));
        expect(r.direction).toBe('improved');
        expect(r.deltaPercent).toBe(5);
        // G18: the MOVE, in the unit the app already prints for clarity — not a percent of the previous score.
        expect(r.text).toBe('Clearer than your previous comparable session: 80% → 84%.');
        expect(r.text).not.toMatch(/great|excellent|good|well done|better than/i);
    });

    it('decline reads as movement, not blame', () => {
        const r = describeDirection(withClarity(mk(), 76), withClarity(mk({ sessionId: 's0' }), 80));
        expect(r.direction).toBe('declined');
        expect(r.deltaPercent).toBe(-5);
        expect(r.text).toBe('Less clear than your previous comparable session: 80% → 76%.');
        expect(r.text).not.toMatch(/worse|poor|bad|failed|declining/i);
    });

    it('movement below the product policy is honest, not inflated', () => {
        const r = describeDirection(withClarity(mk(), 81.4), withClarity(mk({ sessionId: 's0' }), 80));
        expect(r.direction).toBe('below_policy');
        // G18: a real comparison the copy declines to celebrate — both scores shown, no improvement claim.
        expect(r.text).toBe('Holding steady since your previous comparable session: 80% → 81%.');
        expect(r.text).not.toMatch(/improv|clearer/i);
        // the sub-point evidence is still carried, it is simply not SHOWN as movement
        expect(r.deltaPoints).toBeCloseTo(1.4, 10);
    });

    it('the meaningful threshold is product policy, applied at the boundary', () => {
        expect(MEANINGFUL_MOVEMENT_POINTS).toBe(3);
        const justUnder = describeDirection(withClarity(mk(), 82.9), withClarity(mk({ sessionId: 's0' }), 80));
        const atThreshold = describeDirection(withClarity(mk(), 83), withClarity(mk({ sessionId: 's0' }), 80));
        expect(justUnder.direction).toBe('below_policy');
        expect(atThreshold.direction).toBe('improved');
    });

    it('arithmetic uses unrounded values; only the display is rounded', () => {
        const r = describeDirection(withClarity(mk(), 84.4), withClarity(mk({ sessionId: 's0' }), 80.1));
        expect(r.deltaPoints).toBeCloseTo(4.3, 10);  // full precision retained
        expect(r.deltaPercent).toBeCloseTo(5.36828963795257, 10);
        expect(r.text).toBe('Clearer than your previous comparable session: 80% → 84%.'); // scores rounded for display only
    });

    it('a cohort change restarts the comparison instead of showing a false jump', () => {
        const prev = withClarity(mk({ sessionId: 's0', engine: 'native' }), 60);
        const r = describeDirection(withClarity(mk(), 90), prev);
        expect(r.direction).toBe('unavailable');
        expect(r.reason).toBe('new_cohort');
        expect(r.text).toContain('comparison restarted');
        expect(r.deltaPoints).toBeNull(); // no cross-cohort number is ever computed
    });

    it('fails closed against an INELIGIBLE baseline — never compares to a session that cannot count', () => {
        const ineligibleBaseline = { ...withClarity(mk({ sessionId: 's0' }), 80), eligible: false };
        const r = describeDirection(withClarity(mk(), 90), ineligibleBaseline);
        expect(r.direction).toBe('baseline'); // treated as "no valid comparison yet", never a false jump
        expect(r.deltaPoints).toBeNull();
    });

    it('an ineligible session shows the honest unavailable state', () => {
        const r = describeDirection(mk({ wordCount: 10 }), withClarity(mk({ sessionId: 's0' }), 80));
        expect(r.direction).toBe('unavailable');
        expect(r.reason).toBe('not_eligible');
        expect(r.text).toBe('Not enough comparable data yet');
    });

    // G18 (Designer + PM 2026-09-20): the displayed unit is the SCORE the rest of the app prints (`96%`),
    // never a percent of the previous score. A relative percent beside a row reading `96%` was two different
    // percents for one metric, and it put the display in a different unit from the 3-point rule.
    it('displays the two scores, never a percent-of-previous', () => {
        const r = describeDirection(withClarity(mk(), 81), withClarity(mk({ sessionId: 's0' }), 80));
        const clean = describeDirection(withClarity(mk(), 88), withClarity(mk({ sessionId: 's0' }), 80));
        expect(clean.text).toBe('Clearer than your previous comparable session: 80% → 88%.');
        expect(clean.text).not.toMatch(/10\.0%/);
        // The relative value is retained as inspectable evidence, but is not displayed.
        expect(clean.deltaPercent).toBeCloseTo(10, 10);
        expect(r.direction).toBe('below_policy');
    });

    it('a ZERO reference baseline yields a neutral, no-defensible-change state (never improved/declined)', () => {
        // A large raw movement against a zero clear-delivery reference has no defensible percentage.
        const r = describeDirection(withClarity(mk(), 40), withClarity(mk({ sessionId: 's0' }), 0));
        expect(r.direction).not.toBe('improved');
        expect(r.direction).not.toBe('declined');
        expect(r.direction).toBe('below_policy');
        expect(r.deltaPercent).toBeNull();
        expect(r.deltaPoints).toBe(40); // raw points retained
        expect(r.text).toMatch(/no defensible change/i);
        expect(r.text).not.toMatch(/improved|declined|\d+%/i);
    });

    it('NEVER emits a grade, ranking, percentile or absolute score', () => {
        const samples = [
            describeDirection(mk(), null),
            describeDirection(withClarity(mk(), 90), withClarity(mk({ sessionId: 's0' }), 70)),
            describeDirection(withClarity(mk(), 50), withClarity(mk({ sessionId: 's0' }), 70)),
            describeDirection(mk({ wordCount: 5 }), null),
        ];
        for (const s of samples) {
            expect(s.text).not.toMatch(/score|grade|rank|percentile|out of \d|\/10|\/100|top \d|better than/i);
        }
    });
});

describe('#1045 buildTakeaways — exactly two, one of them the action (§7)', () => {
    it('uses the canonical label "Practice this next"', () => {
        expect(PRACTICE_THIS_NEXT_LABEL).toBe('Practice this next');
        expect(PRACTICE_THIS_NEXT_LABEL).not.toMatch(/^Try/);
    });

    it('always yields exactly two takeaways plus a structured target', () => {
        const t = buildTakeaways(mk(), null);
        expect(t.whatWorked.length).toBeGreaterThan(0);
        expect(t.practiceThisNext.length).toBeGreaterThan(0);
        expect(t.target).toMatchObject({
            metric: expect.any(String), direction: expect.any(String),
            targetValue: expect.any(Number), units: expect.any(String),
        });
    });

    it('respects the word limits — 6 and 8 — for every branch', () => {
        const cases = [
            mk(),
            mk({ fillerCount: 60 }),           // high filler
            mk({ wpm: 210 }),                  // too fast
            mk({ wpm: 60 }),                   // too slow
            mk({ fillerCount: 1, wpm: 140 }),  // clean
        ];
        for (const c of cases) {
            const t = buildTakeaways(c, null);
            expect(takeawaysWithinLimits(t), `${t.whatWorked} / ${t.practiceThisNext}`).toBe(true);
        }
    });

    it('the action is measurable — names a metric, a direction and a value', () => {
        const t = buildTakeaways(mk({ wpm: 210 }), null);
        expect(t.target.metric).toBe('pace');
        expect(t.target.direction).toBe('decrease');
        expect(t.target.targetValue).toBeGreaterThan(0);
        expect(t.target.units).toBeTruthy();
    });

    it('NEVER fabricates a positive when nothing improved — falls back to a NEUTRAL MEASURED fact', () => {
        // every metric poor: high filler, too fast, and worse than previous
        const current = withClarity(mk({ fillerCount: 90, wpm: 220 }), 40);
        const previous = withClarity(mk({ sessionId: 's0' }), 80);
        const t = buildTakeaways(current, previous);
        // a measured fact about the session, not praise and not participation/completion (§7c).
        expect(t.whatWorked).toMatch(/^At least \d+ filler words$|Pace measured this session/);
        expect(t.whatWorked).not.toMatch(/great|excellent|improv|better|nice|well/i);
        expect(t.whatWorked).not.toMatch(/recorded|saved|finished|completed|showed up|full session/i);
        expect(takeawaysWithinLimits(t)).toBe(true);
    });

    it('recognises a genuine improvement over the previous comparable session', () => {
        const t = buildTakeaways(withClarity(mk(), 88), withClarity(mk({ sessionId: 's0' }), 80));
        expect(t.whatWorked).toBe('Clearer than your previous comparable session');
    });

    it('is deterministic — no AI, no randomness', () => {
        expect(buildTakeaways(mk(), null)).toEqual(buildTakeaways(mk(), null));
    });

    it('takeaway copy never claims overall speaking ability', () => {
        for (const c of [mk(), mk({ fillerCount: 90, wpm: 220 }), mk({ wpm: 60 })]) {
            const t = buildTakeaways(c, null);
            for (const s of [t.whatWorked, t.practiceThisNext]) {
                expect(s).not.toMatch(/speaker|speaking ability|overall|score|grade|rank/i);
            }
        }
    });
});

describe('#1045 buildTakeaways — "clearer than last" clears the same gates as direction (review batch 2)', () => {
    const cur = (clarityRaw: number, over: Partial<SessionEvidence> = {}) => withClarity(mk(over), clarityRaw);

    it('a SUB-threshold gain over the previous session is NOT claimed as improvement', () => {
        // +2 points, below the 3-point meaningful-movement policy.
        const t = buildTakeaways(cur(92), cur(90, { sessionId: 's0' }));
        expect(t.whatWorked).not.toMatch(/^Clearer than/);
    });

    it('a threshold-meeting gain in the SAME cohort IS claimed', () => {
        const t = buildTakeaways(cur(94, { fillerCount: 30 }), cur(90, { sessionId: 's0', fillerCount: 30 }));
        expect(t.whatWorked).toBe('Clearer than your previous comparable session');
    });

    it('a large gain against a DIFFERENT cohort is NOT claimed (setup changed)', () => {
        const previous = cur(80, { sessionId: 's0', modelName: 'other-model' });
        const t = buildTakeaways(cur(95, { fillerCount: 30 }), previous);
        expect(t.whatWorked).not.toMatch(/^Clearer than/);
    });

    it('an INELIGIBLE previous session is never used as the comparison', () => {
        const previous = { ...cur(80, { sessionId: 's0' }), eligible: false } as ProgressEvaluation;
        const t = buildTakeaways(cur(95, { fillerCount: 30 }), previous);
        expect(t.whatWorked).not.toMatch(/^Clearer than/);
    });
});

describe('pace practice carries the displayed cue into the next take', () => {
    it.each([
        [160, 6, 'SLOW_DOWN', 'decrease', 150],
        [120, 6, 'SPEED_UP', 'increase', 130],
        [160, 60, 'SLOW_DOWN', 'decrease', 150],
    ] as const)('the %i wpm cue matches the stored Progress target (fillers %i)', (wpm, fillerCount, action, direction, targetValue) => {
        const evaluation = mk({ wpm, fillerCount });
        const cue = deriveNextActionSignal({ durationSeconds: 120, wordCount: 300, wpm, countedFillerTotal: fillerCount });
        expect(cue.actionCode).toBe(action);
        const takeaway = buildTakeaways(evaluation, null);
        expect(takeaway.target).toEqual({ metric:'pace', direction, targetValue, units:'words per minute' });
        expect(renderNextActionCopy(cue).body).toBe(takeaway.practiceThisNext);
        expect(takeawaysWithinLimits(takeaway)).toBe(true);
    });
    it.each([130, 150])('does not prescribe a pace change at %i wpm', (wpm) => {
        const cue = deriveNextActionSignal({ durationSeconds: 120, wordCount: 300, wpm, countedFillerTotal: 0 });
        expect(cue.actionCode).toBe('MAINTAIN');
        expect(buildTakeaways(mk({ wpm }), null).target.metric).not.toBe('pace');
    });
});

describe('R7 — a filler count is a lower bound, so Progress never coaches or praises on it', () => {
    // The on-device model misses many real "uh"/"um", so the saved count is "at least N". A filler target or a
    // "very few fillers" claim would be built on a number the product cannot measure reliably for real voices.
    it('pace in range and many counted fillers → the action is NOT a filler target', () => {
        const t = buildTakeaways(mk({ fillerCount: 60, wpm: 140 }), null);
        expect(t.target.metric).not.toBe('filler_rate');
        expect(t.practiceThisNext).not.toMatch(/filler/i);
    });

    it('out-of-range pace with many fillers → pace still wins', () => {
        const t = buildTakeaways(mk({ fillerCount: 60, wpm: 210 }), null);
        expect(t.target.metric).toBe('pace');
    });

    it('a low counted filler total is never praised as "very few filler words"', () => {
        const t = buildTakeaways(mk({ fillerCount: 0, wpm: 60 }), null);
        expect(t.whatWorked).not.toMatch(/very few filler/i);
    });

    it('the neutral measured fallback states the count as a lower bound', () => {
        const current = withClarity(mk({ fillerCount: 9, wpm: 220 }), 40);
        const previous = withClarity(mk({ sessionId: 's0' }), 80);
        const t = buildTakeaways(current, previous);
        expect(t.whatWorked).toBe('At least 9 filler words');
    });
});
