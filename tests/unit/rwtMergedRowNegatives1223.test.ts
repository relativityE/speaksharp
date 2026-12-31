// @vitest-environment node
/**
 * Nightly audit Dec 23, set 7 (the PM's condition on every merge or removal): negative receipt fixtures through the real
 * finalizer (`finalizeReceipt`, the required-row inventory `requiredAutomatedRows`) proving that a receipt which omits the
 * replacement row, carries it twice, carries it for the wrong take, or never captured it can NEVER finalize PASS. Each
 * section also drives the replacement row's own verdict with the bad observation, so the FAIL/HOLD that reaches the receipt is
 * the one the journey would write. Sections are added by the patch that makes each merge or removal.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    finalizeReceipt, humanWorksheet, parseHumanWorksheet, requiredAutomatedRows, type ReceiptRow,
} from '../live/helpers/rwtAcceptance';
import { noCloudVerdict } from '../live/helpers/rwtAbandonTakeover';
import { HarnessParityTap, NO_CLOUD_STT_ROW } from '../live/helpers/rwtHarnessParity';
import { FIRST_TAKE_SAVED_BINDING_ROW, NOT_DETECTED_CAUSE, firstTakeSessionSavedVerdict, notDetectedTrueMissVerdict } from '../live/helpers/rwtJ3Strengthen';

const SHA = 'b'.repeat(40);
const J = 'journey-rec';
const STAGES = ['session_during', 'session_after_open_mic', 'share_feedback', 'analytics_inventory', 'session_pdf_export'];
/** Rows a canonical receipt carries as HOLD: report-only or settled only by the readback merge / non-gating. */
const HELD = new Set(['signup-stage telemetry received', 'journey telemetry received', 'base_q4 primary']);
const row = (step: string, verdict: ReceiptRow['verdict'] = 'PASS', evidence?: ReceiptRow['evidence']): ReceiptRow =>
    ({ step, verdict, detail: verdict === 'PASS' ? 'ok' : 'fixture', ...(evidence ? { evidence } : {}) });
const humanRow = (id: string): ReceiptRow => ({
    step: `human: ${id}`, verdict: 'HUMAN', detail: 'named human RWT observation',
    evidence: { observationId: id, runbookRow: 'row', passCriterion: 'c', recorded: 'pending' },
});

/** The suites the merges touch: their human observations and whether a readback settles `journey telemetry received`. */
const SUITES: Record<string, { humans: string[]; readback: boolean }> = {
    'focus-points-session': { humans: ['focus_coaching_covers_points'], readback: true },
    'focus-points-partial': { humans: [], readback: true },
    // The five no-Cloud-STT legs with an acceptance entry (J6's strict suite has none: its contract is the nightly one, below).
    'abandon-and-two-tabs-navigate-away': { humans: [], readback: false },
    'abandon-and-two-tabs-close-tab': { humans: [], readback: false },
    'adverse-mic-model-mic-denied': { humans: [], readback: false },
    'adverse-mic-model-download-fails': { humans: [], readback: false },
    'adverse-mic-model-offline-mid-download': { humans: [], readback: false },
};

/** The complete receipt the suite's own inventory requires: every required and product row once, PASS (or its fixed HOLD). */
function canonical(suite: string): { suite: string; release: string; meta: Record<string, string>; rows: ReceiptRow[]; readback: unknown } {
    const inv = requiredAutomatedRows(suite)!;
    const steps = [...new Set([...inv.required, ...inv.product, ...(inv.conditional ?? [])])];
    return {
        // J7.a's receipt must also record its same-page recovery state (samePageRecoveryErrors); the canonical one exercised it.
        suite, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate', ...(suite === 'adverse-mic-model-mic-denied' ? { samePageRecovery: 'EXERCISED' } : {}) },
        rows: [...steps.map((s) => row(s, HELD.has(s) ? 'HOLD' : 'PASS')), ...SUITES[suite].humans.map(humanRow)],
        readback: { journeys: SUITES[suite].readback ? [{ journeyId: J, stages: STAGES }] : [], reportedJourneyIds: SUITES[suite].readback ? ['other'] : [], missingBindings: [] },
    };
}
function finalize(r: ReturnType<typeof canonical>) {
    const ws = parseHumanWorksheet(humanWorksheet(r.suite, SHA, SUITES[r.suite].readback ? [J, 'other'] : [], r.rows).split('\n')
        .map((l) => (/^\| `[a-z_]+`/.test(l) ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-12-23 |') : l)).join('\n'));
    return finalizeReceipt(r, ws, SUITES[r.suite].readback ? { suite: r.suite, release: SHA, journeys: [{ journeyId: J, stages: STAGES, verdict: 'QUALIFIED' }], missingBindings: [] } : undefined);
}
const withRow = (r: ReturnType<typeof canonical>, step: string, replacement: ReceiptRow[]) =>
    ({ ...r, rows: [...r.rows.filter((x) => x.step !== step), ...replacement] });

/**
 * The four negatives for one replacement row on one suite: omission and duplication are binding errors (never PASS); the
 * wrong-take row (FAIL) fails the run; the missing-capture row (HOLD) leaves it INCOMPLETE.
 */
function negatives(suite: string, step: string, wrongTake: ReceiptRow, missingCapture: ReceiptRow) {
    const base = canonical(suite);
    return {
        canonical: finalize(base),
        omitted: finalize(withRow(base, step, [])),
        duplicated: finalize(withRow(base, step, [row(step), row(step)])),
        wrongTake: finalize(withRow(base, step, [wrongTake])),
        missingCapture: finalize(withRow(base, step, [missingCapture])),
    };
}
/**
 * What the four negatives showed, as plain facts, so each test asserts them itself with one `expect` (S7-4: an assertion
 * hidden in a helper is invisible to vitest/expect-expect). `refused` is the only acceptable answer: the canonical receipt
 * PASSes with no errors, omission and duplication are binding errors that never PASS, the wrong take FAILs and the missing
 * capture is INCOMPLETE.
 */
function negativeOutcomes(suite: string, step: string, n: ReturnType<typeof negatives>) {
    return {
        suite, step,
        canonical: [n.canonical.finalAcceptance, n.canonical.errors],
        omitted: { pass: n.omitted.finalAcceptance === 'PASS', bindingError: n.omitted.errors.some((e) => e.includes(`missing the required product row "${step}"`)) },
        duplicated: { pass: n.duplicated.finalAcceptance === 'PASS', bindingError: n.duplicated.errors.some((e) => e.includes(`"${step}" 2 times (exactly one is required)`)) },
        wrongTake: n.wrongTake.finalAcceptance,
        missingCapture: n.missingCapture.finalAcceptance,
    };
}
const refused = (suite: string, step: string): ReturnType<typeof negativeOutcomes> => ({
    suite, step,
    canonical: ['PASS', []],
    omitted: { pass: false, bindingError: true },
    duplicated: { pass: false, bindingError: true },
    wrongTake: 'FAIL',
    missingCapture: 'INCOMPLETE',
});

describe('M3: "session saved" merged into "Focus first take saved row is this take" (J3.a, J3.b)', () => {
    const ID = '11111111-1111-4111-8111-111111111111';
    const OTHER = '22222222-2222-4222-8222-222222222222';
    it('the binding row is a required product row on both legs, and "session saved" keeps its catalog name', () => {
        for (const suite of ['focus-points-session', 'focus-points-partial']) {
            expect(requiredAutomatedRows(suite)!.product).toEqual(expect.arrayContaining([FIRST_TAKE_SAVED_BINDING_ROW, 'session saved']));
        }
    });
    it('the merged verdict: wrong take FAILs, missing capture HOLDs, only this take\'s own saved row PASSes', () => {
        expect(firstTakeSessionSavedVerdict({ persistedId: ID, binding: { verdict: 'PASS', persistedId: ID } })).toEqual({ status: 'PASS', reason: 'this_take_saved' });
        // The old row PASSed all three of these (it only asked for a persisted id).
        expect(firstTakeSessionSavedVerdict({ persistedId: ID, binding: { verdict: 'PASS', persistedId: OTHER } })).toEqual({ status: 'FAIL', reason: 'journey_read_other_row' });
        expect(firstTakeSessionSavedVerdict({ persistedId: ID, binding: { verdict: 'FAIL', persistedId: null } })).toEqual({ status: 'FAIL', reason: 'saved_row_not_this_take' });
        expect(firstTakeSessionSavedVerdict({ persistedId: ID, binding: null })).toEqual({ status: 'HOLD', reason: 'take_capture_unread' });
        expect(firstTakeSessionSavedVerdict({ persistedId: null, binding: { verdict: 'PASS', persistedId: ID } })).toEqual({ status: 'FAIL', reason: 'no_persisted_id' });
    });
    for (const suite of ['focus-points-session', 'focus-points-partial']) {
        for (const step of [FIRST_TAKE_SAVED_BINDING_ROW, 'session saved']) {
            it(`${suite}: "${step}" omitted, twice, for the wrong take or never captured cannot finalize PASS`, () => {
                const wrong = firstTakeSessionSavedVerdict({ persistedId: ID, binding: { verdict: 'PASS', persistedId: OTHER } });
                const unread = firstTakeSessionSavedVerdict({ persistedId: ID, binding: null });
                expect([wrong.status, unread.status]).toEqual(['FAIL', 'HOLD']);
                expect(negativeOutcomes(suite, step, negatives(suite, step, row(step, wrong.status, { reason: wrong.reason }), row(step, unread.status, { reason: unread.reason }))))
                    .toEqual(refused(suite, step));
            });
        }
    }
});

describe('R5: J3.a\'s always-passing "not-detected explained" is retired; J3.b\'s true-miss row is the replacement', () => {
    const STEP = 'not-detected explained';
    const PARTIAL = ['covered', 'covered', 'partial', 'missing'];
    it('J3.b: omitted, twice, a missed point not shown (the wrong take\'s rail) or an unread explanation cannot finalize PASS', () => {
        // The replacement's own verdict on the bad observations: a rail with no miss (another take's, or a lost one) FAILs; an
        // unread explanation HOLDs.
        const wrong = notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: ['covered', 'covered', 'partial', 'covered'], explanations: [null, null, null, null] });
        const unread = notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, undefined] });
        expect([wrong.status, unread.status]).toEqual(['FAIL', 'HOLD']);
        expect(notDetectedTrueMissVerdict({ expectedFinal: PARTIAL, statuses: PARTIAL, explanations: [null, null, null, NOT_DETECTED_CAUSE] }).status).toBe('PASS');
        expect(negativeOutcomes('focus-points-partial', STEP, negatives('focus-points-partial', STEP, row(STEP, wrong.status, { reason: wrong.reason }), row(STEP, unread.status, { reason: unread.reason }))))
            .toEqual(refused('focus-points-partial', STEP));
    });
    it('J3.a: the retired row is not required, and a receipt that still carries it (any verdict) cannot finalize PASS', () => {
        const inv = requiredAutomatedRows('focus-points-session')!;
        expect(inv.product.includes(STEP)).toBe(false);
        expect(inv.absent).toContain(STEP);
        const base = canonical('focus-points-session');
        expect(finalize(base)).toMatchObject({ finalAcceptance: 'PASS', errors: [] });
        for (const verdict of ['PASS', 'FAIL', 'HOLD'] as const) {
            const r = finalize({ ...base, rows: [...base.rows, row(STEP, verdict)] });
            expect(r.finalAcceptance).not.toBe('PASS');
            expect(r.errors.some((e) => e.includes(`"${STEP}", which the focus-points-session suite never writes`))).toBe(true);
        }
    });
});

describe('M6 is OUT (PM, Dec 24): both no-Cloud-STT witnesses stay on J5.b, J5.c, J6, J7.a-c', () => {
    /** The journey's own page-level witness, required as on main; the harness's context-wide witness stays beside it. */
    const PAGE = 'no Cloud STT request';
    const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const nightly = (f: string) => createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly', f));
    const { ORDINARY_ROW_ALLOWLIST, REQUIRED_PRODUCT_STEPS } = nightly('coaching-row-allowlist.cjs') as {
        ORDINARY_ROW_ALLOWLIST: Map<string, Map<string, { id: string }>>; REQUIRED_PRODUCT_STEPS: Map<string, readonly string[]>;
    };
    const NRB = nightly('no-readback-stage.cjs') as {
        REGISTERED_ROWS: Record<string, readonly string[]>; NO_READBACK_CONTRACT: Record<string, readonly string[]>;
        ownRowsProven(suite: string, rows: { step: string; verdict: string }[]): boolean; meetsNoReadbackContract(proof: unknown): boolean;
    };
    const LEGS: Record<string, string> = {
        'J5.b': 'abandon-and-two-tabs-navigate-away', 'J5.c': 'abandon-and-two-tabs-close-tab', J6: 'one-instance-strict',
        'J7.a': 'adverse-mic-model-mic-denied', 'J7.b': 'adverse-mic-model-download-fails', 'J7.c': 'adverse-mic-model-offline-mid-download',
    };
    const WITH_ACCEPTANCE = Object.values(LEGS).filter((suite) => suite !== 'one-instance-strict');
    /** The rows the real tap writes for the two bad observations: a Cloud socket seen (FAIL), and a tap never attached (HOLD). */
    const tapRows = async (): Promise<{ cloud: ReceiptRow; unattached: ReceiptRow }> => {
        const handlers: Record<string, Array<(x: unknown) => void>> = {};
        const ctx = { pages: () => [], on: (ev: string, h: (x: unknown) => void) => { (handlers[ev] ??= []).push(h); },
            exposeBinding: async () => undefined, addInitScript: async () => undefined };
        const seen = new HarnessParityTap();
        await seen.attach(ctx as never);
        (handlers.request ?? []).forEach((h) => h({ url: () => 'wss://streaming.assemblyai.com/v3/ws', method: () => 'GET' }));
        const out: ReceiptRow[] = [];
        const sink = { row: (step: string, verdict: ReceiptRow['verdict'], detail: string, evidence?: ReceiptRow['evidence']) => { out.push({ step, verdict, detail, evidence }); } };
        seen.noCloudSttRow(sink);
        new HarnessParityTap().noCloudSttRow(sink);
        return { cloud: out[0], unattached: out[1] };
    };
    it('the page row stays required in all four places and the harness row stays mapped, on every leg (one table, no branches)', () => {
        const observed = Object.entries(LEGS).map(([leg, suite]) => {
            const inv = requiredAutomatedRows(suite);
            return {
                leg,
                acceptanceProduct: inv ? inv.product.includes(PAGE) : null,
                requiredProductSteps: REQUIRED_PRODUCT_STEPS.get(suite)!.includes(PAGE),
                registeredRows: Object.prototype.hasOwnProperty.call(NRB.REGISTERED_ROWS, suite) ? NRB.REGISTERED_ROWS[suite].includes(PAGE) : null,
                contract: NRB.NO_READBACK_CONTRACT[leg].includes('no-cloud-stt-request'),
                harnessMapped: ORDINARY_ROW_ALLOWLIST.get(suite)!.get(NO_CLOUD_STT_ROW)?.id ?? null,
            };
        });
        expect(observed).toEqual(Object.keys(LEGS).map((leg) => ({
            leg, acceptanceProduct: leg === 'J6' ? null : true, requiredProductSteps: true, registeredRows: leg === 'J6' ? null : true,
            contract: true, harnessMapped: 'no-cloud-stt',
        })));
    });
    it('both writers still record both rows: the page counter on every page, the 60 s page-row step, and the harness tap row', () => {
        const read = (f: string) => readFileSync(path.join(ROOT, 'tests/live', f), 'utf8');
        const count = (text: string, needle: string) => text.split(needle).length - 1;
        const facts = (text: string, harnessCall: string) => ({
            pageRowStep: count(text, "steps.step('no cloud row'"),
            pageRowWrite: count(text, "receipt.row('no Cloud STT request', cloudVerdict.status, cloudVerdict.detail"),
            pageCounterAttached: count(text, 'observeCloudStt(') > 0,
            harnessRow: count(text, harnessCall),
        });
        expect({
            abandonSpec: facts(read('rwt-abandon-and-two-tabs.live.spec.ts'), 'parity.tap.noCloudSttRow(aliveReceipt(receipt, alive));'),
            adverseJourney: facts(read('helpers/rwtAdverseJourney.ts'), 'parity.noCloudSttRow(aliveReceipt(receipt, alive));'),
        }).toEqual({
            abandonSpec: { pageRowStep: 1, pageRowWrite: 1, pageCounterAttached: true, harnessRow: 1 },
            adverseJourney: { pageRowStep: 1, pageRowWrite: 1, pageCounterAttached: true, harnessRow: 1 },
        });
    });
    for (const suite of WITH_ACCEPTANCE) {
        it(`${suite}: the page row omitted, twice or FAILed, or the harness row FAILed or never attached, cannot finalize PASS`, async () => {
            const { cloud, unattached } = await tapRows();
            const counted = noCloudVerdict(1);
            const base = canonical(suite);
            const outcome = (rows: ReceiptRow[]) => finalize({ ...base, rows }).finalAcceptance;
            const pageSwap = (replacement: ReceiptRow[]) => outcome([...base.rows.filter((x) => x.step !== PAGE), ...replacement]);
            const omitted = finalize(withRow(base, PAGE, []));
            const twice = finalize(withRow(base, PAGE, [row(PAGE), row(PAGE)]));
            expect({
                tapRows: [cloud.step, cloud.verdict, unattached.step, unattached.verdict],
                canonical: [finalize(base).finalAcceptance, finalize(base).errors],
                withHarnessPass: outcome([...base.rows, row(NO_CLOUD_STT_ROW)]),
                pageOmitted: { pass: omitted.finalAcceptance === 'PASS', bindingError: omitted.errors.some((e) => e.includes(`missing the required product row "${PAGE}"`)) },
                pageTwice: { pass: twice.finalAcceptance === 'PASS', bindingError: twice.errors.some((e) => e.includes(`"${PAGE}" 2 times (exactly one is required)`)) },
                pageCounted: [counted.status, pageSwap([row(PAGE, counted.status, { cloudRequests: 1 })])],
                // M6's swap (the harness row in the page row's place) is not the reviewed shape: the page row is missing.
                harnessInPagePlace: pageSwap([row(NO_CLOUD_STT_ROW)]) === 'PASS',
                harnessCloud: outcome([...base.rows, cloud]),
                harnessUnattached: outcome([...base.rows, unattached]),
            }).toEqual({
                tapRows: [NO_CLOUD_STT_ROW, 'FAIL', NO_CLOUD_STT_ROW, 'HOLD'],
                canonical: ['PASS', []],
                withHarnessPass: 'PASS',
                pageOmitted: { pass: false, bindingError: true },
                pageTwice: { pass: false, bindingError: true },
                pageCounted: ['FAIL', 'FAIL'],
                harnessInPagePlace: false,
                harnessCloud: 'FAIL',
                harnessUnattached: 'INCOMPLETE',
            });
        });
    }
    for (const [leg, suite] of Object.entries(LEGS)) {
        it(`${leg}: the nightly scorer (ownRowsProven, the no-readback contract) refuses the page row omitted, twice, FAIL, HOLD or swapped for the harness row`, () => {
            const steps = [...new Set([...(NRB.REGISTERED_ROWS[suite] ?? []), ...REQUIRED_PRODUCT_STEPS.get(suite)!])];
            const rows = steps.map((s) => ({ step: s, verdict: s === 'signup-stage telemetry received' ? 'HOLD' : 'PASS' }));
            const swap = (repl: { step: string; verdict: string }[]) => [...rows.filter((r) => r.step !== PAGE), ...repl];
            const proof = (ids: Record<string, string>) => ({ id: leg, scope: 'deployed-product', executed: true, cleanupVerified: true, outcome: 'HOLD',
                reason: 'independent-telemetry-readback-not-proven', product: 'PASS', telemetry: 'not-declared', rows: ids });
            const contract = Object.fromEntries(NRB.NO_READBACK_CONTRACT[leg].map((id) => [id, 'PASS']));
            const without = Object.fromEntries(Object.entries(contract).filter(([id]) => id !== 'no-cloud-stt-request'));
            expect({
                ownRows: NRB.ownRowsProven(suite, rows),
                ownRowsBad: [swap([]), swap([{ step: PAGE, verdict: 'PASS' }, { step: PAGE, verdict: 'PASS' }]), swap([{ step: PAGE, verdict: 'FAIL' }]),
                    swap([{ step: PAGE, verdict: 'HOLD' }]), swap([{ step: NO_CLOUD_STT_ROW, verdict: 'PASS' }])].map((bad) => NRB.ownRowsProven(suite, bad)),
                contract: NRB.meetsNoReadbackContract(proof(contract)),
                dropsOne: Object.keys(contract).length - Object.keys(without).length,
                contractBad: [proof(without), proof({ ...without, 'no-cloud-stt': 'PASS' }), proof({ ...contract, 'no-cloud-stt-request': 'FAIL' }),
                    proof({ ...contract, 'no-cloud-stt-request': 'HOLD' })].map((p) => NRB.meetsNoReadbackContract(p)),
            }).toEqual({ ownRows: true, ownRowsBad: [false, false, false, false, false], contract: true, dropsOne: 1, contractBad: [false, false, false, false] });
        });
    }
});
