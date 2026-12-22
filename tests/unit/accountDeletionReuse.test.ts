import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reuseVerdict, type ReuseFacts } from '../billing/user-journey/accountDeletionJourney';

/** J7.d (Sam's re-signup check): a deleted account cannot restart its trial or reach its old sessions or login. */
const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);
const DAY = 86_400_000;
const pass: ReuseFacts = {
    before: { startedAtMs: T0, expiresAtMs: T0 + 30 * DAY }, after: { startedAtMs: T0, expiresAtMs: T0 + 30 * DAY },
    newUserId: 'distinct', oldSessions: 0, newSessions: 0, oldPasswordSignIn: 'refused', newPasswordSignIn: 'accepted', cleanup: 'deleted',
};

describe('reuseVerdict (J7.d re-signup)', () => {
    it('passes only when the re-signup keeps both trial timestamps exactly, inherits nothing and refuses the old login', () => {
        expect(reuseVerdict(pass)).toEqual({ verdict: 'PASS', reasons: [] });
    });

    it('a restarted or moved trial fails, each timestamp on its own', () => {
        expect(reuseVerdict({ ...pass, after: { startedAtMs: T0 + DAY, expiresAtMs: T0 + 31 * DAY } }))
            .toEqual({ verdict: 'FAIL', reasons: ['trial_start_changed', 'trial_expiry_changed'] });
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
        expect(reuseVerdict({ ...pass, before: null })).toEqual({ verdict: 'HOLD', reasons: ['trial_before_unread'] });
        expect(reuseVerdict({ ...pass, after: null })).toEqual({ verdict: 'HOLD', reasons: ['trial_after_unread'] });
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
        expect(spec).toContain(".toEqual({ verdict: 'PASS', reasons: [] });");
        // The re-signup cleanup is defined after the leg, so the leg's own fallback cleanup stays the first one in the file.
        expect(spec.indexOf('async function reuseCheck')).toBeGreaterThan(spec.indexOf('async function runLeg'));
        // The only trial seed stays J1.f's own expired-wall seed; J7.d's trial comes from the real signup trigger.
        expect(spec.match(/update\(\{ trial_expires_at/g)?.length).toBe(1);
        expect(spec.slice(spec.indexOf('async function reuseCheck'), spec.indexOf('// Each route runs on its own'))).not.toMatch(/\.update\(|\.insert\(|\.upsert\(/);
    });
});
