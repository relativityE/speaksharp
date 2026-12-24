/**
 * AHT-02 / AHT-03, catalog rows `owner-bound` and `focus-presentation-contract` (fix list item 9 of the 2026-11-10 front-run
 * review). Case-only helper; no file outside the Focus journey uses it.
 *
 * `sign-in`: the Focus journey already signs out and back in through the real form (`signOutAndSignIn`) and polls the uid, but
 * wrote no row. AHT-01 writes `sign-in` after the same step; this records the same fact for Focus.
 *
 * `Focus presentation contract`: the harness `group()` over its ten FOCUS_ROWS (presentation-controls.cjs), applied to the
 * journey's own source rows by name, per suite (R5: J3.b all ten, J3.a the nine it writes):
 *  - FAIL when any required row FAILs (a FAIL is never hidden behind a missing row);
 *  - PASS only when every required row appears exactly once and every one PASSes;
 *  - otherwise HOLD (the harness's NOT RUN): a row missing, written twice, HOLD, EXTERNAL or after a halt.
 * Evidence is counts only.
 */
import type { ReceiptRow } from './rwtAcceptance';

export const FOCUS_SIGN_IN_ROW = 'sign-in';
export const FOCUS_PRESENTATION_ROW = 'Focus presentation contract';

/**
 * The journey's rows for the harness FOCUS_ROWS, in the harness's order (presentation-controls.cjs FOCUS_ROWS).
 * M4 (nightly audit Dec 23, PM + the journey author's condition on R5): the harness's `focus-average-per-point` slot is judged from
 * 'saved timing matches the take' (the shown average = this take's saved duration ÷ detected, on the exact saved take), the row
 * M4 merges 'average per point' into; a missing average on a saved take FAILs it (rwtJ3Evidence focusSavedTimingVerdict).
 */
export const FOCUS_PRESENTATION_SOURCE_ROWS: readonly string[] = Object.freeze([
    'pace guide',                    // focus-pace-guide
    'rail before speaking',          // focus-rail-before
    'rail legend',                   // focus-rail-legend
    'pending points labelled',       // focus-pending-labelled
    'next point marked',             // focus-next-point-marked
    'no red before Stop',            // focus-no-red-before-stop
    'not-detected explained',        // focus-not-detected-explained
    'coverage count',                // focus-coverage-count
    'saved timing matches the take', // focus-average-per-point (M4)
    'final rail colours and words',  // focus-final-rail-colours-words
]);

/**
 * R5 (nightly audit Dec 23, PM-accepted; PM + the journey author's condition: the list is per suite, and each suite's list is required in full,
 * every row exactly once). `not-detected explained` is written only on J3.b, whose fixture has a true miss; J3.a's fixture covers
 * every point, so its copy is retired and its group is the other nine rows. A suite with no list here has no contract: HOLD.
 */
export const FOCUS_NOT_DETECTED_ROW = 'not-detected explained';
export const FOCUS_PRESENTATION_ROWS_BY_SUITE: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'focus-points-session': Object.freeze(FOCUS_PRESENTATION_SOURCE_ROWS.filter((r) => r !== FOCUS_NOT_DETECTED_ROW)), // J3.a: nine
    'focus-points-partial': FOCUS_PRESENTATION_SOURCE_ROWS,                                                             // J3.b: ten
});

export interface FocusRowResult {
    verdict: 'PASS' | 'FAIL' | 'HOLD';
    detail: string;
    evidence: Record<string, string | number | boolean | null>;
}

export function focusPresentationRow(rows: readonly ReceiptRow[], suite: string): FocusRowResult {
    const required = Object.prototype.hasOwnProperty.call(FOCUS_PRESENTATION_ROWS_BY_SUITE, suite) ? FOCUS_PRESENTATION_ROWS_BY_SUITE[suite] : null;
    if (required === null) {
        return { verdict: 'HOLD', detail: 'this suite has no Focus presentation contract', evidence: { required: 0, observed: 0, duplicated: 0, passed: 0, failed: 0 } };
    }
    const matches = required.map((name) => rows.filter((r) => r.step === name));
    const flat = matches.flat();
    const evidence = {
        required: required.length,
        observed: matches.filter((m) => m.length === 1).length,
        duplicated: matches.filter((m) => m.length > 1).length,
        passed: flat.filter((r) => r.verdict === 'PASS').length,
        failed: flat.filter((r) => r.verdict === 'FAIL').length,
    };
    if (evidence.failed > 0) return { verdict: 'FAIL', detail: 'a Focus presentation row failed', evidence };
    const complete = matches.every((m) => m.length === 1);
    if (complete && flat.every((r) => r.verdict === 'PASS')) {
        return { verdict: 'PASS', detail: `all ${required.length} Focus presentation rows of this leg passed, each once`, evidence };
    }
    return {
        verdict: 'HOLD',
        detail: !complete ? 'a Focus presentation row is missing or was written more than once' : 'a Focus presentation row did not pass',
        evidence,
    };
}

/** The sign-in fact: PASS only when the real form signed back in as the same run-owned uid. */
export function focusSignInRow(o: { signedIn: boolean; sameUid: boolean | null; signinMs: number | null }): FocusRowResult {
    const evidence = { sameUid: o.sameUid, signinMs: o.signinMs };
    if (!o.signedIn) return { verdict: 'FAIL', detail: 'signing back in through the real form did not complete', evidence };
    if (o.sameUid !== true) return { verdict: 'HOLD', detail: 'signed in, but the session\'s account could not be confirmed as the run-owned account', evidence };
    return { verdict: 'PASS', detail: 'signed out and back in through the real form', evidence };
}
