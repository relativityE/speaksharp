// @vitest-environment node
/**
 * #1532 Codex P1s r4121232394 / r4121232419 (PO disposition: full loop 4, 2026-09-28).
 *  - A receipt must be able to finalize to PASS: the readback outcome is merged into `journey telemetry received`, and
 *    exactly two PO-named rows are non-gating (their HOLD reports, never blocks; a FAIL still gates).
 *  - Inventory "received" is proven by qualification stages bound to the recording journey, not claimed.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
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
import { exchangeTimeline, readSavedPromptObservation } from '../live/helpers/rwtCoachingCollector';
import { FILLER_MARKS, FILLER_PASS_KEY } from '../../frontend/src/contracts/fillerMethod';
import { QUALIFICATION_STAGES } from '../../frontend/src/services/telemetry/completenessGate';
import { type Page } from '@playwright/test';
import { COLD_SWITCH_ROW, COLD_SWITCH_ROW_ID, FOCUS_DOWNLOADING_COPY_IS_EVIDENCE_ONLY, J1_END_BRIEF_WRITE_ALLOWED, MEANING_CACHE_NAME, SPEECH_V2_CACHE_NAME, runtimeRedownloadIsEvidenceOnly, BRIEF_WRITE_TABLES, READY_HOLD_READS, briefWriteVerdict, cacheMarkerOf, judgeColdSwitch, pinnedModelCaches, readOwnedBriefRows, readFocusInPage, readModelCachesInPage, runColdSwitch, seenAcross, signedInAs, type CacheMarker, type CacheRead, type FocusRead, type OwnedBriefRows, type PinnedCaches, type StoredFile } from '../live/helpers/rwtColdSwitch';
import { type HttpCacheMode, type ModelRequestCoverage, type ModelTransfer } from '../live/helpers/modelReuseWitness';
import { MEANING_MODEL_CACHE, meaningModelResponsePins } from '../../frontend/src/services/objective/meaning/meaningAssetPins';
import { CANDIDATES } from '../../frontend/src/services/transcription/candidateRegistry';
import sttConfig from '../../frontend/src/config/private-stt.config.json';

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
    ...[...requiredAutomatedRows(suite)!.product, ...(requiredAutomatedRows(suite)!.conditional ?? [])].filter((step) => !base.some((r) => r.step === step))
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
            ...(requiredAutomatedRows(s.suite)!.conditional ?? []).map(pass),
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
        if (s.suite === 'focus-points-session') it('J3.a finalizes with the reason its two takes had no numbers to compare, and with neither or both it does not', () => {
            const base = canonical(s), [step] = requiredAutomatedRows(s.suite)!.conditional!;
            const without = { ...base, rows: base.rows.filter((row) => row.step !== step) }, meta = { ...base.meta, numericNotComparable: 'first-take-not-comparable' };
            expect(finalize(s, { ...without, meta } as never)).toMatchObject({ status: 'final', finalAcceptance: 'PASS', errors: [] });
            for (const r of [without, { ...base, meta }, { ...base, rows: [...base.rows, base.rows.find((row) => row.step === step)!] }, { ...without, meta: { ...meta, numericNotComparable: 'planted' } }]) expect(finalize(s, r as never)).toMatchObject({ status: 'binding_error', finalAcceptance: 'INCOMPLETE' });
            const failed = { ...base, rows: base.rows.map((row) => (row.step === step ? { ...row, verdict: 'FAIL' as const } : row)) };
            expect(finalize(s, failed)).toMatchObject({ finalAcceptance: 'FAIL' });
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
            // PO human test 24 Dec: the download-bar row (J3 here, J1.a in the J1 spec) is named in its own helper.
            'live/helpers/rwtDownloadBar.ts',
            // J1.a (Sam on run 45014809858): the new account's 30-day trial row is named in its own helper.
            'live/helpers/rwtTrialGrant.ts',
            // J1.b D2 (PO 2026-12-20): the retention-succession row is named in its own helper.
            'live/helpers/rwtRetentionSuccession.ts',
            // Nightly audit Dec 23: J1.a's script-retention and review-vs-saved rows are named in their own helpers.
            'live/helpers/rwtScriptRetention.ts', 'live/helpers/rwtJ1aReviewChecks.ts',
            // F9 (PO human test 24 Dec): J1's Open Mic → Focus Points row is named in its own helper.
            'live/helpers/rwtColdSwitch.ts',
            // PO 2026-12-26: the invented name or number rows (J1.a, J1.b, J3.a, J3.b) are named beside their rule.
            'live/helpers/rwtCoachingJudge.ts',
            // PO human test 2026-12-27: J1.a's row after Stop and J3.a's Open Mic return are named in their own helpers.
            'live/helpers/rwtAfterStop.ts', 'live/helpers/rwtFocusToOpenMic.ts'].map(src).join('\n');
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
        keepHumanReviewEvidence: (a: Record<string, unknown>) => Promise<{ kept: boolean; reason: string; pairSha256?: string }>; reviewDir: (env: Record<string, string>) => string };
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
        // Use the actual saved-input producer, not a hand-built packet metric shape. The query port is a synthetic fixture;
        // both the closed pace flag and the filler method version must survive this real writer/keeper boundary.
        const owner = 'fixture-owner', sessionId = 'fixture-session';
        const data: Record<string, unknown> = {
            sessions: { id: sessionId, user_id: owner, product, transcript: 'Here is our plan.', transcript_state: 'available',
                total_words: 4, wpm: 120, duration: 2, pause_metrics: { totalPauses: 2, [FILLER_PASS_KEY]: FILLER_MARKS.agreedAndSettled } },
            objective_session: { id: 'fixture-objective', brief_id: 'fixture-brief' },
            objective_brief: { event_goal: 'Plan' },
            objective_brief_point: [{ id: 'fixture-point', label: 'Open with the plan' }],
            objective_evidence: [{ brief_point_id: 'fixture-point', verdict: 'detected', detected_at_seconds: 1 }],
        };
        const from = (table: string) => {
            const result = { data: data[table], error: null };
            const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: () => Promise.resolve(result),
                then: (resolve: (v: typeof result) => unknown) => Promise.resolve(result).then(resolve) };
            return q;
        };
        const observed = await readSavedPromptObservation({ from } as never, owner, sessionId, product);
        expect(observed.state).toBe('available');
        if (observed.state !== 'available') throw Error('synthetic saved-input fixture failed');
        expect(observed.saved.metrics).toHaveProperty('pace_action_words_verified', true);
        expect(observed.saved.metrics.pause_metrics).toMatchObject({ [FILLER_PASS_KEY]: FILLER_MARKS.agreedAndSettled });
        const review = { promptInputs: observed.saved, promptInputsStatus: 'unverified' as const, recomputedPromptSha256: null,
            preGuard: null, preGuardStatus: 'none' as const, providerAnswered: false };
        writeCoachingReview(reviewDir(env), coachingReviewRecord({ suite, release: SHA, fixture, rubric: REVIEW_ONLY_RUBRIC, questions: { none: true }, scores: null, rows: [], stage: 'base',
            input: { well: 'You opened with the plan.', next: 'Pause after it.', labels: [], statuses: [], omission: 'PASS', transcript: 'Here is our plan.', transcriptStatus: 'read', provenance, review } }),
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
        const all: ReceiptRow[] = [...new Set([...required.required, ...required.product, ...(required.conditional ?? []), 'coaching request budget'])]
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
    const signedText = (md: string) => md.split('\n').map((l) => l.replace(/^(\| `(?:open_mic|focus)_.*)\| {2}\| {2}\|$/, '$1| PASS | PO · 2026-12-20 |')).join('\n');
    const signed = (md: string) => parseHumanWorksheet(signedText(md));

    for (const dispatch of ['J1', 'J3.a'] as const) {
        it(`${dispatch}: the matching take is kept and its signed copies finalize PASS, exactly as the originals do`, async () => {
            const k = await keep(dispatch, 1);
            try {
                expect(k.result).toEqual({ kept: true, reason: 'kept', pairSha256: JSON.parse(readFileSync(path.join(k.out, 'manifest.json'), 'utf8')).pairSha256 });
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
                try { expect([k.result, existsSync(k.out)]).toEqual([{ kept: false, reason: 'worksheet-mismatch' }, false]); } finally { rmSync(k.root, { recursive: true, force: true }); }
            }
        });
        it(`${dispatch}: another take of the same run and release keeps nothing`, async () => {
            const k = await keep(dispatch, 2);
            try { expect([k.result, existsSync(k.out)]).toEqual([{ kept: false, reason: 'not-the-same-take' }, false]); } finally { rmSync(k.root, { recursive: true, force: true }); }
        });
    }
});

// Moved from tests/unit/rwtColdSwitch.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtColdSwitch.ts's helper contract runs this file, whose product-row inventory names its row.
// F9 (PO human test 24 Dec): Open Mic first, then Products → Focus Points for the first time, must download no model again.
// The pins the marker is read against, the in-page Cache Storage read, the verdict on today's build (FAIL) and on the fixed build
// (PASS), the in-flight and runtime rules, every HOLD, and the live step's order.
describe('rwtColdSwitch.ts (F9): Open Mic then Focus Points downloads no model again', () => {
    const ORIGIN = 'https://app.example';
    const source = (path: string) => readFileSync(new URL(`../../frontend/src/${path}`, import.meta.url), 'utf8');

    describe('the pins the Cache Storage marker is read against', () => {
        const pins = pinnedModelCaches(`${ORIGIN}/session?x=1`);
        it('meaning: the product cache and every pinned request URL, exactly as the app fetches and stores them', () => {
            expect(MEANING_CACHE_NAME).toBe(MEANING_MODEL_CACHE);
            expect(pins.meaning.cacheName).toBe(MEANING_MODEL_CACHE);
            expect(pins.meaning.files).toEqual(meaningModelResponsePins(ORIGIN).map((p) => ({ url: p.url, bytes: p.bytes, sha256: p.sha256 })));
            expect(pins.meaning.files.some((f) => f.url.endsWith('/onnx/model_quantized.onnx'))).toBe(true);
        });
        it('speech: the cache and URLs the built-in v2 loader reads (ModelManager.cacheIdentity), each with its shipped pin', () => {
            const candidate = CANDIDATES[sttConfig.candidate as keyof typeof CANDIDATES];
            expect(candidate.engine).toBe('transformers-js');
            expect('modelPackage' in candidate && candidate.modelPackage).toBeFalsy();
            const manager = source('services/transcription/ModelManager.ts');
            expect(manager).toContain(`TRANSFORMERS_CACHE = '${SPEECH_V2_CACHE_NAME}'`);
            expect(manager).toContain("if (engineType === 'transformers-js' && !candidate?.modelPackage) {");
            expect(manager).toContain('urls: requiredFiles.map(file => new URL(`/models/${modelPath}/${file}`, window.location.origin).href) };');
            const files = candidate.execution.cacheFiles!;
            expect(pins.speech).not.toBeNull();
            expect(pins.speech!.cacheName).toBe('transformers-cache');
            expect(pins.speech!.files.map((f) => f.url)).toEqual(files.map((f) => `${ORIGIN}/models/${candidate.execution.localModelId}/${f}`));
            for (const f of pins.speech!.files) { expect(f.bytes).toBeGreaterThan(0); expect(f.sha256).toMatch(/^[0-9a-f]{64}$/); }
            expect(pins.speech!.files.some((f) => f.url.endsWith('/onnx/encoder_model_quantized.onnx'))).toBe(true);
        });
    });

    /** A Cache Storage the in-page read runs against: named caches of url → body, an opaque entry if asked. */
    function fakeCaches(store: Record<string, Record<string, Uint8Array | 'opaque'>>) {
        const opened: string[] = [];
        return {
            opened,
            caches: {
                has: async (name: string) => name in store,
                open: async (name: string) => {
                    opened.push(name);
                    store[name] ??= {};
                    const entries = store[name];
                    return {
                        keys: async () => Object.keys(entries).map((url) => ({ url })),
                        match: async (url: string) => {
                            const body = entries[url];
                            if (!body) return undefined;
                            if (body === 'opaque') return { type: 'opaque', arrayBuffer: async () => new ArrayBuffer(0) };
                            return { type: 'default', arrayBuffer: async () => body.slice().buffer };
                        },
                    };
                },
            },
        };
    }
    const g = globalThis as Record<string, unknown>;
    afterEach(() => { delete g.caches; delete g.isSecureContext; delete g.document; delete g.MutationObserver; delete g.__rwtMeaningHold__; });

    describe('reading Cache Storage in the page', () => {
        const a = new TextEncoder().encode('alpha');
        const spec = [{ family: 'meaning' as const, cacheName: 'm', urls: ['u1', 'u2', 'u3'], hash: true }, { family: 'speech' as const, cacheName: 's', urls: ['s1'], hash: false }];
        it('measures each pinned entry (size, SHA-256), marks missing and opaque ones, and never creates a cache it was not given', async () => {
            const fake = fakeCaches({ m: { u1: a, u3: 'opaque', other: a } });
            g.caches = fake.caches;
            const read = await readModelCachesInPage(spec);
            expect(read).toEqual({ available: true, caches: [
                { family: 'meaning', cacheName: 'm', exists: true, keyCount: 3, files: [
                    { present: true, opaque: false, bytes: 5, sha256: createHash('sha256').update(a).digest('hex') }, { present: false }, { present: true, opaque: true, bytes: null, sha256: null }] },
                { family: 'speech', cacheName: 's', exists: false, keyCount: 0, files: [{ present: false }] }] });
            expect(fake.opened).toEqual(['m']);
        });
        it.each([
            ['no Cache Storage in the page', () => undefined, 'no-cache-storage'],
            ['an insecure page', () => { g.caches = fakeCaches({}).caches; g.isSecureContext = false; }, 'not-secure'],
            ['a read that throws', () => { g.caches = { has: async () => { throw new Error('x'); } }; }, 'read-failed'],
        ])('reports %s as unavailable, never as empty', async (_name, arrange, reason) => {
            arrange();
            expect(await readModelCachesInPage(spec)).toEqual({ available: false, reason });
        });
    });

    const PINS: PinnedCaches = {
        speech: { family: 'speech', cacheName: 'transformers-cache', files: [{ url: 's1', bytes: 5, sha256: 'aa' }, { url: 's2', bytes: null, sha256: null }] },
        meaning: { family: 'meaning', cacheName: MEANING_CACHE_NAME, files: [{ url: 'm1', bytes: 5, sha256: 'bb' }, { url: 'm2', bytes: 3, sha256: 'cc' }] },
    };
    const stored = (bytes: number, sha256: string) => ({ present: true as const, opaque: false, bytes, sha256 });
    const readOf = (speech: StoredFile[], meaning: StoredFile[]): CacheRead => ({ available: true, caches: [
        { family: 'speech', cacheName: 'transformers-cache', exists: true, keyCount: speech.length, files: speech },
        { family: 'meaning', cacheName: MEANING_CACHE_NAME, exists: true, keyCount: meaning.length, files: meaning }] });
    const ALL_STORED = readOf([stored(5, 'aa'), stored(9, 'zz')], [stored(5, 'bb'), stored(3, 'cc')]);

    describe('what the Cache Storage read proves', () => {
        it('complete only when every pinned file of a family is stored with its pinned size and digest', () => {
            expect(cacheMarkerOf(PINS, ALL_STORED)).toMatchObject({ complete: { speech: true, meaning: true }, hold: [],
                evidence: { speech: { pinned: 2, present: 2, verified: 2 }, meaning: { pinned: 2, present: 2, verified: 2 } } });
        });
        it.each([
            ['a pinned meaning file missing (the fetch did not finish)', readOf([stored(5, 'aa'), stored(1, 'x')], [stored(5, 'bb'), { present: false }]), { speech: true, meaning: false }, []],
            ['a stored file of the wrong size', readOf([stored(4, 'aa'), stored(1, 'x')], [stored(5, 'bb'), stored(3, 'cc')]), { speech: false, meaning: true }, ['speech-cache-entry-not-verified']],
            ['a stored file whose digest differs', readOf([stored(5, 'aa'), stored(1, 'x')], [stored(5, 'bb'), stored(3, 'dd')]), { speech: true, meaning: false }, ['meaning-cache-entry-not-verified']],
            ['an opaque entry (its bytes cannot be read)', readOf([stored(5, 'aa'), stored(1, 'x')], [stored(5, 'bb'), { present: true, opaque: true, bytes: null, sha256: null }]), { speech: true, meaning: false }, ['meaning-cache-entry-opaque']],
            ['no cache at all', { available: true, caches: [] } as CacheRead, { speech: false, meaning: false }, ['speech-cache-unread', 'meaning-cache-unread']],
            ['Cache Storage unavailable', { available: false, reason: 'no-cache-storage' } as CacheRead, { speech: false, meaning: false }, ['cache-storage-no-cache-storage']],
        ])('not complete on %s', (_name, read, complete, hold) => {
            expect(cacheMarkerOf(PINS, read)).toMatchObject({ complete, hold });
        });
        it('a speech loader whose cache cannot be named is held, never guessed', () => {
            expect(cacheMarkerOf({ ...PINS, speech: null }, ALL_STORED)).toMatchObject({ complete: { speech: false, meaning: true }, hold: ['speech-cache-identity-unknown'] });
        });
    });

    const MB = 40_000_000;
    const t = (family: ModelTransfer['family'], extra: Partial<ModelTransfer> = {}): ModelTransfer =>
        ({ family, phase: 'first', weights: true, status: 200, bytes: MB, finished: true, ...extra });
    const COMPLETE: CacheMarker = cacheMarkerOf(PINS, ALL_STORED);
    const MEANING_MISSING: CacheMarker = cacheMarkerOf(PINS, readOf([stored(5, 'aa'), stored(1, 'x')], [{ present: false }, { present: false }]));
    const READY: FocusRead = { dialog: false, sessionPage: true, meaningReady: true, meaningFailed: false, micStartEnabled: true, micDownloadShown: false, modelStatus: 'ready',
        meaningCopy: null, meaningPct: null };
    /** The card while the model starts after 100% (bars patch: meaningProgressCopy), Start held. */
    const STARTING: FocusRead = { ...READY, meaningReady: false, micStartEnabled: false, meaningCopy: 'starting-loaded', meaningPct: 100 };
    const RUNTIME = t('runtime', { weights: false, bytes: 9_000_000 });
    /** Ready that held: READY_HOLD_READS consecutive reads of the wait (about 2 s). */
    const HELD_READY: FocusRead[] = Array.from({ length: READY_HOLD_READS }, () => READY);
    /** Today's build (v5 + guard v3, no Open Mic fetch): only speech arrives in Open Mic; the first Focus visit downloads meaning. */
    const TODAY = [t('speech'), RUNTIME, t('meaning', { phase: 'reuse', bytes: 87_246_587, from: 'worker' }), t('meaning', { phase: 'reuse', weights: false, bytes: 8_700_000, from: 'worker' })];
    /** The fixed build: the page fetches every meaning file into the cache once speech is ready; Focus reads both from the cache. */
    const FIXED = [t('speech'), RUNTIME, t('meaning', { bytes: 87_246_587, from: 'page' }), t('meaning', { weights: false, bytes: 8_700_000, from: 'page' })];
    /** J1's witness turns the HTTP cache off itself (the nightly browser launches with it off): ruling 1's evidence-only case. */
    const CACHE_OFF: HttpCacheMode = { disabled: true, by: 'witness' };
    const CACHE_ON: HttpCacheMode = { disabled: false, by: 'none' };
    /** Ruling 2: the account before "Head to session" (J1's earlier takes, no Focus set) and after it (one project, its brief and point). */
    const ROWS_BEFORE: OwnedBriefRows = { projects: [], briefs: [], points: [], takes: ['take-a', 'take-b'] };
    const ROWS_AFTER: OwnedBriefRows = { projects: ['p1'], briefs: [{ id: 'b1', project_id: 'p1' }], points: [{ id: 'pt1', brief_id: 'b1' }], takes: ['take-a', 'take-b'] };
    const BRIEF_OK = briefWriteVerdict(ROWS_BEFORE, ROWS_AFTER);
    const judge = (transfers: ModelTransfer[], extra: Partial<Parameters<typeof judgeColdSwitch>[0]> = {}) =>
        judgeColdSwitch({ transfers, faults: [], marker: COMPLETE, focus: READY, briefWritten: true, httpCache: CACHE_OFF, briefWrite: BRIEF_OK, ...extra });

    describe('judging Open Mic → Focus Points', () => {
        it('the rules: runtime follows the recorded HTTP cache (Sam ruling 1); the brief write is allowed (ruling 2); the copy rule decides (#9)', () => {
            // Review, 25 Dec: the launch line is no longer a cache mode the witness reports; a whole refetch alone is never off.
            expect([CACHE_OFF, { disabled: null, by: 'probe-refetched' }, CACHE_ON, { disabled: null, by: 'unread' }, null, undefined].map((c) => runtimeRedownloadIsEvidenceOnly(c as never)))
                .toEqual([true, false, false, false, false, false]);
            expect(J1_END_BRIEF_WRITE_ALLOWED).toBe(true);
            expect(FOCUS_DOWNLOADING_COPY_IS_EVIDENCE_ONLY).toBe(false);
            expect([COLD_SWITCH_ROW, COLD_SWITCH_ROW_ID]).toEqual(['Open Mic then Focus Points downloads no model again', 'open-mic-then-focus-no-download']);
        });
        it('negative control, today\'s build: the first Focus Points visit downloads the meaning files: FAIL meaning-not-fetched-with-speech', () => {
            const r = judge(TODAY, { marker: MEANING_MISSING });
            expect(r.verdict).toBe('FAIL');
            expect(r.codes[0]).toBe('meaning-not-fetched-with-speech');
            expect(r.codes).toEqual(expect.arrayContaining(['meaning-first-load-not-witnessed', 'prefetch_unfinished']));
            expect(r.evidence.meaning).toEqual({ before: { requests: 0, networkBytes: 0 }, inFlightAtSwitch: { requests: 0, bytesAfter: 0 },
                after: { newRequests: 2, networkBytes: 95_946_587, answeredFromCache: 0 } });
        });
        it('the fixed build: both verified in the cache before the switch, no model bytes after it, Focus ready: PASS', () => {
            const r = judge(FIXED);
            expect(r).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speechSideObserved: true, runtimeAgainRequests: 0,
                meaning: { before: { requests: 2, networkBytes: 95_946_587 }, after: { newRequests: 0, networkBytes: 0 } }, cacheComplete: { speech: true, meaning: true } } });
        });
        it('a request already in flight at the switch and still running after it is not a new request', () => {
            const late = t('meaning', { weights: false, bytes: 8_700_000, finished: true, acrossSwitch: { bytes: 6_000_000, again: false } });
            const r = judge([...FIXED.slice(0, 3), late]);
            expect(r.verdict).toBe('PASS');
            expect(r.evidence.meaning.inFlightAtSwitch).toEqual({ requests: 1, bytesAfter: 6_000_000 });
            expect(r.evidence.meaning.after.newRequests).toBe(0);
            // Still unfinished in the cache at the switch: the marker holds it, it is never a failure.
            expect(judge([...FIXED.slice(0, 3), late], { marker: MEANING_MISSING })).toMatchObject({ verdict: 'HOLD', codes: ['prefetch_unfinished'] });
        });
        it('review, 25 Dec: an ambiguous status is never cache proof; proven weights still FAIL; bytes that prove nothing HOLD', () => {
            const amb = (family: ModelTransfer['family'], bytes: number, extra: Partial<ModelTransfer> = {}) => t(family, { phase: 'reuse', status: null, bytes, statusAmbiguous: true, ...extra });
            expect(judge([...FIXED, amb('speech', 228)])).toMatchObject({ verdict: 'HOLD', codes: ['speech-status-ambiguous'] });
            expect(judge([...FIXED, amb('meaning', 228)])).toMatchObject({ verdict: 'HOLD', codes: ['meaning-status-ambiguous'] });
            expect(judge([...FIXED, amb('speech', 40_000_000)]).codes).toContain('speech-model-downloaded-again');
            expect(judge([...FIXED, amb('speech', 228, { status: 304 })]).codes).toEqual(['speech-status-ambiguous']);
            expect(judge([...FIXED, amb('runtime', 228, { weights: false, again: true })], { httpCache: CACHE_ON }).codes).toEqual(['runtime-status-ambiguous']);
            expect(judge([...FIXED, t('runtime', { phase: 'reuse', weights: false, bytes: 9_000_000, againUnknown: true })], { httpCache: CACHE_ON }).codes).toEqual(['runtime-status-ambiguous']);
            // Zero bytes crossed: nothing to doubt, whatever the id.
            expect(judge([...FIXED, amb('speech', 0)])).toMatchObject({ verdict: 'PASS' });
        });
        it('ruling 1: a repeated runtime download is evidence only when the HTTP cache was recorded off; with it on it FAILs; not known HOLDs', () => {
            const again = [...FIXED, t('runtime', { phase: 'reuse', weights: false, again: true, bytes: 9_000_000 })];
            expect(judge(again)).toMatchObject({ verdict: 'PASS', codes: [], evidence: { runtimeAgainRequests: 1, runtimeAgainBytes: 9_000_000, runtimeRule: 'evidence-only', httpCache: 'witness' } });
            expect(judge(again, { httpCache: CACHE_ON })).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'], evidence: { runtimeRule: 'gating', httpCache: 'none' } });
            for (const unknown of [{ disabled: null, by: 'unread' } as const, null, undefined]) {
                expect(judge(again, { httpCache: unknown })).toMatchObject({ verdict: 'HOLD', codes: ['runtime-again-cache-mode-unread'], evidence: { runtimeRule: 'cache-mode-unread', httpCache: 'unread' } });
            }
            // F9 cache (Sam, Dec 24): the page target's ACK alone covers the page's own requests, never a worker's. A worker's repeat
            // (or one whose requester is unknown) stays gating: HOLD cache-mode-unread, never downgraded to evidence.
            const PAGE_ONLY: HttpCacheMode = { disabled: null, by: 'page-only' };
            for (const from of ['worker', undefined] as const) {
                const workerAgain = [...FIXED, t('runtime', { phase: 'reuse', weights: false, again: true, bytes: 9_000_000, from })];
                expect(judge(workerAgain, { httpCache: PAGE_ONLY })).toMatchObject({ verdict: 'HOLD', codes: ['runtime-again-cache-mode-unread'], evidence: { runtimeRule: 'cache-mode-unread', httpCache: 'page-only' } });
                expect(runtimeRedownloadIsEvidenceOnly(PAGE_ONLY, from)).toBe(false);
            }
            const pageAgain = [...FIXED, t('runtime', { phase: 'reuse', weights: false, again: true, bytes: 9_000_000, from: 'page' })];
            expect(judge(pageAgain, { httpCache: PAGE_ONLY })).toMatchObject({ verdict: 'PASS', evidence: { runtimeRule: 'evidence-only', runtimeAgainRequests: 1 } });
            // One page repeat and one worker repeat: the worker's is not covered.
            expect(judge([...pageAgain, t('runtime', { phase: 'reuse', weights: false, again: true, bytes: 9_000_000, from: 'worker' })], { httpCache: PAGE_ONLY }).verdict).toBe('HOLD');
            // A runtime file first needed after the switch, and a cache answer, are not repeats under any rule.
            for (const later of [{ again: false }, { again: true, bytes: 0 }]) expect(judge([...FIXED, t('runtime', { phase: 'reuse', weights: false, ...later })], { httpCache: CACHE_ON }).verdict).toBe('PASS');
        });
        it('ruling 1: a pinned speech or meaning file that arrives over the network twice FAILs even before the switch, whatever the cache', () => {
            for (const family of ['speech', 'meaning'] as const) {
                for (const httpCache of [CACHE_OFF, CACHE_ON]) {
                    const twice = [...FIXED, t(family, { again: true })];
                    expect(judge(twice, { httpCache })).toMatchObject({ verdict: 'FAIL', codes: [`${family}-model-downloaded-again`] });
                }
                // Asked again and answered by the server's "use your copy" (304) or with no bytes is not a second download.
                expect(judge([...FIXED, t(family, { again: true, status: 304, bytes: 300 })]).verdict).toBe('PASS');
                expect(judge([...FIXED, t(family, { again: true, bytes: 0 })]).verdict).toBe('PASS');
            }
        });
        it('ruling 1: an unknown model file FAILs whenever it is asked for, before the switch or from the cache after it', () => {
            expect(judge([...FIXED, t('other')])).toMatchObject({ verdict: 'FAIL', codes: ['unknown-model-requested'] });
            expect(judge([...FIXED, t('other', { phase: 'reuse', bytes: 0 })])).toMatchObject({ verdict: 'FAIL', codes: ['unknown-model-requested'] });
            expect(judge([...FIXED, t('off-site')])).toMatchObject({ verdict: 'FAIL', codes: ['off-site-model-requested'] });
        });
        it.each([
            ['speech bytes after the switch', [...FIXED, t('speech', { phase: 'reuse', weights: false, bytes: 300 })], {}, 'speech-model-downloaded-again'],
            ['a meaning file fetched before and again after the switch', [...FIXED, t('meaning', { phase: 'reuse', bytes: 5 })], {}, 'meaning-model-downloaded-again'],
            ['a new model request that failed or never finished (it was still asked for)', [...FIXED, t('meaning', { phase: 'reuse', bytes: 0, finished: false })], {}, 'meaning-model-downloaded-again'],
            ['the Focus page offering the speech download again', FIXED, { focus: { ...READY, micDownloadShown: true, micStartEnabled: false } }, 'speech-download-offered-again'],
            ['the page asking for the speech model again', FIXED, { focus: { ...READY, modelStatus: 'download-required' } }, 'speech-download-offered-again'],
            ['an unknown model file after the switch', [...FIXED, t('other', { phase: 'reuse', bytes: 10 })], {}, 'unknown-model-requested'],
            ['a model file from another site', [...FIXED, t('off-site', { bytes: 0, finished: false })], {}, 'off-site-model-requested'],
        ])('FAIL on %s', (_name, transfers, extra, code) => {
            const r = judge(transfers as ModelTransfer[], extra as never);
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toContain(code);
        });
        it('a 304 or a cache answer after the switch is reuse, not a new download', () => {
            const r = judge([...FIXED, t('speech', { phase: 'reuse', status: 304, bytes: 210 }), t('meaning', { phase: 'reuse', bytes: 0 })]);
            expect(r).toMatchObject({ verdict: 'PASS', evidence: { speech: { after: { newRequests: 0, answeredFromCache: 1 } }, meaning: { after: { answeredFromCache: 1 } } } });
        });
        it.each([
            ['no cold first speech load witnessed (a warm start)', [t('speech', { bytes: 0 }), ...FIXED.slice(1)], {}, ['speech-first-load-not-witnessed']],
            ['the meaning model never requested (feature off)', [t('speech'), RUNTIME], {}, ['meaning-never-requested']],
            ['only small meaning files seen, never its weights', [t('speech'), t('meaning', { weights: false, bytes: 2_000 })], {}, ['meaning-first-load-not-witnessed']],
            ['the cache not complete before the switch', FIXED, { marker: MEANING_MISSING }, ['prefetch_unfinished']],
            ['Focus not ready within the bound', FIXED, { focus: { ...READY, meaningReady: false } }, ['focus-not-ready-within-bound']],
            ['Start still off at the bound', FIXED, { focus: { ...READY, micStartEnabled: false } }, ['focus-not-ready-within-bound']],
            ['the meaning model failing on Focus (Start held)', FIXED, { focus: { ...READY, meaningReady: false, meaningFailed: true, micStartEnabled: false } }, ['focus-meaning-failed']],
            ['no brief write, so the speech side is never seen', FIXED, { briefWritten: false, focus: { ...READY, dialog: true, sessionPage: false } }, ['speech-side-not-observed']],
            ['the brief pressed but the session page not reached', FIXED, { focus: { ...READY, dialog: true, sessionPage: false } }, ['focus-session-not-reached']],
            ['Focus Points never reached', FIXED, { focus: { ...READY, sessionPage: false } }, ['focus-not-reached']],
            ['the Focus page unread', FIXED, { focus: null }, ['focus-unread']],
            ['Cache Storage unreadable', FIXED, { marker: cacheMarkerOf(PINS, { available: false, reason: 'read-failed' }) }, ['prefetch_unfinished', 'cache-storage-read-failed']],
            ['a fault of the watch', FIXED, { faults: ['record-not-live'] }, ['record-not-live']],
        ])('HOLD, never PASS, on %s', (_name, transfers, extra, codes) => {
            expect(judge(transfers as ModelTransfer[], extra as never)).toMatchObject({ verdict: 'HOLD', codes });
        });
        it('the receipt row carries the same facts flat (counts, codes, booleans), nothing nested and no URL', () => {
            const { rowEvidence } = judge(TODAY, { marker: MEANING_MISSING });
            expect(Object.values(rowEvidence).every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))).toBe(true);
            expect(rowEvidence).toMatchObject({ codes: expect.stringContaining('meaning-not-fetched-with-speech'), leg: 'J1.a', id: 'open-mic-then-focus-no-download',
                'meaning.after.newRequests': 2, 'meaning.before.requests': 0, 'cacheComplete.meaning': false, 'cache.meaning.present': 0, 'focus.meaningReady': true, runtimeRule: 'evidence-only' });
            expect(JSON.stringify(rowEvidence)).not.toMatch(/https?:|\/models\//);
            expect(judge(FIXED, { focus: null }).rowEvidence.focus).toBeNull();
        });
        it('Start held while the card says Starting, then ready: PASS; Start on while the card still prepares the model: FAIL', () => {
            expect(judge(FIXED, { focusSeen: seenAcross([STARTING, { ...STARTING, meaningCopy: 'loading', meaningPct: 40 }, ...HELD_READY]) }).verdict).toBe('PASS');
            const early = { ...STARTING, micStartEnabled: true };
            expect(judge(FIXED, { focusSeen: seenAcross([early, ...HELD_READY]) })).toMatchObject({ verdict: 'FAIL', codes: ['focus-start-before-meaning-ready'],
                evidence: { focusSeen: { startBeforeMeaningReady: true } } });
            // A build with the meaning feature off shows no card: held as before (meaning never requested), never failed here.
            const off = { ...READY, meaningReady: false };
            expect(judge([t('speech'), RUNTIME], { focus: off, focusSeen: seenAcross([off]) })).toMatchObject({ verdict: 'HOLD', codes: ['meaning-never-requested', 'focus-not-ready-within-bound'] });
        });
        it('"Downloading" on the card with no meaning byte after the switch FAILs (#9); it is evidence only when the caller says so', () => {
            const said = seenAcross([{ ...STARTING, meaningCopy: 'downloading', meaningPct: 14 }, { ...STARTING, meaningCopy: 'starting-downloaded' }, ...HELD_READY]);
            expect(judge(FIXED, { focusSeen: said, copyEvidenceOnly: true })).toMatchObject({ verdict: 'PASS', codes: [],
                evidence: { copyRule: 'evidence-only', focusSeen: { copies: 'downloading,starting-downloaded', downloadingCopyFromCache: true } } });
            expect(judge(FIXED, { focusSeen: said })).toMatchObject({ verdict: 'FAIL', codes: ['focus-says-downloading-from-cache'], evidence: { copyRule: 'gating' } });
            // "Loading" from the cache is the truthful word; "Downloading" while meaning bytes really arrive is not this case.
            expect(judge(FIXED, { focusSeen: seenAcross([STARTING, ...HELD_READY]), copyEvidenceOnly: false }).verdict).toBe('PASS');
            expect(judge(TODAY, { marker: MEANING_MISSING, focusSeen: said, copyEvidenceOnly: false }).codes).not.toContain('focus-says-downloading-from-cache');
        });
        it('"ready, then failed": ready must hold READY_HOLD_READS reads with no failure after it, or the switch is not proven ready', () => {
            expect(judge(FIXED, { focusSeen: seenAcross(HELD_READY), meaningHold: { readySeen: true, failedAfterReady: false, keywordAfterReady: false, failedNow: false } }))
                .toMatchObject({ verdict: 'PASS', evidence: { meaningHold: 'held', focusSeen: { readyStreak: READY_HOLD_READS } } });
            // The first read said ready and the wait stopped there: not held.
            expect(judge(FIXED, { focusSeen: seenAcross([READY]) })).toMatchObject({ verdict: 'HOLD', codes: ['focus-ready-not-held'] });
            // Ready, a failed read, ready again: the failure counts.
            const failed: FocusRead = { ...READY, meaningReady: false, meaningFailed: true, micStartEnabled: false };
            expect(judge(FIXED, { focusSeen: seenAcross([READY, failed, ...HELD_READY]) })).toMatchObject({ verdict: 'HOLD', codes: ['focus-meaning-failed-after-ready'] });
            // A flip between two polls, caught only by the in-page latch.
            expect(judge(FIXED, { focusSeen: seenAcross(HELD_READY), meaningHold: { readySeen: true, failedAfterReady: true, keywordAfterReady: false, failedNow: false } }))
                .toMatchObject({ verdict: 'HOLD', codes: ['focus-meaning-failed-after-ready'], evidence: { meaningHold: 'failed-after-ready' } });
            expect(judge(FIXED, { focusSeen: seenAcross(HELD_READY), meaningHold: null })).toMatchObject({ verdict: 'HOLD', codes: ['focus-ready-hold-unread'] });
            // Start on while the card shows the failure: "Focus Points can't start without it" (PO: no use until both are available).
            expect(judge(FIXED, { focusSeen: seenAcross([READY, { ...failed, micStartEnabled: true }]) })).toMatchObject({ verdict: 'FAIL', codes: ['focus-start-with-meaning-failed', 'focus-meaning-failed-after-ready'] });
        });
        it('a failure is never hidden by a hold', () => {
            expect(judge(TODAY, { marker: MEANING_MISSING, faults: ['another-page-open'], focus: null }).verdict).toBe('FAIL');
        });
    });

    /** What a witness on a real switch reports it covered: Playwright's model requests, and the record's from the page and from workers. */
    const COVERAGE: ModelRequestCoverage = { playwright: { first: 9, reuse: 0 }, recorded: { first: 9, reuse: 0 }, recordedFromPage: { first: 3, reuse: 0 },
        recordedFromWorkers: { first: 6, reuse: 0 }, playwrightWorkerFiles: { first: 6, reuse: 0 }, workersAttached: 2 };
    /** A page for the live step: Cache Storage and the DOM are set as each page task runs; every action is recorded in order. */
    function fakeJourney({ signedIn = true, today = false, briefAllowed = true, preparingReads = 0, httpCache = { disabled: true, by: 'witness' } as HttpCacheMode,
        extra = [] as ModelTransfer[], written = ROWS_AFTER as OwnedBriefRows | null,
        /** "Ready, then failed": the session page read on which the card flips from ready to failed for one commit, then back. */
        failOnRead = -1,
        /** The witness's request coverage (requestCounts); null: a witness without it. */
        coverage = COVERAGE as ModelRequestCoverage | null } = {}) {
        let pressed = false;
        const ownedBriefRows = async () => (pressed ? written : ROWS_BEFORE);
        // The page's MutationObserver: each page task's DOM change (dom() below) is delivered to every observer, as the browser does.
        const observers: Array<() => void> = [];
        g.MutationObserver = class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() { observers.splice(0); } };
        const order: string[] = [];
        const pins = pinnedModelCaches(ORIGIN);
        const bodies: Record<string, Record<string, Uint8Array>> = {};
        const fill = (cache: PinnedCaches['meaning'], on: boolean) => {
            bodies[cache.cacheName] ??= {};
            // Stand-in bodies: the read is judged against pins made from them, so only presence and agreement are tested here.
            if (on) for (const f of cache.files) bodies[cache.cacheName][f.url] = new TextEncoder().encode(f.url);
        };
        fill(pins.speech!, true);
        fill(pins.meaning, !today);
        let route = signedIn ? '/session' : '/';
        let focusShown = false;
        const transfers: ModelTransfer[] = today ? [t('speech'), RUNTIME, ...extra] : [...FIXED, ...extra];
        let reuse = false;
        let sessionReads = 0;
        const dom = () => {
            // The first `preparingReads` reads of the session page: the card still prepares the model while Start is already on.
            const onSession = route === '/session' && briefAllowed && focusShown;
            const read = onSession ? sessionReads++ : -1;
            const preparing = onSession && read < preparingReads;
            const failing = onSession && read === failOnRead;
            const shown = new Set(focusShown ? (route === '/session' && briefAllowed ? ['focus-points-rail', 'mic-start', preparing ? 'focus-meaning-progress' : 'focus-meaning-ready'] : ['objective-setup-dialog']) : []);
            if (failing) {
                // The worker fails ~30 ms after ready: the failed card shows for one commit, between two polls, then ready again.
                const flip = new Set([...shown].filter((id) => id !== 'focus-meaning-ready').concat('focus-meaning-failed'));
                const real = shown;
                g.document = { querySelector: (sel: string) => (flip.has(/data-testid="([^"]+)"/.exec(sel)?.[1] ?? '') ? {} : null), documentElement: { getAttribute: () => 'ready' } };
                observers.forEach((cb) => cb());
                shown.clear(); real.forEach((id) => shown.add(id));
            }
            g.document = {
                querySelector: (sel: string) => { const id = /data-testid="([^"]+)"/.exec(sel)?.[1] ?? ''; return shown.has(id) ? { getClientRects: () => [1], disabled: false, getAttribute: () => null, textContent: 'Loaded 100%. Starting meaning-based detection…' } : null; },
                documentElement: { getAttribute: () => 'ready' },
            };
            observers.forEach((cb) => cb());
        };
        const page = {
            url: () => `${ORIGIN}${route}`,
            goto: async (path: string) => { order.push(`goto ${path}`); route = path; },
            waitForURL: async () => { route = '/session'; },
            waitForTimeout: async () => undefined,
            evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => {
                if ((fn as unknown) === readModelCachesInPage) { order.push('read cache'); g.caches = fakeCaches(bodies as never).caches; }
                dom();
                return fn(arg);
            },
            getByTestId: (id: string) => ({
                waitFor: async () => { if (!focusShown) throw new Error('not shown'); },
                selectOption: async () => undefined, fill: async () => undefined,
                click: async () => { order.push(`press ${id}`); if (id === 'objective-setup-submit') pressed = true; },
            }),
        };
        const witness = {
            startReuse: () => { order.push('switch'); reuse = true; },
            switched: (_p: string, ready: boolean) => { order.push(`switched ${ready}`); },
            snapshot: () => transfers,
            observed: async () => { order.push('observed'); return { transfers, switches: [], faults: [] }; },
            httpCache: async () => { order.push('cache mode'); return httpCache; },
            ...(coverage ? { requestCounts: () => coverage } : {}),
            stop: async () => { order.push('stop'); },
        };
        const openFocus = async () => {
            order.push('Products → Focus Points');
            focusShown = true;
            if (today && reuse) transfers.push(t('meaning', { phase: 'reuse', bytes: 87_246_587 }));
        };
        // The marker's pins: the stand-in bodies' own sizes and digests, so presence is what decides.
        const asPinned = (cache: PinnedCaches['meaning']) => ({ ...cache, files: cache.files.map((f) => { const b = new TextEncoder().encode(f.url); return { url: f.url, bytes: b.byteLength, sha256: createHash('sha256').update(b).digest('hex') }; }) });
        const markerPins: PinnedCaches = { speech: asPinned(pins.speech!), meaning: asPinned(pins.meaning) };
        return { page: page as unknown as Page, witness: witness as never, order, openFocus, markerPins, ownedBriefRows };
    }

    describe('the live step at the end of J1', () => {
        it('signs back in when J1.d left the page signed out, reads the cache, then switches, presses Head to session, and judges once', async () => {
            const j = fakeJourney({ signedIn: false });
            let signedIn = false;
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => signedIn, signInOnShownForm: async () => { j.order.push('sign in'); signedIn = true; },
                openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            expect(j.order).toEqual(['goto /auth/signin', 'sign in', 'read cache', 'switch', 'Products → Focus Points', 'press objective-setup-submit', 'switched true', 'observed', 'cache mode', 'stop']);
            expect(r).toMatchObject({ verdict: 'PASS', codes: [] });
        });
        it('negative control on today\'s build: the meaning cache is empty before the switch and Focus downloads it: FAIL, without waiting out the bound', async () => {
            const j = fakeJourney({ today: true });
            const started = Date.now();
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toEqual(expect.arrayContaining(['meaning-not-fetched-with-speech', 'prefetch_unfinished']));
            expect(r.evidence.cache.meaning).toMatchObject({ present: 0 });
            expect(Date.now() - started).toBeLessThan(5_000);
        });
        it('reads Focus on every poll of the wait: Start on while the card says Starting FAILs even when the last read is ready', async () => {
            // Read 0 is the latch's own page task on arrival (it reads no Focus state); the wait's first read is read 1.
            const j = fakeJourney({ preparingReads: 2 });
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            expect(r).toMatchObject({ verdict: 'FAIL', codes: ['focus-start-before-meaning-ready'], evidence: { focus: { meaningReady: true }, focusSeen: { copies: 'starting-loaded' } } });
        });
        it('ruling 1, live: the runtime rule follows the cache mode the witness recorded (off: evidence; on: FAIL)', async () => {
            const runtimeAgain = [t('runtime', { phase: 'reuse', weights: false, again: true, bytes: 9_000_000 })];
            const run = async (httpCache: HttpCacheMode) => {
                const j = fakeJourney({ httpCache, extra: runtimeAgain });
                return runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            };
            expect(await run({ disabled: true, by: 'witness' })).toMatchObject({ verdict: 'PASS', evidence: { runtimeRule: 'evidence-only', runtimeAgainRequests: 1 } });
            expect(await run({ disabled: false, by: 'none' })).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
        });
        it('ruling 2, live: reads the account\'s own rows before the press and after the session page; exactly one project and brief PASS', async () => {
            const j = fakeJourney();
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins,
                ownedBriefRows: j.ownedBriefRows, sleep: async () => undefined });
            expect(r).toMatchObject({ verdict: 'PASS', evidence: { brief: { status: 'ok', projects: 1, briefs: 1, points: 1, takes: 0 } } });
            expect(r.rowEvidence).toMatchObject({ 'brief.status': 'ok', 'brief.projects': 1, 'brief.briefs': 1 });
            // A second project (a double press, or a retry) FAILs; rows that never show, or a read with no reader, HOLD.
            const two = { ...ROWS_AFTER, projects: ['p1', 'p2'], briefs: [{ id: 'b1', project_id: 'p1' }, { id: 'b2', project_id: 'p2' }] };
            const j2 = fakeJourney({ written: two });
            expect(await runColdSwitch(j2.page, j2.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j2.openFocus, pins: () => j2.markerPins,
                ownedBriefRows: j2.ownedBriefRows, sleep: async () => undefined })).toMatchObject({ verdict: 'FAIL', codes: ['brief-write-not-exactly-one'] });
            const j3 = fakeJourney({ written: null });
            expect(await runColdSwitch(j3.page, j3.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j3.openFocus, pins: () => j3.markerPins,
                ownedBriefRows: j3.ownedBriefRows, sleep: async () => undefined })).toMatchObject({ verdict: 'HOLD', codes: ['brief-write-unread'] });
            // No reader for the account's rows: nothing is pressed (F9 owner: no write without an owned before-snapshot).
            const j4 = fakeJourney();
            expect(await runColdSwitch(j4.page, j4.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j4.openFocus, pins: () => j4.markerPins }))
                .toMatchObject({ verdict: 'HOLD', codes: ['brief-before-unread', 'speech-side-not-observed'] });
            expect(j4.order).not.toContain('press objective-setup-submit');
        });
        it('F9 owner: the run-owned account is checked again right before "Head to session"; another or unknown owner never presses (HOLD)', async () => {
            // Signed back in, but the page then holds another account (or the read fails): no write, no read of rows after.
            for (const ownerNow of [async () => false, async () => { throw new Error('storage gone'); }]) {
                const j = fakeJourney({ signedIn: false });
                let calls = 0;
                const signedIn = async () => { calls += 1; if (calls === 1) return false; return ownerNow(); };
                const r = await runColdSwitch(j.page, j.witness, { signedIn, signInOnShownForm: async () => { j.order.push('sign in'); },
                    openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
                expect(j.order).not.toContain('press objective-setup-submit');
                expect(r).toMatchObject({ verdict: 'HOLD' });
                expect(r.codes).toEqual(expect.arrayContaining(['owner-not-confirmed-before-write', 'speech-side-not-observed']));
                expect(calls).toBe(2);
            }
            // The owner confirmed and the before-snapshot read: it presses (PASS).
            const ok = fakeJourney();
            expect(await runColdSwitch(ok.page, ok.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: ok.openFocus, pins: () => ok.markerPins,
                ownedBriefRows: ok.ownedBriefRows })).toMatchObject({ verdict: 'PASS' });
            expect(ok.order).toContain('press objective-setup-submit');
            // A before-snapshot that failed is no snapshot: no press.
            const unread = fakeJourney();
            const r = await runColdSwitch(unread.page, unread.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: unread.openFocus, pins: () => unread.markerPins,
                ownedBriefRows: async () => { throw new Error('rls'); } });
            expect(unread.order).not.toContain('press objective-setup-submit');
            expect(r.codes).toContain('brief-before-unread');
        });
        it('F9 owner, bounded: a brief refused before the press stops at the points dialog at once; a read that never answers is not read (HOLD)', async () => {
            // Refused (the owner is not confirmed): the page stays on the points dialog, so no read of the wait can ever say ready there.
            let sleeps = 0;
            const refused = fakeJourney({ signedIn: false });
            const r = await runColdSwitch(refused.page, refused.witness, { signedIn: async () => false, signInOnShownForm: async () => undefined,
                openFocus: refused.openFocus, pins: () => refused.markerPins, ownedBriefRows: refused.ownedBriefRows, boundMs: 2_000, sleep: async () => { sleeps += 1; } });
            expect(r).toMatchObject({ verdict: 'HOLD' });
            expect(r.codes).toEqual(expect.arrayContaining(['owner-not-confirmed-before-write', 'speech-side-not-observed']));
            expect(sleeps).toBe(0);
            // A read that never answers: the owner check, the rows before the press, the rows after it. Each is bounded and HOLDs.
            const never = () => new Promise<never>(() => undefined);
            const nth = <T>(first: T) => { let n = 0; return async () => ((n += 1) === 1 ? first : never()); };
            const hung = () => new Promise((done) => { setTimeout(() => { done('hung'); }, 3_000); });
            const run = (reads: { signedIn: () => Promise<boolean>; ownedBriefRows: () => Promise<OwnedBriefRows | null> }) => {
                const j = fakeJourney();
                return Promise.race([runColdSwitch(j.page, j.witness, { ...reads, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, readBoundMs: 50 }), hung()]);
            };
            expect(await run({ signedIn: nth(true), ownedBriefRows: async () => ROWS_BEFORE })).toMatchObject({ verdict: 'HOLD', codes: expect.arrayContaining(['owner-not-confirmed-before-write']) });
            expect(await run({ signedIn: async () => true, ownedBriefRows: never })).toMatchObject({ verdict: 'HOLD', codes: expect.arrayContaining(['brief-before-unread']) });
            expect(await run({ signedIn: async () => true, ownedBriefRows: nth<OwnedBriefRows | null>(ROWS_BEFORE) })).toMatchObject({ verdict: 'HOLD', codes: ['brief-write-unread'] });
        });
        it('0034 1: the owner is read again after the asynchronous before-snapshot, right before the press; changed or unread never presses', async () => {
            const never = () => new Promise<never>(() => undefined);
            const run = async (atPress: () => Promise<boolean>) => {
                const j = fakeJourney();
                const log: string[] = [];
                let owner = 0;
                // Entry and the check before the rows: the run-owned account. The read after the rows: `atPress`.
                const signedIn = async () => { owner += 1; log.push('owner'); return owner <= 2 ? true : atPress(); };
                const ownedBriefRows = async () => { log.push('rows'); return j.ownedBriefRows(); };
                const r = await runColdSwitch(j.page, j.witness, { signedIn, ownedBriefRows, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins,
                    readBoundMs: 50, sleep: async () => undefined });
                return { r, log, presses: j.order.filter((o) => o === 'press objective-setup-submit').length };
            };
            // Right on the first read, another account (or the read fails) on the second: no press, HOLD.
            for (const atPress of [async () => false, async () => { throw new Error('storage gone'); }]) {
                const { r, log, presses } = await run(atPress);
                expect(presses).toBe(0);
                expect(log).toEqual(['owner', 'owner', 'rows', 'owner']);
                expect(r).toMatchObject({ verdict: 'HOLD', codes: expect.arrayContaining(['owner-not-confirmed-before-write', 'speech-side-not-observed']) });
            }
            // Unread on the second (it never answers): bounded, no press.
            const hung = await run(never);
            expect(hung.presses).toBe(0);
            expect(hung.r.codes).toContain('owner-not-confirmed-before-write');
            // Control: the same account on every read presses once, and the recheck comes after the rows and before the press.
            const ok = await run(async () => true);
            expect(ok.presses).toBe(1);
            expect(ok.log.slice(0, 4)).toEqual(['owner', 'owner', 'rows', 'owner']);
            expect(ok.r).toMatchObject({ verdict: 'PASS', codes: [] });
        });
        it('0034 4a: the run-entry owner read is bounded too; one that never answers HOLDs owner-unread-at-entry with no sign-in and no press', async () => {
            const never = () => new Promise<never>(() => undefined);
            const hung = () => new Promise((done) => { setTimeout(() => { done('hung'); }, 3_000); });
            const j = fakeJourney({ signedIn: false });
            let signIns = 0;
            const r = await Promise.race([runColdSwitch(j.page, j.witness, { signedIn: never, signInOnShownForm: async () => { signIns += 1; },
                openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows, readBoundMs: 50 }), hung()]);
            expect(r).toMatchObject({ verdict: 'HOLD', codes: expect.arrayContaining(['owner-unread-at-entry']) });
            expect(signIns).toBe(0);
            expect(j.order).not.toContain('press objective-setup-submit');
            expect(j.order).not.toContain('goto /auth/signin');
            // Control: an entry read that answers "signed out" still signs back in and goes on (the first test above, bounded alike).
            const back = fakeJourney({ signedIn: false });
            let now = false;
            expect(await runColdSwitch(back.page, back.witness, { signedIn: async () => now, signInOnShownForm: async () => { now = true; },
                openFocus: back.openFocus, pins: () => back.markerPins, ownedBriefRows: back.ownedBriefRows, readBoundMs: 50 })).toMatchObject({ verdict: 'PASS' });
        });
        it('Sam 4, live: the row carries the witness\'s request coverage by phase, page and worker (flat), and null when the witness has none', async () => {
            const j = fakeJourney();
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            expect(r).toMatchObject({ verdict: 'PASS', evidence: { coverage: COVERAGE } });
            expect(r.rowEvidence).toMatchObject({ 'coverage.playwright.first': 9, 'coverage.recordedFromPage.first': 3, 'coverage.recordedFromWorkers.first': 6,
                'coverage.recordedFromWorkers.reuse': 0, 'coverage.workersAttached': 2 });
            const none = fakeJourney({ coverage: null });
            expect((await runColdSwitch(none.page, none.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: none.openFocus, pins: () => none.markerPins,
                ownedBriefRows: none.ownedBriefRows })).rowEvidence.coverage).toBeNull();
        });
        it('"ready, then failed", live: the wait keeps reading past the first ready; a failure between two polls is latched and HOLDs', async () => {
            const held = fakeJourney();
            const ok = await runColdSwitch(held.page, held.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: held.openFocus, pins: () => held.markerPins,
                ownedBriefRows: held.ownedBriefRows });
            expect(ok).toMatchObject({ verdict: 'PASS', evidence: { meaningHold: 'held' } });
            expect(ok.evidence.focusSeen!.readyStreak).toBeGreaterThanOrEqual(READY_HOLD_READS);
            // The card shows ready when the latch arms (read 0), flips to failed for one commit on the wait's first read, then shows ready for every poll.
            const flip = fakeJourney({ failOnRead: 1 });
            const r = await runColdSwitch(flip.page, flip.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: flip.openFocus, pins: () => flip.markerPins,
                ownedBriefRows: flip.ownedBriefRows });
            expect(r).toMatchObject({ verdict: 'HOLD', codes: ['focus-meaning-failed-after-ready'], evidence: { focus: { meaningReady: true }, meaningHold: 'failed-after-ready' } });
        });
        it('without the brief write it stops at the points dialog and holds, never passes', async () => {
            const j = fakeJourney({ briefAllowed: false });
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => true, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows, briefAllowed: false });
            expect(j.order).not.toContain('press objective-setup-submit');
            expect(r).toMatchObject({ verdict: 'HOLD', codes: ['speech-side-not-observed'] });
        });
        it('a step that breaks is held, and the watch is still read and stopped', async () => {
            const j = fakeJourney({ signedIn: false });
            const r = await runColdSwitch(j.page, j.witness, { signedIn: async () => false, signInOnShownForm: null, openFocus: j.openFocus, pins: () => j.markerPins, ownedBriefRows: j.ownedBriefRows });
            expect(j.order).toEqual(['switched false', 'observed', 'cache mode', 'stop']);
            expect(r.verdict).toBe('HOLD');
            expect(r.codes).toEqual(expect.arrayContaining(['prefetch_unfinished', 'cache-unread']));
        });
        it('knows whether the page holds this account\'s session, and never guesses from unreadable storage', async () => {
            const token = (sub: string) => ({ key: 'sb-x-auth-token', value: JSON.stringify({ access_token: `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`, user: { id: sub } }) });
            const pageWith = (entries: unknown) => ({ evaluate: async () => { if (entries instanceof Error) throw entries; return entries; } }) as never;
            expect(await signedInAs(pageWith([token('u-1')]), 'u-1')).toBe(true);
            expect(await signedInAs(pageWith([token('u-2')]), 'u-1')).toBe(false);
            expect(await signedInAs(pageWith([]), 'u-1')).toBe(false);
            expect(await signedInAs(pageWith(new Error('closed')), 'u-1')).toBe(false);
            expect(await signedInAs(pageWith([token('u-1')]), '')).toBe(false);
        });
        it('reads the Focus page in one task', () => {
            const ids = new Set(['mic-download', 'focus-meaning-ready']);
            g.document = { querySelector: (sel: string) => (ids.has(/data-testid="([^"]+)"/.exec(sel)?.[1] ?? '') ? { getClientRects: () => [1], disabled: false, getAttribute: () => null } : null),
                documentElement: { getAttribute: () => 'download-required' } };
            expect(readFocusInPage()).toEqual({ dialog: false, sessionPage: true, meaningReady: true, meaningFailed: false, micStartEnabled: false, micDownloadShown: true, modelStatus: 'download-required',
                meaningCopy: null, meaningPct: null });
        });
        // The product's words. Base: FocusMeaningOptIn.tsx `{status.fromCache ? 'Loading meaning-based detection…' : 'Downloading meaning-based
        // detection…'} {status.pct}%`. Focus thread's bars patch (b0a19796): meaningReadiness.ts meaningProgressCopy.
        it.each([
            ['Downloading meaning-based detection… 14%', 'downloading', 14],
            ['Loading meaning-based detection… 60%', 'loading', 60],
            ['Downloaded 100%. Starting meaning-based detection…', 'starting-downloaded', 100],
            ['Loaded 100%. Starting meaning-based detection…', 'starting-loaded', 100],
            ['Something else 3%', 'other', 3],
        ])('reads the card line "%s" as %s', (text, copy, pct) => {
            g.document = { querySelector: (sel: string) => {
                if (sel.includes('[role="progressbar"]')) return { getAttribute: (k: string) => (k === 'aria-valuenow' ? String(pct) : null) };
                return /data-testid="focus-meaning-progress"/.test(sel) ? { getClientRects: () => [1], textContent: text, getAttribute: () => null } : null;
            }, documentElement: { getAttribute: () => 'ready' } };
            expect(readFocusInPage()).toMatchObject({ meaningCopy: copy, meaningPct: pct });
        });
        it('the card words it reads are the ones this tree renders (the bars patch b0a19796: meaningProgressCopy)', () => {
            const card = source('components/session/FocusMeaningOptIn.tsx');
            const readiness = source('services/objective/meaning/meaningReadiness.ts');
            expect(readiness).toContain('export function meaningProgressCopy');
            expect(readiness).toContain("`${fromCache ? 'Loaded' : 'Downloaded'} 100%. Starting meaning-based detection…`");
            expect(readiness).toContain("`${fromCache ? 'Loading' : 'Downloading'} meaning-based detection… ${pct}%`");
            expect(card).toContain('{meaningProgressCopy(status)}');
            expect(card).not.toContain("{status.fromCache ? 'Loading meaning-based detection…' : 'Downloading meaning-based detection…'} {status.pct}%");
            expect(card).toContain('data-testid="focus-meaning-progress"');
            expect(card).toContain('data-testid="focus-meaning-preparing"');
            expect(card).toContain('role="progressbar"');
        });
    });

    describe('ruling 2: the one project and brief "Head to session" writes, and the cleanup that removes them', () => {
        it('good: exactly one new project, one new brief in it, its point, nothing earlier changed, no take', () => {
            expect(BRIEF_OK).toEqual({ status: 'ok', codes: [], created: { projects: 1, briefs: 1, points: 1, takes: 0 } });
            // Rows of an earlier Focus set stay; only the new ones count.
            const earlier: OwnedBriefRows = { projects: ['p0'], briefs: [{ id: 'b0', project_id: 'p0' }], points: [{ id: 'pt0', brief_id: 'b0' }], takes: [] };
            const later: OwnedBriefRows = { projects: ['p0', 'p1'], briefs: [...earlier.briefs, { id: 'b1', project_id: 'p1' }], points: [...earlier.points, { id: 'pt1', brief_id: 'b1' }], takes: [] };
            expect(briefWriteVerdict(earlier, later).status).toBe('ok');
        });
        it.each([
            ['nothing written', ROWS_BEFORE, ['brief-write-not-exactly-one', 'brief-write-points-not-in-brief']],
            ['two projects', { ...ROWS_AFTER, projects: ['p1', 'p2'] }, ['brief-write-not-exactly-one']],
            ['two briefs', { ...ROWS_AFTER, briefs: [{ id: 'b1', project_id: 'p1' }, { id: 'b2', project_id: 'p1' }] }, ['brief-write-not-exactly-one']],
            ['a brief outside the new project', { ...ROWS_AFTER, briefs: [{ id: 'b1', project_id: 'p9' }] }, ['brief-write-brief-not-in-project']],
            ['a point in another brief', { ...ROWS_AFTER, points: [{ id: 'pt1', brief_id: 'b9' }] }, ['brief-write-points-not-in-brief']],
            ['an earlier take gone', { ...ROWS_AFTER, takes: ['take-a'] }, ['brief-write-changed-earlier-rows']],
            ['a new take', { ...ROWS_AFTER, takes: ['take-a', 'take-b', 'take-c'] }, ['switch-created-a-take']],
        ] as const)('FAIL: %s', (_n, after, codes) => {
            expect(briefWriteVerdict(ROWS_BEFORE, after as OwnedBriefRows)).toMatchObject({ status: 'fail', codes });
            expect(judge(FIXED, { briefWrite: briefWriteVerdict(ROWS_BEFORE, after as OwnedBriefRows) })).toMatchObject({ verdict: 'FAIL', codes });
        });
        it('a read that failed is HOLD, never PASS; with no brief written nothing is read', () => {
            expect(briefWriteVerdict(null, ROWS_AFTER)).toMatchObject({ status: 'unread', codes: ['brief-write-unread'] });
            expect(judge(FIXED, { briefWrite: undefined })).toMatchObject({ verdict: 'HOLD', codes: ['brief-write-unread'] });
            expect(judge(FIXED, { briefWritten: false, briefWrite: undefined, focus: { ...READY, dialog: true, sessionPage: false } }).codes).toEqual(['speech-side-not-observed']);
        });
        it('reads only this account\'s rows (user_id = the run\'s uid), ids only, and any failed read is null', async () => {
            const asked: string[] = [];
            const table = (rows: unknown, error: unknown = null) => ({ select: (cols: string) => ({ eq: async (col: string, v: string) => { asked.push(`${cols}|${col}=${v}`); return { data: rows, error }; } }) });
            const data: Record<string, unknown> = { objective_project: [{ id: 'p1' }], objective_brief: [{ id: 'b1', project_id: 'p1' }], objective_brief_point: [{ id: 'pt1', brief_id: 'b1' }], sessions: [{ id: 's1' }] };
            const admin = { from: (t: string) => table(data[t]) };
            expect(await readOwnedBriefRows(admin, 'u-1')).toEqual({ projects: ['p1'], briefs: [{ id: 'b1', project_id: 'p1' }], points: [{ id: 'pt1', brief_id: 'b1' }], takes: ['s1'] });
            expect(asked.sort()).toEqual(['id,brief_id|user_id=u-1', 'id,project_id|user_id=u-1', 'id|user_id=u-1', 'id|user_id=u-1']);
            expect(await readOwnedBriefRows({ from: (t: string) => table(data[t], t === 'objective_brief' ? { code: '42501' } : null) }, 'u-1')).toBeNull();
            expect(await readOwnedBriefRows({ from: () => table(null) }, 'u-1')).toBeNull();
            expect(await readOwnedBriefRows(null, 'u-1')).toBeNull();
        });
        it('PIN: every table it writes is read back to zero by user_id at the existing run-owned cleanup (cascade, never pre-deleted)', async () => {
            const { RESIDUE_CHECKS, PRE_DELETE_TABLES } = await import('../live/helpers/runOwnedCleanup');
            for (const t of BRIEF_WRITE_TABLES) {
                expect(RESIDUE_CHECKS.filter((c) => c.table === t)).toEqual([{ table: t, column: 'user_id' }]);
                expect(PRE_DELETE_TABLES).not.toContain(t);
            }
            const cleanup = readFileSync(new URL('../live/helpers/runOwnedCleanup.ts', import.meta.url), 'utf8');
            expect(cleanup).toContain('for (const { table, column } of RESIDUE_CHECKS) {');
            expect(cleanup).toContain('requireZeroResidue(count, table);');
            // J1 cleans up its run-owned account with that cleanup.
            const j1 = readFileSync(new URL('../live/rwt-open-mic-first-session.live.spec.ts', import.meta.url), 'utf8');
            expect(j1).toContain('cleanupRunOwnedAccount({ admin: admin as never, capturedUid, createdEmail, runOwnedPrefix: RWT_ACCOUNT_PREFIX })');
        });
    });
});
