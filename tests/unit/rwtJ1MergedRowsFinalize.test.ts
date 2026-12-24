// @vitest-environment node
/**
 * Nightly audit Dec 23, pending PM (R2, R3, M1, M2) — negative receipt fixtures for the J1 rows this set removes or merges,
 * through the real finalizer (rwtAcceptance.ts validateReceipt / finalizeReceipt / receiptAcceptance) and the nightly row map
 * (coaching-row-allowlist.cjs). the PM's condition: omission, duplication, wrong take and missing capture can never finalize.
 *
 *  - M1 'coaching length' and M2 'coaching within the character ceiling' → their home is 'coaching visible = saved'
 *    (text equal AND shown whole; the server keeps the 240/241 hard ceiling).
 *  - R3 'base_q4 primary' → receipt.meta.baseQ4Primary; 'model identity' stays required and gating.
 *  - R2 'filler count reference vs product (<key>)' → a unit test (rwtFillerReference1258); the live homes
 *    'filler display matches saved (all words)' and 'coachable filler headline' stay required.
 *
 * Each failing control changes one fact of the canonical complete receipt, which finalizes PASS.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    finalizeReceipt, humanWorksheet, parseHumanWorksheet, receiptAcceptance, requiredAutomatedRows, validateReceipt, type ReceiptRow,
} from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { ROW_ALLOWLIST } = createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/coaching-row-allowlist.cjs')) as {
    ROW_ALLOWLIST: Map<string, Map<string, { id: string; leg: string }>>;
};

const SUITE = 'open-mic-first-session';
const SHA = 'c'.repeat(40);
const J = 'journey-rec';
const STAGES = ['session_during', 'session_after_open_mic', 'share_feedback', 'analytics_inventory', 'session_pdf_export'];
const pass = (step: string): ReceiptRow => ({ step, verdict: 'PASS', detail: 'ok' });
const hold = (step: string): ReceiptRow => ({ step, verdict: 'HOLD', detail: 'not observed' });
const humanRow = (id: string): ReceiptRow => ({
    step: `human: ${id}`, verdict: 'HUMAN', detail: 'named human RWT observation',
    evidence: { observationId: id, runbookRow: 'row', passCriterion: 'c', recorded: 'pending' },
});
const REMOVED = Object.freeze([
    'base_q4 primary', 'coaching length', 'coaching within the character ceiling',
    ...['um', 'uh', 'ah', 'you_know'].map((k) => `filler count reference vs product (${k})`),
]);
/** Where each removed/merged row's proof now lives (all required product rows). */
const HOMES = Object.freeze({
    'coaching visible = saved': ['coaching length', 'coaching within the character ceiling'],
    'model identity': ['base_q4 primary'],
    'filler display matches saved (all words)': ['filler count reference vs product (um)', 'filler count reference vs product (ah)'],
    'coachable filler headline': ['filler count reference vs product (you_know)'],
} as const);

const canonicalRows = (): ReceiptRow[] => [
    ...['telemetry decodable', 'signup-stage telemetry (user class)', 'receipt content-free', 'journey telemetry (canary class)'].map(pass),
    hold('signup-stage telemetry received'), hold('journey telemetry received'),
    ...requiredAutomatedRows(SUITE)!.product.map(pass),
    humanRow('open_mic_coaching_relevant'), humanRow('open_mic_uh_detected'),
];
const receiptOf = (rows: ReceiptRow[], over: Record<string, unknown> = {}) => ({
    suite: SUITE, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate', baseQ4Primary: 'not-selectable' }, rows,
    readback: { journeys: [{ journeyId: J, stages: STAGES }], reportedJourneyIds: ['other'], missingBindings: [] }, ...over,
});
const readbackOk = { suite: SUITE, release: SHA, journeys: [{ journeyId: J, stages: STAGES, verdict: 'QUALIFIED' }], missingBindings: [] };
const worksheetFor = (rows: ReceiptRow[], suite = SUITE, release = SHA) => parseHumanWorksheet(humanWorksheet(suite, release, [J, 'other'], rows)
    .split('\n').map((l) => (l.startsWith('| `open_mic_') ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-12-23 |') : l)).join('\n'));
const finalize = (rows: ReceiptRow[], o: { readback?: unknown; worksheet?: ReturnType<typeof worksheetFor>; over?: Record<string, unknown> } = {}) =>
    finalizeReceipt(receiptOf(rows, o.over), o.worksheet ?? worksheetFor(rows), 'readback' in o ? o.readback : readbackOk);
const without = (rows: ReceiptRow[], step: string) => rows.filter((r) => r.step !== step);

describe('J1 removed/merged rows: the contract and the nightly map (R2, R3, M1, M2)', () => {
    it('control: the canonical complete J1 receipt finalizes PASS without any removed row', () => {
        const rows = canonicalRows();
        expect(rows.some((r) => (REMOVED as readonly string[]).includes(r.step))).toBe(false);
        expect(finalize(rows)).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
    });
    it('no removed name is a J1 required or product row, or a J1 nightly row id; every home is required and mapped', () => {
        const contract = requiredAutomatedRows(SUITE)!;
        const map = ROW_ALLOWLIST.get(SUITE)!;
        for (const step of REMOVED) {
            expect({ step, required: contract.required.includes(step), product: contract.product.includes(step), mapped: map.has(step) })
                .toEqual({ step, required: false, product: false, mapped: false });
        }
        for (const home of Object.keys(HOMES)) {
            expect({ home, product: contract.product.includes(home), mapped: map.has(home) }).toEqual({ home, product: true, mapped: true });
        }
    });
});

describe('omission: a home row left out never finalizes, and the old rows cannot stand in for it', () => {
    for (const [home, olds] of Object.entries(HOMES)) {
        it(`"${home}" missing → binding error, INCOMPLETE; with ${olds.join(' + ')} PASS in its place, still INCOMPLETE`, () => {
            const rows = without(canonicalRows(), home);
            const r = finalize(rows);
            expect(r.finalAcceptance).toBe('INCOMPLETE');
            expect(r.errors).toContain(`receipt is missing the required product row "${home}"`);
            const substituted = finalize([...rows, ...olds.map(pass)]);
            expect(substituted.finalAcceptance).toBe('INCOMPLETE');
            expect(substituted.errors).toContain(`receipt is missing the required product row "${home}"`);
        });
    }
    it('R3: the base_q4 meta never substitutes for "model identity"', () => {
        const rows = without(canonicalRows(), 'model identity');
        expect(validateReceipt(receiptOf(rows)).errors).toContain('receipt is missing the required product row "model identity"');
    });
});

describe('duplication: a second copy of a home row is never evidence, whatever either copy says', () => {
    for (const home of Object.keys(HOMES)) {
        it(`"${home}" twice → binding error, never PASS`, () => {
            for (const verdict of ['PASS', 'FAIL', 'HOLD'] as const) {
                const r = finalize([...canonicalRows(), { step: home, verdict, detail: 'a second take\'s copy' }]);
                expect({ verdict, pass: r.finalAcceptance === 'PASS', bound: r.errors.includes(`receipt carries the product row "${home}" 2 times (exactly one is required)`) })
                    .toEqual({ verdict, pass: false, bound: true });
            }
        });
    }
});

describe('wrong take: a home row written for another take, or a receipt bound elsewhere, never finalizes PASS', () => {
    for (const home of Object.keys(HOMES)) {
        it(`"${home}" FAIL (the shown value is another take's) → FAIL`, () => {
            const rows = canonicalRows().map((r) => (r.step === home ? { ...r, verdict: 'FAIL' as const, detail: 'differs from this take\'s saved row' } : r));
            expect(finalize(rows)).toMatchObject({ status: 'final', finalAcceptance: 'FAIL' });
        });
    }
    it('a worksheet for another release or another suite is a binding error, never PASS', () => {
        const rows = canonicalRows();
        const otherRelease = finalize(rows, { worksheet: worksheetFor(rows, SUITE, 'd'.repeat(40)) });
        expect(otherRelease.status).toBe('binding_error');
        expect(otherRelease.finalAcceptance).not.toBe('PASS');
        const otherSuite = finalize(rows, { worksheet: { ...worksheetFor(rows), suite: 'focus-points-session' } });
        expect(otherSuite.status).toBe('binding_error');
        expect(otherSuite.finalAcceptance).not.toBe('PASS');
    });
});

describe('missing capture: an unobserved home row, an unread readback, or a leftover removed-row HOLD never finalizes PASS', () => {
    for (const home of Object.keys(HOMES)) {
        it(`"${home}" HOLD (its capture was not read: e.g. the coaching box or the model read) → INCOMPLETE`, () => {
            const rows = canonicalRows().map((r) => (r.step === home ? hold(home) : r));
            expect(finalize(rows).finalAcceptance).toBe('INCOMPLETE');
        });
    }
    it('no readback → "journey telemetry received" stays HOLD → INCOMPLETE', () => {
        expect(finalize(canonicalRows(), { readback: undefined }).finalAcceptance).toBe('INCOMPLETE');
    });
    it('a stale writer that still records a removed row is not silently passed: HOLD gates (base_q4 excepted, non-gating for J3) and FAIL always gates', () => {
        // The automated rows as the readback merge leaves them (journey telemetry received settled PASS): the control is PASS.
        const automated = canonicalRows().filter((r) => r.verdict !== 'HUMAN').map((r) => (r.step === 'journey telemetry received' ? pass(r.step) : r));
        expect(receiptAcceptance(automated).acceptance).toBe('PASS');
        for (const step of ['base_q4 primary', 'coaching length', 'coaching within the character ceiling', 'filler count reference vs product (um)']) {
            const verdict = step === 'base_q4 primary' ? 'PASS' : 'INCOMPLETE'; // base_q4 stays non-gating for J3's own row
            expect({ step, acceptance: receiptAcceptance([...automated, hold(step)]).acceptance }).toEqual({ step, acceptance: verdict });
            expect({ step, acceptance: receiptAcceptance([...automated, { step, verdict: 'FAIL', detail: 'x' }]).acceptance }).toEqual({ step, acceptance: 'FAIL' });
        }
    });
});
