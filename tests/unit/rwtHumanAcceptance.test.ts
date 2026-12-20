// @vitest-environment node
/**
 * PO 2026-09-25 — the automated RWT receipt and the human-check worksheet are read TOGETHER. A finished receipt stays
 * INCOMPLETE while a human check is pending; only the finalization step (`pnpm rwt:finalize`) turns a COMPLETED
 * worksheet — bound to the same suite, deployed SHA, journey and receipt — into a final PASS or FAIL.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    automatedEvaluation, finalizeReceipt, humanWorksheet, parseHumanWorksheet, receiptAcceptance, type ReceiptRow, requiredAutomatedRows,
} from '../live/helpers/rwtAcceptance';

const SUITE = 'open-mic-first-session';
const SHA = 'a'.repeat(40);
const JOURNEY = 'journey-1';
const automated: ReceiptRow[] = [
    { step: 'session saved', verdict: 'PASS', detail: 'the take saved' },
    { step: 'coaching rendered', verdict: 'PASS', detail: 'two phrases' },
];
const human = (id: string, row: string): ReceiptRow => ({
    step: `human: ${id} question`, verdict: 'HUMAN', detail: 'named human RWT observation',
    evidence: { observationId: id, runbookRow: row, passCriterion: `criterion for ${id}`, recorded: 'pending' },
});
/**
 * #1532 Codex P1 r4126400982: the automated rows every Open Mic receipt carries (written in the suite's `finally`), placed
 * AFTER the human rows so the index-based casualties below keep their meaning. `journey telemetry received` arrives HOLD;
 * only a readback settles it, so a PASS below needs `readbackOk`.
 */
const inventory: ReceiptRow[] = [
    { step: 'telemetry decodable', verdict: 'PASS', detail: 'decoded' },
    { step: 'signup-stage telemetry (user class)', verdict: 'PASS', detail: 'sent' },
    { step: 'signup-stage telemetry received', verdict: 'HOLD', detail: 'report-only' },
    { step: 'journey telemetry (canary class)', verdict: 'PASS', detail: 'sent as canary' },
    { step: 'journey telemetry received', verdict: 'HOLD', detail: 'proven by the readback step' },
    { step: 'receipt content-free', verdict: 'PASS', detail: 'no forbidden value' },
];
// #1532 r4127338275: a complete receipt also carries every product-outcome row the suite writes (code-owned inventory).
const productRows: ReceiptRow[] = requiredAutomatedRows(SUITE)!.product
    .filter((step) => ![...automated, ...inventory].some((r) => r.step === step))
    .map((step) => ({ step, verdict: step === 'base_q4 primary' ? 'HOLD' : 'PASS', detail: 'fixture' }));
const rows = [...automated, human('open_mic_coaching_relevant', 'Product 1 row 5'), human('open_mic_uh_detected', 'Product 1 row 4'), ...inventory, ...productRows];
const receipt = { suite: SUITE, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate' }, rows, readback: { journeys: [{ journeyId: JOURNEY, stages: ['session_during', 'session_after_open_mic'] }], reportedJourneyIds: [] } };
const readbackOk = { suite: SUITE, release: SHA, journeys: [{ journeyId: JOURNEY, stages: ['session_during', 'session_after_open_mic'], verdict: 'QUALIFIED' }], missingBindings: [] };

/** Fill the blank Result/Observer cells of a generated worksheet. */
const complete = (md: string, results: Record<string, string>, observer = 'PO · 2026-09-26') =>
    md.split('\n').map((line) => {
        const id = Object.keys(results).find((k) => line.startsWith(`| \`${k}\``));
        if (!id) return line;
        const cells = line.split('|');
        cells[5] = ` ${results[id]} `;
        cells[6] = ` ${observer} `;
        return cells.join('|');
    }).join('\n');

describe('initial receipt: automated PASS never reads as a completed human check', () => {
    it('human checks pending → INCOMPLETE; the initial receipt is not "all automated PASS" while received telemetry is HOLD', () => {
        const a = receiptAcceptance(rows);
        expect(a.acceptance).toBe('INCOMPLETE');
        // #1532 Codex P2 r4126745144: `journey telemetry received` is a gating automated row that is HOLD until the
        // readback merge, so the automated part is not complete yet.
        expect(a.automatedRowsAllPass).toBe(false);
        expect(a.humanObservations.map((h) => h.result)).toEqual(['pending', 'pending']);
    });
    it('the worksheet binds to the run and leaves the decision cells blank', () => {
        const md = humanWorksheet(SUITE, SHA, [JOURNEY], rows);
        const parsed = parseHumanWorksheet(md);
        expect(parsed).toMatchObject({ suite: SUITE, release: SHA, journeyIds: [JOURNEY], receipt: `${SUITE}.receipt.json` });
        expect(parsed.entries).toEqual([
            { id: 'open_mic_coaching_relevant', result: '', observer: '' },
            { id: 'open_mic_uh_detected', result: '', observer: '' },
        ]);
        expect(md).not.toContain('session saved');
    });
});

describe('finalization: the completed worksheet produces the final verdict', () => {
    const blank = humanWorksheet(SUITE, SHA, [JOURNEY], rows);

    it('pending (blank) → INCOMPLETE, never PASS', () => {
        const r = finalizeReceipt(receipt, parseHumanWorksheet(blank));
        expect(r.finalAcceptance).toBe('INCOMPLETE');
        expect(r.status).toBe('binding_error');
    });
    it('all human PASS → PASS', () => {
        const r = finalizeReceipt(receipt, parseHumanWorksheet(complete(blank, { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'pass' })), readbackOk);
        expect(r).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
        expect(r.humanObservations.map((h) => h.result)).toEqual(['PASS', 'PASS']);
    });
    // PO 2026-12-02: open_mic_uh_detected is report-only (rwtOptionalHumanObservation.test.ts); a GATING human FAIL → FAIL.
    it('any gating human FAIL → FAIL', () => {
        const r = finalizeReceipt(receipt, parseHumanWorksheet(complete(blank, { open_mic_coaching_relevant: 'FAIL', open_mic_uh_detected: 'PASS' })));
        expect(r).toMatchObject({ status: 'final', finalAcceptance: 'FAIL' });
    });
    it('an automated FAIL stays FAIL even when every human check passed', () => {
        const failing = { ...receipt, rows: [{ ...automated[0], verdict: 'FAIL' as const }, ...rows.slice(1)] };
        const r = finalizeReceipt(failing, parseHumanWorksheet(complete(blank, { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' })));
        expect(r.finalAcceptance).toBe('FAIL');
    });
    it('CASUALTY: a worksheet from another run (SHA / journey / suite) is refused and the run stays INCOMPLETE', () => {
        const done = complete(blank, { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' });
        for (const wrong of [
            done.replace(SHA, 'b'.repeat(40)),
            done.replace(`\`${JOURNEY}\``, '`journey-2`'),
            done.replace(`Suite: \`${SUITE}\``, 'Suite: `focus-points-session`'),
        ]) {
            const r = finalizeReceipt(receipt, parseHumanWorksheet(wrong));
            expect(r.status).toBe('binding_error');
            expect(r.finalAcceptance).toBe('INCOMPLETE');
        }
    });
    it('CASUALTY: a missing, extra or invalid observation, or a PASS with no observer, is refused', () => {
        // PO 2026-12-02: open_mic_uh_detected is optional (see rwtOptionalHumanObservation.test.ts); a REQUIRED row left
        // blank is still refused.
        const partial = complete(blank, { open_mic_uh_detected: 'PASS' });
        expect(finalizeReceipt(receipt, parseHumanWorksheet(partial)).errors.join(' ')).toMatch(/open_mic_coaching_relevant has no PASS\/FAIL/);
        const invalid = complete(blank, { open_mic_coaching_relevant: 'MAYBE', open_mic_uh_detected: 'PASS' });
        expect(finalizeReceipt(receipt, parseHumanWorksheet(invalid)).status).toBe('binding_error');
        const extra = `${complete(blank, { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' })}| \`invented_check\` | x | x | x | PASS | PO |\n`;
        expect(finalizeReceipt(receipt, parseHumanWorksheet(extra)).errors.join(' ')).toMatch(/not in this receipt: invented_check/);
        const anonymous = complete(blank, { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' }, '');
        expect(finalizeReceipt(receipt, parseHumanWorksheet(anonymous)).errors.join(' ')).toMatch(/has no observer/);
        // PO 2026-09-26: an unsigned FAIL is refused too — the run stays INCOMPLETE rather than failing on an unsigned entry.
        const unsignedFail = complete(blank, { open_mic_coaching_relevant: 'FAIL', open_mic_uh_detected: 'FAIL' }, '');
        const r = finalizeReceipt(receipt, parseHumanWorksheet(unsignedFail));
        expect(r.status).toBe('binding_error');
        expect(r.finalAcceptance).toBe('INCOMPLETE');
        expect(r.errors.join(' ')).toMatch(/open_mic_coaching_relevant FAIL has no observer/);
    });
});

describe('PM RETURN 2026-09-26 — the receipt is untrusted input: a malformed receipt never finalizes to PASS', () => {
    const done = complete(humanWorksheet(SUITE, SHA, [JOURNEY], rows), { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' });
    const attempt = (bad: unknown) => finalizeReceipt(bad, parseHumanWorksheet(done));

    it.each([
        ['empty rows', { ...receipt, rows: [] }, /no rows/],
        ['rows missing', { suite: SUITE, release: SHA, meta: receipt.meta, readback: receipt.readback }, /no rows/],
        ['an unknown automated verdict', { ...receipt, rows: [{ ...automated[0], verdict: 'OK' }, ...rows.slice(1)] }, /unknown verdict "OK"/],
        ['a malformed row', { ...receipt, rows: [{ verdict: 'PASS' }, ...rows.slice(1)] }, /row 0 is malformed/],
        ['only human rows', { ...receipt, rows: rows.filter((r) => r.verdict === 'HUMAN') }, /no automated rows/],
        ['a required human observation missing', { ...receipt, rows: rows.slice(0, 3) }, /missing the required human observation open_mic_uh_detected/],
        ['a release that is not a SHA', { ...receipt, release: 'main' }, /40-character SHA/],
        ['no journey list', { ...receipt, readback: {} }, /readback\.journeys/],
        // #1532 Codex P1 r4119969323: the retired flat shape is not accepted (no dual legacy/new path).
        ['retired flat journeyIds shape', { ...receipt, readback: { journeyIds: [JOURNEY], stages: ['session_during'] } }, /readback\.journeys/],
        ['a binding with no stages', { ...receipt, readback: { journeys: [{ journeyId: JOURNEY, stages: [] }], reportedJourneyIds: [] } }, /readback\.journeys/],
        ['an unknown suite', { ...receipt, suite: 'something-else' }, /unknown RWT suite/],
        // #1593 (Codex on #1655): a receipt with the whole-scenario budget row removed carries no coaching-request count.
        ['the coaching request budget row stripped', { ...receipt, rows: rows.filter((r) => r.step !== 'coaching request budget') }, /coaching request budget/],
        ['not an object', [receipt], /not a JSON object/],
    ])('%s → INCOMPLETE with a named error, never PASS', (_label, bad, message) => {
        const r = attempt(bad);
        expect(r.finalAcceptance).not.toBe('PASS');
        expect(r.status).toBe('binding_error');
        expect(r.errors.join(' ')).toMatch(message as RegExp);
    });

    it('THE PM CASE: an empty receipt with an empty worksheet (nothing to fail) is INCOMPLETE, not a false PASS', () => {
        const empty = { suite: SUITE, release: SHA, meta: receipt.meta, rows: [], readback: receipt.readback };
        const r = finalizeReceipt(empty, parseHumanWorksheet(humanWorksheet(SUITE, SHA, [JOURNEY], [])));
        expect(r.finalAcceptance).toBe('INCOMPLETE');
    });

    it('THE PM CASE: an unknown automated verdict beside all-PASS human checks is INCOMPLETE, not a false PASS', () => {
        const unknown = { ...receipt, rows: [{ ...automated[0], verdict: 'SKIPPED' }, automated[1], ...rows.slice(2)] };
        expect(finalizeReceipt(unknown, parseHumanWorksheet(done)).finalAcceptance).toBe('INCOMPLETE');
    });

    it('a human-recorded uh is required only for the synthetic fixture (a human recording proves it automatically)', () => {
        const humanFixture = { ...receipt, meta: { fixtureKind: 'human', runScope: 'full-gate' }, rows: [...rows.slice(0, 3), ...inventory, ...productRows] };
        const md = complete(humanWorksheet(SUITE, SHA, [JOURNEY], humanFixture.rows), { open_mic_coaching_relevant: 'PASS' });
        expect(finalizeReceipt(humanFixture, parseHumanWorksheet(md), readbackOk).finalAcceptance).toBe('PASS');
    });
});

describe('the finalization STEP itself (`pnpm rwt:finalize` → scripts/rwt-finalize-receipt.mts)', () => {
    // A full Gate 3 run's receipt (Sam, 16 Nov B: only that step stamps `full-gate`); `meta` overrides it for the scope controls.
    const run = (results: Record<string, string>, meta: Record<string, unknown> = { runScope: 'full-gate' }) => {
        const dir = mkdtempSync(path.join(tmpdir(), 'rwt-final-'));
        const receiptPath = path.join(dir, `${SUITE}.receipt.json`);
        const worksheetPath = path.join(dir, `${SUITE}.human-worksheet.md`);
        writeFileSync(receiptPath, JSON.stringify({ ...receipt, meta }));
        writeFileSync(worksheetPath, complete(humanWorksheet(SUITE, SHA, [JOURNEY], rows), results));
        const readbackPath = path.join(dir, `${SUITE}.readback-verdicts.json`);
        writeFileSync(readbackPath, JSON.stringify(readbackOk));
        const proc = spawnSync(path.resolve('node_modules/.bin/tsx'), ['scripts/rwt-finalize-receipt.mts', '--receipt', receiptPath, '--worksheet', worksheetPath, '--readback', readbackPath], { encoding: 'utf8' });
        const final = JSON.parse(readFileSync(path.join(dir, `${SUITE}.final.json`), 'utf8')) as Record<string, unknown>;
        return { code: proc.status, final };
    };
    const runRaw = (receiptText: string) => {
        const dir = mkdtempSync(path.join(tmpdir(), 'rwt-final-bad-'));
        const receiptPath = path.join(dir, `${SUITE}.receipt.json`);
        const worksheetPath = path.join(dir, `${SUITE}.human-worksheet.md`);
        writeFileSync(receiptPath, receiptText);
        writeFileSync(worksheetPath, complete(humanWorksheet(SUITE, SHA, [JOURNEY], rows), { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' }));
        const proc = spawnSync(path.resolve('node_modules/.bin/tsx'), ['scripts/rwt-finalize-receipt.mts', '--receipt', receiptPath, '--worksheet', worksheetPath], { encoding: 'utf8' });
        const written = readdirSync(dir).find((f) => f.endsWith('.final.json'))!;
        return { code: proc.status, final: JSON.parse(readFileSync(path.join(dir, written), 'utf8')) as Record<string, unknown> };
    };
    it('CASUALTY (real CLI): malformed JSON, empty rows, missing rows or an unknown verdict → exit 2 INCOMPLETE, never PASS', () => {
        for (const text of [
            '{ not json',
            JSON.stringify({ ...receipt, rows: [] }),
            JSON.stringify({ suite: SUITE, release: SHA, meta: receipt.meta, readback: receipt.readback }),
            JSON.stringify({ ...receipt, rows: [{ ...automated[0], verdict: 'OK' }, ...rows.slice(1)] }),
        ]) {
            const { code, final } = runRaw(text);
            expect(code).toBe(2);
            expect(final.finalAcceptance).toBe('INCOMPLETE');
            expect((final.errors as string[]).length).toBeGreaterThan(0);
        }
    }, 60_000);

    it('CONTROL (real CLI, Sam 16 Nov B): the same all-PASS receipt from a diagnostic run, or with no scope, exits 2 INCOMPLETE, never 0 PASS', () => {
        const allPass = { open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' };
        for (const meta of [{ runScope: 'diagnostic', diagnosticSpec: 'tests/live/rwt-open-mic-first-session.live.spec.ts' }, {}]) {
            const out = run(allPass, meta);
            expect(out.code).toBe(2);
            expect(out.final.finalAcceptance).toBe('INCOMPLETE');
        }
    }, 60_000);

    it('pending → exit 2 INCOMPLETE; all PASS → exit 0 PASS; any FAIL → exit 1 FAIL — bound to the same SHA, journey and receipt', () => {
        const pending = run({});
        expect(pending.code).toBe(2);
        expect(pending.final.finalAcceptance).toBe('INCOMPLETE');
        const pass = run({ open_mic_coaching_relevant: 'PASS', open_mic_uh_detected: 'PASS' });
        expect(pass.code).toBe(0);
        expect(pass.final).toMatchObject({ finalAcceptance: 'PASS', release: SHA, journeyIds: [JOURNEY], suite: SUITE, status: 'final' });
        expect(pass.final.receiptSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(pass.final.worksheetSha256).toMatch(/^[0-9a-f]{64}$/);
        const fail = run({ open_mic_coaching_relevant: 'FAIL', open_mic_uh_detected: 'PASS' });
        expect(fail.code).toBe(1);
        expect(fail.final.finalAcceptance).toBe('FAIL');
    }, 60_000);
});

// #1593 (Sam 1792317800 §1–2): the campaign admits the next case on the AUTOMATED half of finalization — the same receipt
// validation and readback settlement, no worksheet, human rows left out (never inferred).
describe('automatedEvaluation — the finalizer\'s automated half, for between-case admission', () => {
    const step = (rs: ReceiptRow[], name: string) => rs.find((r) => r.step === name)?.verdict;
    it('a valid receipt with its qualified readback: no errors, received telemetry settles PASS, no human row is returned', () => {
        const out = automatedEvaluation(receipt, readbackOk);
        expect(out).toMatchObject({ suite: SUITE, release: SHA, errors: [] });
        expect(step(out.rows, 'journey telemetry received')).toBe('PASS');
        expect(out.rows.some((r) => typeof r.evidence?.observationId === 'string')).toBe(false);
    });
    it('no readback leaves received telemetry HOLD; a HOLD journey keeps it HOLD', () => {
        expect(step(automatedEvaluation(receipt).rows, 'journey telemetry received')).toBe('HOLD');
        const held = { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], verdict: 'HOLD' }] };
        expect(step(automatedEvaluation(receipt, held).rows, 'journey telemetry received')).toBe('HOLD');
    });
    it.each([
        ['another suite\'s readback', { ...readbackOk, suite: 'focus-points-session' }, /readback verdicts name suite/],
        ['another release\'s readback', { ...readbackOk, release: 'b'.repeat(40) }, /different release/],
        ['a readback for other journeys', { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], journeyId: 'journey-x' }] }, /bound journeys/],
    ])('%s is an error, never a settlement', (_label, rb, message) => {
        expect(automatedEvaluation(receipt, rb).errors.join(' ')).toMatch(message as RegExp);
    });
    it('a receipt with a required row stripped is an error', () => {
        const stripped = { ...receipt, rows: rows.filter((r) => r.step !== 'coaching request budget') };
        expect(automatedEvaluation(stripped, readbackOk).errors.join(' ')).toMatch(/coaching request budget/);
    });
});
