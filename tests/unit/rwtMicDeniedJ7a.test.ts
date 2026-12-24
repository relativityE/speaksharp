/**
 * J7.a: the blocked-microphone journey. The site's microphone is blocked, the app explains the block, capture never starts and
 * no take is saved for the test account (PO and Sam, 2026-11-19). Then same-page recovery (PO 2026-12-05; Sam's review): the
 * site's microphone is allowed and the page's own Start is pressed ONCE more on the same page; the take must save, stay Private
 * and reopen by its saved id. Denial and recovery keep separate rows; EXERCISED is recorded apart from PASS.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MIC_DENIED_RECOVERY_ROWS, NO_TAKE_SAVED_ROW, noTakeSavedAfterDenialVerdict } from '../live/helpers/rwtAdverse';
import {
    MIC_RECOVERY_REOPEN_ROW, MIC_RECOVERY_SAVED_ROW, SAME_PAGE_RECOVERY_STATES, type OfferedControl, type RecoveryAcquisition, type RecoveryPlan,
    micRecoveryPlan, micRecoverySavedVerdict, recoveryAcquisition, sameDocument, samePageRecoveryState,
} from '../live/helpers/rwtMicRecovery';
import type { SessionRowFacts } from '../live/helpers/rwtSaveRetry';
import type { Page } from '@playwright/test';
import {
    ADVERSE_RECOVERY_CONSENT_MODE, CONSENT_MODES, MIC_DENIED_CONSENT_MODE, PRACTICE_PRIVACY_PROMPT, PRIVACY_MIGRATION_1835, adverseConsentMode,
    captureConsentGate, settleFixedConsentOnPractice, type ChoiceClient, type ConsentMode,
} from '../live/helpers/rwtPracticeConsent';
import {
    ADVERSE_DOWNLOAD_FAILS_SUITE, ADVERSE_MIC_DENIED_SUITE, ADVERSE_OFFLINE_SUITE, automatedEvaluation, finalizeReceipt, receiptAcceptance, humanWorksheet, parseHumanWorksheet, requiredAutomatedRows, samePageRecoveryErrors,
    validateReceipt, type ReceiptRow,
} from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('J7.a: no take is saved for the test account after the blocked Start', () => {
    const uid = 'u-test';
    const base = { deniedAtAcquisition: true, uid, baseline: ['a', 'b'] as readonly string[] };
    const read = (...ids: string[]) => ({ uid, ids });

    it('passes only when both reads of that account show no new session row', () => {
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b'), read('a', 'b')] }).status).toBe('PASS');
        // A row removed is not a take saved.
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a'), read('a')] }).status).toBe('PASS');
    });
    it('fails when a new row appears, including one that only shows in the settled read', () => {
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b', 'c'), read('a', 'b', 'c')] }).status).toBe('FAIL');
        const late = noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b'), read('a', 'b', 'late')] });
        expect(late).toMatchObject({ status: 'FAIL' });
        expect(late.detail).toContain('1 new session row');
    });
    it('holds (never passes) when the case was not exercised or the account was not read properly', () => {
        expect(noTakeSavedAfterDenialVerdict({ ...base, deniedAtAcquisition: false, reads: [read('a', 'b'), read('a', 'b')] }).status).toBe('HOLD');
        expect(noTakeSavedAfterDenialVerdict({ ...base, baseline: null, reads: [read('a', 'b'), read('a', 'b')] }).status).toBe('HOLD');
        expect(noTakeSavedAfterDenialVerdict({ ...base, uid: '', reads: [read('a', 'b'), read('a', 'b')] }).status).toBe('HOLD');
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b')] }).status).toBe('HOLD');
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b'), null] }).status).toBe('HOLD');
        expect(noTakeSavedAfterDenialVerdict({ ...base, reads: [read('a', 'b'), { uid: 'someone-else', ids: ['a', 'b'] }] }).status).toBe('HOLD');
    });
});

describe('J7.a: the journey checks exactly the agreed scope', () => {
    const journey = src('tests/live/helpers/rwtAdverseJourney.ts');
    const from = journey.indexOf("if (variant === 'mic-denied') {");
    const branch = journey.slice(from, journey.indexOf('} else {', from));

    it('reads the account twice, with the settle wait between, after the blocked copy and while recording is still forbidden', () => {
        expect(from).toBeGreaterThan(0);
        const copyRow = branch.indexOf("receipt.row('blocked microphone is stated truthfully'");
        const firstRead = branch.indexOf('const reads = [await readAccountSessions(owner.uid)];');
        const settle = branch.indexOf('await page.waitForTimeout(NO_TAKE_SETTLE_MS);');
        const secondRead = branch.indexOf('reads.push(await readAccountSessions(owner.uid));');
        const verdict = branch.indexOf('noTakeSavedAfterDenialVerdict({ deniedAtAcquisition, uid: owner.uid, baseline: accountRows.baseline, reads })');
        const row = branch.indexOf('receipt.row(NO_TAKE_SAVED_ROW, noTake.status, noTake.detail,');
        const unforbid = branch.indexOf('watch.setForbidRecording(false);');
        expect([copyRow, firstRead, settle, secondRead, verdict, row, unforbid].every((i) => i > 0)).toBe(true);
        // M7 (audit Dec 23, pending PM): the tab state and the denial row come after the one 10 s settle; no separate 2 s sleep.
        expect(firstRead < settle && settle < copyRow && copyRow < secondRead && secondRead < verdict && verdict < row && row < unforbid).toBe(true);
        expect(branch.indexOf('const state = await tabState(page);')).toBeGreaterThan(settle);
        expect(branch).not.toContain('await page.waitForTimeout(2_000);');
        expect(branch.indexOf('watch.setForbidRecording(true);')).toBeLessThan(copyRow);
        expect(journey).toMatch(/const NO_TAKE_SETTLE_MS = \d[\d_]*;/);
        // M7 round 2 (PM: "state-conditioned settle if same full absence window"): the one settle between the two account reads
        // stays the full 10 s; the removed 2 s sleep never shortened it.
        expect(journey).toContain('const NO_TAKE_SETTLE_MS = 10_000;');
        expect(branch.slice(firstRead, secondRead).match(/waitForTimeout\(/g)).toEqual(['waitForTimeout(']);
        expect(branch.slice(firstRead, secondRead)).toContain('await page.waitForTimeout(NO_TAKE_SETTLE_MS);');
    });
    it('allows the microphone only after both denial rows, then presses ONCE more on the same page; meta records EXERCISED apart from PASS', () => {
        // Same page only: no second browser, sign-in, Playwright grant, new page, reload, recovery helper or locator click.
        expect(branch).not.toMatch(/chromium\.launch|grantPermissions\(|signInOn\(|allowedPage|saveRecoveredTake|\.click\(|newPage\(|\.reload\(/);
        // Two presses, both through pressCaptureControl (#1835, Sam #1916: consent read back at its click).
        expect(branch.match(/pressCaptureControl\(/g)).toHaveLength(2);
        const denied = branch.indexOf("await pressCaptureControl(page, ['mic-download', 'mic-start'], { beforeClick: () => gate.confirm() });");
        const recovery = branch.indexOf("pressedControl = await pressCaptureControl(page, ['mic-download', 'mic-start'], { beforeClick: () => gate.confirm() });");
        const noTakeRow = branch.indexOf('receipt.row(NO_TAKE_SAVED_ROW, noTake.status, noTake.detail,');
        const unforbid = branch.indexOf('watch.setForbidRecording(false);');
        const allow = branch.indexOf('const allowError = await allowSiteMicrophone(site);');
        const allowRead = branch.indexOf("const allowRead = await settledMicPermission(page, 'granted');");
        const probe = branch.indexOf('const probe: Bound<BrowserGrantProbe> | null = gatesBeforeProbe ? await browserGrantProbe(page) : null;');
        const boundBefore = branch.indexOf('const boundBeforePress = documentArmed && sameDocument(expectedDocument, [permissionRead, deniedLog, allowRead, probe]);');
        const plan = branch.indexOf('const plan = micRecoveryPlan({');
        const gated = branch.indexOf('if (plan.press) {');
        const ownIndex = branch.indexOf('const acquisitionsBeforeRecovery = (await boundAcquisitionLog(page)).value?.length ?? null;');
        const settled = branch.indexOf('recoveryRead = await settledRecoveryAcquisition(page, acquisitionsBeforeRecovery);');
        const live = branch.indexOf('liveTrack = await boundLiveMicTracks(page);');
        const boundAfter = branch.indexOf('const boundAfterPress = recoveryRead !== null && sameDocument(expectedDocument, liveTrack ? [recoveryRead, liveTrack] : [recoveryRead]);');
        const savedRow = branch.indexOf('receipt.row(MIC_RECOVERY_SAVED_ROW, recovery.status, recovery.detail,');
        const reopen = branch.indexOf('await reopenRow(receipt, page, { savedId, savedDigest: savedId ? fresh.digests.get(savedId) ?? null : null,');
        const meta = branch.indexOf('receipt.meta.samePageRecovery = samePageRecoveryState({ pressed: plan.press, acquisition, boundAfterPress });');
        const order = [denied, noTakeRow, unforbid, allow, allowRead, probe, boundBefore, plan, gated, ownIndex, recovery, settled, live, boundAfter, savedRow, reopen, meta];
        expect(order.every((i) => i > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        // Sam (2026-12-05): ONE document, armed before the block; every J7.a read is bound to it.
        const armed = branch.indexOf('const documentArmed = await armMicDocument(page, micDocumentToken);');
        const opened = branch.indexOf('const opened = await openSitePermissionSession(page, browser);');
        expect(armed).toBeGreaterThan(0);
        expect(armed).toBeLessThan(opened);
        expect(branch).toContain('const deniedLog = await boundAcquisitionLog(page);');
        // The block is attributed to the site setting, read before the denied press.
        expect(branch.indexOf("const permissionRead = await settledMicPermission(page, 'denied');")).toBeLessThan(denied);
        expect(branch).toContain('micDeniedVerdict({ deniedAtAcquisition, blockedCopyShown, tab: state, siteSetting: permissionQuery })');
        // No UNTESTED marker survives anywhere.
        expect(journey).not.toMatch(/UNTESTED|SAME_PAGE_RECOVERY\b/);
    });
    it('answers the #1835 privacy question only for its own disposable account, on Practice, before any press (Sam, 2026-11-19)', () => {
        const practice = journey.indexOf("await page.goto('/practice');");
        const settle = journey.indexOf('const consent = await settleFixedConsentOnPractice({ page, client, ownerId: owner.uid, migrationFiles, mode: consentMode, record });');
        const firstPress = journey.indexOf("await openProductsItem(page, 'open-mic');");
        expect([practice, settle, firstPress].every((i) => i > 0)).toBe(true);
        expect(practice < settle && settle < firstPress && settle < from).toBe(true);
        // The product default is never touched: the journey writes no privacy choice itself; only the prompt, answered on
        // the page as a person would, records one for this account.
        expect(journey).not.toMatch(/practice_privacy_choices'\)\.(insert|update|upsert|delete)/);
    });
    it('budgets two Start presses (the denied one and ONE recovery press) and no coaching request (Coaching No)', () => {
        expect(journey).toContain("const AHT12_START_PRESS_BUDGET: StartPressBudget = { total: 2, perControl: { 'mic-download': 2, 'mic-start': 2 } };");
        // Audit Dec 23 #B1: every variant's ceiling follows its Coaching: No consent, so J7.b/c are 0 too, not 1.
        expect(journey).toContain("maximum: coachingMaximumForConsent(adverseConsentMode(variant), variant === 'mic-denied' ? 0 : 1)");
        expect(journey).not.toContain("{ maximum: variant === 'mic-denied' ? 0 : 1,");
    });
});

describe('J7.a: acceptance requires the denial rows, both recovery rows and an EXERCISED/NOT_EXERCISED record', () => {
    const SHA = 'd'.repeat(40);
    const canonical = (o: { drop?: string; verdicts?: Record<string, 'PASS' | 'FAIL' | 'HOLD'>; extra?: ReceiptRow[]; meta?: Record<string, unknown> } = {}) => {
        const inv = requiredAutomatedRows(ADVERSE_MIC_DENIED_SUITE)!;
        const rows: ReceiptRow[] = [...inv.required, ...inv.product]
            .filter((step) => step !== o.drop)
            .map((step): ReceiptRow => (step === 'signup-stage telemetry received' || step === 'journey telemetry received'
                ? { step, verdict: 'HOLD', detail: 'pending' }
                : { step, verdict: o.verdicts?.[step] ?? 'PASS', detail: 'ok' }));
        rows.push(...(o.extra ?? []));
        return {
            suite: ADVERSE_MIC_DENIED_SUITE, release: SHA,
            meta: o.meta ?? { fixtureKind: 'synthetic', runScope: 'full-gate', samePageRecovery: 'EXERCISED' },
            rows, readback: { journeys: [], reportedJourneyIds: [], missingBindings: [] },
        };
    };
    const finalize = (r: ReturnType<typeof canonical>) =>
        finalizeReceipt(r, parseHumanWorksheet(humanWorksheet(r.suite, SHA, [], r.rows)), undefined);
    const notExercised = { fixtureKind: 'synthetic', runScope: 'full-gate', samePageRecovery: 'NOT_EXERCISED' };

    it('the suite requires the denial rows and both recovery rows, under the shared names', () => {
        const inv = requiredAutomatedRows(ADVERSE_MIC_DENIED_SUITE)!;
        expect(inv.product).toContain(NO_TAKE_SAVED_ROW);
        expect(inv.product).toContain('blocked microphone is stated truthfully');
        expect([MIC_RECOVERY_SAVED_ROW, MIC_RECOVERY_REOPEN_ROW]).toEqual([...MIC_DENIED_RECOVERY_ROWS]);
        for (const row of MIC_DENIED_RECOVERY_ROWS) {
            expect(inv.product).toContain(row);
            expect(inv.absent).not.toContain(row);
        }
    });
    it('a complete receipt with EXERCISED recovery and passing rows finalizes PASS', () => {
        expect(finalize(canonical())).toMatchObject({ status: 'final', finalAcceptance: 'PASS' });
    });
    it('a missing or failed denial or recovery row does not pass', () => {
        for (const row of [NO_TAKE_SAVED_ROW, ...MIC_DENIED_RECOVERY_ROWS]) {
            expect(finalize(canonical({ drop: row })).status).toBe('binding_error');
            expect(finalize(canonical({ verdicts: { [row]: 'FAIL' } }))).toMatchObject({ status: 'final', finalAcceptance: 'FAIL' });
        }
    });
    it('denial PASS alone stays partial: recovery HOLD (not exercised) finalizes INCOMPLETE, never PASS', () => {
        const held = canonical({ meta: notExercised, verdicts: { [MIC_RECOVERY_SAVED_ROW]: 'HOLD', [MIC_RECOVERY_REOPEN_ROW]: 'HOLD' } });
        expect(finalize(held)).toMatchObject({ status: 'final', finalAcceptance: 'INCOMPLETE' });
    });
    it('NEGATIVE (G7): the recovery must be recorded as EXERCISED or NOT_EXERCISED, and a recovery row cannot PASS beside NOT_EXERCISED', () => {
        expect(samePageRecoveryErrors({ suite: ADVERSE_MIC_DENIED_SUITE, meta: { samePageRecovery: 'EXERCISED' } })).toEqual([]);
        expect(samePageRecoveryErrors({ suite: ADVERSE_MIC_DENIED_SUITE, meta: { samePageRecovery: 'NOT_EXERCISED' } })).toEqual([]);
        for (const meta of [{}, { samePageRecovery: 'UNTESTED' }, { samePageRecovery: 'PASS' }]) {
            expect(samePageRecoveryErrors({ suite: ADVERSE_MIC_DENIED_SUITE, meta })).toHaveLength(1);
        }
        expect(samePageRecoveryErrors({ suite: 'some-other-suite', meta: {} })).toEqual([]);
        expect(validateReceipt(canonical({ meta: { fixtureKind: 'synthetic', runScope: 'full-gate' } })).errors.join('\n')).toContain('EXERCISED');
        // A pass-shaped recovery row beside NOT_EXERCISED is a binding error, not a pass.
        for (const row of MIC_DENIED_RECOVERY_ROWS) {
            const verdicts = { [MIC_RECOVERY_SAVED_ROW]: 'HOLD', [MIC_RECOVERY_REOPEN_ROW]: 'HOLD', [row]: 'PASS' } as const;
            expect(finalize(canonical({ meta: notExercised, verdicts }))).toMatchObject({ status: 'binding_error', finalAcceptance: 'INCOMPLETE' });
        }
        expect(finalize(canonical({ meta: notExercised }))).toMatchObject({ status: 'binding_error', finalAcceptance: 'INCOMPLETE' });
    });
});

/** Same-page recovery gates (PO 2026-12-05; Sam's review), each with its negative control. */
describe('J7.a same-page recovery: G1–G7', () => {
    const enabled: OfferedControl = { kind: 'enabled', id: 'mic-start' };
    const planOf = (over: Partial<Parameters<typeof micRecoveryPlan>[0]> = {}) => micRecoveryPlan({
        deniedRow: 'PASS', noTakeRow: 'PASS', permissionAfterAllow: 'granted', boundBeforePress: true, browserProbe: 'granted', offered: enabled, ...over,
    });
    const ID = '11111111-1111-4111-8111-111111111111';
    const row = (over: Partial<SessionRowFacts> = {}): SessionRowFacts => ({
        id: ID, status: 'completed', hasIdempotencyKey: true, transcriptState: 'available', transcriptLength: 120, ...over,
    });
    const verdictOf = (over: Partial<Parameters<typeof micRecoverySavedVerdict>[0]> = {}) => micRecoverySavedVerdict({
        plan: planOf(), acquisition: 'granted', boundAfterPress: true, modeBefore: 'private', modeAfter: 'private', recorded: true, liveTrack: true,
        savedId: ID, rows: [row()], ...over,
    });
    const notPressed = (plan: RecoveryPlan) => (plan.press ? null : plan.verdict);

    it('PASS: denial established, allow verified, the offered control pressed, its own acquisition granted, one saved row, Private', () => {
        expect(planOf()).toEqual({ press: true, control: 'mic-start' });
        expect(planOf({ offered: { kind: 'enabled', id: 'mic-download' } })).toEqual({ press: true, control: 'mic-download' });
        expect(verdictOf()).toMatchObject({ status: 'PASS' });
    });
    it('G1 NEGATIVE: a denial row that is not PASS means no recovery press (HOLD "not exercised")', () => {
        for (const over of [{ deniedRow: 'HOLD' }, { deniedRow: 'FAIL' }, { noTakeRow: 'HOLD' }, { noTakeRow: 'FAIL' }, { deniedRow: null }] as const) {
            const plan = planOf(over);
            expect(plan.press).toBe(false);
            expect(notPressed(plan)).toMatchObject({ status: 'HOLD', detail: expect.stringMatching(/not exercised/) });
            // Even a take that somehow saved cannot pass an un-pressed plan.
            expect(verdictOf({ plan }).status).toBe('HOLD');
        }
    });
    it('G2 NEGATIVE: an allow that does not read granted presses nothing and HOLDs, even if a take saves', () => {
        for (const permissionAfterAllow of ['denied', 'prompt', null]) {
            const plan = planOf({ permissionAfterAllow });
            expect(plan.press).toBe(false);
            expect(verdictOf({ plan })).toMatchObject({ status: 'HOLD' });
        }
    });
    it('DENIED-THROUGHOUT control: a microphone that stays blocked after the allow presses nothing, HOLDs and is NOT_EXERCISED', () => {
        const plan = planOf({ permissionAfterAllow: 'denied' });
        expect(plan.press).toBe(false);
        expect(notPressed(plan)).toMatchObject({ status: 'HOLD', detail: expect.stringMatching(/did not read allowed after the allow \(denied\)/) });
        // Never PASS, never a product FAIL, even with a take and a saved row on hand.
        expect(verdictOf({ plan }).status).toBe('HOLD');
        expect(samePageRecoveryState({ pressed: plan.press, acquisition: null, boundAfterPress: false })).toBe('NOT_EXERCISED');
        // The browser itself still refusing the test's own request after the allow is the same denied-throughout state.
        expect(notPressed(planOf({ browserProbe: 'refused' }))).toMatchObject({ status: 'HOLD' });
    });
    it('SETUP ERROR → HOLD, never a product FAIL: unreadable/unapplied permission, or the browser refusing the test\'s own request', () => {
        // The CDP session or Browser.setPermission failed: the permission never reads the value set.
        for (const permissionAfterAllow of ['prompt', null]) expect(notPressed(planOf({ permissionAfterAllow }))).toMatchObject({ status: 'HOLD' });
        // The site reads granted but the browser still refuses the microphone (headless-shell: `=deny` flag / no media): setup.
        for (const browserProbe of ['refused', 'failed', 'unreadable', null] as const) {
            const plan = planOf({ browserProbe });
            expect(plan.press).toBe(false);
            expect(notPressed(plan)).toMatchObject({ status: 'HOLD', detail: expect.stringMatching(/browser\/permission setup error/) });
            // Even if the app would have been refused too, no FAIL is credited to the app.
            expect(verdictOf({ plan, acquisition: 'refused' }).status).toBe('HOLD');
        }
        // And the denial row itself: a block that never read denied is HOLD (micDeniedVerdict siteSetting, rwtAdverse1258).
    });
    it('BINDING NEGATIVE: reads from another document or origin bind nothing (Sam, 2026-12-05)', () => {
        const doc = { token: 'j7a-x', origin: 'https://app.example' };
        expect(sameDocument(doc, [doc, doc, doc])).toBe(true);
        expect(sameDocument(doc, [doc, { token: null, origin: doc.origin }])).toBe(false); // reloaded or replaced document
        expect(sameDocument(doc, [doc, { token: 'j7a-y', origin: doc.origin }])).toBe(false); // another armed document
        expect(sameDocument(doc, [doc, { token: doc.token, origin: 'https://other.example' }])).toBe(false);
        expect(sameDocument(doc, [doc, null])).toBe(false);
        expect(sameDocument(doc, [])).toBe(false);
        // Before the press: an unbound denial/allow pair presses nothing.
        expect(notPressed(planOf({ boundBeforePress: false }))).toMatchObject({ status: 'HOLD', detail: expect.stringMatching(/same document and origin/) });
        // After the press: a grant or live track outside the denial's document is HOLD and NOT_EXERCISED, never PASS.
        expect(verdictOf({ boundAfterPress: false })).toMatchObject({ status: 'HOLD', detail: expect.stringMatching(/same document and origin/) });
        expect(samePageRecoveryState({ pressed: true, acquisition: 'granted', boundAfterPress: false })).toBe('NOT_EXERCISED');
    });
    it('LIVE TRACK NEGATIVE: a recorded take with no live microphone track observed in the same document is HOLD', () => {
        expect(verdictOf({ liveTrack: false }).status).toBe('HOLD');
        expect(verdictOf({ liveTrack: null }).status).toBe('HOLD');
        expect(verdictOf({ liveTrack: true }).status).toBe('PASS');
    });
    it('control: an unreadable page is HOLD (missing evidence); a readable page with no or a disabled Start is FAIL', () => {
        expect(notPressed(planOf({ offered: { kind: 'unreadable' } }))).toMatchObject({ status: 'HOLD' });
        expect(notPressed(planOf({ offered: { kind: 'none' } }))).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/no Start control/) });
        expect(notPressed(planOf({ offered: { kind: 'disabled', id: 'mic-start' } }))).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/disabled/) });
    });
    it('G3: only the press\'s OWN first acquisition counts; an earlier grant or a later retry cannot qualify it', () => {
        expect(recoveryAcquisition([{ id: 0, outcome: 'NotAllowedError' }, { id: 1, outcome: 'granted' }], 1)).toBe('granted');
        // NEGATIVE: the earlier grant (id 0) is before the press; the press's own acquisition was refused.
        expect(recoveryAcquisition([{ id: 0, outcome: 'granted' }, { id: 1, outcome: 'NotAllowedError' }], 1)).toBe('refused');
        // NEGATIVE: a later retry's grant cannot qualify a refused first acquisition.
        expect(recoveryAcquisition([{ id: 0, outcome: 'NotAllowedError' }, { id: 1, outcome: 'NotAllowedError' }, { id: 2, outcome: 'granted' }], 1)).toBe('refused');
        expect(recoveryAcquisition([{ id: 0, outcome: 'NotAllowedError' }], 1)).toBe('none');
        expect(recoveryAcquisition([{ id: 1, outcome: 'pending' }], 1)).toBe('pending');
        expect(recoveryAcquisition([{ id: 1, outcome: 'NotReadableError' }], 1)).toBe('failed');
        expect(recoveryAcquisition(null, 1)).toBe('unreadable');
        expect(recoveryAcquisition([], null)).toBe('unreadable');
    });
    it('G3 verdicts: the app refusing a verified allow is FAIL (kept for a product issue); missing evidence is HOLD', () => {
        const by = (acquisition: RecoveryAcquisition) => verdictOf({ acquisition });
        expect(by('refused')).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/refused although the microphone was allowed/) });
        expect(by('failed').status).toBe('FAIL');
        expect(by('none')).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/never asked for the microphone again/) });
        expect(by('pending').status).toBe('HOLD');
        expect(by('unreadable').status).toBe('HOLD');
        expect(verdictOf({ acquisition: null }).status).toBe('HOLD');
    });
    it('G4 NEGATIVE: no recording, no saved row, not completed, or two new rows is FAIL', () => {
        expect(verdictOf({ recorded: false }).status).toBe('FAIL');
        expect(verdictOf({ savedId: null }).status).toBe('FAIL');
        expect(verdictOf({ rows: [] }).status).toBe('FAIL');
        expect(verdictOf({ rows: [row({ status: 'active' })] }).status).toBe('FAIL');
        expect(verdictOf({ rows: [row(), row({ id: '22222222-2222-4222-8222-222222222222' })] })).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/2 session rows/) });
        expect(verdictOf({ rows: [row({ transcriptState: 'unavailable' })] }).status).toBe('FAIL');
    });
    it('G5 NEGATIVE: leaving Private before or after the take is FAIL (a silent privacy/cost change)', () => {
        expect(verdictOf({ modeBefore: 'cloud' }).status).toBe('FAIL');
        expect(verdictOf({ modeAfter: 'cloud' }).status).toBe('FAIL');
        expect(verdictOf({ modeAfter: null }).status).toBe('FAIL');
    });
    it('G7: EXERCISED only when pressed AND the press\'s own acquisition was granted — never from a verdict', () => {
        expect(samePageRecoveryState({ pressed: true, acquisition: 'granted', boundAfterPress: true })).toBe('EXERCISED');
        for (const acquisition of ['refused', 'failed', 'none', 'pending', 'unreadable', null] as const) {
            expect(samePageRecoveryState({ pressed: true, acquisition, boundAfterPress: true })).toBe('NOT_EXERCISED');
        }
        expect(samePageRecoveryState({ pressed: false, acquisition: 'granted', boundAfterPress: true })).toBe('NOT_EXERCISED');
        expect(SAME_PAGE_RECOVERY_STATES).toEqual(['EXERCISED', 'NOT_EXERCISED']);
        // EXERCISED is not PASS: an exercised recovery whose take failed to save is still FAIL.
        expect(verdictOf({ rows: [] }).status).toBe('FAIL');
    });
});

/**
 * #1835 (PO, Nov 20: "Yes, fix J7"; Sam, Nov 20): J7.a, J7.b and J7.c record 'practice privacy choice' as PASS only after this
 * run's own account made the variant's fixed choice and it was read back from the server immediately before the first
 * Start-control press. A pre-#1835 build, an unknown build, or a choice that is missing, different or unreadable stops the
 * journey before any press (the gap Sam found in #1911: the old code recorded PASS on a pre-#1835 build with nothing to read).
 * All three judge a recovered take by its saved transcript (J7.a's same-page recovery since PO 2026-12-05), so they need
 * Save Yes, Coaching No and refuse Save No before recording.
 */
describe('J7.a/b/c: no Start-control press without the variant\'s verified saved privacy choice (#1835)', () => {
    const journey = src('tests/live/helpers/rwtAdverseJourney.ts');
    const CONSENT = 'practice privacy choice';
    const START_CLICK = /await pressCaptureControl\(page, \[(?:'mic-(?:download|retry|start)'(?:, )?)+\], \{ beforeClick: \(\) => gate\.confirm\(\)(?:\.then\(\(\) => noteRetryAdmission\?\.\(\)\))? \}\);/;
    const lines = journey.split('\n');

    it('fixed modes, never read from the environment: J7.a, J7.b and J7.c all Save Yes, Coaching No', () => {
        expect(MIC_DENIED_CONSENT_MODE).toBe('save_on');
        expect(ADVERSE_RECOVERY_CONSENT_MODE).toBe('save_on');
        expect(adverseConsentMode('mic-denied')).toBe('save_on');
        expect(adverseConsentMode('download-fails')).toBe('save_on');
        expect(adverseConsentMode('offline-mid-download')).toBe('save_on');
        // Any other variant needs saving (the stricter mode), so a new recovery case can never inherit Save No.
        expect(adverseConsentMode('something-new')).toBe('save_on');
        expect(CONSENT_MODES[ADVERSE_RECOVERY_CONSENT_MODE]).toEqual({ transcriptSave: true, aiCoaching: false });
        expect(CONSENT_MODES[MIC_DENIED_CONSENT_MODE]).toEqual({ transcriptSave: true, aiCoaching: false });
        expect(journey).not.toMatch(/consentModeFrom|RWT_PRACTICE_CONSENT/);
        expect(journey).toContain('const consentMode = adverseConsentMode(variant);');
    });
    it('#1910\'s shared helpers settle the prompt and gate every press; the journey never writes a PASS row itself', () => {
        expect(journey).toContain('const gate = captureConsentGate({ consent, client, ownerId: owner.uid, mode: consentMode, record });');
        expect(journey).toContain("const record: ConsentRowRecorder = (status, detail, evidence) => receipt.row('practice privacy choice', status, detail, evidence);");
        expect(journey).not.toMatch(/receipt\.row\('practice privacy choice', 'PASS'/);
        expect(journey).not.toMatch(/settlePracticeConsent\(/);
        expect(journey.indexOf('const gate = captureConsentGate(')).toBeLessThan(journey.indexOf("await openProductsItem(page, 'open-mic');"));
    });
    it('every Start-control press (all six) reads consent back INSIDE the press, at its click (Sam, #1916)', () => {
        const presses = lines.flatMap((l, i) => (START_CLICK.test(l) ? [i] : []));
        expect(presses).toHaveLength(6);
        // No readback runs as a statement before a press, and no capture control is clicked through a locator.
        expect(lines.filter((l) => l.trim() === 'await gate.confirm();')).toHaveLength(0);
        expect(journey.match(/beforeClick: \(\) => gate\.confirm\(\)/g)).toHaveLength(6);
        expect(journey).toContain("beforeClick: () => gate.confirm().then(() => noteRetryAdmission?.())");
        expect(journey).not.toMatch(/getByTestId\('mic-(?:download|retry|start)'\)\.click\(|await (?:control|start)\.click\(/);
        expect(journey.match(/pressCaptureControl\(/g)).toHaveLength(6);
    });
    it('the first press of each variant records the row right after it; the recovery presses only confirm', () => {
        const recordPasses = lines.flatMap((l, i) => (l.trim() === 'gate.recordPass();' ? [i] : []));
        expect(recordPasses).toHaveLength(3);
        for (const i of recordPasses) {
            expect(lines[i - 1]).toMatch(START_CLICK);
            expect(lines[i - 1]).not.toContain("'mic-retry'");
        }
        const fn = (name: string) => journey.slice(journey.indexOf(`async function ${name}(`), journey.indexOf('\n}\n', journey.indexOf(`async function ${name}(`)));
        expect(fn('pressRecovery')).not.toContain('recordPass');
        expect(fn('pressRecovery')).toContain('gate: CaptureConsentGate');
        expect(journey).toContain("saveRecoveredTake(page, variant, failure.status === 'PASS', accountRows, `adverse-${variant}`, takes, gate,");
    });

    // Caller-level controls: the journey's order offline, with its own helpers and each variant's fixed mode. A press happens only
    // after the confirm before it passed, as in the journey. J7.b/c add Retry and Start, each confirmed first.
    const OWNER = 'owner-7';
    const SAVE_ON = { user_id: OWNER, transcript_save: true, ai_coaching: false, consent_version: 1 };
    const SAVE_OFF = { ...SAVE_ON, transcript_save: false };
    type Table = { rows: Array<Record<string, unknown>> };
    function client(table: Table | 'absent', broken: () => boolean = () => false): ChoiceClient {
        const fail = (code: string) => ({ data: null, error: { code } });
        return {
            from: () => ({
                select: () => ({
                    eq: (_col: string, v: string) => ({
                        maybeSingle: async () => table === 'absent' ? fail('PGRST205') : broken() ? fail('57014')
                            : { data: table.rows.find((r) => r.user_id === v) ?? null, error: null },
                    }),
                    limit: async () => table === 'absent' ? fail('42P01') : { data: [], error: null },
                }),
            }),
        };
    }
    /** The #1835 prompt as the product renders it: "Don't save" makes both AI options unavailable and shows the reason. */
    function prompt(onContinue: (save: boolean | null, ai: boolean | null) => void) {
        const state = { save: null as boolean | null, ai: null as boolean | null, open: true };
        const clicks: string[] = [];
        const P = PRACTICE_PRIVACY_PROMPT;
        const isAi = (id: string) => id === P.aiYes || id === P.aiNo;
        const control = (id: string) => ({
            click: async () => {
                if (isAi(id) && state.save === false) throw new Error('element is not enabled');
                clicks.push(id);
                if (id === P.saveYes || id === P.saveNo) { state.save = id === P.saveYes; if (!state.save) state.ai = null; }
                if (isAi(id)) state.ai = id === P.aiYes;
                if (id === P.continue) { state.open = false; onContinue(state.save, state.save === false ? false : state.ai); }
            },
            getAttribute: async (name: string) => {
                // #33: Continue stays off, with its reason beside it, until both answers are in (as the product renders it).
                if (id === P.continue) { const off = !(state.save !== null && (state.save === false || state.ai !== null));
                    return name === 'disabled' && off ? '' : name === 'aria-describedby' && off ? P.continueReason : null; }
                if (name === 'aria-disabled') return isAi(id) && state.save === false ? 'true' : null;
                if (name !== 'aria-checked') return null;
                if (isAi(id)) return String(state.ai !== null && state.ai === (id === P.aiYes));
                return String(state.save !== null && state.save === (id === P.saveYes));
            },
            isVisible: async () => (id === P.aiNeedsSave ? state.save === false : id === P.continueReason ? !(state.save !== null && (state.save === false || state.ai !== null)) : true),
            textContent: async () => (id === P.continueReason ? 'Choose both options to continue.' : null),
        });
        const root = { waitFor: async (o?: { state?: string }) => { if (o?.state === 'hidden' && state.open) throw new Error('Timeout'); }, getByTestId: control };
        return { page: { getByTestId: (id: string) => (id === P.root ? root : control(id)) } as unknown as Page, clicks };
    }
    type Row = { status: string; evidence: Record<string, string> };
    async function run(variant: 'mic-denied' | 'download-fails' | 'offline-mid-download', opts: {
        files?: readonly string[] | null; absent?: boolean; onContinue?: (t: Table, save: boolean | null, ai: boolean | null) => void;
        beforeFirst?: (t: Table) => void; beforeRecovery?: { at: 0 | 1; change: (t: Table) => void }; broken?: () => boolean;
    } = {}) {
        const mode: ConsentMode = adverseConsentMode(variant);
        const table: Table = { rows: [] };
        const record_ = (t: Table, save: boolean | null, ai: boolean | null) =>
            t.rows.push({ user_id: OWNER, transcript_save: save, ai_coaching: ai, consent_version: 1 });
        const { page, clicks } = prompt((save, ai) => (opts.onContinue ?? record_)(table, save, ai));
        const rows: Row[] = [];
        const record = (status: 'PASS' | 'FAIL' | 'HOLD', _detail: string, evidence: Record<string, string>) => rows.push({ status, evidence });
        const c = opts.absent ? client('absent') : client(table, opts.broken);
        const presses: string[] = [];
        const outcome = await (async () => {
            const consent = await settleFixedConsentOnPractice({ page, client: c, ownerId: OWNER,
                migrationFiles: opts.files === undefined ? ['a.sql', PRIVACY_MIGRATION_1835] : opts.files, mode, record });
            const gate = captureConsentGate({ consent, client: c, ownerId: OWNER, mode, record });
            opts.beforeFirst?.(table);
            await gate.confirm();
            presses.push('first'); // J7.a's denied press, or J7.b/c's Download & start
            gate.recordPass();
            if (variant === 'mic-denied') {
                // J7.a's ONE same-page recovery press, confirmed first like every press.
                if (opts.beforeRecovery?.at === 0) opts.beforeRecovery.change(table);
                await gate.confirm();
                presses.push('mic-recovery');
            } else {
                for (const [i, name] of (['mic-retry', 'mic-start'] as const).entries()) {
                    if (opts.beforeRecovery?.at === i) opts.beforeRecovery.change(table);
                    await gate.confirm();
                    presses.push(name);
                }
            }
            return 'all presses';
        })().catch((e: Error) => e.message);
        return { outcome, presses, rows, clicks, table };
    }
    const P = PRACTICE_PRIVACY_PROMPT;
    const RECOVERY = ['download-fails', 'offline-mid-download'] as const;

    it('J7.a PASS with Save Yes, Coaching No: the denied press and the one recovery press go ahead; the row is PASS exactly once', async () => {
        const r = await run('mic-denied');
        expect(r.outcome).toBe('all presses');
        expect(r.presses).toEqual(['first', 'mic-recovery']);
        expect(r.clicks).toEqual([P.saveYes, P.aiNo, P.continue]);
        expect(r.table.rows).toEqual([SAVE_ON]);
        expect(r.rows).toEqual([{ status: 'PASS', evidence: { reason: 'choice_recorded', build: 'includes_1835', mode: 'save_on' } }]);
    });
    it('J7.a NEGATIVE: a saved choice changed to Save No before the recovery press stops it; the denied press\'s row stays its own PASS', async () => {
        const r = await run('mic-denied', { beforeRecovery: { at: 0, change: (t) => { t.rows[0] = { ...SAVE_OFF }; } } });
        expect(r.outcome).toBe('HOLD practice consent: readback_differs');
        expect(r.presses).toEqual(['first']);
        expect(r.rows[0]).toMatchObject({ status: 'PASS' });
    });
    it('J7.b/c PASS with Save Yes, Coaching No: the row is PASS exactly once, through Retry and Start', async () => {
        for (const variant of RECOVERY) {
            const r = await run(variant);
            expect(r.outcome).toBe('all presses');
            expect(r.presses).toEqual(['first', 'mic-retry', 'mic-start']);
            expect(r.clicks).toEqual([P.saveYes, P.aiNo, P.continue]);
            expect(r.table.rows).toEqual([SAVE_ON]);
            expect(r.rows).toEqual([{ status: 'PASS', evidence: { reason: 'choice_recorded', build: 'includes_1835', mode: 'save_on' } }]);
        }
    });
    it('J7.b/c refuse Save No before recording: recorded at the prompt, before the first press, or before Retry/Start', async () => {
        for (const variant of RECOVERY) {
            const atPrompt = await run(variant, { onContinue: (t) => t.rows.push({ ...SAVE_OFF }) });
            expect(atPrompt.presses).toEqual([]);
            expect(atPrompt.rows).toEqual([{ status: 'HOLD', evidence: { reason: 'choice_differs', mode: 'save_on' } }]);
            const beforeFirst = await run(variant, { beforeFirst: (t) => { t.rows[0] = { ...SAVE_OFF }; } });
            expect(beforeFirst.presses).toEqual([]);
            expect(beforeFirst.outcome).toBe('HOLD practice consent: readback_differs');
            expect(beforeFirst.rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'readback_differs' }) })]);
            const beforeStart = await run(variant, { beforeRecovery: { at: 1, change: (t) => { t.rows[0] = { ...SAVE_OFF }; } } });
            expect(beforeStart.outcome).toBe('HOLD practice consent: readback_differs');
            expect(beforeStart.presses).toEqual(['first', 'mic-retry']); // the recording Start never happens
        }
    });
    it('J7.a is fixed to Save Yes: a Save No recorded for its account is not its choice and stops before the denied press', async () => {
        const r = await run('mic-denied', { onContinue: (t) => t.rows.push({ ...SAVE_OFF }) });
        expect(r.presses).toEqual([]);
        expect(r.rows).toEqual([{ status: 'HOLD', evidence: { reason: 'choice_differs', mode: 'save_on' } }]);
    });
    for (const variant of ['mic-denied', ...RECOVERY] as const) {
        const mode = adverseConsentMode(variant);
        it(`${variant} NEGATIVE (the gap): a pre-#1835 build, with no saved choice to read, records FAIL and presses nothing`, async () => {
            const r = await run(variant, { files: ['a.sql'], absent: true });
            expect(r.presses).toEqual([]);
            expect(r.outcome).toBe('HOLD practice consent: legacy_build');
            expect(r.clicks).toEqual([]);
            expect(r.rows).toEqual([{ status: 'FAIL', evidence: { reason: 'legacy_build', build: 'predates_1835', mode } }]);
        });
        it(`${variant} NEGATIVE: an unknown build or a prompt that saved no choice stops on Practice with HOLD`, async () => {
            const unknown = await run(variant, { files: null });
            expect(unknown.presses).toEqual([]);
            expect(unknown.rows).toEqual([{ status: 'HOLD', evidence: { reason: 'build_unknown', mode } }]);
            const missing = await run(variant, { onContinue: () => undefined });
            expect(missing.presses).toEqual([]);
            expect(missing.outcome).toBe('HOLD practice consent: choice_missing');
            expect(missing.rows).toEqual([{ status: 'HOLD', evidence: { reason: 'choice_missing', mode } }]);
        });
        it(`${variant} NEGATIVE: a saved choice removed or unreadable before the first press stops it`, async () => {
            const removed = await run(variant, { beforeFirst: (t) => { t.rows.length = 0; } });
            expect(removed.presses).toEqual([]);
            expect(removed.rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'readback_missing' }) })]);
            let reads = 0;
            const unreadable = await run(variant, { broken: () => ++reads > 2 }); // settling reads twice; the first confirm cannot read
            expect(unreadable.presses).toEqual([]);
            expect(unreadable.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'readback_unreadable' }) })]);
        });
    }
    it('J7.b/c NEGATIVE: a saved choice removed before Retry stops it; the first press\'s row stays its own PASS', async () => {
        for (const variant of RECOVERY) {
            const r = await run(variant, { beforeRecovery: { at: 0, change: (t) => { t.rows.length = 0; } } });
            expect(r.outcome).toBe('HOLD practice consent: readback_missing');
            expect(r.presses).toEqual(['first']);
            expect(r.rows).toEqual([expect.objectContaining({ status: 'PASS' })]);
        }
    });

    for (const suite of [ADVERSE_MIC_DENIED_SUITE, ADVERSE_DOWNLOAD_FAILS_SUITE, ADVERSE_OFFLINE_SUITE]) {
        const inventory = requiredAutomatedRows(suite)!;
        const meta = suite === ADVERSE_MIC_DENIED_SUITE ? { samePageRecovery: 'EXERCISED' } : {};
        const rows: ReceiptRow[] = [...inventory.required, ...inventory.product].map((step) => ({ step, verdict: 'PASS', detail: 'fixture' }));
        const receipt = { suite, release: 'e'.repeat(40), meta, rows, readback: { journeys: [], reportedJourneyIds: [] } };
        it(`${suite}: the privacy choice row is mandatory exactly once`, () => {
            expect(inventory.product.filter((x) => x === CONSENT)).toHaveLength(1);
            const evaluate = (candidate: ReceiptRow[]) => automatedEvaluation({ ...receipt, rows: candidate });
            expect(evaluate(rows).errors).toEqual([]);
            expect(receiptAcceptance(evaluate(rows).rows).acceptance).toBe('PASS');
            expect(evaluate(rows.filter((r) => r.step !== CONSENT)).errors.some((e) => e.includes(CONSENT))).toBe(true);
        });
        it(`${suite}: a HOLD or FAIL privacy choice cannot become PASS`, () => {
            for (const verdict of ['HOLD', 'FAIL'] as const) {
                const evaluated = automatedEvaluation({ ...receipt, rows: rows.map((r) => (r.step === CONSENT ? { ...r, verdict } : r)) });
                expect(evaluated.errors).toEqual([]);
                expect(receiptAcceptance(evaluated.rows).acceptance).toBe(verdict === 'FAIL' ? 'FAIL' : 'INCOMPLETE');
            }
        });
    }
});
