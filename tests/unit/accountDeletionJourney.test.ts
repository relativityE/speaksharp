// @vitest-environment node
/** J1.f / J7.d deletion journeys on the disposable billing stack: the link, the terminal message and the leg receipt. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ENTRY_ROUTE, RETENTION_POLICY, buttonState, finalPageEvidence, pageState, recordState, replayChecksApply, routeLabel, StateSampler, type PageSnapshot, statusState, type PageState, STATUS_RECHECK_MS, classifyRetainedData, combineLegScorerFiles, combinedDeletionReceipt, deletionLink, deletionLoopStep, legReceipt, legScorerFile, retainedGaps, scorerAccount, signInOutcome, terminalMessage, type DeletionLegFacts } from '../billing/user-journey/accountDeletionJourney';
import { finaliseDeletionReceipt } from '../billing/user-journey/deletionReceipt.mjs';

const API = 'http://127.0.0.1:54321';
const APP = 'http://localhost:5173';
/** What retainedDataSql prints for a clean deletion: every keyed type at zero, the trial email kept and unlinked. */
const CLEAN_LINES = ['auth.identities.user_id|0|0', 'auth.users.id|0|0', 'public.sessions.user_id|0|0', 'public.trial_entitlements.user_id|0|0',
    'public.user_issue_reports.user_id|0|0', 'public.user_profiles.id|0|0', 'storage.owned.objects|0|0', 'public.trial_entitlements.email|1|0',
    'public.trial_entitlements.email_unlinked|1|0'];
const lines = (...over: string[]) => {
    const map = new Map(CLEAN_LINES.map((l) => [l.split('|')[0], l]));
    for (const o of over) map.set(o.split('|')[0], o);
    return [...map.values()].join('\n');
};
const CLEAN = classifyRetainedData(lines());
const redirect = (over = '') => encodeURIComponent(`${APP}/account/delete?account_deletion_token=tok123${over}`);
const verify = (o: { origin?: string; type?: string; token?: string; to?: string } = {}) =>
    `${o.origin ?? API}/auth/v1/verify?token=${o.token ?? 'otp1'}&type=${o.type ?? 'magiclink'}&redirect_to=${o.to ?? redirect()}`;

describe('deletionLink: the one magic link back to this app\'s /account/delete with its token', () => {
    it('finds it in text or HTML (with &amp;)', () => {
        expect(deletionLink(`Open ${verify()} now`, API, APP)).toBe(new URL(verify()).toString());
        expect(deletionLink(`<a href="${verify().replace(/&/g, '&amp;')}">x</a>`, API, APP)).toBe(new URL(verify()).toString());
    });
    it('refuses no link, two links, another host, a signup link, no token, or a redirect anywhere else', () => {
        expect(deletionLink('nothing here', API, APP)).toBe(null);
        expect(deletionLink(`${verify()} ${verify({ token: 'otp2' })}`, API, APP)).toBe(null);
        expect(deletionLink(verify({ origin: 'http://evil.example.test' }), API, APP)).toBe(null);
        expect(deletionLink(verify({ type: 'signup' }), API, APP)).toBe(null);
        expect(deletionLink(verify({ token: '' }), API, APP)).toBe(null);
        expect(deletionLink(verify({ to: encodeURIComponent('http://evil.example.test/account/delete?account_deletion_token=x') }), API, APP)).toBe(null);
        expect(deletionLink(verify({ to: encodeURIComponent(`${APP}/account?account_deletion_token=x`) }), API, APP)).toBe(null);
        expect(deletionLink(verify({ to: encodeURIComponent(`${APP}/account/delete`) }), API, APP)).toBe(null);
    });
});

describe('terminalMessage: only the page\'s plain "deleted" counts', () => {
    it('classifies each of the page\'s own final messages', () => {
        const page = readFileSync('frontend/src/pages/AccountDeletionPage.tsx', 'utf8');
        const cases: Array<[string, ReturnType<typeof terminalMessage>]> = [
            ['Your account has been deleted.', 'deleted'],
            ['Your account has been deleted. Your trial email is retained to prevent repeat trials. Historical billing and support records may remain.', 'deleted'],
            ['Your account was deleted, but complete cleanup could not be verified.', 'deleted_cleanup_unverified'],
            ['Verification was refused or expired. Request a new emailed link while signed in to the correct account.', 'refused'],
            ['We could not verify the deletion result. Do not assume your account or billing was changed. Please use Share Feedback before retrying.', 'unverified'],
            ['Your deletion request is pending. Your account has not been deleted. Previously accepted work must settle before deletion can proceed.', 'pending'],
            ['Billing is closed, but your account has not been deleted. Request a new verification link after one minute or use Share Feedback.', 'refused'],
            ['Checking your account deletion status…', 'none'],
        ];
        for (const [text, want] of cases) {
            expect(page.includes(text.slice(0, 40)), `the page still says: ${text.slice(0, 40)}`).toBe(true);
            expect(terminalMessage([text])).toBe(want);
        }
    });
    it('the cleanup-unverified message is never read as a clean deletion, even beside other status text', () => {
        expect(terminalMessage(['Your account has been deleted.', 'Your account was deleted, but complete cleanup could not be verified.'])).toBe('deleted_cleanup_unverified');
    });
});

describe('deletionLoopStep: after confirming, act as the user would until the page\'s final message', () => {
    const at = (over: Partial<Parameters<typeof deletionLoopStep>[0]> = {}) =>
        deletionLoopStep({ terminal: 'pending', completeVisible: false, statusButtonVisible: true, msSinceStatusCheck: Infinity, ...over });
    it('a pending confirmation is checked at once (the page starts completion only on "Check deletion status"), then at most every 10 s', () => {
        // Codex on 43efed9a: without this the Complete button never appears and J1.f times out (then J7.d is skipped).
        expect(at()).toBe('check_status');
        expect(at({ msSinceStatusCheck: STATUS_RECHECK_MS - 1 })).toBe('wait');
        expect(at({ msSinceStatusCheck: STATUS_RECHECK_MS })).toBe('check_status');
        expect(at({ statusButtonVisible: false })).toBe('wait');
    });
    it('completes when the page offers it, before any further status check', () => {
        expect(at({ completeVisible: true })).toBe('complete');
    });
    it('stops on every final message, and only on those', () => {
        for (const t of ['deleted', 'deleted_cleanup_unverified', 'refused', 'unverified'] as const) expect(at({ terminal: t, completeVisible: true })).toBe('stop');
        for (const t of ['pending', 'none'] as const) expect(at({ terminal: t })).not.toBe('stop');
    });
    it('the journey spec drives its loop through this step and clicks the status control', () => {
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        const loop = spec.slice(spec.indexOf('async function confirmAndComplete'), spec.indexOf('async function runLeg'));
        expect(loop).toContain('deletionLoopStep({');
        expect(loop).toContain("page.getByRole('button', { name: 'Check deletion status' })");
        expect(loop).toMatch(/step === 'check_status'\) \{[^}]*await check\.click\(\);/);
    });
});

describe('leg receipt', () => {
    const facts: DeletionLegFacts = { leg: 'J7.d', route: ENTRY_ROUTE['J7.d'], accountSha: 'a'.repeat(16), entryReached: true, verificationRequested: true,
        verificationLinkFound: true, deletionConfirmed: true, terminal: 'deleted', closurePhase: 'completed', authUser: 'absent', residueClear: true, retainedData: CLEAN,
        signInAfterDeletion: 'refused', fallbackCleanup: 'not_run', ownerBound: true, pagesClosed: true };
    it('each leg is its own route and carries only fixed words and a hash', () => {
        expect(ENTRY_ROUTE).toEqual({ 'J1.f': 'trial_wall', 'J7.d': 'account_page' });
        const r = legReceipt(facts, { release: 'f'.repeat(40), stackRun: 'billing-local-stack-1-1', startedAt: 1, finishedAt: 11 });
        expect(r).toMatchObject({ kind: 'account-deletion-local-stack-leg', disposable: true, productionAcceptance: false, leg: 'J7.d', route: 'account_page', durationMs: 10 });
        expect(JSON.stringify(r)).not.toMatch(/@|eyJ|access_token|\/auth\/v1\/verify/);
    });
});

describe('the journeys\' combined receipt is exactly what the scorer (deletionReceipt.mjs) reads', () => {
    const leg = (l: 'J1.f' | 'J7.d', over: Partial<DeletionLegFacts> = {}): DeletionLegFacts => ({ leg: l, route: ENTRY_ROUTE[l], accountSha: 'a'.repeat(16),
        entryReached: true, verificationRequested: true, verificationLinkFound: true, deletionConfirmed: true, terminal: 'deleted', closurePhase: 'completed', authUser: 'absent',
        residueClear: true, retainedData: CLEAN, signInAfterDeletion: 'refused', fallbackCleanup: 'not_run', ownerBound: true, pagesClosed: true,
        ...(l === 'J7.d' ? { reuse: { verdict: 'PASS' as const, reasons: [], signupPath: 'admin_create' as const } } : {}), ...over });
    const run = { release: 'f'.repeat(40), stackRun: 'billing-local-stack-45355779902-1' };
    const score = (a: DeletionLegFacts, b: DeletionLegFacts) =>
        finaliseDeletionReceipt(combinedDeletionReceipt([scorerAccount(a, '1'.repeat(64)), scorerAccount(b, '2'.repeat(64))], run),
            { journeys: 'success', stackStopped: 'success', stackDestroyed: 'success', stripeClean: 'success' }, { release: run.release, stackRun: run.stackRun });
    it('two clean legs carry no receipt or leg defect (only the destruction proof, which this unit test does not supply)', () => {
        const r = score(leg('J1.f'), leg('J7.d'));
        expect(r.defects['J1.f']).toEqual([]);
        expect(r.defects['J7.d']).toEqual([]);
        expect(r.defects.run.filter((d: string) => !/destruction|identity|stack_/.test(d))).toEqual([]);
    });
    it('a leg that needed the fallback cleanup, or whose deletion did not finish, carries its defect', () => {
        expect(score(leg('J1.f', { fallbackCleanup: 'ran_deleted' }), leg('J7.d')).defects['J1.f']).toContain('fallback_cleanup_ran');
        expect(score(leg('J1.f'), leg('J7.d', { closurePhase: 'processing', authUser: 'present', residueClear: false })).defects['J7.d'])
            .toEqual(['deletion_not_terminal', 'auth_user_present', 'residue_not_zero']);
    });
    it('the browser facts reach the scorer: a failed entry, an unseen link or a non-deleted page fails that leg', () => {
        expect(score(leg('J1.f', { entryReached: false }), leg('J7.d')).defects['J1.f']).toContain('entry_not_reached');
        expect(score(leg('J1.f'), leg('J7.d', { verificationLinkFound: false })).defects['J7.d']).toContain('verification_not_observed');
        expect(score(leg('J1.f', { deletionConfirmed: false, terminal: 'none', authUser: 'present', residueClear: false }), leg('J7.d')).defects['J1.f'],
            'a link found but never opened and confirmed is not a wrong deletion').toContain('verification_not_observed');
        expect(score(leg('J1.f', { terminal: 'deleted_cleanup_unverified' }), leg('J7.d')).defects['J1.f']).toContain('terminal_ui_not_deleted');
    });
    it('both sides of the retention promise reach the scorer: an accepted or unread sign-in, and a retained-data GAP, FAIL or UNREAD', () => {
        expect(score(leg('J1.f', { signInAfterDeletion: 'accepted' }), leg('J7.d')).defects['J1.f']).toEqual(['sign_in_not_refused']);
        expect(score(leg('J1.f'), leg('J7.d', { signInAfterDeletion: 'unread' })).defects['J7.d']).toEqual(['sign_in_unread']);
        expect(score(leg('J1.f', { authUser: 'unread', residueClear: null }), leg('J7.d')).defects['J1.f'], 'never read is not read-and-wrong').toEqual(['auth_user_unread', 'residue_unread']);
        const gap = classifyRetainedData(lines('public.account_closure_attempts.user_id|1|1'));
        expect(score(leg('J1.f', { retainedData: gap }), leg('J7.d')).defects['J1.f']).toEqual(['retained_data_gap']);
        expect(score(leg('J1.f', { retainedData: classifyRetainedData(lines('public.sessions.user_id|2|0', 'public.trial_entitlements.email|0|0',
            'public.trial_entitlements.email_unlinked|0|0')) }), leg('J7.d')).defects['J1.f']).toEqual(['retained_data_violation']);
        expect(score(leg('J1.f', { retainedData: classifyRetainedData(lines('auth.users.id|1|0')) }), leg('J7.d')).defects['J1.f']).toEqual(['retained_data_violation']);
        expect(score(leg('J1.f', { retainedData: null }), leg('J7.d')).defects['J1.f']).toEqual(['retained_data_unread']);
        expect(score(leg('J1.f', { retainedData: { verdict: 'UNREAD', records: [] } }), leg('J7.d')).defects['J1.f']).toEqual(['retained_data_unread']);
    });
    it('the scorer record names a GAP\'s types and carries no address, id or value', () => {
        const a = scorerAccount(leg('J1.f', { retainedData: classifyRetainedData(lines('public.account_closure_attempts.user_id|1|1')) }), '1'.repeat(64));
        expect(a).toMatchObject({ retainedData: 'GAP', retainedGaps: ['public.account_closure_attempts.user_id'], signInRefused: true });
        expect(JSON.stringify(a)).not.toMatch(/@|eyJ|access_token/);
    });
});

describe('classifyRetainedData: only what the deletion page says may remain, remains', () => {
    it('the policy is the page\'s own retention notice, unchanged', () => {
        const page = readFileSync('frontend/src/pages/AccountDeletionPage.tsx', 'utf8');
        expect(page).toContain('Your practice data and preferences will be removed.');
        expect(page).toContain('Your trial email is retained to prevent repeat trials. Historical billing and support records may remain.');
        expect(RETENTION_POLICY.source).toBe('frontend/src/pages/AccountDeletionPage.tsx retention notice');
    });
    it('a clean deletion is PASS: every keyed type removed, the trial email retained once and unlinked', () => {
        expect(CLEAN.verdict).toBe('PASS');
        expect(CLEAN.records.find((r) => r.type === 'public.trial_entitlements.email')).toEqual({ type: 'public.trial_entitlements.email', count: 1, withEmail: 0, verdict: 'retained_allowed' });
        expect(CLEAN.records.filter((r) => r.verdict === 'removed').map((r) => r.type)).toContain('public.sessions.user_id');
        expect(retainedGaps(CLEAN)).toEqual([]);
    });
    it('the Auth user or owned storage still present is a broken promise (FAIL); kept practice data is named as a GAP', () => {
        for (const over of ['auth.users.id|1|0', 'storage.owned.objects|3|0']) expect({ over, verdict: classifyRetainedData(lines(over)).verdict }).toEqual({ over, verdict: 'FAIL' });
        const kept = classifyRetainedData(lines('public.sessions.user_id|1|0'));
        expect(kept.verdict).toBe('GAP');
        expect(retainedGaps(kept)).toEqual(['public.sessions.user_id']);
    });
    it('the trial email missing, duplicated or still linked to the user is FAIL', () => {
        expect(classifyRetainedData(lines('public.trial_entitlements.email|0|0', 'public.trial_entitlements.email_unlinked|0|0')).verdict).toBe('FAIL');
        expect(classifyRetainedData(lines('public.trial_entitlements.email_unlinked|0|0')).verdict).toBe('FAIL');
    });
    it('a record type the policy does not name that still holds rows is a GAP, reported by type and count, never widened away', () => {
        const r = classifyRetainedData(lines('public.account_closure_attempts.user_id|1|1', 'public.account_completion_stages.user_id|4|0'));
        expect(r.verdict).toBe('GAP');
        expect(retainedGaps(r)).toEqual(['public.account_closure_attempts.user_id', 'public.account_completion_stages.user_id']);
        expect(r.records.find((x) => x.type === 'public.account_closure_attempts.user_id')).toEqual({ type: 'public.account_closure_attempts.user_id', count: 1, withEmail: 1, verdict: 'gap' });
    });
    it('only the exact, policy-backed support record type may remain; a billing- or stripe-named table is judged like any other', () => {
        // Billing history is keyed by Stripe customer, not by user, so no user-keyed billing type is policy-backed today.
        expect(RETENTION_POLICY.mayRemain).toEqual(['public.user_issue_reports.user_id']);
        expect(classifyRetainedData(lines('public.user_issue_reports.user_id|2|0')).verdict).toBe('PASS');
        // Sam on 999d88d2: a new or operational table must not pass on its name.
        for (const over of ['public.stripe_customers.user_id|1|0', 'public.billing_events.user_id|1|0', 'public.stripe_refund_followups.owner_id|1|0']) {
            const r = classifyRetainedData(lines(over));
            expect({ over, verdict: r.verdict, gaps: retainedGaps(r) }).toEqual({ over, verdict: 'GAP', gaps: [over.split('|')[0]] });
        }
        expect(classifyRetainedData(lines('public.account_checkout_operations.user_id|1|0')).verdict).toBe('GAP');
    });
    it('anything unreadable is UNREAD, never a pass: empty, a stray line, a repeated type, or a missing fixed type', () => {
        expect(classifyRetainedData('').verdict).toBe('UNREAD');
        expect(classifyRetainedData(`${lines()}\nERROR:  permission denied`).verdict).toBe('UNREAD');
        expect(classifyRetainedData(`${lines()}\npublic.sessions.user_id|0|0`).verdict).toBe('UNREAD');
        expect(classifyRetainedData(lines().split('\n').filter((l) => !l.startsWith('storage.owned')).join('\n')).verdict).toBe('UNREAD');
        expect(classifyRetainedData('public.sessions.user_id|x|0').verdict).toBe('UNREAD');
    });
});

describe('signInOutcome: only Auth\'s own refusal of the real credentials counts', () => {
    it('a session is accepted; 400 invalid_credentials is refused; anything else is unread', () => {
        expect(signInOutcome({ session: { access_token: 'x' }, error: null })).toBe('accepted');
        expect(signInOutcome({ session: null, error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' } })).toBe('refused');
        expect(signInOutcome({ session: null, error: { status: 400, code: null, message: 'Invalid login credentials' } })).toBe('refused');
        expect(signInOutcome({ session: null, error: { status: 429, code: 'over_request_rate_limit', message: 'rate limit' } })).toBe('unread');
        expect(signInOutcome({ session: null, error: { status: 0, code: null, message: 'fetch failed' } })).toBe('unread');
        expect(signInOutcome({ session: null, error: { status: 400, code: 'email_not_confirmed', message: 'Email not confirmed' } })).toBe('unread');
        expect(signInOutcome({ session: null, error: null })).toBe('unread');
    });
    it('the spec reads retained data, then signs in, both before the fallback cleanup', () => {
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        const read = spec.indexOf('facts.retainedData = readRetainedData(account.uid, account.email);');
        const signIn = spec.indexOf('facts.signInAfterDeletion = await signInAfterDeletion(account.email, account.password);');
        const fallback = spec.indexOf('await cleanupRunOwnedAccount(');
        expect(read).toBeGreaterThan(spec.indexOf('facts.residueClear ='));
        expect(signIn).toBeGreaterThan(read);
        expect(fallback).toBeGreaterThan(signIn);
        expect(spec).toContain("signIn: 'refused', retained: 'PASS', retainedGaps: [], fallback: 'not_run' });");
    });
});

describe('each route runs on its own (run 45407419238): per-leg scorer files, rebuilt into one receipt', () => {
    const run = { release: 'f'.repeat(40), stackRun: 'billing-local-stack-45407419238-1' };
    const facts = (leg: 'J1.f' | 'J7.d'): DeletionLegFacts => ({ leg, route: ENTRY_ROUTE[leg], accountSha: 'a'.repeat(16), entryReached: true,
        verificationRequested: true, verificationLinkFound: true, deletionConfirmed: true, terminal: 'deleted', closurePhase: 'completed', authUser: 'absent',
        residueClear: true, retainedData: CLEAN, signInAfterDeletion: 'refused', fallbackCleanup: 'not_run', ownerBound: true, pagesClosed: true });
    const file = (leg: 'J1.f' | 'J7.d', r = run) => legScorerFile(scorerAccount(facts(leg), (leg === 'J1.f' ? '1' : '2').repeat(64)), r);
    it('combines this run\'s files in leg order, whichever finished first', () => {
        expect(combineLegScorerFiles([file('J7.d'), file('J1.f')], run).map((a) => a.leg)).toEqual(['J1.f', 'J7.d']);
    });
    it('a leg whose file is missing is simply absent (the scorer then fails the account count), never invented', () => {
        expect(combineLegScorerFiles([file('J7.d')], run).map((a) => a.leg)).toEqual(['J7.d']);
    });
    it('another run\'s or another release\'s file, a malformed file, or another kind is ignored; a duplicate leg is kept', () => {
        const other = file('J1.f', { ...run, stackRun: 'billing-local-stack-1-1' });
        const oldRelease = file('J1.f', { ...run, release: 'e'.repeat(40) });
        expect(combineLegScorerFiles([other, oldRelease, null, 'x', { ...file('J1.f'), kind: 'other' }, file('J7.d')], run).map((a) => a.leg)).toEqual(['J7.d']);
        expect(combineLegScorerFiles([file('J1.f'), file('J1.f')], run)).toHaveLength(2);
    });
    it('the spec has no serial mode, writes each leg\'s scorer file, and rebuilds the combined receipt from those files', () => {
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        expect(spec).not.toMatch(/mode:\s*'serial'/);
        expect(spec).toContain('-deletion-scorer.json`), scorerText');
        expect(spec).toContain('const accounts = combineLegScorerFiles(files, { release: RELEASE, stackRun: STACK_RUN });');
        expect(spec).not.toMatch(/\bscored\b/);
    });
});

describe('replayChecksApply: the replay-expiry checks run only on a deletion the page reported (run 47766124925)', () => {
    const done = { authUser: 'absent', closurePhase: 'completed', terminal: 'deleted' } as const;
    it('applies only when Auth is gone, the attempt completed and the page said deleted', () => {
        expect(replayChecksApply(done)).toBe(true);
    });
    it('does not apply when any one of the three is missing, so the floor names that fact instead', () => {
        expect(replayChecksApply({ ...done, terminal: 'none' })).toBe(false); // the run: backend completed, page silent
        expect(replayChecksApply({ ...done, terminal: 'deleted_cleanup_unverified' })).toBe(false);
        expect(replayChecksApply({ ...done, closurePhase: 'pending' })).toBe(false);
        expect(replayChecksApply({ ...done, closurePhase: null })).toBe(false);
        expect(replayChecksApply({ ...done, authUser: 'present' })).toBe(false);
        expect(replayChecksApply({ ...done, authUser: 'unread' })).toBe(false);
    });
});

describe('final-page evidence: fixed labels only, failed reads stay null (Sam on #2095 deea6253)', () => {
    const SECRET = 'person@example.test 0b5e2c1a-1111-4222-8333-944455556666 tok123';
    it('labels routes from an allowlist; the query, fragment and any dynamic or unknown path never survive', () => {
        expect(routeLabel(`${APP}/account/delete?account_deletion_token=tok123#access_token=abc`)).toBe('account_delete');
        expect(routeLabel(`${APP}/auth/signin/`)).toBe('auth_signin');
        expect(routeLabel(`${APP}/`)).toBe('home');
        expect(routeLabel(`${APP}/session/0b5e2c1a-1111-4222-8333-944455556666`)).toBe('other');
        expect(routeLabel(`${APP}/person@example.test`)).toBe('other');
        expect(routeLabel('not a url')).toBe('unparseable');
    });
    it('maps status messages to states and never copies their text', () => {
        expect(statusState('Your account has been deleted.')).toBe('deleted');
        expect(statusState('Your deletion request is pending. Your account has not been deleted. Outstanding checkout operations: 3.')).toBe('pending');
        expect(statusState('Checking your sign-in…')).toBe('checking');
        expect(statusState('Check your account email. We sent person@example.test a link.')).toBe('check_email');
        expect(statusState(`Something else about ${SECRET}`)).toBe('other');
    });
    it('keeps known buttons by exact name and only counts the rest', () => {
        expect(buttonState(['Check deletion status', ' Sign  In ', `Email ${SECRET}`, 'Check deletion status', ''])).toEqual({ known: ['Check deletion status', 'Sign In'], other: 1 });
    });
    it('records a failed or stale reading as null in EVERY field, never as an empty passing reading or a second read', () => {
        const e = finalPageEvidence('J7.d', null, []);
        expect(e).toEqual({ kind: 'account-deletion-final-page', leg: 'J7.d', route: null, heading: null, statuses: null,
            deletionPageMounted: null, buttons: null, trail: [] });
        expect(finalPageEvidence('J7.d', { url: `${APP}/`, heading: null, statusTexts: [], mounted: false, buttons: [] }, []).heading).toBe('absent');
    });
    it('builds every field from the one reading it is given', () => {
        const e = finalPageEvidence('J7.d', { url: `${APP}/account/delete`, heading: 'Delete account', statusTexts: ['Your account has been deleted.'],
            mounted: true, buttons: ['Check deletion status'] }, []);
        expect(e).toMatchObject({ route: 'account_delete', heading: 'delete_account', statuses: ['deleted'], deletionPageMounted: true,
            buttons: { known: ['Check deletion status'], other: 0 } });
    });
    it('carries no page text, address, id or token, whatever the page showed', () => {
        const trail: PageState[] = [];
        recordState(trail, pageState(5, { url: `${APP}/account/delete?account_deletion_token=tok123`, mounted: true, statusTexts: [`Hi ${SECRET}`] }));
        const e = finalPageEvidence('J1.f', { url: `${APP}/auth/signin?email=person%40example.test`, heading: `Welcome ${SECRET}`,
            statusTexts: [`Signed out ${SECRET}`], mounted: false, buttons: [`Continue as ${SECRET}`] }, trail);
        expect(JSON.stringify(e)).not.toMatch(/person|example|0b5e2c1a|tok123|token|@|Welcome|Signed out|Continue/);
        expect(e).toMatchObject({ route: 'auth_signin', heading: 'other', statuses: ['other'], deletionPageMounted: false, buttons: { known: [], other: 1 } });
    });
    it('the trail keeps only changes, in order, and at most the last 30', () => {
        const trail: PageState[] = [];
        const at = (ms: number, url: string, mounted: boolean | null, texts: string[] | null) => recordState(trail, pageState(ms, { url, mounted, statusTexts: texts }));
        at(0, `${APP}/account/delete`, true, ['Your deletion request is pending.']);
        at(2000, `${APP}/account/delete`, true, ['Your deletion request is pending.']); // unchanged: not recorded
        at(4000, `${APP}/account/delete`, true, ['Your account has been deleted.']);
        at(4100, `${APP}/auth/signin`, null, null); // a navigation, mount and statuses not read
        expect(trail.map((t) => [t.atMs, t.route, t.mounted, t.statuses])).toEqual([
            [0, 'account_delete', true, ['pending']], [4000, 'account_delete', true, ['deleted']], [4100, 'auth_signin', null, null]]);
        for (let i = 0; i < 50; i++) at(5000 + i, `${APP}/p${i}`, i % 2 === 0, []); // alternating mount: every one a change
        expect(trail).toHaveLength(30);
        expect(trail[29].atMs).toBe(5049);
    });
});

describe('StateSampler: one document per row, rows in order, no mixed row across a navigation (Sam on #2095 a76af8f0)', () => {
    const deferred = () => { let resolve!: (v: PageSnapshot) => void; const promise = new Promise<PageSnapshot>((r) => { resolve = r; }); return { promise, resolve }; };
    const DELETE = `${APP}/account/delete`;
    const SIGNIN = `${APP}/auth/signin`;
    const snap = (url: string, statusTexts: string[]): PageSnapshot => ({ url, mounted: url === DELETE, statusTexts, heading: null, buttons: [] });
    it('control (Sam on #2095 785ae878): one sample in flight, one queued, then a navigation: neither lands, the navigation row is last', async () => {
        let t = 0;
        const reads = [deferred(), deferred()];
        let calls = 0;
        const sampler = new StateSampler(() => reads[calls++].promise, () => (t += 100));
        const inFlight = sampler.sample();
        const queued = sampler.sample();
        await Promise.resolve();
        sampler.navigated(SIGNIN);
        // Both readers, if they ever read, would see the NEW page with the old page's timing.
        reads[1].resolve(snap(SIGNIN, ['Your account has been deleted.']));
        reads[0].resolve(snap(DELETE, ['Your account has been deleted.']));
        expect(await inFlight).toBeNull();
        expect(await queued).toBeNull();
        await sampler.settled();
        expect(calls).toBe(1); // the queued sample is skipped BEFORE it reads
        expect(sampler.trail.map((r) => [r.route, r.statuses])).toEqual([['auth_signin', null]]);
    });
    it('a sample scheduled AFTER the navigation reads the new page and lands after the navigation row', async () => {
        let t = 0;
        const sampler = new StateSampler(async () => snap(SIGNIN, ['Signed out']), () => (t += 100));
        sampler.navigated(SIGNIN);
        expect(await sampler.sample()).not.toBeNull();
        expect(sampler.trail.map((r) => [r.route, r.statuses === null ? null : r.statuses.length])).toEqual([['auth_signin', null], ['auth_signin', 1]]);
        expect(sampler.trail[0].atMs).toBeLessThan(sampler.trail[1].atMs);
    });
    it('coalesces interval ticks while a read is outstanding, so a hung page builds no backlog to wait on', async () => {
        const read = deferred();
        let calls = 0;
        const sampler = new StateSampler(() => { calls += 1; return read.promise; }, () => 1);
        sampler.tick();
        for (let i = 0; i < 10; i++) sampler.tick();
        read.resolve(snap(DELETE, []));
        await sampler.settled();
        expect(calls).toBe(1);
        sampler.tick(); // nothing outstanding any more: a new read is taken
        await sampler.settled();
        expect(calls).toBe(2);
    });
    it('the final sample returns the very reading it recorded as the trail\'s last row', async () => {
        const reading = snap(DELETE, ['Your account has been deleted.']);
        const sampler = new StateSampler(async () => reading, () => 7);
        expect(await sampler.sample()).toBe(reading);
        expect(sampler.trail[sampler.trail.length - 1]).toEqual({ atMs: 7, route: 'account_delete', mounted: true, statuses: ['deleted'] });
    });
    it('discards a sample in flight when the main frame navigates, so the new page\'s status never lands on the old route', async () => {
        let t = 0;
        const read = deferred();
        const sampler = new StateSampler(() => read.promise, () => (t += 100));
        const inFlight = sampler.sample();
        await Promise.resolve();
        sampler.navigated(SIGNIN); // sign-out redirect happens while the read is outstanding
        read.resolve(snap(DELETE, ['Your account has been deleted.'])); // a mixed reading
        await inFlight; await sampler.settled();
        expect(sampler.trail.map((r) => [r.route, r.statuses])).toEqual([['auth_signin', null]]);
    });
    it('appends rows in the order they were taken, even when an earlier read resolves last', async () => {
        let t = 0;
        const reads = [deferred(), deferred()];
        let i = 0;
        const sampler = new StateSampler(() => reads[i++].promise, () => (t += 100));
        const first = sampler.sample();
        const second = sampler.sample();
        // The LATER reading is ready first and the earlier one answers last: rows must still follow the order taken.
        reads[1].resolve(snap(DELETE, ['Your account has been deleted.']));
        await new Promise((r) => setTimeout(r, 0));
        reads[0].resolve(snap(DELETE, ['Your deletion request is pending.']));
        await first; await second;
        expect(sampler.trail.map((r) => r.statuses)).toEqual([['pending'], ['deleted']]);
        expect(sampler.trail[0].atMs).toBeLessThan(sampler.trail[1].atMs);
    });
    it('records nothing for a failed or rejected read', async () => {
        const sampler = new StateSampler(() => Promise.reject(new Error('context destroyed')), () => 1);
        await sampler.sample();
        const nulls = new StateSampler(async () => null, () => 1);
        await nulls.sample();
        expect([sampler.trail, nulls.trail]).toEqual([[], []]);
    });
});
