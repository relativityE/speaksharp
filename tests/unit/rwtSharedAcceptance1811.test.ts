// @vitest-environment node
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { automatedEvaluation, receiptAcceptance, requiredAutomatedRows, type ReceiptRow } from '../live/helpers/rwtAcceptance';

const focus = ['sign-in', 'Focus presentation contract', 'Practice again keeps the saved target'];
// J3.a speaks every point, so its repeat has no target: it proves no comparison exists. J3.b has a target and must compare.
const suites = [
    ['focus-points-session', [...focus, 'no repeat comparison is shown or stored without a target']],
    ['focus-points-partial', [...focus, 'no repeat comparison is shown or stored without a target']],
    ['feedback-association-boundaries-no-session', ['zero residue']],
] as const;

describe('#1811 shared acceptance additions', () => {
    for (const [suite, additions] of suites) {
        const inventory = requiredAutomatedRows(suite)!;
        const rows: ReceiptRow[] = [...inventory.required, ...inventory.product, ...(inventory.conditional ?? [])].map(step => ({ step, verdict: step === 'journey telemetry received' ? 'HOLD' : 'PASS', detail: 'fixture' }));
        if (suite.startsWith('focus-')) rows.push({ step: 'human: Focus coaching', verdict: 'HUMAN', detail: 'pending',
            evidence: { observationId: 'focus_coaching_covers_points', runbookRow: 'Focus coaching', passCriterion: 'covers points', recorded: 'pending' } });
        const receipt = { suite, release: 'a'.repeat(40), rows, readback: { journeys: [{ journeyId: 'j1', stages: ['share_feedback'] }], reportedJourneyIds: [] } };
        const readback = { suite, release: receipt.release, journeys: [{ journeyId: 'j1', stages: ['share_feedback'], verdict: 'QUALIFIED' }], missingBindings: [] };
        for (const step of additions) {
            it(`${suite}: ${step} is mandatory exactly once`, () => {
                expect(inventory.product.filter(x => x === step)).toHaveLength(1);
                const evaluate = (candidate: ReceiptRow[]) => automatedEvaluation({ ...receipt, rows: candidate }, readback);
                expect(evaluate(rows).errors).toEqual([]);
                expect(evaluate(rows.filter(r => r.step !== step)).errors.some(e => e.includes(step))).toBe(true);
            });
            it(`${suite}: ${step} HOLD/FAIL cannot become PASS`, () => {
                for (const verdict of ['HOLD', 'FAIL'] as const) {
                    const evaluated = automatedEvaluation({ ...receipt, rows: rows.map(r => r.step === step ? { ...r, verdict } : r) }, readback);
                    expect(evaluated.errors).toEqual([]);
                    expect(receiptAcceptance(evaluated.rows).acceptance).toBe(verdict === 'FAIL' ? 'FAIL' : 'INCOMPLETE');
                }
            });
        }
    }
    it('does not add the no-session cleanup requirement to unrelated suites', () => {
        expect(requiredAutomatedRows('open-mic-first-session')!.product).not.toContain('zero residue');
        expect(requiredAutomatedRows('pending-start-navigation')!.product).not.toContain('zero residue');
    });
    it("the nightly scorer's copy of each no-readback suite's rows is exactly the finalizer's registered inventory", () => {
        const { NO_READBACK_STAGE_SUITES, REGISTERED_ABSENT, REGISTERED_ROWS } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/no-readback-stage.cjs') as
            { NO_READBACK_STAGE_SUITES: string[]; REGISTERED_ABSENT: string[]; REGISTERED_ROWS: Record<string, string[]> };
        const registered = NO_READBACK_STAGE_SUITES.filter((suite) => requiredAutomatedRows(suite) !== null);
        expect(Object.keys(REGISTERED_ROWS).sort()).toEqual([...registered].sort());
        // G10: J1.c's and J1.d's own suites are unknown to the finalizer (reviewed unfinalized suites); their whole contract is
        // REQUIRED_PRODUCT_STEPS, checked on the raw receipt (ownRowsProven), never a settlement.
        const { UNFINALIZED_SUITES } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/artifact-files.cjs') as { UNFINALIZED_SUITES: string[] };
        expect(NO_READBACK_STAGE_SUITES.filter((suite) => !registered.includes(suite))).toEqual(['one-instance-strict', ...UNFINALIZED_SUITES]);
        for (const suite of registered) {
            const { required, product, absent } = requiredAutomatedRows(suite)!;
            expect({ suite, rows: [...REGISTERED_ROWS[suite]].sort() }).toEqual({ suite, rows: [...new Set([...required, ...product])].sort() });
            expect({ suite, absent: [...REGISTERED_ABSENT].sort() }).toEqual({ suite, absent: [...absent].sort() });
        }
    });
});
