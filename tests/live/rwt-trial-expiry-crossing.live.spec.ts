/** J1.e: one synthetic account crosses expiry while recording, with no coaching or payment. */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/rwtProductionTest';
import { createClient } from '@supabase/supabase-js';
import { prepareRunOwnedAccount, type RunOwner } from './helpers/rwtDisposableAccount';
import { currentRunBinding } from './helpers/runBinding';
import { cleanupRunOwnedAccount } from './helpers/runOwnedCleanup';
import {
    AnalyticsTap, RwtReceipt, expectedReleaseSha, firstTakeSavedExactlyOnce, loadRwtFixture, requireApprovedSurface, rwtLaunchArgs,
    signOutThroughProduct, waitForNewPersistedSession,
    stopOnPrivateModelStartFailure,
} from './helpers/rwtJourney';
import { captureConsentGate, settleFixedConsentOnPractice, type ChoiceClient } from './helpers/rwtPracticeConsent';
import { openProductsItem } from './helpers/productsMenu';
import {
    preparePrivateModelIfPrompted, selectBenchmarkMode, startBenchmarkRecording, stopBenchmarkRecording,
    waitForPrivateEngineReady,
} from './helpers/benchmark-utils';
import { sessionUid } from '../smoke/smokePage';
import { FINALIZE_CLEANUP_MS, FinalizationSteps, JourneyFinalizer, OwnedCleanup, aliveReceipt, armWatchdog, finalizeOwnedCleanup } from './helpers/rwtWatchdog';
import { HarnessParityTap, type StartPressBudget } from './helpers/rwtHarnessParity';
import { OWNER_BOUND_ROW, signedInOwnerBoundVerdict } from './helpers/rwtJ1OwnAccount';
import { applyRwtIdentity, rwtIdentityFor } from './helpers/rwtBrowserIdentity';
import { labelTestVisits } from './helpers/rwtTestVisit';
import { applyHumanReflex, resolveHumanReflexMs } from './helpers/rwtHumanReflex';
import { admittedInstance, observeOwnedExpiryRefusals } from './helpers/rwtTrialRefusalBrowser';
import { readSavedDetailWall, readWall, withSavedDetail } from './helpers/paymentWallRead';
import { savedMetricsConsistency } from './helpers/savedMetricsConsistency';

const require = createRequire(import.meta.url);
// The CJS driver owns ordering and the shared single-account expiry and result oracles.
const { trialObservedStatus } = require('../../tools/cloud-test/nightly/leg-proof.cjs');
const { exerciseTrialCrossing } = require('../../tools/cloud-test/nightly/trial-crossing-step.cjs');
const { supabaseTrialEndPorts } = require('../../tools/cloud-test/nightly/oracles/canary-trial-end.cjs');
const { approvedAdminOrigin } = require('../../tools/cloud-test/nightly/approved-admin-origin.cjs');
const { paymentWallVerdict } = require('../../tools/cloud-test/nightly/oracles/payment-wall.cjs');
const { makeTrialRefusalPlan } = require('../../tools/cloud-test/nightly/trial-refusal-call-plan.cjs');
const { judgeTrialRefusalReceipts } = require('../../tools/cloud-test/nightly/trial-refusal-receipts.cjs');
const suite = 'nightly-trial-expiry-crossing';
const fixture = loadRwtFixture('open_mic_tts');
const base = 'https://speaksharp-public.vercel.app';
const consentMode = 'save_on_coaching_on' as const;
/** One designed take: `mic-download` on a cold model (it records by itself once ready), else `mic-start`. Nothing starts after expiry. */
const J1E_START_PRESS_BUDGET: StartPressBudget = { total: 1, perControl: { 'mic-download': 1, 'mic-start': 1 } };
/** Closing the two pages and then their contexts keeps the 15 s this step always had, so the owned cleanup's time is unchanged. */
const PAGE_CLOSE_MS = 5_000;
const PAGES_CLOSE_STEP_MS = 10_000;
const CONTEXTS_CLOSE_STEP_MS = 5_000;

test.use({ launchOptions: { args: rwtLaunchArgs(fixture, { webgpu: false }) } });
const finalizer = new JourneyFinalizer();
test.afterEach(async () => {
    await finalizer.drain();
});

function readAdmission() {
    const b = currentRunBinding();
    const file = process.env.NIGHTLY_TRIAL_BROWSER_SCOPE;
    if (!file || !b || b.workflow !== 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' ||
        b.repository !== 'relativityE/speaksharp' || b.runAttempt !== '1' || !['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME ?? '')) return null;
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return raw.schema === 'nightly-trial-browser/v1' &&
            (process.env.GITHUB_EVENT_NAME === 'schedule' || raw.occurrence === 'workflow_dispatch') && raw.runId === b.runId && raw.attempt === 1 &&
            raw.orchestrationSha === process.env.GITHUB_SHA && raw.servedSha === expectedReleaseSha() &&
            raw.maxOwnedAccounts === 1 && raw.maxExpiryWrites === 1 &&
            [0, 1].includes(raw.maxSaveRefusalProbes)
            ? { binding: b, servedSha: raw.servedSha as string, saveAuthorized: raw.maxSaveRefusalProbes === 1, coachingAuthorized: raw.maxCoachingProbes === 1 } : null;
    } catch { return null; }
}

async function servedSha(): Promise<string | null> {
    const r = await fetch(base, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const markers = [...(await r.text()).matchAll(/window\.__APP_RELEASE__\s*=\s*["']([a-f0-9]{40})["']/g)];
    return markers.length === 1 ? markers[0][1] : null;
}

const visible = async (page: Page, id: string) => page.getByTestId(id).first().isVisible();
test('J1.e: an owned take spans expiry and a fresh login sees the wall', async ({ page, browser }, testInfo) => {
    test.setTimeout(9 * 60_000);
    const receipt = new RwtReceipt(suite);
    const admission = readAdmission();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
    if (!admission || !key || await servedSha() !== admission.servedSha) {
        receipt.halt('nightly admission', 'HOLD before any production write: exact runtime authority or deployed release is missing');
        receipt.write(testInfo, { journeys: [], reportedJourneyIds: [], missingBindings: [] }, []);
        return;
    }
    const dbOrigin = approvedAdminOrigin(process.env.SUPABASE_URL ?? '');
    const admin = createClient(dbOrigin, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const owner: RunOwner = { email: '', uid: '' };
    let fresh: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    const tap = new AnalyticsTap();
    const parity = new HarnessParityTap();
    /** The account each browser was signed in to: the open session's, then the fresh sign-in's. Null until read. */
    const signedInAs: [string | null, string | null] = [null, null];
    let recordingStarted = false;
    let observedTake: string | undefined;
    let refusalRowsWritten = false;
    const readSavedTake = (take: string) => admin.from('sessions').select('transcript,total_words,wpm,duration,pause_metrics,ai_suggestions')
        .eq('id', take).eq('user_id', owner.uid).eq('status','completed').maybeSingle();
    const feedbackCopy = [
        'Your account cannot request a new review right now. Your saved session is unchanged.',
        "The review didn't load. Your session is saved.",
        'Your free trial has ended',
        'We could not confirm your access',
    ];
    /**
     * J1.e (PO option A): the exact saved take's dedicated notice comes first and names coaching and a subscription;
     * Continue then leads to the wall, which signOutThenSignInFresh still judges. A wall seen first, or the notice and
     * the wall visible together, is FAIL. The notice is not evidence for either server refusal probe.
     */
    const captureCoachingScreen = async () => {
        const result = await page.waitForFunction(() => {
            const visible = (selector: string) => {
                const n = document.querySelector(selector);
                return n instanceof HTMLElement && n.getClientRects().length > 0 ? n : null;
            };
            const wall = visible('[data-testid="trial-payment-wall"] h1')?.innerText.trim();
            const notice = visible('[data-testid="trial-coaching-subscribe-notice"]')?.innerText.trim();
            if (notice) return { screen: notice, notice: true, wall: Boolean(wall) };
            if (wall) return { screen: wall, notice: false, wall: true };
            const settledText = (selector: string) => {
                const n = visible(selector);
                return n && !n.closest('[data-testid="ai-suggestions-card"][data-lifecycle="pending"]')
                    ? n.innerText.trim() : '';
            };
            const screen = settledText('[data-testid="ai-suggestions-headline"]') ||
                settledText('[data-testid="practice-loop-review-blocked"]');
            if (screen) return { screen, notice: false, wall: false };
            // Do not read or upload the generated coaching text.
            return visible('[data-testid="ai-suggestions-card"][data-lifecycle="complete"] [data-testid="ai-suggestions-pair"]')
                ? { screen: 'Coaching appeared after expiry', notice: false, wall: false } : null;
        }, undefined, { timeout: 60_000 }).then(h => h.jsonValue()).catch(() => null);
        const seen = result?.screen ?? '';
        const noticeCopy = /\bcoaching\b/i.test(seen) && /\bsubscription\b/i.test(seen);
        const known = feedbackCopy.find(copy => seen === copy);
        if (result?.notice && !result.wall && noticeCopy) {
            receipt.row('J1.e: subscribe message before wall', 'PASS', 'dedicated notice names coaching and a subscription before the wall');
        } else if (result) {
            receipt.row('J1.e: subscribe message before wall', 'FAIL',
                result.notice && result.wall ? 'Subscription notice and payment wall were visible together'
                    : result.notice ? 'Subscription notice did not name coaching and a subscription'
                        : known ? `Observed: ${known}` : 'Observed visible review or wall content without a subscribe-for-coaching message');
        }
        // Continue to the wall so the open-session wall check still runs after the notice.
        if (result?.notice) {
            await page.getByTestId('trial-coaching-subscribe-notice').getByRole('button', { name: 'Continue' })
                .click({ timeout: 10_000 }).catch(() => undefined);
        }
    };
    tap.attach(page);
    const watch = armWatchdog({ page, tap, profile: {}, label: suite, contexts: () => fresh ? [fresh] : [] });
    const steps = new FinalizationSteps();
    let endingBrowser: Promise<unknown> | undefined;
    // The pages close first. Then the final Cloud count, the Start presses and the owner's saved take are read, all before the owned
    // account is deleted. These rows are evidence for their own checks; no stop or cleanup decision reads them.
    const endBrowser = async () => {
        await steps.step('owned pages closed', (alive) => parity.ownedPagesClosedRow(aliveReceipt(receipt, alive), PAGE_CLOSE_MS), PAGES_CLOSE_STEP_MS);
        await steps.step('harness parity counts', (alive) => {
            parity.noCloudSttAfterCloseRow(aliveReceipt(receipt, alive));
            parity.startPressAfterStartRow(aliveReceipt(receipt, alive), J1E_START_PRESS_BUDGET, recordingStarted);
        });
        // No new server read: `observedTake` is set only when the journey's own read, filtered by this owner's id, returned that take completed.
        await steps.step('owner bound', (alive) => {
            const verdictOf = (step: string) => receipt.rows.find((r) => r.step === step)?.verdict ?? null;
            const v = signedInOwnerBoundVerdict({ signup: verdictOf('run-owned signup'), canaryClaim: verdictOf('canary claim in fresh login'),
                ownerUid: owner.uid, takes: observedTake ? [observedTake] : [], signedInAs,
                ownerRows: observedTake ? [{ id: observedTake, status: 'completed' }] : null });
            aliveReceipt(receipt, alive).row(OWNER_BOUND_ROW, v.status, v.detail, { reason: v.reason });
        });
        await steps.step('close owned browser contexts', () => Promise.all([page.close(), fresh?.close()]), CONTEXTS_CLOSE_STEP_MS);
    };
    const closeBrowser = () => endingBrowser ??= endBrowser();
    const cleanup = new OwnedCleanup(async () => {
        await cleanupRunOwnedAccount({ admin: admin as never, capturedUid: owner.uid, createdEmail: owner.email,
            runOwnedPrefix: 'rwt-journey-' });
    });
    const finish = finalizer.once(async () => {
        await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
        await steps.step('watchdog', () => watch.record(receipt));
        await closeBrowser();
        if (owner.email) await finalizeOwnedCleanup(steps, receipt, cleanup);
        steps.report(receipt);
        receipt.write(testInfo, { journeys: [], reportedJourneyIds: [], missingBindings: [] }, []);
    });
    try {
        await parity.attach(page.context());
        if (!await prepareRunOwnedAccount(page, receipt, owner, 'trial-crossing', admin, key)) return;
        const result = await exerciseTrialCrossing({ authorized: true, expectedSha: admission.servedSha,
            requireServerAdmissionTime: true, trialEnd: { ackGranted: true, uid: owner.uid, email: owner.email,
                runPrefix: 'rwt-journey-', runBinding: admission.binding } }, {
            readServedSha: servedSha,
            verifyOwnedAccount: async () => !!owner.uid && owner.email.endsWith('@' + process.env.LIVE_TEST_EMAIL_DOMAIN),
            now: Date.now,
            trialEnd: supabaseTrialEndPorts(admin),
            admitRecording: async () => {
                await page.goto('/practice');
                const record = (verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence: Record<string, string>) =>
                    receipt.row('practice privacy choice', verdict, detail, evidence);
                const client = admin as unknown as ChoiceClient;
                const migrationFiles = readdirSync(resolve(process.cwd(), 'backend/supabase/migrations'));
                const consent = await settleFixedConsentOnPractice({ page, client, ownerId: owner.uid, migrationFiles, mode: consentMode, record });
                const capture = captureConsentGate({ consent, client, ownerId: owner.uid, mode: consentMode, record });
                await openProductsItem(page, 'open-mic');
                await page.waitForURL(/\/session/, { timeout: 45_000 });
                await selectBenchmarkMode(page, 'private');
                const ready = await stopOnPrivateModelStartFailure(receipt, 'model acquisition', () => preparePrivateModelIfPrompted(page, 180_000, { beforeClick: () => capture.confirm() }));
                if (!ready.recordingAlreadyStarted) {
                    await waitForPrivateEngineReady(page);
                    await startBenchmarkRecording(page, suite, undefined, { beforeClick: () => capture.confirm() });
                }
                recordingStarted = true;
                let row: { id: string; created_at: string } | null = null;
                await expect.poll(async () => {
                    const a = await admin.from('sessions').select('id,created_at').eq('user_id', owner.uid).eq('status', 'active');
                    if (!a.error && a.data.length === 1) row = a.data[0];
                    return row !== null;
                }, { timeout: 20_000 }).toBe(true);
                const take = row as unknown as { id: string; created_at: string };
                const serverAdmittedAtMs = Date.parse(take.created_at);
                await page.waitForTimeout(7000); // past the minimum take length and past the admission-time expiry floor
                return { recording: await visible(page, 'recorder-stop'), takeKey: take.id, tick: Date.now(), serverAdmittedAtMs };
            },
            observeExpiryReadback: async (expected: string) => {
                const response = await admin.from('user_profiles').select('trial_expires_at').eq('id', owner.uid).maybeSingle();
                return { exactValue: !response.error && Date.parse(response.data?.trial_expires_at ?? '') === Date.parse(expected), tick: Date.now() };
            },
            stopAndObserveSameTake: async (take: string) => {
                let stopTick: number | null = null;
                const coachingScreen = captureCoachingScreen().catch(() => undefined);
                // The click is separately witnessed. A recorder timeout must not prevent the fresh sign-in check.
                await stopBenchmarkRecording(page, suite, 45_000, () => { stopTick = Date.now(); }).catch(() => undefined);
                const confirmed = stopTick === null ? null : await waitForNewPersistedSession(page, null, 30_000);
                const read = await firstTakeSavedExactlyOnce(admin as never, owner.uid, take);
                const saved = await readSavedTake(take);
                const content = saved.data;
                // Nightly audit Dec 23 (#8): present is not enough; the saved word count is the saved transcript's and the saved pace
                // is that count per minute of the speech saved with it, within the product's own rounding. An unread row HOLDs.
                const metrics = saved.error ? { status: 'HOLD' as const, reason: 'saved_unread' }
                    : content ? savedMetricsConsistency(content) : { status: 'FAIL' as const, reason: 'no_completed_row' };
                receipt.row('J1.e: saved transcript and metrics', metrics.status,
                    metrics.status === 'PASS' ? 'exact owned take contains its transcript, and its word count and pace are that transcript\'s'
                        : metrics.status === 'HOLD' ? 'the exact owned take could not be read'
                            : 'exact owned take is missing its transcript or metrics, or they disagree with its transcript', { reason: metrics.reason });
                if (read.thisTakeCompleted === true) observedTake = take;
                await coachingScreen;
                return { stopTick, settledTick: Date.now(), sameTake: take === confirmed, confirmed: read.proven,
                    completedForTake: read.thisTakeCompleted ? 1 : 0,
                    completedOthers: read.accountCompletedSessions === null ? null :
                        read.accountCompletedSessions - (read.thisTakeCompleted ? 1 : 0) };
            },
            signOutThenSignInFresh: async () => {
                signedInAs[0] = await sessionUid(page).catch(() => null);
                const openWall = paymentWallVerdict(await readWall(page).catch(() => null));
                receipt.row('J1.e: payment wall in the open session', openWall.outcome, openWall.detail);
                await signOutThroughProduct(page);
                await expect.poll(() => sessionUid(page), { timeout: 30_000 }).toBeNull();
                fresh = await browser.newContext({ baseURL: base });
                await parity.attach(fresh);
                const freshPage = await fresh.newPage();
                labelTestVisits(freshPage);
                await applyRwtIdentity(fresh, freshPage, await rwtIdentityFor(browser));
                applyHumanReflex(freshPage, resolveHumanReflexMs());
                tap.attach(freshPage);
                if (!owner.signInOn) throw Error('owner sign-in unavailable');
                await freshPage.goto('/auth/signin');
                await requireApprovedSurface(freshPage, receipt);
                await owner.signInOn(freshPage);
                signedInAs[1] = await sessionUid(freshPage);
                const authenticatedFresh = signedInAs[1] === owner.uid;
                await freshPage.goto('/practice');
                const wall = await readWall(freshPage);
                const accountAccess = await freshPage.getByTestId('trial-payment-wall')
                    .getByRole('link', { name: 'Manage billing' }).isVisible() && wall.deleteOffered;
                const tick = Date.now();
                const anonKey = process.env.SUPABASE_ANON_KEY ?? '';
                const beforeRelease = await servedSha().catch(() => null);
                const plan = authenticatedFresh && beforeRelease === admission.servedSha && anonKey && observedTake
                    ? makeTrialRefusalPlan({ origin: dbOrigin, expectedRelease: admission.servedSha, ownedAccount: owner.uid,
                        saveRequestId: randomUUID(), coachingRequestId: randomUUID(), ownedSavedTake: observedTake })
                    : null;
                if (plan) {
                    const countOwnedTakes = async () => {
                        const r = await admin.from('sessions').select('id', { count: 'exact', head: true }).eq('user_id', owner.uid);
                        return r.error ? null : r.count;
                    };
                    const ownedTakeCountBefore = await countOwnedTakes();
                    if (ownedTakeCountBefore !== null) {
                        // Only the exact expired, run-owned account and its completed take are eligible.
                        const checks = await observeOwnedExpiryRefusals({ page: freshPage, plan, anonKey, appInstance: await admittedInstance(freshPage),
                            saveAuthorized: admission.saveAuthorized, coachingAuthorized: admission.coachingAuthorized });
                        const ownedTakeCountAfter = await countOwnedTakes();
                        // The service role's own read: a 404 refusal counts only beside proof that the take is still there, unreviewed.
                        const afterCoaching = checks.coaching && observedTake ? await Promise.resolve(readSavedTake(observedTake)).catch(() => null) : null;
                        const takeAfter = afterCoaching && !afterCoaching.error ? afterCoaching.data : null;
                        const afterRelease = await servedSha().catch(() => null);
                        const observed = judgeTrialRefusalReceipts({
                            binding: { expectedRelease: admission.servedSha, beforeRelease, afterRelease,
                                ownedIdentityVerified: true, freshSignInVerified: authenticatedFresh },
                            start: checks.start,
                            save: checks.save && { ...checks.save, ownedTakeCountBefore, ownedTakeCountAfter },
                            coaching: checks.coaching && { ...checks.coaching,
                                requestId: plan.coaching.body.diagnostic_request_id,
                                savedTakePresent: Boolean(takeAfter), coachingSaved: takeAfter ? takeAfter.ai_suggestions !== null : null },
                        });
                        receipt.row('J1.e: server refuses new start', observed.start.outcome, observed.start.reason);
                        receipt.row('J1.e: server refuses new save', observed.save.outcome, observed.save.reason);
                        refusalRowsWritten = true;
                        const savedCoaching = Boolean(takeAfter) && takeAfter!.ai_suggestions !== null;
                        const coaching = takeAfter || observed.coaching.outcome === 'FAIL' ? observed.coaching : { outcome: 'HOLD' as const, reason: checks.coaching ? 'coaching-take-unproven' : 'coaching-answer-unobserved' };
                        receipt.row('J1.e: server refuses coaching', savedCoaching ? 'FAIL' : coaching.outcome,
                            savedCoaching ? 'coaching was saved for the expired take' : coaching.reason);
                    }
                }
                // Sam, Dec 24 ruling 4: the run's own saved take at its detail route is behind the wall too (positive: the wall shows
                // there; negative: no "Export PDF", row PDF or detail panel). With no saved take the detail is not observed: HOLD.
                const detailWall = observedTake ? await readSavedDetailWall(freshPage, observedTake).catch(() => null) : null;
                if (detailWall) {
                    await freshPage.goto('/practice').then(() => freshPage.getByTestId('trial-payment-wall').waitFor({ state: 'visible', timeout: 30_000 }))
                        .catch(() => undefined);
                }
                if (wall.wallShown) {
                    await signOutThroughProduct(freshPage);
                    await expect.poll(() => sessionUid(freshPage), { timeout: 30_000 }).toBeNull();
                    receipt.row('J1.e: billing deletion and sign-out available', accountAccess ? 'PASS' : 'FAIL',
                        accountAccess ? 'billing and deletion actions visible; sign-out verified' : 'billing or account deletion action missing');
                }
                return { tick, oldSessionSignedOut: true, authenticatedFresh, wall: withSavedDetail(wall, detailWall) };
            },
            cleanupOnlyOwnedAccount: async () => {
                await closeBrowser();
                return !!owner.email && (await cleanup.settle(FINALIZE_CLEANUP_MS)) === 'deleted';
            },
        });
        receipt.row('J1.e: same take saved after expiry', result.crossing.outcome, result.crossing.reason,
            { observedStatus: trialObservedStatus(result.observed?.crossing?.outcome) });
        receipt.row('J1.e: payment wall after fresh sign-in', result.nextSignIn.outcome, result.nextSignIn.reason,
            { observedStatus: trialObservedStatus(result.observed?.nextSignIn?.outcome) });
        if (!refusalRowsWritten) {
            receipt.row('J1.e: server refuses new start', 'HOLD', 'exact owned session or server observation unavailable');
            receipt.row('J1.e: server refuses new save', 'HOLD', 'exact owned session or server observation unavailable');
        }
    } catch {
        receipt.row('J1.e: observed browser steps', 'HOLD', 'the required browser and owned-account observations did not complete');
    } finally {
        await finish();
    }
});
