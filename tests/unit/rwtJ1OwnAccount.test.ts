// @vitest-environment node
// G10/G11 (NOT-RUN-GATES.md): J1.c and J1.d on their own run-owned account. The journeys' pure parts, and the source pins that
// keep each on its own account, receipt and cleanup with no provider request.
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    J1C_FIXTURE_ROW, J1C_OWN_SUITE, J1C_START_PRESS_BUDGET, J1D_FIXTURE_ROW, J1D_OWN_DESIGNED_SAVES, J1D_OWN_SUITE, J1D_START_PRESS_BUDGET,
    OWN_ACCOUNT_CONSENT_MODE, firstTakeVerdict, j1dFixtureVerdict, j1dRowsNotReached,
} from '../live/helpers/rwtJ1OwnAccount';
import { J1D_ROWS, J1D_SUITE } from '../live/helpers/rwtJ1dJourney';
import { coachingMaximumForConsent } from '../live/helpers/rwtPracticeConsent';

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

    it('the designed Start presses: J1.c two, J1.d three (the review repeat included)', () => {
        expect(J1C_START_PRESS_BUDGET.total).toBe(2);
        expect(J1D_START_PRESS_BUDGET.total).toBe(3);
        expect(J1D_START_PRESS_BUDGET.perControl['verdict-practice-again']).toBe(1);
        expect(J1D_OWN_DESIGNED_SAVES).toBe(3);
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
