import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authPresence, reuseVerdict, scorerAccount, combinedDeletionReceipt, ENTRY_ROUTE, type DeletionLegFacts, type ReuseFacts, type ReuseVerdict } from '../billing/user-journey/accountDeletionJourney';
import { finaliseDeletionReceipt } from '../billing/user-journey/deletionReceipt.mjs';

/** J7.d (Sam's re-signup check): a deleted account cannot restart its trial or reach its old sessions or login. */
const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);
const DAY = 86_400_000;
const pass: ReuseFacts = {
    before: { startedAtMs: T0, expiresAtMs: T0 + 30 * DAY }, after: { startedAtMs: T0, expiresAtMs: T0 + 30 * DAY },
    newUserId: 'distinct', oldSessions: 0, newSessions: 0, oldPasswordSignIn: 'refused', newPasswordSignIn: 'accepted', cleanup: 'deleted', signupPath: 'admin_create',
};

describe('reuseVerdict (J7.d re-signup)', () => {
    it('passes only when the re-signup keeps both trial timestamps exactly, inherits nothing and refuses the old login', () => {
        expect(reuseVerdict(pass)).toEqual({ verdict: 'PASS', reasons: [], signupPath: 'admin_create' });
    });

    it('a restarted or moved trial fails, each timestamp on its own', () => {
        expect(reuseVerdict({ ...pass, after: { startedAtMs: T0 + DAY, expiresAtMs: T0 + 31 * DAY } }))
            .toEqual({ verdict: 'FAIL', reasons: ['trial_start_changed', 'trial_expiry_changed'], signupPath: 'admin_create' });
        expect(reuseVerdict({ ...pass, after: { ...pass.after!, startedAtMs: T0 + 1 } }).reasons).toEqual(['trial_start_changed']);
        expect(reuseVerdict({ ...pass, after: { ...pass.after!, expiresAtMs: T0 + 30 * DAY + 1 } }).reasons).toEqual(['trial_expiry_changed']);
    });

    it('inherited or remaining sessions, an accepted old login, a refused new login or the deleted id reused all fail', () => {
        expect(reuseVerdict({ ...pass, oldSessions: 1 }).reasons).toEqual(['old_sessions_remain']);
        expect(reuseVerdict({ ...pass, newSessions: 1 }).reasons).toEqual(['new_account_inherited_sessions']);
        expect(reuseVerdict({ ...pass, oldPasswordSignIn: 'accepted' }).reasons).toEqual(['old_login_accepted']);
        expect(reuseVerdict({ ...pass, newPasswordSignIn: 'refused' }).reasons).toEqual(['new_login_refused']);
        expect(reuseVerdict({ ...pass, newUserId: 'same' }).verdict).toBe('FAIL');
        expect(reuseVerdict({ ...pass, cleanup: 'residue' }).reasons).toEqual(['resignup_cleanup_unverified']);
        expect(reuseVerdict({ ...pass, cleanup: 'failed' }).reasons).toEqual(['resignup_cleanup_unverified']);
    });

    it('anything unread holds, never passes', () => {
        expect(reuseVerdict({ ...pass, before: null })).toEqual({ verdict: 'HOLD', reasons: ['trial_before_unread'], signupPath: 'admin_create' });
        expect(reuseVerdict({ ...pass, after: null })).toEqual({ verdict: 'HOLD', reasons: ['trial_after_unread'], signupPath: 'admin_create' });
        expect(reuseVerdict({ ...pass, oldSessions: null }).verdict).toBe('HOLD');
        expect(reuseVerdict({ ...pass, newSessions: null }).verdict).toBe('HOLD');
        expect(reuseVerdict({ ...pass, oldPasswordSignIn: 'unread' }).verdict).toBe('HOLD');
        expect(reuseVerdict({ ...pass, newPasswordSignIn: 'unread' }).verdict).toBe('HOLD');
        expect(reuseVerdict({ ...pass, cleanup: 'not_run' }).verdict).toBe('HOLD');
        expect(reuseVerdict({ ...pass, newUserId: 'none', after: null, oldSessions: null, newSessions: null,
            oldPasswordSignIn: 'unread', newPasswordSignIn: 'unread', cleanup: 'not_run' }).verdict).toBe('HOLD');
        // A FAIL is never hidden by a HOLD beside it.
        expect(reuseVerdict({ ...pass, oldPasswordSignIn: 'accepted', cleanup: 'not_run' }).verdict).toBe('FAIL');
    });

    it('the spec wires it for J7.d only, after a verified deletion, without seeding the trial', () => {
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        const before = spec.indexOf("const trialBefore = leg === 'J7.d' ? await readTrial(admin, account.uid) : null;");
        const open = spec.indexOf('verifyExistingTab = await openExistingTab(admin, account);');
        const reread = spec.indexOf('facts.retainedData = readRetainedData(account.uid, account.email);');
        const call = spec.indexOf("if (leg === 'J7.d' && facts.authUser === 'absent' && facts.terminal === 'deleted')");
        const fallback = spec.indexOf('// Only now: the fallback, recorded, never a pass.');
        expect([before, open, reread, call, fallback].every((i) => i > 0)).toBe(true);
        expect(before < open && reread < call && call < fallback).toBe(true);
        expect(spec).toContain(".toEqual({ verdict: 'PASS', reasons: [], signupPath: 'admin_create' });");
        // Sam's review (Dec 22): the verdict is part of the leg's own score, and both absence reads go through authPresence.
        expect(spec).toContain("if (leg === 'J7.d') facts.reuse = reuse;");
        expect(spec.indexOf("if (leg === 'J7.d') facts.reuse = reuse;")).toBeLessThan(spec.indexOf('const scorer = legScorerFile(scorerAccount(facts, sha256(account.uid))'));
        expect(spec).not.toMatch(/getUserById\([^)]*\)\)\.data\?\.user \?/);
        expect(spec.match(/authPresence\(/g)?.length).toBe(3);
        // The re-signup cleanup is defined after the leg, so the leg's own fallback cleanup stays the first one in the file.
        expect(spec.indexOf('async function reuseCheck')).toBeGreaterThan(spec.indexOf('async function runLeg'));
        // The only trial seed stays J1.f's own expired-wall seed; J7.d's trial comes from the real signup trigger.
        expect(spec.match(/update\(\{ trial_expires_at/g)?.length).toBe(1);
        expect(spec.slice(spec.indexOf('async function reuseCheck'), spec.indexOf('// Each route runs on its own'))).not.toMatch(/\.update\(|\.insert\(|\.upsert\(/);
    });

    it('a cleanup read that failed is unread and holds: a read error is never counted as absence', () => {
        expect(reuseVerdict({ ...pass, cleanup: 'unread' })).toEqual({ verdict: 'HOLD', reasons: ['resignup_cleanup_unread'], signupPath: 'admin_create' });
        // Control: the same facts with Auth's own "no such user" pass.
        expect(reuseVerdict({ ...pass, cleanup: 'deleted' }).verdict).toBe('PASS');
    });

    it('a created account with no recorded signup path holds', () => {
        expect(reuseVerdict({ ...pass, signupPath: 'none' })).toEqual({ verdict: 'HOLD', reasons: ['resignup_path_unrecorded'], signupPath: 'none' });
    });
});

describe('authPresence: only Auth\'s own "no such user" is absence', () => {
    it('a returned user is present', () => {
        expect(authPresence({ data: { user: { id: 'x' } }, error: null })).toBe('present');
    });
    it('404 / user_not_found is absent', () => {
        expect(authPresence({ data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } })).toBe('absent');
        expect(authPresence({ data: { user: null }, error: { status: 404 } })).toBe('absent');
    });
    it('every other failure, and an empty answer with no error, is unread', () => {
        expect(authPresence({ data: { user: null }, error: { status: 500, message: 'Database error finding user' } })).toBe('unread');
        expect(authPresence({ data: { user: null }, error: { status: 429, message: 'rate limit' } })).toBe('unread');
        expect(authPresence({ data: { user: null }, error: { status: 0, message: 'fetch failed' } })).toBe('unread');
        expect(authPresence({ data: { user: null }, error: null })).toBe('unread');
        expect(authPresence({ data: null, error: null })).toBe('unread');
        expect(authPresence(null)).toBe('unread');
        // "not found" inside some other message is not Auth's own answer.
        expect(authPresence({ data: { user: null }, error: { status: 500, message: 'relation not found' } })).toBe('unread');
    });
});

describe('the re-signup verdict is part of the authoritative score (deletionReceipt.mjs)', () => {
    const CLEAN = { verdict: 'PASS' as const, records: [] };
    const leg = (l: 'J1.f' | 'J7.d', reuse?: ReuseVerdict | null): DeletionLegFacts => ({ leg: l, route: ENTRY_ROUTE[l], accountSha: 'a'.repeat(16),
        entryReached: true, verificationRequested: true, verificationLinkFound: true, deletionConfirmed: true, terminal: 'deleted', closurePhase: 'completed', authUser: 'absent',
        residueClear: true, retainedData: CLEAN as never, signInAfterDeletion: 'refused', fallbackCleanup: 'not_run', ownerBound: true, pagesClosed: true, ...(reuse === undefined ? {} : { reuse }) });
    const run = { release: 'f'.repeat(40), stackRun: 'billing-local-stack-45355779902-1' };
    const score = (j7d: DeletionLegFacts, j1f: DeletionLegFacts = leg('J1.f')) =>
        finaliseDeletionReceipt(combinedDeletionReceipt([scorerAccount(j1f, '1'.repeat(64)), scorerAccount(j7d, '2'.repeat(64))], run),
            { journeys: 'success', stackStopped: 'success', stackDestroyed: 'success', stripeClean: 'success' }, { release: run.release, stackRun: run.stackRun });
    const ok: ReuseVerdict = { verdict: 'PASS', reasons: [], signupPath: 'admin_create' };

    it('J7.d with a passing re-signup carries no leg defect, and the receipt says it proved the trigger only', () => {
        const r = score(leg('J7.d', ok));
        expect(r.defects['J7.d']).toEqual([]);
        expect(r.defects['J1.f']).toEqual([]);
        expect(r.resignupProof).toBe('SIGNUP_TRIGGER_ONLY');
        expect(score(leg('J7.d', { ...ok, signupPath: 'user_signup' })).resignupProof).toBe('USER_SIGNUP_FLOW');
    });
    it('J7.d cannot pass without it: not run, held or failed each name their own defect', () => {
        expect(score(leg('J7.d')).defects['J7.d']).toEqual(['resignup_not_proven']);
        expect(score(leg('J7.d', null)).defects['J7.d']).toEqual(['resignup_not_proven']);
        expect(score(leg('J7.d', { verdict: 'HOLD', reasons: ['resignup_cleanup_unread'], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_not_proven']);
        expect(score(leg('J7.d', { verdict: 'FAIL', reasons: ['trial_start_changed'], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_failed']);
        expect(score(leg('J7.d', { verdict: 'FAIL', reasons: ['trial_start_changed', 'resignup_cleanup_unverified'], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_failed']);
        expect(score(leg('J7.d', { verdict: 'FAIL', reasons: ['resignup_cleanup_unverified', 'trial_before_unread'], signupPath: 'admin_create' })).defects['J7.d'], 'only the test\'s own second account was left').toEqual(['resignup_cleanup_unverified']);
        expect(score(leg('J7.d')).legs['J7.d']).toBe('NOT_PROVEN');
        expect(score(leg('J7.d')).resignupProof).toBe('NOT_PROVEN');
    });
    it('a PASS that names no path, or carries reasons, is refused', () => {
        expect(score(leg('J7.d', { verdict: 'PASS', reasons: [], signupPath: 'none' })).defects['J7.d']).toEqual(['resignup_path_unrecorded']);
        expect(score(leg('J7.d', { verdict: 'PASS', reasons: ['x'], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_shape']);
        expect(score(leg('J7.d', { verdict: 'FAIL', reasons: [], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_shape']);
        expect(score(leg('J7.d', { verdict: 'FAIL', reasons: ['Has Space'], signupPath: 'admin_create' })).defects['J7.d']).toEqual(['resignup_shape']);
    });
    it('J1.f must not have run it', () => {
        expect(score(leg('J7.d', ok), leg('J1.f', ok)).defects['J1.f']).toEqual(['resignup_unexpected']);
    });
});
