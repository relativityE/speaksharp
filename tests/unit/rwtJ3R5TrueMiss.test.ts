// @vitest-environment node
/**
 * R5 (nightly audit Dec 23, PM: "ACCEPT J3.b true-miss/unknown negative"). J3.a's `not-detected explained` always passed (its
 * fixture covers every point: reason `no_missing_point`), so it is retired; J3.b keeps the row, now with a true-miss negative and
 * an unknown negative. Offline controls for the verdict, the per-leg Focus presentation group and every list that pins the row.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOT_DETECTED_CAUSE, notDetectedExplainedVerdict, notDetectedTrueMissVerdict } from '../live/helpers/rwtJ3Strengthen';
import { FOCUS_PRESENTATION_ROWS_BY_SUITE, FOCUS_PRESENTATION_SOURCE_ROWS, focusPresentationRow } from '../live/helpers/rwtFocusPresentation';
import { requiredAutomatedRows, type ReceiptRow } from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../..');
const req = createRequire(import.meta.url);
const PARTIAL = ['covered', 'covered', 'partial', 'missing'];   // focus_points_partial_tts expectedFinal (J3.b)
const FULL = ['covered', 'covered', 'covered', 'covered'];       // focus_points_tts expectedFinal (J3.a)
const C = NOT_DETECTED_CAUSE;

describe('R5 J3.b true-miss verdict', () => {
    it('good: the expected miss shows as missing with the cause text, and no detected point carries one', () => {
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, C] }))
            .toEqual({ status: 'PASS', reason: 'true_miss_explained' });
    });
    it('bad (true-miss negative): no missed point on a fixture that has one FAILs; the old verdict passed it', () => {
        const allCovered = { statuses: ['covered', 'covered', 'partial', 'covered'], explanations: [null, null, null, null] };
        expect(notDetectedExplainedVerdict(allCovered).status).toBe('PASS');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, ...allCovered }).reason).toBe('true_miss_not_shown');
    });
    it('bad: a detected point carrying a not-detected explanation FAILs; the old verdict never read it', () => {
        const o = { statuses: PARTIAL, explanations: [null, C, null, C] };
        expect(notDetectedExplainedVerdict(o).status).toBe('PASS');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, ...o }).reason).toBe('explanation_on_detected_point');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, '(more than one explanation)'] }).reason).toBe('cause_text_differs');
    });
    it('bad: the missing point without, or with other, cause text FAILs', () => {
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, null] }).reason).toBe('explanation_missing');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, 'Missed.'] }).reason).toBe('cause_text_differs');
    });
    it('unknown negative: unsettled rail, unread explanation, or a fixture with no expected miss HOLDs, never PASS', () => {
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: ['covered', 'covered', 'partial', 'pending'], explanations: [null, null, null, C] }).reason).toBe('rail_unsettled');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: [null, 'covered', 'partial', 'missing'], explanations: [null, null, null, C] }).reason).toBe('rail_unsettled');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [undefined, null, null, C] }).reason).toBe('explanation_unread');
        expect(notDetectedTrueMissVerdict({ expectedFinal: FULL, statuses: FULL, explanations: [null, null, null, null] }).reason).toBe('no_true_miss_expected');
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: [], explanations: [] }).status).toBe('HOLD');
        // a contradiction still FAILs beside an unread read
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [undefined, C, null, C] }).status).toBe('FAIL');
    });
});

describe('R5 per-suite Focus presentation group (PM + journey author: each suite\'s list, every row exactly once; M4 slot swapped)', () => {
    const row = (step: string, verdict: ReceiptRow['verdict'] = 'PASS'): ReceiptRow => ({ step, verdict, detail: '' });
    const A = FOCUS_PRESENTATION_ROWS_BY_SUITE['focus-points-session'];
    const B = FOCUS_PRESENTATION_ROWS_BY_SUITE['focus-points-partial'];
    it('J3.a (focus-points-session) needs the nine rows it writes; J3.b (focus-points-partial) needs all ten', () => {
        expect(A).toHaveLength(9);
        expect(A.includes('not-detected explained')).toBe(false);
        expect(B).toEqual(FOCUS_PRESENTATION_SOURCE_ROWS);
        expect(B).toHaveLength(10);
        expect(Object.keys(FOCUS_PRESENTATION_ROWS_BY_SUITE).sort()).toEqual(['focus-points-partial', 'focus-points-session']);
        expect(focusPresentationRow(A.map((s) => row(s)), 'focus-points-session')).toMatchObject({ verdict: 'PASS', evidence: { required: 9, observed: 9 } });
        expect(focusPresentationRow(B.map((s) => row(s)), 'focus-points-partial')).toMatchObject({ verdict: 'PASS', evidence: { required: 10, observed: 10 } });
    });
    it('M4 swap: the average slot is \'saved timing matches the take\'; \'average per point\' alone no longer completes either group', () => {
        expect(FOCUS_PRESENTATION_SOURCE_ROWS[8]).toBe('saved timing matches the take');
        expect(FOCUS_PRESENTATION_SOURCE_ROWS.includes('average per point')).toBe(false);
        for (const [suite, list] of [['focus-points-session', A], ['focus-points-partial', B]] as const) {
            const swappedBack = list.map((s) => row(s === 'saved timing matches the take' ? 'average per point' : s));
            expect(focusPresentationRow(swappedBack, suite)).toMatchObject({ verdict: 'HOLD', evidence: { observed: list.length - 1 } });
            // a saved timing row FAILing on a missing average fails the group
            expect(focusPresentationRow(list.map((s) => row(s, s === 'saved timing matches the take' ? 'FAIL' : 'PASS')), suite).verdict).toBe('FAIL');
        }
    });
    it('negatives per suite: omission and duplication HOLD, a FAIL fails, a HOLD holds; J3.b without its true-miss row HOLDs', () => {
        for (const [suite, list] of [['focus-points-session', A], ['focus-points-partial', B]] as const) {
            for (const step of list) {
                expect(focusPresentationRow(list.filter((s) => s !== step).map((s) => row(s)), suite).verdict).toBe('HOLD');
                expect(focusPresentationRow([...list.map((s) => row(s)), row(step)], suite)).toMatchObject({ verdict: 'HOLD', evidence: { duplicated: 1 } });
                expect(focusPresentationRow(list.map((s) => row(s, s === step ? 'FAIL' : 'PASS')), suite).verdict).toBe('FAIL');
                expect(focusPresentationRow(list.map((s) => row(s, s === step ? 'HOLD' : 'PASS')), suite).verdict).toBe('HOLD');
            }
        }
        expect(focusPresentationRow(A.map((s) => row(s)), 'focus-points-partial').verdict).toBe('HOLD');
        expect(focusPresentationRow([...A.map((s) => row(s)), row('not-detected explained', 'FAIL')], 'focus-points-partial').verdict).toBe('FAIL');
        // an unknown suite has no contract: never PASS
        expect(focusPresentationRow(B.map((s) => row(s)), 'open-mic-first-session').verdict).toBe('HOLD');
        // only the map's own suites have a contract: an inherited name (S7-2's own-property check) HOLDs too
        for (const inherited of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(focusPresentationRow(B.map((s) => row(s)), inherited)).toMatchObject({ verdict: 'HOLD', evidence: { required: 0 } });
        }
    });
});

describe('R5 lists and wiring', () => {
    const FPJ = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
    it('the journey writes the row only on a true-miss fixture and groups per leg', () => {
        expect(FPJ).toContain("if (expectedFinal.includes('missing')) {");
        expect(FPJ).toContain('notDetectedTrueMissVerdict({ expectedFinal, statuses: final, explanations })');
        expect(FPJ).toContain('focusPresentationRow(receipt.rows, suite)');
        expect(FPJ).toContain("receipt.row('not-detected explained', explained.status,");
        expect(FPJ).not.toContain('notDetectedExplainedVerdict(');
    });
    it('acceptance: J3.b requires it, J3.a lists it as absent', () => {
        const a = requiredAutomatedRows('focus-points-session')!, b = requiredAutomatedRows('focus-points-partial')!;
        expect(a.product.includes('not-detected explained')).toBe(false);
        expect(a.absent).toContain('not-detected explained');
        expect(b.product.includes('not-detected explained')).toBe(true);
        expect(b.absent.includes('not-detected explained')).toBe(false);
    });
    it('nightly allowlist: J3.b maps it, J3.a does not; the AHT-02 catalog home is retired, AHT-03 kept', () => {
        const allow = req(path.join(ROOT, 'tools/cloud-test/nightly/coaching-row-allowlist.cjs')) as { ROW_ALLOWLIST: Map<string, Map<string, { id: string; leg: string }>> };
        expect(allow.ROW_ALLOWLIST.get('focus-points-session')!.has('not-detected explained')).toBe(false);
        expect(allow.ROW_ALLOWLIST.get('focus-points-partial')!.get('not-detected explained')).toEqual({ id: 'not-detected-explained', leg: 'J3.b' });
        const plan = req(path.join(ROOT, 'tools/cloud-test/nightly/journey-plan.cjs')) as { rowsForLeg(l: string): readonly string[] };
        expect(plan.rowsForLeg('J3.a').includes('AHT-02:focus-not-detected-explained')).toBe(false);
        expect(plan.rowsForLeg('J3.b').includes('AHT-03:focus-not-detected-explained')).toBe(true);
    });
});
