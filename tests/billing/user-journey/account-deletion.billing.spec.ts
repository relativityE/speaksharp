/**
 * J1.f and J7.d on the DISPOSABLE billing local stack (protected billing-local-stack-journey, journey `account_deletion`): a real
 * person's deletion, end to end, from each entry point, on its own fresh account.
 *   J1.f: an account whose trial already ended meets the payment wall and opens "Delete account" there.
 *   J7.d: an account on an open trial opens "Delete account" from the Account page. After the deletion is verified, the same
 *         address signs up again (Sam's re-signup check): the new account keeps the original trial's exact start and expiry,
 *         owns and inherits no session, the old password is refused and the new one accepted (reuseCheck / reuseVerdict).
 * Each: request the emailed verification link → open it from the stack's own Mailpit → confirm → (readiness, then completion when
 * the request is pending) → the page's terminal message. Then, READ-ONLY and before anything else: the closure attempt's phase,
 * whether the Auth user still exists, the shipped residue check (verify_account_closure_residue), every record type still tied
 * to the user judged against the product's retention notice (RETENTION_POLICY), and a real sign-in attempt with the account's
 * own password, which must be refused. Only after those reads may
 * the fallback cleanup run, and a leg that needed it is recorded as such: it never earns a deletion pass (deletionReceipt.mjs).
 * Deletion is enabled only on this stack: the run's own owner proposal, confirmed by this stack's served worker with payments off
 * (accountDeletionLocalStack.mjs); never production, never a configuration or coverage write by the test.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { deletionLegsFor } from './deletionReceipt.mjs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { cleanupRunOwnedAccount } from '../../live/helpers/runOwnedCleanup';
import { loopbackTargets, receiptLeaks, smokeIdentity, type MailSummary } from '../../smoke/j1dSmokeChecks';
import { openFromHomepage, sessionUid, signInThroughForm } from '../../smoke/smokePage';
import { HarnessParityTap } from '../../live/helpers/rwtHarnessParity';
import { waitForAppVisibleReady } from '../../e2e/helpers';
import { ENTRY_ROUTE, authPresence, classifyRetainedData, finalPageEvidence, replayChecksApply, StateSampler, type PageSnapshot, combinedDeletionReceipt, deletionLink, deletionLoopStep, legReceipt, legScorerFile, combineLegScorerFiles, retainedGaps, reuseVerdict, scorerAccount, signInOutcome, terminalMessage, type DeletionLeg, type DeletionLegFacts, type RetainedData, type ReuseFacts, type ReuseVerdict, type SignInOutcome } from './accountDeletionJourney';
import { closurePhaseSql, liveCompletionSql, localDbUrl, retainedDataSql } from './accountDeletionLocalStack.mjs';

const APP = process.env.BILLING_SANDBOX_APP_URL ?? '';
const API = process.env.BILLING_SANDBOX_SUPABASE_URL ?? '';
const MAIL = process.env.BILLING_SANDBOX_MAIL_URL ?? 'http://127.0.0.1:54324';
const ANON = process.env.BILLING_SANDBOX_ANON_KEY ?? '';
const SERVICE = process.env.BILLING_SANDBOX_SERVICE_ROLE_KEY ?? '';
const RELEASE = process.env.BILLING_SANDBOX_RELEASE_SHA ?? 'unknown';
const STACK_RUN = process.env.LOCAL_STACK_PROJECT ?? 'local';
const OUT = process.env.ACCOUNT_DELETION_RECEIPT_DIR ?? 'test-results/account-deletion';
const RUN = /^\d+$/.test(process.env.GITHUB_RUN_ID ?? '') ? process.env.GITHUB_RUN_ID! : 'local';
const WALL = 'trial-payment-wall';
const sha = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16);
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

function guards(): SupabaseClient {
    expect(process.env.BILLING_SANDBOX_TARGET, 'the disposable local stack only').toBe('local-disposable-stack');
    expect(process.env.BILLING_JOURNEY_APPROVAL, 'the dispatch\'s own isolated test-mode acknowledgement').toBe('ISOLATED-TEST-MODE-ONLY');
    expect(loopbackTargets({ app: APP, api: API, mail: MAIL }), 'every target must be loopback before anything is created').toEqual({ status: 'PASS', reason: 'loopback_only' });
    expect(ANON.length > 20 && SERVICE.length > 20, 'the stack\'s own keys').toBe(true);
    return createClient(API, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function freshAccount(admin: SupabaseClient, label: string) {
    const email = smokeIdentity(Date.now(), RUN, label);
    const password = randomBytes(18).toString('base64url');
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error('disposable account not created');
    return { email, password, uid: data.user.id };
}

/** The stack's mailbox, for exactly this address: the one deletion link, or null. Never logged. */
async function linkFromMailbox(address: string): Promise<string | null> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        const res = await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`).catch(() => null);
        const found = res?.ok ? await res.json().catch(() => null) as { messages?: MailSummary[] } | null : null;
        const mine = (found?.messages ?? []).filter((m) => Array.isArray(m.To) && m.To.length === 1
            && String(m.To[0].Address ?? '').toLowerCase() === address.toLowerCase() && typeof m.ID === 'string');
        if (mine.length === 1) {
            const msg = await fetch(`${MAIL}/api/v1/message/${encodeURIComponent(String(mine[0].ID))}`).catch(() => null);
            const body = msg?.ok ? await msg.json().catch(() => null) as { Text?: string; HTML?: string } | null : null;
            return body ? deletionLink(`${body.Text ?? ''}\n${body.HTML ?? ''}`, API, APP) : null;
        }
        if (mine.length > 1) return null;
        await new Promise((r) => setTimeout(r, 1_000));
    }
    return null;
}

const statusTexts = (page: Page) => page.getByRole('status').allInnerTexts().catch(() => [] as string[]);

/**
 * One document-bound reading in a single page evaluation: the url, whether the deletion page is mounted, the status texts,
 * the first h1 and the button names all come from the same document. A navigation during the read destroys the context, so
 * the read FAILS CLOSED (null) instead of mixing two pages or passing as an empty reading. Only labels derived from it ever
 * leave this process.
 */
const documentSnapshot = (page: Page): Promise<PageSnapshot> => Promise.race([
    page.evaluate(() => ({
        url: location.href,
        mounted: document.querySelector('[data-testid="account-deletion-page"]') !== null,
        statusTexts: [...document.querySelectorAll('[role="status"]')].map((e) => (e as HTMLElement).innerText),
        heading: (document.querySelector('h1') as HTMLElement | null)?.innerText ?? null,
        buttons: [...document.querySelectorAll('button, [role="button"]')].map((e) => (e as HTMLElement).innerText),
    })).then((s) => s, () => null),
    // A read that does not answer is not a reading: the serialized queue never waits on it for long.
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), 5_000); }),
]);

/**
 * Diagnosis only, never part of the verdict (run 47766124925 ended with terminal 'none' and no way to tell why). Fixed labels
 * only (Sam on #2095 deea6253): route label, heading class, status states, mount, known buttons, and the state trail. No
 * screenshot, no page text, no browser storage. Leak-checked like the receipts all the same.
 */
async function captureFinalPage(page: Page, leg: DeletionLeg, account: { email: string; password: string; uid: string },
    sampler: StateSampler): Promise<void> {
    const tag = leg === 'J1.f' ? 'j1f' : 'j7d';
    // ONE reading of ONE document for the whole final record; it is also the trail's last row.
    const reading = await sampler.sample();
    const evidence = finalPageEvidence(leg, reading, sampler.trail);
    const text = JSON.stringify(evidence, null, 2);
    const clean = receiptLeaks(text, [account.email, account.password, account.uid, SERVICE, ANON]).length === 0;
    mkdirSync(OUT, { recursive: true });
    if (clean) writeFileSync(join(OUT, `${tag}-final-page.json`), text, { mode: 0o600 });
    await test.info().attach(`${tag}-final-page.json`, { body: clean ? text : '{"refused":"receipt_leak"}', contentType: 'application/json' });
}

/**
 * READ-ONLY: whether general completion is live for THIS stack's served worker scope (ACCOUNT_DELETION_COMPLETION_SCOPE, written
 * by the workflow from the run's own grant), decided by the same predicate admission uses. It is live only after the served
 * worker confirmed the owner's proposal; the journey never writes configuration or coverage (the page's acknowledged status
 * request writes this request's coverage itself).
 */
function completionLive(): string {
    const out = execFileSync('psql', [localDbUrl(process.env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-c',
        liveCompletionSql(process.env.ACCOUNT_DELETION_COMPLETION_SCOPE ?? '')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
    return out.trim();
}

/**
 * READ-ONLY: the closure attempt's phase over the stack's own loopback database (service_role has no grant on
 * account_closure_attempts). No row is null; a failed or ambiguous read is `unread`, never a phase.
 */
function readClosurePhase(uid: string): string | null {
    try {
        const out = execFileSync('psql', [localDbUrl(process.env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-c', closurePhaseSql(uid)],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
        const rows = out.trim().split('\n').filter(Boolean);
        return rows.length === 0 ? null : rows.length === 1 ? rows[0] : 'unread';
    } catch { return 'unread'; }
}

/**
 * READ-ONLY, in one rolled-back READ ONLY transaction on the stack's own loopback database: every record type still tied to
 * this user, as `type|count|withEmail` lines, judged against the retention policy. A failed read is UNREAD, never a pass.
 */
function readRetainedData(uid: string, email: string): RetainedData {
    try {
        const out = execFileSync('psql', [localDbUrl(process.env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA'],
            { input: retainedDataSql(uid, email), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 });
        return classifyRetainedData(out);
    } catch { return { verdict: 'UNREAD', records: [] }; }
}

/** A real password sign-in with the account's own credentials, through the stack's public (anon) Auth endpoint. */
async function signInAfterDeletion(email: string, password: string): Promise<SignInOutcome> {
    try {
        const client = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        return signInOutcome({ session: data?.session ?? null,
            error: error ? { status: (error as { status?: number }).status ?? null, code: (error as { code?: string }).code ?? null, message: error.message } : null });
    } catch { return 'unread'; }
}

/** The existing tab holds its original local access token; never refresh it after deletion. */
async function openExistingTab(admin: SupabaseClient, account: Awaited<ReturnType<typeof freshAccount>>) {
    const client = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.auth.signInWithPassword({ email: account.email, password: account.password });
    if (error || data.user?.id !== account.uid || !data.session?.access_token) throw new Error('old-session control could not sign in');
    const id = randomUUID();
    const seeded = await admin.from('sessions').insert({ id, user_id: account.uid, status: 'completed', title: 'Disposable deletion proof' });
    if (seeded.error) throw new Error('old-session control session could not be seeded');
    const headers = { apikey: ANON, authorization: `Bearer ${data.session.access_token}` };
    const read = () => fetch(new URL(`/rest/v1/sessions?select=id&id=eq.${id}`, API), {
        headers, signal: AbortSignal.timeout(10_000), redirect: 'error',
    });
    const before = await read();
    if (!before.ok) throw new Error('old-session control saved-work read refused');
    // A 200 empty list before deletion is not a positive control.
    const beforeRows: unknown = await before.json();
    if (!Array.isArray(beforeRows) || beforeRows.length !== 1 || beforeRows[0]?.id !== id)
        throw new Error('old-session control did not see its own saved work');
    return async () => {
        const response = await read();
        const rows: unknown = response.ok ? await response.json() : undefined;
        const readDenied = response.status === 401 || response.status === 403 || (Array.isArray(rows) && rows.length === 0);
        const lease = await fetch(new URL('/rest/v1/rpc/acquire_recording_lease', API), {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ p_lease_id: randomUUID(), p_holder_label: 'Disposable deleted-session proof', p_force: false }),
            signal: AbortSignal.timeout(10_000), redirect: 'error',
        });
        const result = lease.ok ? await lease.json() as { acquired?: unknown; reason?: unknown } : null;
        const recordingDenied = lease.status === 401 || lease.status === 403 || (result?.acquired === false
            && ['account_unavailable', 'unauthenticated'].includes(String(result.reason)));
        return { readDenied, recordingDenied };
    };
}

/** Confirm on the verified page, then (if pending) complete through readiness, and return the page's terminal message. */
async function confirmAndComplete(page: Page, onConfirmed: () => void) {
    await page.getByLabel('I understand this is permanent, ends my access now, and provides no refund.').check();
    await page.getByRole('button', { name: 'Permanently delete my account' }).click();
    onConfirmed();
    const deadline = Date.now() + 180_000;
    let lastStatusCheck = -Infinity;
    while (Date.now() < deadline) {
        const terminal = terminalMessage(await statusTexts(page));
        const complete = page.getByRole('button', { name: 'Complete permanent account deletion' });
        const check = page.getByRole('button', { name: 'Check deletion status' });
        const step = deletionLoopStep({ terminal, completeVisible: await complete.isVisible().catch(() => false),
            statusButtonVisible: await check.isVisible().catch(() => false), msSinceStatusCheck: Date.now() - lastStatusCheck });
        if (step === 'stop') return terminal;
        if (step === 'complete') {
            await page.getByLabel('I confirm permanent account deletion now, with no refund.').check();
            await complete.click();
        } else if (step === 'check_status') {
            // A pending confirmation starts completion only when the user checks status (AccountDeletionPage).
            await check.click();
            lastStatusCheck = Date.now();
        }
        await new Promise((r) => setTimeout(r, 2_000));
    }
    return terminalMessage(await statusTexts(page));
}

/** Tests only. The stack is loopback and the account UUID was minted by this run. No production clock or job is touched. */
function expireDisposableReplay(uid: string, email: string): RetainedData {
    if (!/^[a-f0-9-]{36}$/i.test(uid)) throw new Error('disposable replay requires its own account UUID');
    const sql = `BEGIN;
        UPDATE public.account_completion_status_capabilities SET expires_at=clock_timestamp()-interval '1 second'
         WHERE user_id='${uid}'::uuid RETURNING 'fixture_expired';
        SELECT public.purge_expired_account_closure_replay_v1();
        COMMIT;`;
    const result = execFileSync('psql', [localDbUrl(process.env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-c', sql],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim().split('\n');
    if (result.length !== 2 || result[0] !== 'fixture_expired' || !/^\d+$/.test(result[1]) || Number(result[1]) < 1)
        throw new Error('disposable replay was not aged and purged');
    return readRetainedData(uid, email);
}

async function runLeg(leg: DeletionLeg, browser: import('@playwright/test').Browser) {
    const started = Date.now();
    const admin = guards();
    const account = await freshAccount(admin, leg === 'J1.f' ? 'deletion-wall' : 'deletion-account');
    const facts: DeletionLegFacts = { leg, route: ENTRY_ROUTE[leg], accountSha: sha(account.email), entryReached: false,
        verificationRequested: false, verificationLinkFound: false, deletionConfirmed: false, terminal: 'none', closurePhase: null, authUser: 'unread',
        residueClear: null, retainedData: null, signInAfterDeletion: 'unread', fallbackCleanup: 'not_run', ownerBound: null, pagesClosed: null };
    const context = await browser.newContext();
    // Watches this leg's pages only, so it can say they all closed; it adds nothing to a page.
    const pages = new HarnessParityTap();
    pages.observe(context);
    const page = await context.newPage();
    // Route changes as they happen, and document-bound samples while the deletion completes: one serialized trail (labels only).
    const sampler = new StateSampler(() => documentSnapshot(page), () => Date.now() - started);
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) sampler.navigated(frame.url()); });
    let beforeReplayExpiry: RetainedData | null = null;
    let verifyExistingTab: Awaited<ReturnType<typeof openExistingTab>> | undefined;
    let oldAccess = { readDenied: false, recordingDenied: false };
    // J7.d: the original trial, read before anything can change it (the real signup trigger wrote it; nothing is seeded).
    const trialBefore = leg === 'J7.d' ? await readTrial(admin, account.uid) : null;
    let reuse: ReuseVerdict | null = null;
    try {
        verifyExistingTab = await openExistingTab(admin, account);
        if (leg === 'J1.f') {
            // SEEDED (this stack only): the account's real signup trial already ended.
            const { error } = await admin.from('user_profiles').update({ trial_expires_at: new Date(Date.now() - 86_400_000).toISOString() }).eq('id', account.uid);
            if (error) throw new Error('trial expiry seed refused');
        }
        await openFromHomepage(page, 'Sign In', '/auth/signin');
        await signInThroughForm(page, account.email, account.password);
        // The browser that deletes is signed in as this leg's own account: recorded as yes or no, never as an id.
        await expect.poll(async () => { const uid = await sessionUid(page); facts.ownerBound = uid === null ? null : uid === account.uid; return facts.ownerBound; }, { timeout: 30_000 }).toBe(true);
        if (leg === 'J1.f') {
            await page.goto(`${APP}/practice`);
            await waitForAppVisibleReady(page);
            await page.getByTestId(WALL).waitFor({ state: 'visible', timeout: 30_000 });
            await page.getByTestId(WALL).getByRole('link', { name: 'Delete account', exact: true }).click();
        } else {
            await page.goto(`${APP}/account`);
            await waitForAppVisibleReady(page);
            await page.getByTestId('account-delete-link').click();
        }
        facts.entryReached = await page.waitForURL((u) => u.pathname === '/account/delete', { timeout: 30_000 }).then(() => true, () => false);
        if (!facts.entryReached) return facts;
        await page.getByRole('button', { name: 'Email me a verification link' }).click();
        facts.verificationRequested = await page.getByText('Check your account email.', { exact: false })
            .waitFor({ state: 'visible', timeout: 60_000 }).then(() => true, () => false);
        if (!facts.verificationRequested) return facts;
        const link = await linkFromMailbox(account.email);
        facts.verificationLinkFound = link !== null;
        if (!link) return facts;
        await page.goto(link);
        await page.waitForURL((u) => u.pathname === '/account/delete', { timeout: 30_000 });
        // Sample the page once a second while the deletion completes (fixed labels; recordState keeps changes only).
        const ticker = setInterval(() => { sampler.tick(); }, 1_000);
        try { facts.terminal = await confirmAndComplete(page, () => { facts.deletionConfirmed = true; }); } finally { clearInterval(ticker); }
    } finally {
        // Before the context closes, whatever step the leg ended on: diagnosis only, never part of the score.
        await captureFinalPage(page, leg, account, sampler).catch(() => undefined);
        await context.close().catch(() => undefined);
        await pages.ownedPagesClosedRow({ row: (_step, verdict) => { facts.pagesClosed = verdict === 'HOLD' ? null : verdict === 'PASS'; } }).catch(() => undefined);
        // READ-ONLY, before any cleanup: the attempt's phase, the Auth user, and the shipped residue check.
        facts.closurePhase = readClosurePhase(account.uid);
        const user = await admin.auth.admin.getUserById(account.uid);
        facts.authUser = authPresence(user);
        const residue = await admin.rpc('verify_account_closure_residue', { p_user_id: account.uid, p_email: account.email });
        facts.residueClear = residue.error ? null : residue.data === true;
        // Both sides of the retention promise: only what the policy allows remains, then (last, so an accepted sign-in's own
        // session can never be counted as retained data) Auth refuses the account's real credentials.
        facts.retainedData = readRetainedData(account.uid, account.email);
        facts.signInAfterDeletion = await signInAfterDeletion(account.email, account.password);
        if (facts.authUser === 'absent' && verifyExistingTab)
            oldAccess = await verifyExistingTab().catch(() => ({ readDenied: false, recordingDenied: false }));
        if (replayChecksApply(facts)) {
            beforeReplayExpiry = facts.retainedData;
            facts.retainedData = expireDisposableReplay(account.uid, account.email);
        }
        // J7.d, only after a verified deletion and after every read above: the same address signs up again.
        if (leg === 'J7.d' && facts.authUser === 'absent' && facts.terminal === 'deleted')
            reuse = await reuseCheck(admin, account, trialBefore).catch(() => ({ verdict: 'HOLD' as const, reasons: ['resignup_check_threw'], signupPath: 'none' as const }));
        // Part of the leg's own score (deletionReceipt.mjs), not only this spec's floor.
        if (leg === 'J7.d') facts.reuse = reuse;
        // Only now: the fallback, recorded, never a pass.
        if (facts.authUser !== 'absent') {
            try {
                await cleanupRunOwnedAccount({ admin: admin as never, capturedUid: account.uid, createdEmail: account.email, runOwnedPrefix: 'rwt-journey-' });
                // A failed read is never absence: only Auth's own "no such user" is `ran_deleted`.
                const after = authPresence(await admin.auth.admin.getUserById(account.uid));
                facts.fallbackCleanup = after === 'absent' ? 'ran_deleted' : after === 'present' ? 'ran_residue' : 'ran_failed';
            } catch { facts.fallbackCleanup = 'ran_failed'; }
        }
        const scorer = legScorerFile(scorerAccount(facts, sha256(account.uid)), { release: RELEASE, stackRun: STACK_RUN });
        const receipt = legReceipt(facts, { release: RELEASE, stackRun: STACK_RUN, startedAt: started, finishedAt: Date.now() });
        const text = JSON.stringify(receipt, null, 2);
        const leaks = receiptLeaks(text, [account.email, account.password, account.uid, SERVICE, ANON]);
        mkdirSync(OUT, { recursive: true });
        const scorerText = JSON.stringify(scorer, null, 2);
        const scorerLeaks = receiptLeaks(scorerText, [account.email, account.password, account.uid, SERVICE, ANON]);
        if (leaks.length === 0) writeFileSync(join(OUT, `${leg === 'J1.f' ? 'j1f' : 'j7d'}-deletion-receipt.json`), text, { mode: 0o600 });
        // Each leg's own scorer record, on disk: the combined receipt is rebuilt from these even after a worker restart.
        if (scorerLeaks.length === 0) writeFileSync(join(OUT, `${leg === 'J1.f' ? 'j1f' : 'j7d'}-deletion-scorer.json`), scorerText, { mode: 0o600 });
        await test.info().attach('account-deletion-leg.json', { body: leaks.length === 0 ? text : '{"refused":"receipt_leak"}', contentType: 'application/json' });
        // Fixed words only (verdict and reason codes): never a timestamp, address or id.
        if (reuse) await test.info().attach('account-reuse-check.json', { body: JSON.stringify(reuse), contentType: 'application/json' });
        expect([...leaks, ...scorerLeaks], 'the receipts carry no address, id, secret, token or link').toEqual([]);
    }
    // Both real entry points use these same post-completion proofs. Do not
    // broaden the existing retention scorer: an undisclosed remainder stays GAP.
    expect(oldAccess, 'the old session cannot read the deleted take or start a recording').toEqual({
        readDenied: true, recordingDenied: true,
    });
    // Only on a deletion the page reported: otherwise the test's floor fails on the real missing fact (replayChecksApply).
    if (beforeReplayExpiry) {
        expect(beforeReplayExpiry.records.find((r) => r.type === 'public.account_closure_attempts.user_id')?.withEmail,
            'the closure receipt no longer carries a copy of the email').toBe(0);
        expect(beforeReplayExpiry.records.find((r) => r.type === 'public.account_completion_coverage.user_id')?.count ?? 0,
            'consumed coverage is already removed before expiry').toBe(0);
    }
    return { facts, reuse };
}

/** The account's own trial, from its profile row (written by the real signup trigger); null when unreadable. Never logged. */
async function readTrial(admin: SupabaseClient, uid: string): Promise<{ startedAtMs: number; expiresAtMs: number } | null> {
    const { data, error } = await admin.from('user_profiles').select('trial_started_at,trial_expires_at').eq('id', uid).maybeSingle();
    if (error || !data) return null;
    const startedAtMs = Date.parse(String(data.trial_started_at ?? ''));
    const expiresAtMs = Date.parse(String(data.trial_expires_at ?? ''));
    return Number.isFinite(startedAtMs) && Number.isFinite(expiresAtMs) ? { startedAtMs, expiresAtMs } : null;
}

/** Session rows (coaching lives on them) owned by `uid`; null when unread. */
async function sessionRows(admin: SupabaseClient, uid: string): Promise<number | null> {
    const { count, error } = await admin.from('sessions').select('id', { count: 'exact', head: true }).eq('user_id', uid);
    return error || typeof count !== 'number' ? null : count;
}

/**
 * J7.d (Sam's re-signup check): after a verified deletion the same address signs up again. The new account must keep the
 * original trial's exact start and expiry (the trial is not restarted), own no session and inherit none, the old password must
 * be refused and the new one accepted. The re-signup account is cleaned up here and verified absent. Nothing is seeded.
 */
async function reuseCheck(admin: SupabaseClient, account: Awaited<ReturnType<typeof freshAccount>>,
    before: ReuseFacts['before']): Promise<ReuseVerdict> {
    const facts: ReuseFacts = { before, after: null, newUserId: 'none', oldSessions: null, newSessions: null,
        oldPasswordSignIn: 'unread', newPasswordSignIn: 'unread', cleanup: 'not_run', signupPath: 'none' };
    const password = randomBytes(18).toString('base64url');
    let newUid: string | null = null;
    try {
        const { data, error } = await admin.auth.admin.createUser({ email: account.email, password, email_confirm: true });
        newUid = !error && data.user?.id ? data.user.id : null;
        // The service key's createUser: fires the real signup trigger, but is not the person's own signup form.
        if (newUid) facts.signupPath = 'admin_create';
        facts.newUserId = newUid === null ? 'none' : newUid === account.uid ? 'same' : 'distinct';
        if (newUid && newUid !== account.uid) {
            facts.after = await readTrial(admin, newUid);
            facts.oldSessions = await sessionRows(admin, account.uid);
            facts.newSessions = await sessionRows(admin, newUid);
            facts.oldPasswordSignIn = await signInAfterDeletion(account.email, account.password);
            facts.newPasswordSignIn = await signInAfterDeletion(account.email, password);
        }
    } finally {
        if (newUid && newUid !== account.uid) {
            try {
                await cleanupRunOwnedAccount({ admin: admin as never, capturedUid: newUid, createdEmail: account.email, runOwnedPrefix: 'rwt-journey-' });
                // A failed read is never absence: only Auth's own "no such user" is `deleted`.
                const after = authPresence(await admin.auth.admin.getUserById(newUid));
                facts.cleanup = after === 'absent' ? 'deleted' : after === 'present' ? 'residue' : 'unread';
            } catch { facts.cleanup = 'failed'; }
        }
    }
    return reuseVerdict(facts);
}

// Each route runs on its own (Sam on run 45407419238): no serial mode, so a failure in J1.f never skips J7.d. One worker, in
// order (playwright.account-deletion.config.ts); a failing leg restarts the worker, so the combined receipt is rebuilt from
// each leg's scorer file, not from memory, in every afterAll (the last one sees both). A selected nightly may ask for one leg only
// (ACCOUNT_DELETION_LEGS, deletionLegsFor): then only that leg's test exists, on its own account and the same disposable stack.
test.afterAll(() => {
    const files = ['j1f', 'j7d'].map((l) => join(OUT, `${l}-deletion-scorer.json`)).filter((f) => existsSync(f))
        .map((f) => { try { return JSON.parse(readFileSync(f, 'utf8')) as unknown; } catch { return null; } });
    const accounts = combineLegScorerFiles(files, { release: RELEASE, stackRun: STACK_RUN });
    const text = JSON.stringify(combinedDeletionReceipt(accounts, { release: RELEASE, stackRun: STACK_RUN }), null, 2);
    // The combined receipt carries hashes and fixed words only; the per-leg leak check already ran on each leg's facts.
    if (!/@|eyJ|access_token|\/auth\/v1\/verify/.test(text)) {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, 'account-deletion-receipt.json'), text, { mode: 0o600 });
    }
});

for (const leg of deletionLegsFor(process.env.ACCOUNT_DELETION_LEGS) as DeletionLeg[]) {
    test(`billing account_deletion: ${leg} deletes its own account from ${ENTRY_ROUTE[leg] === 'trial_wall' ? 'the trial wall' : 'the Account page'}, leaving no residue`, async ({ browser }) => {
        test.setTimeout(420_000);
        // Deletion must already be live on this stack, by the served worker's confirmation of the owner's proposal; never by the test.
        expect(completionLive(), 'general completion is live for this stack\'s served worker scope').toBe('live');
        const { facts, reuse } = await runLeg(leg, browser);
        // The spec's own floor; the authoritative scoring (with teardown and destruction proof) is deletionReceipt.mjs.
        // A retained-data GAP is reported by type (a code/policy disagreement), never hidden: it fails this floor as itself.
        expect({ entry: facts.entryReached, requested: facts.verificationRequested, link: facts.verificationLinkFound, terminal: facts.terminal,
            phase: facts.closurePhase, authUser: facts.authUser, residueClear: facts.residueClear, signIn: facts.signInAfterDeletion,
            retained: facts.retainedData?.verdict ?? 'UNREAD', retainedGaps: retainedGaps(facts.retainedData), fallback: facts.fallbackCleanup })
            .toEqual({ entry: true, requested: true, link: true, terminal: 'deleted', phase: 'completed', authUser: 'absent', residueClear: true,
                signIn: 'refused', retained: 'PASS', retainedGaps: [], fallback: 'not_run' });
        // J7.d (Sam's re-signup check): the deleted account cannot restart its trial or reach its old sessions or login.
        if (leg === 'J7.d') expect(reuse, 'J7.d re-signup keeps the original trial, inherits nothing, and refuses the old login')
            .toEqual({ verdict: 'PASS', reasons: [], signupPath: 'admin_create' });
    });
}
