// @vitest-environment node
/**
 * J3.a's number check through the parts that judge a real run: the plan's checkpoint steps, the journey's own stop and row writers, the reviewed
 * receipt contract, the nightly scorer and the published check. Only the browser is a fake: it writes the journey's rows in the journey's own order.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { J3A_STOPS_BEFORE_NUMERIC, automatedEvaluation, requiredAutomatedRows, type ReceiptRow } from '../live/helpers/rwtAcceptance';
import { CheckpointReached, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';
import { SHORT_TAKE_ROW } from '../live/helpers/repeatMetricWording';
import { NUMERIC_NOT_COMPARABLE_META, numericComparisonRow, numericHoldReason, numericNotComparable, type NumericResult, type RepeatEligibility } from '../live/helpers/rwtHarnessParity';

const load = createRequire(import.meta.url), NIGHTLY = '../../tools/cloud-test/nightly/';
const { checkpointSteps } = load(`${NIGHTLY}checkpoint-steps.cjs`);
const { selectionRecord } = load(`${NIGHTLY}nightly-plan.cjs`);
const { REQUIRED } = load(`${NIGHTLY}schedule-node-contract.cjs`);
const { selectionCatalog, SELECTION_PLAN: { rowsForLeg } } = load(`${NIGHTLY}receipt-subtests.cjs`);
const { DISPATCHES } = load(`${NIGHTLY}regression-sequence.cjs`);
const { scoreDispatch } = load(`${NIGHTLY}regression-run.cjs`);
const { dispatchChecks, publishedChecks, readChecks } = load(`${NIGHTLY}planned-checks.cjs`);

const SHA = 'b'.repeat(40), SUITE = 'focus-points-session', NUMERIC = 'saved and displayed comparison numbers match', RECEIVED = 'journey telemetry received';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const contract = requiredAutomatedRows(SUITE)!;
const LATE = ['take after switching products is clean', 'switching products downloads no model again', 'Open Mic take kept out of Focus', 'Focus New Set', 'Focus Edit', 'Focus Edit cancel keeps the set', SHORT_TAKE_ROW];
const FINAL = [...contract.required, 'run-owned cleanup'];
const EARLY = contract.product.filter((s) => !LATE.includes(s) && !FINAL.includes(s));

const yes: RepeatEligibility = { state: 'observed', eligible: true, exclusionReasons: [] };
const no: RepeatEligibility = { state: 'observed', eligible: false, exclusionReasons: ['no_clarity_evidence'] };
interface Pair { first: RepeatEligibility; repeat: RepeatEligibility; bound: number | null; result: NumericResult | null }
const PASS: Pair = { first: yes, repeat: yes, bound: 1, result: { result: 'PASS', facts: { reason: 'persisted-original-to-linked-repeat-values-match' } } };
interface Written { suite: string; release: string; meta: Record<string, string | number | boolean | null>; rows: ReceiptRow[]; readback: unknown; testStatus: string }

/** J3.a's receipt for one saved pair under `steps`, written by the journey's own helpers. */
function journey(pair: Pair, steps = ''): Written {
    const rows: ReceiptRow[] = [], meta: Written['meta'] = { fixtureKind: 'synthetic', runScope: 'full-gate', numericEntered: false };
    const receipt = { rows, meta, row: (step: string, verdict: ReceiptRow['verdict'], detail: string, evidence?: ReceiptRow['evidence']) => { rows.push({ step, verdict, detail, ...(evidence ? { evidence } : {}) }); } };
    const write = (names: readonly string[]) => names.forEach((step) => receipt.row(step, step === RECEIVED ? 'HOLD' : 'PASS', 'observed'));
    try {
        write(EARLY);
        for (const stop of J3A_STOPS_BEFORE_NUMERIC) stopAtCheckpoint(receipt, stop, steps);
        meta.numericEntered = true;
        const held = numericHoldReason(pair);
        const result = numericNotComparable(pair) && pair.result === null ? null : held ? { result: 'NOT RUN' as const, facts: { reason: held } } : pair.result;
        const why = numericNotComparable({ ...pair, result });
        if (why) meta[NUMERIC_NOT_COMPARABLE_META] = why;
        else numericComparisonRow(receipt as never, result, pair.repeat, 42_000);
        stopAtCheckpoint(receipt, 'Open Mic take, then a Focus take right after the product switch', steps);
        write(LATE);
    } catch (error) { if (!(error instanceof CheckpointReached)) throw error; }
    write(FINAL);
    // The one question for a person, always written and scored apart from the leg.
    receipt.row('human: Focus coaching helps cover the chosen points', 'HUMAN', 'named human', { observationId: 'focus_coaching_covers_points', runbookRow: 'Product 2 row 5', passCriterion: 'c', recorded: 'pending' });
    return { suite: SUITE, release: SHA, meta, rows, readback: { journeys: [{ journeyId: 'j', stages: ['x'] }], reportedJourneyIds: [], missingBindings: [] }, testStatus: 'passed' };
}

/** The receipt contract's errors, the leg's verdict and the published number check. */
function judge(receipt: Written) {
    const text = JSON.stringify(receipt);
    const readback = { suite: SUITE, release: SHA, journeys: [{ journeyId: 'j', stages: ['x'], verdict: 'QUALIFIED' }], missingBindings: [] };
    const automated = automatedEvaluation(receipt, readback);
    const files = new Map([[`${SUITE}.receipt.json`, text], [`${SUITE}.readback-verdicts.json`, JSON.stringify(readback)],
        [`${SUITE}.automated.json`, JSON.stringify({ ...automated, receiptSha256: sha(text), readbackSha256: sha(JSON.stringify(readback)) })]]);
    const score = scoreDispatch(DISPATCHES.find((d: { id: string }) => d.id === 'J3.a'), files, SHA);
    const checks = readChecks('J3.a', publishedChecks(dispatchChecks({ dispatchId: 'J3.a', suites: score.suites })))['J3.a'] as Array<{ result: string; reason?: string }>;
    const check = (row: string) => { const c = checks[rowsForLeg('J3.a').findIndex((r: string) => r.endsWith(`:${row}`))]; return c.reason ? `${c.result} ${c.reason}` : c.result; };
    return { errors: automated.errors, leg: score.legs.get('J3.a').outcome as string, check };
}
const seen = (receipt: Written) => { const j = judge(receipt); return [j.errors.filter((e) => e.includes(NUMERIC)).length, j.leg, j.check('same-target-numeric')]; };
const edited = (r: Written, edit: (rows: ReceiptRow[]) => ReceiptRow[], meta = {}): Written => ({ ...r, rows: edit(r.rows), meta: { ...r.meta, ...meta } });
const stepsFor = (...rows: string[]): string => {
    const ids = rows.map((row) => `J3.a::${selectionCatalog().catalog.legs['J3.a'].tests.find((t: string) => t.endsWith(`:${row}`)).split('::').pop()}`);
    const made = selectionRecord({ binding: { state: 'MATCH', servedSha: SHA }, checkoutSha: 'c'.repeat(40), input: { runId: '9', attempt: 1, request: { mode: 'custom', ids }, authorized: [...REQUIRED] } });
    expect(made.state).toBe('PLANNED');
    return JSON.stringify(checkpointSteps(made.plan, 'J3.a'));
};

describe('J3.a\'s number check, from the journey to the published result', () => {
    it('a whole run: matching numbers pass, wrong ones fail the leg', () => {
        expect(judge(journey(PASS)).errors).toEqual([]);
        expect(seen(journey(PASS))).toEqual([0, 'PASS', 'PASS']);
        expect(seen(journey({ ...PASS, result: { result: 'FAIL', facts: { reason: 'values-shown-across-filler-methods' } } }))).toEqual([0, 'FAIL', 'FAIL check-failed']);
    });
    it('a pair proven not comparable leaves the leg alone and its check not proven, by name', () => {
        for (const [pair, reason] of [[{ ...PASS, first: no, result: null }, 'first-take-not-comparable'], [{ ...PASS, repeat: no, bound: 0, result: null }, 'repeat-not-comparable'],
            [{ ...PASS, result: { result: 'NOT RUN', facts: { reason: 'filler-methods-differ' } } }, 'filler-methods-differ']] as Array<[Pair, string]>) {
            expect(judge(journey(pair)).errors).toEqual([]);
            expect(seen(journey(pair))).toEqual([0, 'PASS', `NOT_PROVEN ${reason}`]);
        }
    });
    it('CASUALTY: an eligible pair that is unlinked, unread or unavailable holds the leg', () => {
        for (const pair of [{ ...PASS, bound: 0 }, { ...PASS, bound: null }, { ...PASS, bound: 2 }, { ...PASS, first: { state: 'unread' } }, { ...PASS, repeat: { state: 'contradictory' } }, { ...PASS, first: { state: 'absent' } },
            { ...PASS, result: null }, { ...PASS, result: { result: 'NOT RUN', facts: { reason: 'source-comparison-evidence-unavailable' } } }] as Pair[]) {
            expect([pair, seen(journey(pair))]).toEqual([pair, [0, 'HOLD', 'NOT_PROVEN check-held']]);
        }
    });
    it('CASUALTY: a whole run with the row missing, doubled, or beside a reason is refused and holds the leg', () => {
        const drop = (rows: ReceiptRow[]) => rows.filter((r) => r.step !== NUMERIC), twice = (rows: ReceiptRow[]) => [...rows, rows.find((r) => r.step === NUMERIC)!];
        expect(seen(edited(journey(PASS), drop))).toEqual([1, 'HOLD', 'NOT_PROVEN row-not-recorded']);
        expect(seen(edited(journey(PASS), twice))).toEqual([1, 'HOLD', 'NOT_PROVEN row-recorded-more-than-once']);
        expect(seen(edited(journey(PASS), (r) => r, { numericNotComparable: 'repeat-not-comparable' }))).toEqual([1, 'HOLD', 'PASS']);
        for (const planted of ['repeat-not-linked', 'planted']) expect(seen(edited(journey(PASS), drop, { numericNotComparable: planted }))).toEqual([1, 'HOLD', 'NOT_PROVEN row-not-recorded']);
        // A whole run that claims a stop it never made still owes the row: its later rows are there.
        expect(seen(edited(journey(PASS), drop, { numericEntered: false, checkpointStoppedBefore: J3A_STOPS_BEFORE_NUMERIC[2] }))).toEqual([1, 'HOLD', 'NOT_PROVEN row-not-recorded']);
    });
    it('a selected coaching and repeat run that stops first keeps both results and gets no credit for the numbers', () => {
        const receipt = journey(PASS, stepsFor('grounded-coaching', 'same-target-repeat')), j = judge(receipt);
        expect(J3A_STOPS_BEFORE_NUMERIC).toContain(receipt.meta.checkpointStoppedBefore);
        expect([j.check('grounded-coaching'), j.check('same-target-repeat'), ...seen(receipt)]).toEqual(['PASS', 'PASS', 0, 'HOLD', 'NOT_PROVEN row-not-recorded']);
    });
    it('a selected number check waits for its own result: it stops right after the row, and a reason runs the whole journey', () => {
        const steps = stepsFor('same-target-numeric'), compared = journey(PASS, steps), not = journey({ ...PASS, first: no, result: null }, steps);
        expect([compared.meta.checkpointStoppedBefore, ...seen(compared)]).toEqual(['Open Mic take, then a Focus take right after the product switch', 0, 'HOLD', 'PASS']);
        expect([not.meta.checkpointStoppedBefore, ...seen(not)]).toEqual([undefined, 0, 'PASS', 'NOT_PROVEN first-take-not-comparable']);
    });
});
