// @vitest-environment node
// G10/G11 (NOT-RUN-GATES.md): J1.c and J1.d on their own run-owned account. The journeys' pure parts, and the source pins that
// keep each on its own account, receipt and cleanup with no provider request.
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    J1C_FIXTURE_ROW, J1C_OWN_SUITE, J1C_START_PRESS_BUDGET, J1D_FIXTURE_ROW, J1D_OWN_DESIGNED_SAVES, J1D_OWN_SUITE, J1D_START_PRESS_BUDGET,
    J1C_DESIGNED_SAVES, J1C_DESIGNED_TAKES, OWNER_BOUND_ROW, OWN_ACCOUNT_CONSENT_MODE, PROBE_ISOLATION_ROW, firstTakeVerdict, j1cProbeOf,
    J1D_SAVE_TAKE_MS, j1dFixtureVerdict, j1dOwnInventoryHold, j1dPracticeAgainOptions, j1dRowsNotReached, newSavedId, ownerBoundVerdict, signedInOwnerBoundVerdict,
} from '../live/helpers/rwtJ1OwnAccount';
import { createRequire } from 'node:module';
import { J1D_ROWS, J1D_SUITE } from '../live/helpers/rwtJ1dJourney';
import { coachingMaximumForConsent } from '../live/helpers/rwtPracticeConsent';
import { saveTakeDuration } from '../live/helpers/rwtJourney';

const ROOT = resolvePath(__dirname, '../..');
const read = (rel: string) => readFileSync(resolvePath(ROOT, rel), 'utf8');
const HELPER = read('tests/live/helpers/rwtJ1OwnAccount.ts');
const SPEC = read('tests/live/rwt-j1-own-account.live.spec.ts');

const PASS_FIRST = firstTakeVerdict({ recorded: true, stopped: true, savedId: 'a', reason: null });

describe('G10: J1.c and J1.d each own their account, receipt and cleanup', () => {
    it('J1.d keeps its suite (rows, codes, allowlists unchanged); J1.c has its own, never J1\'s', () => {
        expect(J1D_OWN_SUITE).toBe(J1D_SUITE);
        expect(J1C_OWN_SUITE).toBe('short-stop-own-account-j1c');
        expect(J1C_OWN_SUITE).not.toBe('open-mic-first-session');
    });

    it('Save: Yes, AI coaching: No, so the coaching budget is 0 and any provider request FAILs', () => {
        expect(OWN_ACCOUNT_CONSENT_MODE).toBe('save_on');
        expect(coachingMaximumForConsent(OWN_ACCOUNT_CONSENT_MODE, 0)).toBe(0);
        expect(HELPER).toMatch(/coachingRequestBudgetRow\(j\.receipt, j\.generations,\s*\{ maximum: coachingMaximumForConsent\(OWN_ACCOUNT_CONSENT_MODE, 0\)/);
    });

    it('each journey signs up its own account and deletes it through ONE shared, bounded finalization', () => {
        expect(HELPER.match(/prepareRunOwnedAccount\(/g)?.length).toBe(1);
        expect(HELPER).toMatch(/prepareOwnJourney\(page, j, 'j1c-own'\)/);
        expect(HELPER).toMatch(/prepareOwnJourney\(page, j, 'j1d-own'\)/);
        // One finalization definition (counted once by the launcher budget), one owned deletion per journey, then the receipt.
        expect(HELPER.match(/finalizer\.once\(/g)?.length).toBe(1);
        expect(HELPER.match(/finalizeOwnedCleanup\(steps,/g)?.length).toBe(1);
        expect(HELPER).toMatch(/runOwnedPrefix: RWT_ACCOUNT_PREFIX/);
        expect(HELPER.indexOf('finalizeOwnedCleanup(steps')).toBeLessThan(HELPER.indexOf('j.receipt.write(testInfo'));
        // Every journey body ends in its finalization, whatever happened.
        expect(HELPER.match(/\} finally \{\n\s+await finish\(\);/g)?.length).toBe(2);
    });

    it('the spec runs each leg as its own test with its own afterEach drain (one dispatch greps one title)', () => {
        expect(SPEC).toContain("test.describe('RWT — J1 legs on their own run-owned account @live'");
        expect(SPEC).toContain("test('J1.c: a short Stop saves nothing, on its own run-owned account after its own saved take'");
        expect(SPEC).toContain("test('J1.d: sign out and return, deep link, history preserved, on its own run-owned account and saved takes'");
        expect(SPEC).toMatch(/test\.afterEach\(async \(\) => \{\n\s+await finalizer\.drain\(\);/);
        expect(SPEC).not.toMatch(/mode: 'serial'/);
        expect(SPEC.match(/test\.setTimeout\(1_200_000\)/g)?.length).toBe(2);
    });

    it('the designed Start presses: J1.c two, J1.d four (A, the second normal take D, the save take B and the review repeat C)', () => {
        expect(J1C_START_PRESS_BUDGET.total).toBe(2);
        expect(J1D_START_PRESS_BUDGET.total).toBe(5);
        expect(J1D_START_PRESS_BUDGET.perControl).toEqual({ 'mic-download': 1, 'mic-start': 4, 'verdict-practice-again': 1 });
        expect(J1D_OWN_DESIGNED_SAVES).toBe(4);
    });
});

describe('G10: a fixture that did not complete is named, never a pass', () => {
    it('first take: PASS only on a saved take; FAIL only when it recorded, stopped and did not save; else HOLD with the reason', () => {
        expect(PASS_FIRST.status).toBe('PASS');
        expect(firstTakeVerdict({ recorded: true, stopped: true, savedId: null, reason: null })).toMatchObject({ status: 'FAIL', reason: 'first-take-not-saved' });
        expect(firstTakeVerdict({ recorded: false, stopped: false, savedId: null, reason: 'first-take-did-not-record' }))
            .toMatchObject({ status: 'HOLD', reason: 'first-take-did-not-record' });
        expect(firstTakeVerdict({ recorded: null, stopped: false, savedId: null, reason: null })).toMatchObject({ status: 'HOLD', reason: 'first-take-not-reached' });
    });

    it('J1.d fixture: PASS only with A, B and C saved; a save take that did not save FAILs; anything unread HOLDs', () => {
        const base = { first: PASS_FIRST, saveTakeId: 'b', saveTakePersisted: true, repeatStopped: true, repeatTakeId: 'c', againReason: null };
        expect(j1dFixtureVerdict(base)).toMatchObject({ status: 'PASS', reason: 'three-takes-saved' });
        expect(j1dFixtureVerdict({ ...base, saveTakePersisted: false, saveTakeId: null })).toMatchObject({ status: 'FAIL', reason: 'save-take-not-saved' });
        expect(j1dFixtureVerdict({ ...base, saveTakeId: null, againReason: 'no saved session' })).toMatchObject({ status: 'HOLD', reason: 'practice-again-not-reached' });
        expect(j1dFixtureVerdict({ ...base, repeatStopped: false })).toMatchObject({ status: 'HOLD', reason: 'repeat-not-reached' });
        expect(j1dFixtureVerdict({ ...base, repeatTakeId: null })).toMatchObject({ status: 'HOLD', reason: 'repeat-take-unread' });
        const failedFirst = firstTakeVerdict({ recorded: true, stopped: true, savedId: null, reason: null });
        expect(j1dFixtureVerdict({ ...base, first: failedFirst })).toBe(failedFirst);
    });

    it('J1.d not reached: EVERY J1.d row is HOLD with the fixture reason (the receipt is still whole); none PASS', () => {
        const rows = j1dRowsNotReached('repeat-not-reached');
        expect(rows.map((r) => r.step)).toEqual(J1D_ROWS.map((r) => `J1.d:${r}`));
        expect(rows.every((r) => r.verdict === 'HOLD' && r.evidence.reason === 'repeat-not-reached')).toBe(true);
        // A reason outside the closed shape is never published.
        expect(j1dRowsNotReached('Error: at https://x/y').every((r) => r.evidence.reason === 'fixture-not-complete')).toBe(true);
    });

    it('the fixture rows are written by name, before the leg, on the leg\'s own receipt', () => {
        expect(HELPER).toContain(`j.receipt.row(J1C_FIXTURE_ROW, first.status, first.detail, { leg: J1C_LEG, reason: first.reason })`);
        expect(HELPER).toContain(`j.receipt.row(J1D_FIXTURE_ROW, fx.status, fx.detail, { leg: J1D_LEG, reason: fx.reason })`);
        expect(J1C_FIXTURE_ROW).toMatch(/^J1\.c fixture: /);
        expect(J1D_FIXTURE_ROW).toMatch(/^J1\.d fixture: /);
    });
});

describe('G10: the rows J1.c and J1.d had to show in J1 are recorded on their own receipts and stay required', () => {
    const allowlist = createRequire(import.meta.url)(resolvePath(ROOT, 'tools/cloud-test/nightly/coaching-row-allowlist.cjs')) as {
        REQUIRED_PRODUCT_STEPS: Map<string, readonly string[]>; REQUIRED_PRODUCT_IDS: Map<string, readonly string[]>;
    };
    const INVARIANT_STEPS = [OWNER_BOUND_ROW, 'Start presses within budget', 'no Cloud speech-to-text request', 'owned pages closed'];

    it('both suites require owner-bound, start-press-budget, no-cloud-stt and owned-pages-closed; J1.c also probe-save-isolation', () => {
        for (const suite of [J1C_OWN_SUITE, J1D_OWN_SUITE]) {
            expect(INVARIANT_STEPS.filter((s) => !allowlist.REQUIRED_PRODUCT_STEPS.get(suite)!.includes(s))).toEqual([]);
            expect(['owner-bound', 'start-press-budget', 'no-cloud-stt', 'owned-pages-closed', 'no-cloud-stt-request']
                .filter((id) => !allowlist.REQUIRED_PRODUCT_IDS.get(suite)!.includes(id))).toEqual([]);
        }
        expect(allowlist.REQUIRED_PRODUCT_STEPS.get(J1C_OWN_SUITE)).toContain(PROBE_ISOLATION_ROW);
        expect(allowlist.REQUIRED_PRODUCT_IDS.get(J1C_OWN_SUITE)).toContain('probe-saves-isolated');
        expect(allowlist.REQUIRED_PRODUCT_STEPS.get(J1D_OWN_SUITE)).not.toContain(PROBE_ISOLATION_ROW);
    });

    it('the shared finalization writes each row with J1\'s own writers, before the owned deletion', () => {
        const at = (needle: string) => { const i = HELPER.indexOf(needle); expect(i).toBeGreaterThan(-1); return i; };
        const cleanup = at('finalizeOwnedCleanup(steps');
        for (const writer of ['j.parity.noCloudSttRow(', 'j.parity.startPressRow(', 'j.parity.ownedPagesClosedRow(',
            "steps.step('probe saves isolated'", 'probeSaveIsolationRow(sink, admin as never, j.owner.uid, [probe.captured]', "steps.step('owner bound'"])
            expect(at(writer)).toBeLessThan(cleanup);
        // The isolation and owner reads come after every owned page closed, so no write can still land.
        expect(at("steps.step('owned pages closed'")).toBeLessThan(at("steps.step('probe saves isolated'"));
        expect(at("steps.step('owned pages closed'")).toBeLessThan(at("steps.step('owner bound'"));
        expect(J1C_DESIGNED_TAKES).toBe(2);
        expect(J1C_DESIGNED_SAVES).toEqual(['saved', 'probe']);
        expect(HELPER).toContain('j.probe = j1cProbeOf(first.savedId, shortStopTakeOf(obs));');
    });

    it('owner-bound: PASS only on a run-owned account with its claim whose every saved take reads back as its own', () => {
        const ok = { signup: 'PASS', canaryClaim: 'PASS', ownerUid: 'u', takes: ['a', 'b'], ownerRows: [{ id: 'a', status: 'completed' }, { id: 'b', status: 'expired' }] };
        expect(ownerBoundVerdict(ok)).toMatchObject({ status: 'PASS', reason: 'saved-takes-owner-bound' });
        expect(ownerBoundVerdict({ ...ok, ownerRows: [{ id: 'a', status: 'completed' }] })).toMatchObject({ status: 'FAIL', reason: 'saved-take-not-owners' });
        expect(ownerBoundVerdict({ ...ok, canaryClaim: 'FAIL' })).toMatchObject({ status: 'FAIL', reason: 'account-not-run-owned' });
        expect(ownerBoundVerdict({ ...ok, signup: 'FAIL' })).toMatchObject({ status: 'FAIL', reason: 'account-not-run-owned' });
        expect(ownerBoundVerdict({ ...ok, canaryClaim: null })).toMatchObject({ status: 'HOLD', reason: 'owner-unproven' });
        expect(ownerBoundVerdict({ ...ok, ownerUid: '' })).toMatchObject({ status: 'HOLD', reason: 'owner-unproven' });
        expect(ownerBoundVerdict({ ...ok, takes: [] })).toMatchObject({ status: 'HOLD', reason: 'no-saved-take' });
        expect(ownerBoundVerdict({ ...ok, ownerRows: null })).toMatchObject({ status: 'HOLD', reason: 'owner-rows-unread' });
    });
    it('owner bound with a second sign-in: every browser must have held exactly the owner', () => {
        const ok = { signup: 'PASS', canaryClaim: 'PASS', ownerUid: 'u1', takes: ['a'], ownerRows: [{ id: 'a', status: 'completed' }], signedInAs: ['u1', 'u1'] };
        expect(signedInOwnerBoundVerdict(ok).status).toBe('PASS');
        for (const signedInAs of [['u1', 'u2'], ['u2', 'u1'], [null, 'u2']]) {
            expect(signedInOwnerBoundVerdict({ ...ok, signedInAs })).toMatchObject({ status: 'FAIL', reason: 'browser-not-owner' });
        }
        for (const signedInAs of [['u1', null], [null, 'u1'], []]) {
            expect(signedInOwnerBoundVerdict({ ...ok, signedInAs })).toMatchObject({ status: 'HOLD', reason: 'browser-owner-unread' });
        }
        // The saved take still decides: another owner's take fails, an unread or missing one holds, whatever the browsers held.
        expect(signedInOwnerBoundVerdict({ ...ok, ownerRows: [] })).toMatchObject({ status: 'FAIL', reason: 'saved-take-not-owners' });
        expect(signedInOwnerBoundVerdict({ ...ok, ownerRows: null })).toMatchObject({ status: 'HOLD', reason: 'owner-rows-unread' });
        expect(signedInOwnerBoundVerdict({ ...ok, takes: [], ownerRows: null })).toMatchObject({ status: 'HOLD', reason: 'no-saved-take' });
        expect(signedInOwnerBoundVerdict({ ...ok, takes: [], ownerRows: null, signedInAs: ['u2', 'u1'] })).toMatchObject({ status: 'FAIL', reason: 'browser-not-owner' });
    });

    it('probe-save-isolation is judged only on a saved first take followed by a short-Stop probe; anything else is HOLD', () => {
        expect(j1cProbeOf('a', 'probe')).toEqual({ captured: 'a' });
        expect('hold' in j1cProbeOf(null, 'probe')).toBe(true);
        expect('hold' in j1cProbeOf('a', 'unknown')).toBe(true);
        expect('hold' in j1cProbeOf('a', 'not-started')).toBe(true);
        expect('hold' in j1cProbeOf('a', 'not-reached')).toBe(true);
    });
});

// Codex P1 on #2315: J1.d's own takes must be comparison-eligible (>= 30 s, buildProgressEvaluation.ts), as J1's were, or its
// repeat-origin row HOLDs no_stored_comparison on a correct product. The shared runner's defaults are a 7 s save take and a
// repeat stopped just past the 5 s save minimum.
describe('Codex P1 on #2315: J1.d records comparison-eligible takes B and C', () => {
    const ELIGIBLE_MS = 30_000;
    it('save take B records the comparable duration, not the 7 s default; the repeat C holds past the save minimum', () => {
        const o = j1dPracticeAgainOptions(async () => undefined, async () => undefined);
        expect(o.saveTakeMs).toBeGreaterThanOrEqual(ELIGIBLE_MS);
        // A full loop of the 60.65 s fixture less its 15.1 s silence still holds 75 words at 129 per 45.6 s of speech.
        expect(((o.saveTakeMs / 1000) - 15.1) * (129 / 45.6)).toBeGreaterThanOrEqual(75);
        // The shared runner takes it as given (it falls back to 7 s outside 7–120 s).
        expect(saveTakeDuration(o.saveTakeMs)).toBe(o.saveTakeMs);
        expect(o.holdRepeatPastSaveMinimum).toBe(true);
        expect(typeof o.duringRepeatHold).toBe('function');
    });
    it('repeat C records a full loop too: 60 s after it started, past the 45 s claim window, never past its own cap', async () => {
        const recordingAt = 1_000_000, closesAt = recordingAt + 45_000;
        const slept: number[] = [];
        let t = recordingAt + 200;
        const o = j1dPracticeAgainOptions(async () => undefined, async (ms) => { slept.push(ms); t += ms; }, () => t);
        await o.duringRepeatHold({ closesAt });
        expect(slept).toEqual([recordingAt + J1D_SAVE_TAKE_MS - (recordingAt + 200)]);
        expect(t - recordingAt).toBe(J1D_SAVE_TAKE_MS);
        // Its own cap is the same full loop, so the runner's hold neither stops it at 45 s nor lets it run on.
        expect(o.repeatHoldMaxMs).toBe(J1D_SAVE_TAKE_MS);
        // Run 51804393186 class: a 45 s C held >= 29.9 s of speech at the worst loop phase (about 84 scripted words), within
        // recognition loss of the 75-word gate. A full loop holds >= 44.9 s of speech (about 127), as B does.
        expect((((t - recordingAt) / 1000) - 15.1) * (129 / 45.6)).toBeGreaterThanOrEqual(120);
        // Called at or after its own close it waits for nothing.
        const late: number[] = [];
        await j1dPracticeAgainOptions(async () => undefined, async (ms) => { late.push(ms); }, () => recordingAt + J1D_SAVE_TAKE_MS + 1).duringRepeatHold({ closesAt });
        expect(late).toEqual([]);
    });
    it('the consent readback is the caller\'s own, awaited before each capture', async () => {
        let confirmed = 0;
        await j1dPracticeAgainOptions(async () => { confirmed += 1; }, async () => undefined).beforeCapture();
        expect(confirmed).toBe(1);
    });
});

describe('J1.d\'s own account', () => {
    it('take D is recorded right after A and before the Practice-again pass, so B and C stay the two newest takes', () => {
        const d = HELPER.indexOf('takeD = (await firstTake(page, gate, `${J1D_OWN_SUITE}-second`,');
        expect(d).toBeGreaterThan(HELPER.indexOf('const first = await firstTake(page, gate, `${J1D_OWN_SUITE}-first`);'));
        expect(d).toBeLessThan(HELPER.indexOf('again = await practiceAgainEvidence(page, `${J1D_OWN_SUITE}-again`, takeA,'));
        // D is comparison-eligible like B (the same 60 s window) and opens a fresh session page; only an id new to the journey counts.
        expect(HELPER).toContain("{ open: async () => { await page.goto('/session'); }, recordMs: J1D_SAVE_TAKE_MS, earlier: [takeA] }");
        // B and C each exclude every id saved before them; the captured pair stays [A, B].
        expect(HELPER).toContain('takeB = newSavedId(again?.savedSessionId, j.takes);');
        expect(HELPER).toContain('const earlier = [...j.takes];');
        expect(HELPER).toContain('const captured = [takeA, takeB].filter(');
        expect(HELPER).toContain('const knownTakesHold = j1dOwnInventoryHold(known, [takeA, takeD, takeB, takeC]);');
        expect(HELPER).toContain('takeIds: known.takeIds, knownTakesHold,');
    });

    it('newSavedId: an id already read for an earlier take is never taken for a later one', () => {
        expect(newSavedId('d', ['a'])).toBe('d');
        expect(newSavedId('a', ['a'])).toBeNull();
        expect(newSavedId('b', ['a', 'd', 'b'])).toBeNull();
        expect(newSavedId(null, [])).toBeNull();
        expect(newSavedId('', [])).toBeNull();
        expect(newSavedId(undefined, ['a'])).toBeNull();
    });

    it('j1dOwnInventoryHold: exactly four distinct ids the journey read, all among the owner\'s saved takes, else HOLD', () => {
        const known = { takeIds: ['a', 'b', 'd', 'c'], hold: null };
        expect(j1dOwnInventoryHold(known, ['a', 'd', 'b', 'c'])).toBeNull();
        expect(j1dOwnInventoryHold({ ...known, hold: 'the owner had 3 saved take(s)' }, ['a', 'd', 'b', 'c'])).toBe('the owner had 3 saved take(s)');
        expect(j1dOwnInventoryHold(known, ['a', null, 'b', 'c'])).toMatch(/^the journey read 3 distinct saved take\(s\), not its 4 designed saves$/);
        expect(j1dOwnInventoryHold(known, ['a', 'a', 'b', 'c'])).toMatch(/not its 4 designed saves/);
        expect(j1dOwnInventoryHold({ takeIds: ['a', 'b', 'x', 'c'], hold: null }, ['a', 'd', 'b', 'c'])).toBe("the owner's saved takes are not exactly the journey's own designed saves");
        expect(j1dOwnInventoryHold({ takeIds: ['a', 'b', 'd', 'c', 'x'], hold: null }, ['a', 'd', 'b', 'c'])).not.toBeNull();
    });
});
