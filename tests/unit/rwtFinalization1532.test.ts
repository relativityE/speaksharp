// @vitest-environment node
/**
 * #1532 Codex P1s r4121232394 / r4121232419 (PO disposition: full loop 4, 2026-09-28).
 *  - A receipt must be able to finalize to PASS: the readback outcome is merged into `journey telemetry received`, and
 *    exactly two PO-named rows are non-gating (their HOLD reports, never blocks; a FAIL still gates).
 *  - Inventory "received" is proven by qualification stages bound to the recording journey, not claimed.
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    finalizeReceipt, humanWorksheet, NON_GATING_ROWS, parseHumanWorksheet, receiptAcceptance, recordRunOwnedCleanup, requiredAutomatedRows, type ReceiptRow,
} from '../live/helpers/rwtAcceptance';
import { coachingReviewRecord, REVIEW_ONLY_RUBRIC, writeCoachingReview } from '../live/helpers/rwtCoachingJudge';
import { exchangeTimeline } from '../live/helpers/rwtCoachingCollector';
import { QUALIFICATION_STAGES } from '../../frontend/src/services/telemetry/completenessGate';

const SUITE = 'open-mic-first-session';
const SHA = 'b'.repeat(40);
const J = 'journey-rec';
const STAGES = ['session_during', 'session_after_open_mic', 'share_feedback', 'analytics_inventory', 'session_pdf_export'];
const pass = (step: string): ReceiptRow => ({ step, verdict: 'PASS', detail: 'ok' });
const hold = (step: string): ReceiptRow => ({ step, verdict: 'HOLD', detail: 'pending' });
const humanRow = (id: string): ReceiptRow => ({
    step: `human: ${id}`, verdict: 'HUMAN', detail: 'named human RWT observation',
    evidence: { observationId: id, runbookRow: 'row', passCriterion: 'c', recorded: 'pending' },
});
const rows: ReceiptRow[] = [
    pass('session saved'), hold('signup-stage telemetry received'), hold('base_q4 primary'), hold('journey telemetry received'),
    // #1532 Codex P1 r4126400982: the rest of the automated rows every Open Mic receipt carries.
    pass('telemetry decodable'), pass('signup-stage telemetry (user class)'), pass('journey telemetry (canary class)'), pass('receipt content-free'),
    humanRow('open_mic_coaching_relevant'), humanRow('open_mic_uh_detected'),
];
// #1532 r4127338275: the complete receipt carries every product-outcome row too (from the code-owned inventory).
const completeWith = (suite: string, base: ReceiptRow[]): ReceiptRow[] => [
    ...base,
    ...requiredAutomatedRows(suite)!.product.filter((step) => !base.some((r) => r.step === step))
        .map((step) => (step === 'base_q4 primary' ? hold(step) : pass(step))),
];
rows.push(...completeWith(SUITE, rows).slice(rows.length));
const receipt = { suite: SUITE, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate' }, rows,
    readback: { journeys: [{ journeyId: J, stages: STAGES }], reportedJourneyIds: ['other'], missingBindings: [] } };
const readbackOk = { suite: SUITE, release: SHA, journeys: [{ journeyId: J, stages: STAGES, verdict: 'QUALIFIED' }], missingBindings: [] };
const worksheetDone = () => {
    const md = humanWorksheet(SUITE, SHA, [J, 'other'], rows);
    return parseHumanWorksheet(md.split('\n').map((l) => (l.startsWith('| `open_mic_') ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-09-28 |') : l)).join('\n'));
};

describe('non-gating rows (PO 2026-09-28): exactly two, HOLD only', () => {
    it('the allowlist is exactly the two PO-named rows, each with a reason', () => {
        expect(Object.keys(NON_GATING_ROWS).sort()).toEqual(['base_q4 primary', 'signup-stage telemetry received']);
        for (const reason of Object.values(NON_GATING_ROWS)) expect(reason).toMatch(/PO 2026-09-28/);
        // PO 2026-11-11: no exemptions for um, uh or ah. An "ah" (or "uh") corpus HOLD gates like any other HOLD; a FAIL gates.
        const pass = (step: string): ReceiptRow => ({ step, verdict: 'PASS', detail: 'ok' } as ReceiptRow);
        for (const word of ['um', 'uh', 'ah']) {
            const held = receiptAcceptance([pass('session saved'), { step: `filler "${word}" vs corpus`, verdict: 'HOLD', detail: 'an anchor is missing' } as ReceiptRow]);
            expect([held.acceptance, held.automatedRowsAllPass]).toEqual(['INCOMPLETE', false]);
            expect(held.nonGating).toEqual([]);
        }
        const ahFail = receiptAcceptance([pass('session saved'), { step: 'filler "ah" vs corpus', verdict: 'FAIL', detail: 'missed' } as ReceiptRow]);
        expect([ahFail.acceptance, ahFail.automatedRowsAllPass]).toEqual(['FAIL', false]);
    });
    it('CASUALTY: those two HOLDs alone no longer make a run INCOMPLETE; any other HOLD still does', () => {
        expect(receiptAcceptance([pass('a'), hold('signup-stage telemetry received'), hold('base_q4 primary')]).acceptance).toBe('PASS');
        expect(receiptAcceptance([pass('a'), hold('base_q4 primary'), hold('journey telemetry received')]).acceptance).toBe('INCOMPLETE');
    });
    it('a FAIL on a non-gating row still gates (only HOLD is exempt)', () => {
        expect(receiptAcceptance([pass('a'), { step: 'base_q4 primary', verdict: 'FAIL', detail: 'x' }]).acceptance).toBe('FAIL');
    });
    it('non-gating rows stay visible in the acceptance result', () => {
        expect(receiptAcceptance(rows).nonGating.map((n) => n.step).sort()).toEqual(['base_q4 primary', 'signup-stage telemetry received']);
    });
});

describe('finalizeReceipt merges the readback outcome', () => {
    it('CASUALTY (the defect): without a readback, a run with clean humans stays INCOMPLETE on journey telemetry received', () => {
        const r = finalizeReceipt(receipt, worksheetDone());
        expect(r.finalAcceptance).toBe('INCOMPLETE');
    });
    it('GREEN: every bound journey QUALIFIED and nothing missing → journey telemetry received PASS → final PASS', () => {
        const r = finalizeReceipt(receipt, worksheetDone(), readbackOk);
        expect(r.errors).toEqual([]);
        expect(r.rows.find((x) => x.step === 'journey telemetry received')?.verdict).toBe('PASS');
        expect(r.finalAcceptance).toBe('PASS');
    });
    it('a HOLD journey, or a missing binding, keeps the row HOLD → INCOMPLETE (never PASS)', () => {
        for (const rb of [
            { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], verdict: 'HOLD' }] },
            { ...readbackOk, missingBindings: ['share_feedback'] },
            { ...readbackOk, journeys: [] },
        ]) expect(finalizeReceipt(receipt, worksheetDone(), rb).finalAcceptance).toBe('INCOMPLETE');
    });
    // #1258 (#1563, Codex r4197007854): an OBSERVED received failure is FAIL, never folded into missing evidence (HOLD).
    it('CASUALTY r4197007854: a FAIL journey makes journey telemetry received FAIL → final FAIL (never INCOMPLETE, never PASS)', () => {
        const r = finalizeReceipt(receipt, worksheetDone(), { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], verdict: 'FAIL' }] });
        expect(r.errors).toEqual([]);
        const row = r.rows.find((x) => x.step === 'journey telemetry received');
        expect(row?.verdict).toBe('FAIL');
        expect(row?.evidence).toMatchObject({ readbackFailed: 1, readbackQualified: 0 });
        expect(r.finalAcceptance).toBe('FAIL');
    });
    it('CASUALTY: a readback for another suite, release, journey set or stage set is a binding error, never PASS', () => {
        for (const rb of [
            { ...readbackOk, suite: 'focus-points-session' },
            { ...readbackOk, release: 'c'.repeat(40) },
            { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], journeyId: 'someone-else' }] },
            { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], stages: ['session_during'] }] },
            { ...readbackOk, journeys: [{ ...readbackOk.journeys[0], verdict: 'QUALIFIED-ish' }] },
            'not an object',
        ]) {
            const r = finalizeReceipt(receipt, worksheetDone(), rb as never);
            expect(r.finalAcceptance).toBe('INCOMPLETE');
            expect(r.errors.join(' ')).toMatch(/readback/);
        }
    });
    it('the CLI accepts --readback and exits 0 PASS only with a matching, all-qualified readback', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'rwt-final4-'));
        const rp = path.join(dir, `${SUITE}.receipt.json`);
        const wp = path.join(dir, `${SUITE}.human-worksheet.md`);
        const bp = path.join(dir, `${SUITE}.readback-verdicts.json`);
        writeFileSync(rp, JSON.stringify(receipt));
        const md = humanWorksheet(SUITE, SHA, [J, 'other'], rows).split('\n')
            .map((l) => (l.startsWith('| `open_mic_') ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-09-28 |') : l)).join('\n');
        writeFileSync(wp, md);
        const cli = (extra: string[]) => spawnSync(path.resolve('node_modules/.bin/tsx'),
            ['scripts/rwt-finalize-receipt.mts', '--receipt', rp, '--worksheet', wp, ...extra], { encoding: 'utf8' });
        expect(cli([]).status).toBe(2);
        writeFileSync(bp, JSON.stringify(readbackOk));
        const ok = cli(['--readback', bp]);
        expect(ok.status).toBe(0);
        expect(JSON.parse(readFileSync(path.join(dir, `${SUITE}.final.json`), 'utf8')).readbackSha256).toMatch(/^[0-9a-f]{64}$/);
        writeFileSync(bp, JSON.stringify({ ...readbackOk, release: 'c'.repeat(40) }));
        expect(cli(['--readback', bp]).status).toBe(2);
    }, 60_000);
});

describe('inventory "received" is proven by stages, not claimed', () => {
    const stage = (name: string) => QUALIFICATION_STAGES.find((s) => s.stage === name);
    it('analytics_inventory requires the Products menu and the saved-review revisit; session_pdf_export requires the PDF', () => {
        expect(stage('analytics_inventory')?.requiredFamilies).toEqual(['products_menu_opened', 'saved_review_revisited']);
        expect(stage('session_pdf_export')?.requiredFamilies).toEqual(['session_pdf_downloaded']);
    });
});

describe('the suites follow the v12 order and bind each inventory event to the journey it lands in', () => {
    const src = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8');
    const at = (text: string, needle: string) => {
        const i = text.indexOf(needle);
        if (i <= 0) throw new Error(`not found in source: ${needle}`);
        return i;
    };

    it('Open Mic (v12 order): menu in place → Analytics (detail, reload, then Back → PDF) → feedback; PDF bound where it lands', () => {
        const om = src('live/rwt-open-mic-first-session.live.spec.ts');
        const menu = at(om, "test.step('Products menu opened on the session page (inventory, recording journey)'");
        const analytics = at(om, "test.step('row 6 — Analytics action, PDF, session detail and reload'");
        const feedback = at(om, "test.step('row 7 — share feedback'");
        expect(menu).toBeLessThan(analytics);
        expect(analytics).toBeLessThan(feedback);
        expect(om).toMatch(/analyticsThroughActions\(page, persistedId, transcriptDigest, savedCoaching, \/\\ba minute\\b\/i, downloadPdf\)/);
        // The PDF is reached the way the person reaches it after the reload: the detail's own Back to Dashboard control.
        const pdf = om.slice(at(om, 'const downloadPdf = async'));
        expect(at(pdf, "getByRole('link', { name: 'Back to Dashboard' })")).toBeLessThan(at(pdf, 'download-pdf-btn-${persistedId}'));
        expect(om).toMatch(/recording: \['session_during', 'session_after_open_mic', 'analytics_inventory'\],[\s\S]{0,300}repeatRecording: \['session_during', 'session_interrupted_repeat'\],[\s\S]{0,400}feedback: true, pdfExport: true,/);
    });

    it('analyticsThroughActions runs afterReload only after the detail opened and its reload was checked', () => {
        const rj = src('live/helpers/rwtJourney.ts');
        const fn = rj.slice(rj.indexOf('export async function analyticsThroughActions'));
        expect(fn).not.toContain('onListed');
        expect(at(fn, 'await open.click();')).toBeLessThan(at(fn, 'await page.reload('));
        expect(at(fn, 'await page.reload(')).toBeLessThan(at(fn, 'if (afterReload) await afterReload();'));
    });

    it('Focus (v12 order): menu in place → Analytics → feedback; declares analytics_inventory in the recording journey', () => {
        const fp = src('live/helpers/rwtFocusPointsJourney.ts');
        const menu = at(fp, "test.step('Products menu opened on the session page (inventory, recording journey)'");
        const analytics = at(fp, "test.step('row 12 — the saved session in Analytics'");
        expect(menu).toBeLessThan(analytics);
        expect(analytics).toBeLessThan(at(fp, "test.step('share feedback'"));
        expect(fp).toMatch(/recording: \['session_during', 'session_after_focus_points', 'analytics_inventory'\]/);
    });

    it('the navigation suite qualifies no journey, so it writes no by-construction HOLD telemetry rows', () => {
        expect(src('live/rwt-products-navigation.live.spec.ts')).toMatch(/telemetryClassRows\(receipt, tap, false, false\)/);
        const rj = src('live/helpers/rwtJourney.ts');
        const fn = rj.slice(rj.indexOf('export function telemetryClassRows'));
        expect(at(fn, 'if (!qualifies) return { canaryJourneys, userJourneys };')).toBeLessThan(at(fn, "'journey telemetry (canary class)'"));
    });
});

/**
 * #1532 Codex P1 r4126400982 (PM RETURN 5877389745) — a receipt must carry its suite's required automated rows exactly
 * once, checked before any worksheet or readback is applied. Each casualty is given every OTHER condition for PASS (all
 * human checks PASS and a fully QUALIFIED readback), so the only thing standing between it and a false PASS is this check.
 */
describe('required automated-row inventory: a receipt that lost a gating row can never finalize PASS', () => {
    const without = (step: string) => ({ ...receipt, rows: rows.filter((r) => r.step !== step) });
    const finalize = (r: unknown) => finalizeReceipt(r, worksheetDone(), readbackOk);

    it('CONTROL: the complete receipt with a qualified readback still finalizes PASS, unchanged', () => {
        const r = finalize(receipt);
        expect(r).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
    });

    it('CASUALTY: "journey telemetry received" missing → binding error, never PASS (the readback has nothing to settle)', () => {
        const r = finalize(without('journey telemetry received'));
        expect(r.finalAcceptance).not.toBe('PASS');
        expect(r.status).toBe('binding_error');
        expect(r.errors.join(' ')).toMatch(/missing the required automated row "journey telemetry received"/);
    });

    it('CASUALTY: "journey telemetry received" duplicated → binding error, never PASS', () => {
        const dup = { ...receipt, rows: [...rows, { step: 'journey telemetry received', verdict: 'HOLD' as const, detail: 'again' }] };
        const r = finalize(dup);
        expect(r.finalAcceptance).not.toBe('PASS');
        expect(r.errors.join(' ')).toMatch(/"journey telemetry received" 2 times/);
    });

    it('CASUALTY: another gating row missing ("receipt content-free") → binding error, never PASS', () => {
        const r = finalize(without('receipt content-free'));
        expect(r.finalAcceptance).not.toBe('PASS');
        expect(r.errors.join(' ')).toMatch(/missing the required automated row "receipt content-free"/);
    });

    it('CASUALTY: "journey telemetry received" arriving already PASS (no readback) cannot finalize PASS', () => {
        const preset = { ...receipt, rows: rows.map((r) => (r.step === 'journey telemetry received' ? { ...r, verdict: 'PASS' as const } : r)) };
        const r = finalizeReceipt(preset, worksheetDone());
        expect(r.finalAcceptance).not.toBe('PASS');
        expect(r.errors.join(' ')).toMatch(/arrived as PASS; only the readback merge may settle it/);
    });

    it('the inventory is closed per suite; returning-user keeps its deliberate no-readback shape', () => {
        const always = ['telemetry decodable', 'signup-stage telemetry (user class)', 'signup-stage telemetry received', 'receipt content-free'];
        const readbackRows = ['journey telemetry (canary class)', 'journey telemetry received'];
        expect(requiredAutomatedRows('open-mic-first-session')).toMatchObject({ required: [...always, ...readbackRows], absent: [] });
        // R5 (nightly audit Dec 23): J3.a never writes the retired 'not-detected explained', so carrying it is refused.
        expect(requiredAutomatedRows('focus-points-session')).toMatchObject({ required: [...always, ...readbackRows], absent: ['not-detected explained'] });
        // #1532 r4126745141: only the partial run carries its own cleanup row.
        expect(requiredAutomatedRows('focus-points-partial')).toMatchObject({ required: [...always, ...readbackRows, 'run-owned cleanup'], absent: [] });
        expect(requiredAutomatedRows('returning-user-navigation')).toMatchObject({ required: always, absent: readbackRows });
        expect(requiredAutomatedRows('something-else')).toBeNull();
    });

    it('every required row name is one the suites actually write (no inventory entry can drift from the source)', () => {
        const src = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8');
        const writers = ['live/helpers/rwtJourney.ts', 'live/rwt-open-mic-first-session.live.spec.ts', 'live/helpers/rwtFocusPointsJourney.ts',
            'live/rwt-products-navigation.live.spec.ts'].map(src).join('\n');
        for (const step of [...requiredAutomatedRows('open-mic-first-session')!.required]) expect(writers).toContain(`'${step}'`);
    });
});

/**
 * #1532 Codex P1 r4126745141 (PM RETURN 5878021743) — the Focus PARTIAL receipt must carry its own verified cleanup,
 * recorded BEFORE the receipt is written; a cleanup failure can never finalize PASS.
 */
describe('Focus partial: cleanup is verified before the receipt is written, and bound into finalization', () => {
    type Row = { step: string; verdict: string; detail: string };
    const collect = () => { const out: Row[] = []; return { out, row: (step: string, verdict: string, detail: string) => { out.push({ step, verdict, detail }); } }; };

    it('successful cleanup (UID returned) → exactly one PASS row, and it reports deletion', async () => {
        const { out, row } = collect();
        await expect(recordRunOwnedCleanup(row as never, async () => 'uid-1')).resolves.toBe(true);
        expect(out).toEqual([{ step: 'run-owned cleanup', verdict: 'PASS', detail: expect.stringMatching(/deleted and zero residue was verified/) }]);
    });

    it('cleanup throwing (deletion unproven / residue) → FAIL row, no throw escapes, and the error text is never recorded', async () => {
        const { out, row } = collect();
        await expect(recordRunOwnedCleanup(row as never, async () => { throw new Error('rwt-journey-secret@example.com residue in sessions'); })).resolves.toBe(false);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ step: 'run-owned cleanup', verdict: 'FAIL' });
        expect(JSON.stringify(out)).not.toMatch(/secret@example\.com|residue in sessions/);
    });

    it('no account to delete ("" returned) → FAIL, never PASS', async () => {
        const { out, row } = collect();
        await expect(recordRunOwnedCleanup(row as never, async () => '')).resolves.toBe(false);
        expect(out[0]).toMatchObject({ verdict: 'FAIL' });
    });

    const partialBase = completeWith('focus-points-partial', rows.filter((r) => !r.step.startsWith('human:')));
    const partialReceipt = (cleanup: ReceiptRow | null) => ({
        ...receipt, suite: 'focus-points-partial',
        rows: [...partialBase, ...(cleanup ? [cleanup] : []),
            { step: 'human: focus', verdict: 'HUMAN' as const, detail: 'named human RWT observation', evidence: { observationId: 'focus_coaching_covers_points', runbookRow: 'row', passCriterion: 'c', recorded: 'pending' } }],
    });
    const partialDone = (r: { rows: ReceiptRow[] }) => parseHumanWorksheet(humanWorksheet('focus-points-partial', SHA, [J, 'other'], r.rows).split('\n')
        .map((l) => (l.startsWith('| `focus_') ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-09-28 |') : l)).join('\n'));
    const partialReadback = { ...readbackOk, suite: 'focus-points-partial' };

    it('CONTROL: a partial receipt with a PASS cleanup row, human PASS and a qualified readback finalizes PASS', () => {
        const r = partialReceipt({ step: 'run-owned cleanup', verdict: 'PASS', detail: 'verified' });
        expect(finalizeReceipt(r, partialDone(r), partialReadback)).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
    });

    it('CASUALTY: cleanup FAIL row → final FAIL, never PASS, even with everything else passing', () => {
        const r = partialReceipt({ step: 'run-owned cleanup', verdict: 'FAIL', detail: 'failed' });
        expect(finalizeReceipt(r, partialDone(r), partialReadback).finalAcceptance).toBe('FAIL');
    });

    it('CASUALTY: the cleanup row missing → binding error, never PASS', () => {
        const r = partialReceipt(null);
        const out = finalizeReceipt(r, partialDone(r), partialReadback);
        expect(out.finalAcceptance).not.toBe('PASS');
        expect(out.errors.join(' ')).toMatch(/missing the required automated row "run-owned cleanup"/);
    });

    it('order and idempotency: cleanup runs before write() in the partial branch; only a verified deletion clears the owner; afterEach remains the fallback', () => {
        const focus = readFileSync(path.resolve(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        // #1593 (Sam, #1662 RETURN on f527a033 item 1): the partial run's own cleanup verdict deletes through the journey's ONE
        // owned deletion (never a second), before the receipt is written; only a settled deletion clears the owner.
        const branch = focus.slice(focus.indexOf("fixtureKey === 'focus_points_partial_tts'"));
        expect(branch.indexOf('recordRunOwnedCleanup(')).toBeGreaterThan(-1);
        expect(branch.indexOf('recordRunOwnedCleanup(')).toBeLessThan(branch.indexOf('receipt.write(testInfo,'));
        expect(branch).toContain('() => cleanup.run())');
        expect(branch).toMatch(/if \(await finalizeOwnedCleanup\(steps, receipt, cleanup, proof\) === 'deleted'\) \{ owner\.uid = ''; owner\.email = ''; \}/);
        expect(branch.indexOf('finalizeOwnedCleanup(')).toBeLessThan(branch.indexOf('receipt.write(testInfo,'));
        const spec = readFileSync(path.resolve(__dirname, '../live/rwt-focus-points-partial.live.spec.ts'), 'utf8');
        expect(spec).toMatch(/test\.afterEach\([\s\S]{0,300}await finalizer\.drain\(\);/);
    });
});

/** #1532 Codex P2 r4126745144 (PM RETURN 5878409074) — `automatedRowsAllPass` means every GATING automated row is PASS. */
describe('automatedRowsAllPass counts gating HOLD rows as not passing', () => {
    it('a gating automated HOLD → acceptance INCOMPLETE and automatedRowsAllPass false', () => {
        const a = receiptAcceptance([pass('session saved'), hold('journey telemetry received')]);
        expect(a).toMatchObject({ acceptance: 'INCOMPLETE', automatedRowsAllPass: false });
    });
    it('all gating automated rows PASS → true', () => {
        expect(receiptAcceptance([pass('session saved'), pass('journey telemetry received')]).automatedRowsAllPass).toBe(true);
    });
    it('a permitted NON-GATING HOLD does not make it false', () => {
        const a = receiptAcceptance([pass('session saved'), hold('signup-stage telemetry received'), hold('base_q4 primary')]);
        expect(a).toMatchObject({ acceptance: 'PASS', automatedRowsAllPass: true });
    });
    it('pending human observations stay outside the automated boolean', () => {
        const a = receiptAcceptance([pass('session saved'), humanRow('open_mic_coaching_relevant')]);
        expect(a).toMatchObject({ acceptance: 'INCOMPLETE', automatedRowsAllPass: true });
    });
});

/**
 * #1532 Codex P1 r4127338275 (PM RETURN 5879422189, loop 2/2) — every suite's closed PRODUCT-row inventory. For each suite the
 * canonical complete receipt (all human PASS, a QUALIFIED readback) finalizes PASS; removing ANY one required product row is
 * a binding error and never PASS. Discriminating on the parent: there, a receipt without product rows still reached PASS.
 */
describe('product-row inventory: a receipt missing any product outcome can never finalize PASS', () => {
    const SUITES = [
        { suite: 'open-mic-first-session', humans: ['open_mic_coaching_relevant', 'open_mic_uh_detected'], readback: true, extra: [] as string[] },
        { suite: 'focus-points-session', humans: ['focus_coaching_covers_points'], readback: true, extra: [] as string[] },
        { suite: 'focus-points-partial', humans: ['focus_coaching_covers_points'], readback: true, extra: ['run-owned cleanup'] },
        { suite: 'returning-user-navigation', humans: ['real_microphone_permission_prompt', 'mobile_stop_confirmation_visible'], readback: false, extra: [] as string[] },
    ];
    const always = ['telemetry decodable', 'signup-stage telemetry (user class)', 'receipt content-free'];
    const canonical = (s: (typeof SUITES)[number]) => {
        const automated: ReceiptRow[] = [
            ...always.map(pass), hold('signup-stage telemetry received'),
            ...(s.readback ? [pass('journey telemetry (canary class)'), hold('journey telemetry received')] : []),
            ...s.extra.map(pass),
            ...requiredAutomatedRows(s.suite)!.product.map((step) => (step === 'base_q4 primary' ? hold(step) : pass(step))),
        ];
        return { ...receipt, suite: s.suite, rows: [...automated, ...s.humans.map(humanRow)] };
    };
    const done = (r: { suite: string; rows: ReceiptRow[] }) => parseHumanWorksheet(humanWorksheet(r.suite, SHA, [J, 'other'], r.rows).split('\n')
        .map((l) => (/^\| `(open_mic_|focus_|real_microphone_|mobile_stop_)/.test(l) ? l.replace(/\| {2}\| {2}\|$/, '| PASS | PO · 2026-09-28 |') : l)).join('\n'));
    const finalize = (s: (typeof SUITES)[number], r: { suite: string; rows: ReceiptRow[] }) =>
        finalizeReceipt(r, done(r), s.readback ? { ...readbackOk, suite: s.suite } : undefined);

    for (const s of SUITES) {
        it(`${s.suite}: the canonical complete receipt finalizes PASS`, () => {
            expect(finalize(s, canonical(s))).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
        });
        it(`${s.suite}: removing EACH required product row → binding error, never PASS`, () => {
            const base = canonical(s);
            const product = requiredAutomatedRows(s.suite)!.product;
            expect(product.length).toBeGreaterThan(5);
            for (const step of product) {
                const r = finalize(s, { ...base, rows: base.rows.filter((row) => row.step !== step) });
                expect({ step, acceptance: r.finalAcceptance, bound: r.errors.some((e) => e.includes(`missing the required product row "${step}"`)) })
                    .toEqual({ step, acceptance: 'INCOMPLETE', bound: true });
                // Sam, 12-20: a second copy of the row is not evidence either, whatever either copy says.
                for (const verdict of ['PASS', 'FAIL'] as const) {
                    const twice = finalize(s, { ...base, rows: [...base.rows, { step, verdict, detail: 'again' }] });
                    expect({ step, pass: twice.finalAcceptance === 'PASS', bound: twice.errors.some((e) => e.includes(`"${step}" 2 times (exactly one is required)`)) })
                        .toEqual({ step, pass: false, bound: true });
                }
            }
        });
    }

    it('Focus full-only rows are not required of the partial run, and cleanup is not required of the full run', () => {
        expect(requiredAutomatedRows('focus-points-session')!.product).toEqual(expect.arrayContaining(['feedback', 'feedback retention']));
        expect(requiredAutomatedRows('focus-points-partial')!.product).not.toContain('feedback');
        expect(requiredAutomatedRows('focus-points-session')!.required).not.toContain('run-owned cleanup');
    });

    it('every product row name is one the suites actually write (the inventory cannot drift from the source)', () => {
        const src = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8');
        // #1258 (PM 6114590729): the coaching diagnostic chain and prompt-binding rows are written by their shared helpers.
        const writers = ['live/helpers/rwtJourney.ts', 'live/rwt-open-mic-first-session.live.spec.ts', 'live/helpers/rwtFocusPointsJourney.ts',
            'live/rwt-products-navigation.live.spec.ts', 'live/helpers/coachingFeedbackAdapter.ts', 'live/helpers/rwtCoachingCollector.ts',
            // AHT-02/03 (#1811): the Focus case rows are written by their own case-only helpers.
            'live/helpers/rwtFocusTakesDiffer.ts', 'live/helpers/rwtFocusEditCancel.ts', 'live/helpers/rwtFocusOpenMicIsolation.ts', 'live/helpers/rwtFocusSameTarget.ts', 'live/helpers/repeatMetricWording.ts',
            // P1 (E01): rwtJourney.ts writes 'Focus coaching length' through FOCUS_COACHING_INTEGRITY_ROW, named in its own helper.
            'live/helpers/rwtFocusCoachingIntegrity.ts',
            // J3.a/b (#1904): the privacy, saved-timing and repeat rows are named in their own case-only helper.
            'live/helpers/rwtJ3Evidence.ts',
            // Nightly audit Dec 23 (#13): the detection-engine row is named in its own helper.
            'live/helpers/rwtJ3Strengthen.ts',
            // #14 (#2302): the focus_points_decided row is named in its own helper.
            'live/helpers/rwtFocusDecidedEvent.ts',
            // J1.a (Sam on run 45014809858): the new account's 30-day trial row is named in its own helper.
            'live/helpers/rwtTrialGrant.ts',
            // J1.b D2 (PO 2026-12-20): the retention-succession row is named in its own helper.
            'live/helpers/rwtRetentionSuccession.ts',
            // Nightly audit Dec 23: J1.a's script-retention and review-vs-saved rows are named in their own helpers.
            'live/helpers/rwtScriptRetention.ts', 'live/helpers/rwtJ1aReviewChecks.ts'].map(src).join('\n');
        for (const s of SUITES) for (const step of requiredAutomatedRows(s.suite)!.product) {
            expect({ step, written: writers.includes(`'${step}'`) }).toEqual({ step, written: true });
        }
    });
});

/** #1532 Codex P1 r4127572196 (PM RETURN 5879843525) — returning-user's two release-level device checks are required. */
describe('returning-user: the real microphone prompt and the phone Stop are required human checks', () => {
    const IDS = ['real_microphone_permission_prompt', 'mobile_stop_confirmation_visible'];
    const automated: ReceiptRow[] = [
        pass('telemetry decodable'), pass('signup-stage telemetry (user class)'), hold('signup-stage telemetry received'), pass('receipt content-free'),
        ...requiredAutomatedRows('returning-user-navigation')!.product.map(pass),
    ];
    const nav = (ids: string[]) => ({ ...receipt, suite: 'returning-user-navigation', rows: [...automated, ...ids.map(humanRow)] });
    const worksheet = (r: { rows: ReceiptRow[] }, result = 'PASS') => parseHumanWorksheet(humanWorksheet('returning-user-navigation', SHA, [J, 'other'], r.rows).split('\n')
        .map((l) => (/^\| `(real_microphone_|mobile_stop_)/.test(l) ? l.replace(/\| {2}\| {2}\|$/, `| ${result} | PO · 2026-09-28 |`) : l)).join('\n'));

    it('CONTROL: both checks present and adjudicated PASS → final PASS', () => {
        const r = nav(IDS);
        expect(finalizeReceipt(r, worksheet(r))).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
    });
    for (const id of IDS) {
        it(`CASUALTY: "${id}" omitted from the receipt → binding error, never PASS`, () => {
            const r = nav(IDS.filter((x) => x !== id));
            const out = finalizeReceipt(r, worksheet(r));
            expect(out.finalAcceptance).not.toBe('PASS');
            expect(out.errors.join(' ')).toMatch(new RegExp(`missing the required human observation ${id}`));
        });
    }
    it('pending (unadjudicated) or FAIL adjudication → never PASS', () => {
        const r = nav(IDS);
        expect(finalizeReceipt(r, parseHumanWorksheet(humanWorksheet('returning-user-navigation', SHA, [J, 'other'], r.rows))).finalAcceptance).not.toBe('PASS');
        expect(finalizeReceipt(r, worksheet(r, 'FAIL')).finalAcceptance).toBe('FAIL');
    });
});

/**
 * Sam, 12-20 — the two coaching results the PO reads and signs after the nightly, from the REAL producers end to end: the test's own
 * packet writer and request list, a QUALIFIED readback, the exporter, then the same finalizer on the kept copies.
 */
describe('human-review evidence: the kept copies finalize like the originals, and only for the take the receipt itself names', () => {
    const { keepHumanReviewEvidence, reviewDir } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/human-review-evidence.cjs') as {
        keepHumanReviewEvidence: (a: Record<string, unknown>) => Promise<{ kept: boolean; reason: string }>; reviewDir: (env: Record<string, string>) => string };
    const live = path.resolve(__dirname, '../live');
    const source = ['rwt-open-mic-first-session.live.spec.ts', 'helpers/rwtJourney.ts'].map((f) => readFileSync(path.join(live, f), 'utf8')).join('\n');
    const manifest = JSON.parse(readFileSync(path.resolve(__dirname, '../..', 'tests/fixtures/rwt/rwt-fixtures.manifest.json'), 'utf8'));
    const entryOf = (key: string) => (manifest.fixtures ?? manifest)[key] as { sha256: string };
    const human = (id: string): ReceiptRow => {
        const m = new RegExp(`humanObservation\\(receipt, '${id}', '([^']+)', '([^']+)',\\s*['\`]([^\\n]+)['\`]\\);`).exec(source)!;
        return { step: `human: ${m[2]}`, verdict: 'HUMAN', detail: 'named human', evidence: { observationId: id, runbookRow: m[1], passCriterion: m[3].replace('${corpus.uh}', '10'), recorded: 'pending' } };
    };
    const digest = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
    const ids = (n: number) => ({ requestId: `00000000-0000-4000-8000-00000000000${n}`, attemptId: `10000000-0000-4000-8000-00000000000${n}` });
    const JID = '7d6c4787-062c-4cca-86a7-b8933a325a9c';

    async function keep(dispatch: 'J1' | 'J3.a', packetTake: number, editSheet: (md: string) => string = (md) => md) {
        const suite = dispatch === 'J1' ? 'open-mic-first-session' : 'focus-points-session';
        const product = dispatch === 'J1' ? 'open_mic' : 'focus_points';
        const fixture = dispatch === 'J1' ? 'open_mic_tts' : 'focus_points_tts';
        const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'human-review-real-')));
        const env = { RUNNER_TEMP: root };
        mkdirSync(reviewDir(env)); mkdirSync(path.join(root, 'test-results', 'rwt'), { recursive: true });
        vi.stubEnv('GITHUB_RUN_ID', '129'); vi.stubEnv('GITHUB_RUN_ATTEMPT', '1');
        const meta: Record<string, string | number | boolean | null> = { fixture, fixtureKind: 'synthetic', fixtureSha256: entryOf(fixture).sha256, runScope: 'full-gate' };
        const provenance = { requestProduct: product, httpStatus: 200, configuredModel: 'model-a', observedModel: 'model-a', promptSha256: digest('p'), attempts: 'gemini success',
            answerSource: 'fresh', provider: 'google_gemini', ...ids(packetTake), guardDecision: 'kept', preGuardSha256: null } as const;
        writeCoachingReview(reviewDir(env), coachingReviewRecord({ suite, release: SHA, fixture, rubric: REVIEW_ONLY_RUBRIC, questions: { none: true }, scores: null, rows: [], stage: 'base',
            input: { well: 'You opened with the plan.', next: 'Pause after it.', labels: [], statuses: [], omission: 'PASS', transcript: 'Here is our plan.', transcriptStatus: 'read', provenance } }),
        (file, text) => writeFileSync(file, text, { mode: 0o600 }), () => {}, meta);
        vi.unstubAllEnvs();
        const expected = { requestSha256: digest(ids(1).requestId), attemptSha256: digest(ids(1).attemptId), product, configuredModel: 'model-a', outcome: 'success' };
        const sent = (n: number) => ({ sent: { ...ids(n), clientAttempt: 1, sessionId: 's', product }, status: 200, outcome: 'answered', sentAt: 1, at: 2, clientMs: 1, diagnostics: null, suggestions: null });
        const special: Record<string, ReceiptRow> = {
            'base_q4 primary': hold('base_q4 primary'),
            'feedback diagnostic chain': { ...hold('feedback diagnostic chain'), evidence: { reasons: 'telemetry_not_received', expectedRequestSha256: expected.requestSha256,
                expectedAttemptSha256: expected.attemptSha256, expectedProduct: product, expectedConfiguredModel: 'model-a', expectedOutcome: 'success' } },
            'coaching request budget': { ...pass('coaching request budget'), evidence: { exchangeTimeline: exchangeTimeline([sent(1), sent(2)] as never) } },
        };
        const humans = dispatch === 'J1' ? ['open_mic_coaching_relevant', 'open_mic_uh_detected'] : ['focus_coaching_covers_points'];
        const required = requiredAutomatedRows(suite)!;
        const all: ReceiptRow[] = [...new Set([...required.required, ...required.product, 'coaching request budget'])]
            .map((step) => special[step] ?? (['signup-stage telemetry received', 'journey telemetry received'].includes(step) ? hold(step) : pass(step)));
        all.push(...humans.map(human));
        const original = { suite, release: SHA, meta, rows: all, readback: { journeys: [{ journeyId: JID, stages: STAGES }], reportedJourneyIds: [], missingBindings: [] } };
        const readback = { suite, release: SHA, journeys: [{ journeyId: JID, stages: STAGES, verdict: 'QUALIFIED' }], missingBindings: [],
            coachingDiagnostic: { release: SHA, verdict: 'PASS', reasons: [], expected } };
        writeFileSync(path.join(root, 'test-results', 'rwt', `${suite}.human-worksheet.md`), editSheet(humanWorksheet(suite, SHA, [JID], all)));
        const result = await keepHumanReviewEvidence({ cwd: root, env, dispatch, binding: { runId: '129', attempt: 1, orchestrationSha: 'a'.repeat(40), servedSha: SHA },
            files: new Map([[`${suite}.receipt.json`, JSON.stringify(original)], [`${suite}.readback-verdicts.json`, JSON.stringify(readback)]]) });
        return { root, suite, original, readback, result, out: path.join(root, 'nightly-human-review') };
    }
    const signed = (md: string) => parseHumanWorksheet(md.split('\n').map((l) => l.replace(/^(\| `(?:open_mic|focus)_.*)\| {2}\| {2}\|$/, '$1| PASS | PO · 2026-12-20 |')).join('\n'));

    for (const dispatch of ['J1', 'J3.a'] as const) {
        it(`${dispatch}: the matching take is kept and its signed copies finalize PASS, exactly as the originals do`, async () => {
            const k = await keep(dispatch, 1);
            try {
                expect(k.result).toEqual({ kept: true, reason: 'kept' });
                const read = (name: string) => readFileSync(path.join(k.out, `${k.suite}.${name}`), 'utf8');
                const sheet = signed(read('human-worksheet.md'));
                const kept = finalizeReceipt(JSON.parse(read('receipt.json')), sheet, JSON.parse(read('readback-verdicts.json')));
                const original = finalizeReceipt(k.original, sheet, k.readback);
                expect([kept.errors, kept.finalAcceptance]).toEqual([[], 'PASS']);
                expect(original.finalAcceptance).toBe('PASS');
                expect(kept.rows.map((r) => [r.step, r.verdict])).toEqual(original.rows.map((r) => [r.step, r.verdict]));
            } finally { rmSync(k.root, { recursive: true, force: true }); }
        });
        // Sam, 12-20: the unsigned worksheet is kept only when it is exactly what the generator writes for this receipt.
        it(`${dispatch}: text added to any line of the worksheet, or a line added or removed, keeps nothing`, async () => {
            let lines = 0;
            await keep(dispatch, 1, (md) => { lines = md.split('\n').length; return md; }).then((k) => rmSync(k.root, { recursive: true, force: true }));
            expect(lines).toBeGreaterThan(13);
            const edits: Array<(l: string[]) => string[]> = Array.from({ length: lines }, (_, i) => (l: string[]) => l.map((x, at) => (at === i ? `${x} planted` : x)));
            edits.push((l) => [...l, 'planted'], (l) => l.slice(0, -2), (l) => l.filter((x) => !x.startsWith('passes')), (l) => l.map((x) => x.replace('|  |  |', '| PASS |  |')));
            for (const edit of edits) {
                const k = await keep(dispatch, 1, (md) => edit(md.split('\n')).join('\n'));
                try { expect([k.result, existsSync(k.out)]).toEqual([{ kept: false, reason: 'unexpected-content' }, false]); } finally { rmSync(k.root, { recursive: true, force: true }); }
            }
        });
        it(`${dispatch}: another take of the same run and release keeps nothing`, async () => {
            const k = await keep(dispatch, 2);
            try { expect([k.result, existsSync(k.out)]).toEqual([{ kept: false, reason: 'not-the-same-take' }, false]); } finally { rmSync(k.root, { recursive: true, force: true }); }
        });
    }
});
