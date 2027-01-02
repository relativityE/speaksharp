/**
 * G10/G11 (NOT-RUN-GATES.md, Dec 25; reviewed isolation terms): J1.c and J1.d each run on their OWN run-owned account, in their own
 * nightly job beside J1, so a J1.a stop can no longer leave them unrun.
 *
 * Why these two and not J1.b (the dependency finding, per sub-leg):
 *  - J1.b is "coaching, review, PDF, same-target repeat" OF J1.a's first take: its rows judge that take's coaching and its repeat.
 *    Its own first take would be a second J1.a (and a second Claude-route coaching grant). A true prerequisite: it stays in J1,
 *    and when J1.a leaves no saved take J1.b reads NOT RUN with its reason and the night is INVALID (part 1).
 *  - J1.c ("a short Stop saves nothing") needs a signed-in account with the model ready and a saved take before it. It never read
 *    J1.a's coaching or rows. Independent: its own account, one normal take (the warm model and a saved take before the probe,
 *    as in J1), then the same short-Stop step and oracle (`shortStopEvidence` + `shortStopRow`).
 *  - J1.d ("sign out and return, deep link, history preserved") needs an owner, its in-memory sign-in closure, an exact inventory
 *    of saved takes and, for finding 51, a repeat take read on its own after-recording screen. Independent: its own account and
 *    its own three designed saves (A; the Practice-again save take B; the review's repeat C), made by the same shared runner J1.b
 *    uses (`practiceAgainEvidence`), then the same leg (`runJ1dLeg`, `j1dVerdicts`).
 *
 * Both run with Save: Yes, AI coaching: No (consent mode `save_on`): no coaching or other provider request is made, and the
 * `coaching request budget` row proves it with a maximum of 0. Each writes its own receipt, with its own `run-owned cleanup` row
 * from the one owned deletion of its own account (`finalizeOwnedCleanup`), in the same bounded finalization as every ordinary leg.
 * A fixture step that does not complete is named on the receipt; the leg's own rows are then HOLD with that reason, never a
 * silent pass and never another leg's verdict.
 */
import { type LatestScoredCard, latestScoredAfterShortTake, readLatestScoredInPage, SHORT_TAKE_MS } from './rwtLatestScored';
import { readdirSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { Page, TestInfo } from '@playwright/test';
import { expect } from './rwtProductionTest';
import { cleanupRunOwnedAccount } from './runOwnedCleanup';
import {
    AnalyticsTap, RWT_ACCOUNT_PREFIX, RwtReceipt, loadRwtFixture, practiceAgainEvidence, shortStopEvidence,
    suppressPageSnapshot, telemetryClassRows,
} from './rwtJourney';
import { type RunOwner, prepareRunOwnedAccount } from './rwtDisposableAccount';
import {
    captureConsentGate, coachingMaximumForConsent, settleFixedConsentOnPractice, type CaptureConsentGate, type ChoiceClient,
    type ConsentMode, type ConsentRowRecorder,
} from './rwtPracticeConsent';
import { isRecording, observeCloudStt, persistedId } from './rwtPageState';
import { bindReadbackJourneys } from './rwtOracles';
import { CoachingGenerationTap } from './coachingGenerationTap';
import { coachingRequestBudgetRow } from './rwtCoachingCollector';
import { openProductsItem } from './productsMenu';
import { preparePrivateModelIfPrompted, selectBenchmarkMode, startBenchmarkRecording, stopBenchmarkRecording, waitForPrivateEngineReady } from './benchmark-utils';
import { noCloudVerdict } from './rwtAbandonTakeover';
import { FINALIZE_SETTLE_MS, FinalizationSteps, OwnedCleanup, aliveReceipt, finalizeOwnedCleanup, JourneyFinalizer, armWatchdog, watchProfileFor } from './rwtWatchdog';
import { HarnessParityTap, probeSaveIsolationRow, type StartPressBudget, type TakeSaveExpectation } from './rwtHarnessParity';
import { endAtCheckpoint, leaseGoneForCheckpoint, stopAtCheckpoint } from './rwtCheckpointStop';
import { J1C_LEG, J1C_ROW, type SessionRow, sessionRowsReader, shortStopRow, shortStopTakeOf } from './rwtShortStop';
import { J1D_LEG, J1D_ROWS, J1D_SUITE, j1dCaseAssertions, j1dKnownTakes, j1dVerdicts, readSavedTakeFacts } from './rwtJ1dJourney';
import { runJ1dLeg } from './rwtJ1dLeg';
import { REPEAT_CHANGE_ROOT, readRepeatChange, type RepeatChangeRead } from './rwtRepeatChange';
import { type AfterRecordingImprovement, readAfterRecordingImprovement } from './rwtSessionImprovementShown';
import { REPEAT_HOLD_MAX_MS } from './rwtSaveHold';

/** J1.c's own receipt (its own suite; J1's `open-mic-first-session` no longer proves J1.c). */
export const J1C_OWN_SUITE = 'short-stop-own-account-j1c';
/** J1.d keeps its suite name: its rows, reason codes and allowlists are unchanged; only the account is now its own. */
export const J1D_OWN_SUITE = J1D_SUITE;
/** Save: Yes, AI coaching: No. No provider request is ever made by either journey. */
export const OWN_ACCOUNT_CONSENT_MODE: ConsentMode = 'save_on';
/** The one fixture row each journey writes before its leg: whether the takes the leg needs were made and saved. */
export const J1C_FIXTURE_ROW = 'J1.c fixture: a normal take saved before the short Stop';
export const J1D_FIXTURE_ROW = 'J1.d fixture: its own three takes saved';
/**
 * J1.d's designed saves on its own account: A, a second normal take D, the Practice-again save take B and the review's repeat
 * C, in that order, each comparison-eligible. Four takes give the
 * Progress averages and the improvement score earlier sessions to read. D is recorded right after A, so B and C stay
 * the two newest: Recent sessions, Compare, the repeat rows and C's Session improvement read the same takes as with three.
 */
export const J1D_OWN_DESIGNED_SAVES = 4;
/** The journeys' Start presses by design: one cold `mic-download` (or a warm `mic-start`), then J1.c's short-Stop Start. */
export const J1C_START_PRESS_BUDGET: StartPressBudget = { total: 2, perControl: { 'mic-download': 1, 'mic-start': 2 } };
/**
 * J1.d: the first take A (`mic-download` cold, else `mic-start`), the second normal take D (`mic-start`), the Practice-again save
 * take B (`mic-start`), the review's repeat C (`verdict-practice-again`) and last the short take (`mic-start`).
 */
export const J1D_START_PRESS_BUDGET: StartPressBudget = { total: 5, perControl: { 'mic-download': 1, 'mic-start': 4, 'verdict-practice-again': 1 } };
/**
 * G10 (Dec 25; no test is watered down and no assertion weakened): the rows J1.c and J1.d were required to show while
 * they ran in J1 (catalog AHT-01 `owner-bound`, `start-press-budget`, `no-cloud-stt`, `owned-pages-closed` and the four
 * `invariant:*` rows; on J1.c also AHT-01 `probe-save-isolation`) are recorded here, on each leg's own receipt, by the same
 * writers J1 uses (HarnessParityTap's three rows, `probeSaveIsolationRow`), plus `owner bound` below, and stay required
 * (coaching-row-allowlist.cjs J1C_OWN, J1D_OWN).
 */
export const OWNER_BOUND_ROW = 'owner bound';
export const PROBE_ISOLATION_ROW = 'probe saves isolated';
/** J1.c's designed takes for probe-save-isolation: its normal first take (saved, captured), then the short Stop (a no-save probe). */
export const J1C_DESIGNED_TAKES = 2;
export const J1C_DESIGNED_SAVES: readonly TakeSaveExpectation[] = Object.freeze(['saved', 'probe'] as const);

type RowVerdict = 'PASS' | 'FAIL' | 'HOLD';
/**
 * owner-bound on a run-owned account (the J8 receipt mapping's ACCOUNT evidence, `run-owned signup` + `canary claim in fresh
 * login`, plus the saved takes themselves): PASS only when the account is this run's own fresh account with the canary claim in
 * its login AND every take this journey saved is read back under that owner's id. FAIL when the claim or signup failed, or a
 * saved take is not this owner's on a successful read. Anything unread or not reached is HOLD with a closed reason.
 */
export function ownerBoundVerdict(o: { signup: string | null; canaryClaim: string | null; ownerUid: string; takes: readonly string[];
    ownerRows: readonly SessionRow[] | null }): { status: RowVerdict; reason: string; detail: string } {
    if (o.signup === 'FAIL' || o.canaryClaim === 'FAIL') return { status: 'FAIL', reason: 'account-not-run-owned', detail: 'the run-owned signup or the canary claim in its fresh login failed' };
    if (o.signup !== 'PASS' || o.canaryClaim !== 'PASS' || !o.ownerUid) return { status: 'HOLD', reason: 'owner-unproven', detail: 'the run-owned signup and its canary claim were not both proven' };
    if (o.takes.length === 0) return { status: 'HOLD', reason: 'no-saved-take', detail: 'the journey saved no take, so no take can be shown to be this owner\'s' };
    if (o.ownerRows === null) return { status: 'HOLD', reason: 'owner-rows-unread', detail: 'the owner\'s session rows could not be read' };
    const missing = o.takes.filter((id) => !o.ownerRows!.some((r) => r.id === id)).length;
    return missing === 0
        ? { status: 'PASS', reason: 'saved-takes-owner-bound', detail: 'every take this journey saved is read back under its own run-owned account' }
        : { status: 'FAIL', reason: 'saved-take-not-owners', detail: 'a take this journey saved is not read back under its own run-owned account' };
}

/**
 * owner-bound for a journey that signs in again: the saved take is this owner's (`ownerBoundVerdict`), and every browser the journey
 * used was signed in as exactly that account. `signedInAs` is the account id each browser held, null when it was not read. Another
 * account in any browser is a FAIL; an unread one HOLDs.
 */
export function signedInOwnerBoundVerdict(o: Parameters<typeof ownerBoundVerdict>[0] & { signedInAs: readonly (string | null)[] }): ReturnType<typeof ownerBoundVerdict> {
    const saved = ownerBoundVerdict(o);
    if (saved.status === 'FAIL') return saved;
    if (o.ownerUid && o.signedInAs.some((uid) => uid !== null && uid !== o.ownerUid)) {
        return { status: 'FAIL', reason: 'browser-not-owner', detail: 'a browser of this journey was signed in to another account' };
    }
    if (saved.status !== 'PASS') return saved;
    return o.signedInAs.length > 0 && o.signedInAs.every((uid) => uid === o.ownerUid) ? saved
        : { status: 'HOLD', reason: 'browser-owner-unread', detail: 'which account a browser of this journey was signed in to was not read' };
}

/** What J1.c's finalization judges probe-save-isolation on: its captured first take, or why the probe pair was not reached. */
export type J1cProbe = { captured: string } | { hold: string };
/** The probe-save-isolation input from what J1.c observed: the pair exists only when the first take saved and the short Stop was a probe. */
export function j1cProbeOf(firstSavedId: string | null, shortStop: ReturnType<typeof shortStopTakeOf> | 'not-reached'): J1cProbe {
    if (!firstSavedId) return { hold: 'J1.c\'s first take did not save, so its probe pair was not reached' };
    if (shortStop === 'probe') return { captured: firstSavedId };
    return { hold: shortStop === 'not-started' || shortStop === 'not-reached' ? 'J1.c\'s short Stop was not reached, so its probe pair is incomplete'
        : 'J1.c\'s short Stop was not exercised, so whether its take may save is unknown' };
}

/** The page-close step's own bound (each close is bounded at 15 s inside it), as in the other ordinary journeys. */
const PARITY_CLOSE_STEP_MS = 60_000;
/** G10: each of the two owner reads in finalization (probe isolation, owner bound): one sessions read (10 s bound) plus margin. */
const OWNER_READ_STEP_MS = 20_000;
/** The first take records the fixture's speech plus this margin before its Stop (as rwtAdverseJourney's recovery take). */
const TAKE_TAIL_MS = 4_000;

export type FixtureVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * The first take's fixture verdict, from what the step observed. FAIL only when the product itself failed the person (a take that
 * recorded and was stopped did not save); anything the step could not reach or read is HOLD with a closed reason.
 */
export function firstTakeVerdict(o: { recorded: boolean | null; stopped: boolean; savedId: string | null; reason: string | null }): FixtureVerdict {
    if (o.savedId) return { status: 'PASS', reason: 'first-take-saved', detail: 'a normal take recorded, stopped and saved on this run-owned account' };
    if (o.recorded === true && o.stopped) return { status: 'FAIL', reason: 'first-take-not-saved', detail: 'the take recorded and was stopped, but the page never confirmed its save' };
    return { status: 'HOLD', reason: o.reason ?? 'first-take-not-reached', detail: 'the first take did not reach a stop, so nothing it saved can be judged' };
}

/**
 * J1.d's fixture verdict over its three designed saves. The Practice-again pass is the same shared runner J1.b uses; its own rows
 * judge it, so this verdict only decides whether J1.d has the inventory its leg needs.
 */
export function j1dFixtureVerdict(o: { first: FixtureVerdict; saveTakeId: string | null; saveTakePersisted: boolean | null;
    repeatStopped: boolean; repeatTakeId: string | null; againReason: string | null }): FixtureVerdict {
    if (o.first.status !== 'PASS') return o.first;
    if (o.saveTakePersisted === false) return { status: 'FAIL', reason: 'save-take-not-saved', detail: 'the Practice-again save take stopped past the save minimum but did not save' };
    if (!o.saveTakeId) return { status: 'HOLD', reason: o.againReason ? 'practice-again-not-reached' : 'save-take-unread', detail: 'the Practice-again save take was not reached or its id was not read' };
    if (!o.repeatStopped) return { status: 'HOLD', reason: 'repeat-not-reached', detail: "the review's repeat did not record and stop" };
    if (!o.repeatTakeId) return { status: 'HOLD', reason: 'repeat-take-unread', detail: "the review's repeat stopped, but its saved id was not read" };
    return { status: 'PASS', reason: 'three-takes-saved', detail: 'three distinct takes saved on this run-owned account' };
}

/**
 * When J1.d's leg was not reached on its own account, every one of its rows is HOLD naming the fixture's reason: the receipt is
 * still written whole (the leg ran and its account is cleaned up), and no row reads PASS.
 */
export function j1dRowsNotReached(reason: string): Array<{ step: string; verdict: 'HOLD'; detail: string; evidence: { reason: string } }> {
    const code = /^[a-z][a-z0-9-]{0,63}$/.test(reason) ? reason : 'fixture-not-complete';
    return J1D_ROWS.map((row) => ({ step: `${J1D_LEG}:${row}`, verdict: 'HOLD' as const,
        detail: `the J1.d leg was not reached on its own account (${code})`, evidence: { reason: code } }));
}

/** Only the error class leaves a step: a Playwright message can carry ids or addresses. */
const errorClass = (error: unknown): string => (error instanceof Error && /^[A-Za-z]{1,40}Error$/.test(error.name) ? error.name : 'Error');
const isConsentStop = (error: unknown) => error instanceof Error && error.message.startsWith('HOLD practice consent:');

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = SUPABASE_URL && SERVICE_ROLE
    ? createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;
/** The same Open Mic recording J1 speaks (synthetic, pinned). */
export const fixture = loadRwtFixture('open_mic_tts');

/** One finalization per journey, run by the body's `finally` and by the suite's `afterEach` after a timeout (as every RWT journey). */
export const finalizer = new JourneyFinalizer();

/** The longest a selected stop waits for the owner's recording lease to be gone: the lease's own 15 s life and 10 s of margin. */
const CHECKPOINT_LEASE_MS = 25_000;

interface OwnJourney {
    receipt: RwtReceipt; tap: AnalyticsTap; generations: CoachingGenerationTap; parity: HarnessParityTap;
    cloud: { requests: number }; owner: RunOwner; claimed: boolean; takes: string[];
    /** J1.c only: the probe pair probe-save-isolation judges (null on J1.d, which has no designed probe). */
    probe: J1cProbe | null;
}

/**
 * The one finalization both journeys share (one definition, so its declared bound is counted once): every step bounded and
 * isolated, the owned deletion exactly once and its own `run-owned cleanup` row, then the receipt.
 */
function finalizeOwnJourney(j: OwnJourney, testInfo: TestInfo, budget: StartPressBudget, watch: ReturnType<typeof armWatchdog>): () => Promise<void> {
    return finalizer.once(async () => {
        const steps = new FinalizationSteps();
        await steps.step('telemetry settle', () => j.tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
        await steps.step('watchdog', () => watch.record(j.receipt));
        await steps.step('no cloud row', () => {
            const v = noCloudVerdict(j.cloud.requests);
            j.receipt.row('no Cloud STT request', v.status, v.detail, { cloudRequests: j.cloud.requests });
        });
        await steps.step('coaching settle', () => j.generations.settle(), FINALIZE_SETTLE_MS);
        // Save: Yes, AI coaching: No — the ceiling follows the consent, so any coaching request this journey sends FAILs.
        await steps.step('coaching budget', () => coachingRequestBudgetRow(j.receipt, j.generations,
            { maximum: coachingMaximumForConsent(OWN_ACCOUNT_CONSENT_MODE, 0), oneRequestPerSession: j.takes }));
        await steps.step('harness parity counts', (alive) => {
            j.parity.noCloudSttRow(aliveReceipt(j.receipt, alive));
            j.parity.startPressRow(aliveReceipt(j.receipt, alive), budget);
        });
        await steps.step('owned pages closed', (alive) => j.parity.ownedPagesClosedRow(aliveReceipt(j.receipt, alive)), PARITY_CLOSE_STEP_MS);
        // G10: probe-save-isolation (J1.c) and owner-bound, after every owned page closed (no write can still land) and before the
        // owned deletion (both read the owner's sessions), as J1 orders its own isolation read.
        const probe = j.probe;
        if (probe) {
            await steps.step('probe saves isolated', async (alive) => {
                const sink = aliveReceipt(j.receipt, alive);
                if (!admin) sink.row(PROBE_ISOLATION_ROW, 'HOLD', 'no server read is available in this run');
                else if ('hold' in probe) sink.row(PROBE_ISOLATION_ROW, 'HOLD', probe.hold);
                else await probeSaveIsolationRow(sink, admin as never, j.owner.uid, [probe.captured], j.parity.takeBindings(), j.parity.leaseIds,
                    J1C_DESIGNED_TAKES, J1C_DESIGNED_SAVES);
            }, OWNER_READ_STEP_MS);
        }
        await steps.step('owner bound', async (alive) => {
            const verdictOf = (step: string) => j.receipt.rows.find((r) => r.step === step)?.verdict ?? null;
            const v = ownerBoundVerdict({ signup: verdictOf('run-owned signup'), canaryClaim: verdictOf('canary claim in fresh login'),
                ownerUid: j.owner.uid, takes: j.takes, ownerRows: j.takes.length ? await sessionRowsReader(admin as never, j.owner.uid)() : null });
            aliveReceipt(j.receipt, alive).row(OWNER_BOUND_ROW, v.status, v.detail, { reason: v.reason, savedTakes: j.takes.length });
        }, OWNER_READ_STEP_MS);
        // A signup that died before its uid was read is still found by its created email. ONE owned deletion; its own settlement
        // decides this journey's `run-owned cleanup` row (#1662 review), exactly as the other ordinary journeys.
        if (j.owner.uid || j.owner.email) {
            await finalizeOwnedCleanup(steps, j.receipt, new OwnedCleanup(() => cleanupRunOwnedAccount({
                admin: admin as never, capturedUid: j.owner.uid, createdEmail: j.owner.email, runOwnedPrefix: RWT_ACCOUNT_PREFIX,
                stoppedTakes: { writersClosedAt: () => j.parity.ownedPagesClosedAt, unsettledSaves: () => j.parity.unsettledSaves } })));
        }
        await steps.step('telemetry rows', () => telemetryClassRows(j.receipt, j.tap, j.claimed, false));
        steps.report(j.receipt);
        j.receipt.write(testInfo, bindReadbackJourneys(j.tap.events, { recording: [], feedback: false }), j.tap.trafficTypes());
    });
}

/** Sign up, answer the first Practice prompt with Save: Yes, AI coaching: No, and arm the per-press consent readback. */
async function prepareOwnJourney(page: Page, j: OwnJourney, label: string): Promise<CaptureConsentGate | null> {
    await j.parity.attach(page.context());
    j.claimed = await prepareRunOwnedAccount(page, j.receipt, j.owner, label, admin, SERVICE_ROLE);
    if (!j.claimed) return null;
    j.receipt.forbid(j.owner.uid);
    await page.goto('/practice');
    const migrationFiles = (() => { try { return readdirSync(resolvePath(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })();
    const client = admin as unknown as ChoiceClient;
    const record: ConsentRowRecorder = (status, detail, evidence) => j.receipt.row('practice privacy choice', status, detail, evidence);
    const consent = await settleFixedConsentOnPractice({ page, client, ownerId: j.owner.uid, migrationFiles, mode: OWN_ACCOUNT_CONSENT_MODE, record });
    return captureConsentGate({ consent, client, ownerId: j.owner.uid, mode: OWN_ACCOUNT_CONSENT_MODE, record });
}

/**
 * The first take on the journey's own account: Products → Open Mic, the cold model through the page's own control (the consent
 * readback inside each capture press), the fixture's speech, Stop, and the page's own save confirmation.
 */
/**
 * A normal saved take. By default the journey's first: Open Mic from the Products menu, recorded for the fixture's speech. J1.d's
 * second normal take D passes `open` (a fresh /session page), `recordMs` (the comparable window) and `earlier` (the ids already
 * saved), so only an id that is new to the journey is read as its save.
 */
async function firstTake(page: Page, gate: CaptureConsentGate, label: string,
    o: { open?: () => Promise<void>; recordMs?: number; earlier?: readonly string[] } = {}): Promise<FixtureVerdict & { savedId: string | null }> {
    let recorded: boolean | null = null;
    let stopped = false;
    const earlier = o.earlier ?? [];
    try {
        if (o.open) await o.open();
        else await openProductsItem(page, 'open-mic');
        await page.waitForURL(/\/session/, { timeout: 45_000 });
        await selectBenchmarkMode(page, 'private');
        const setup = await preparePrivateModelIfPrompted(page, 900_000, { beforeClick: () => gate.confirm() });
        if (!setup.recordingAlreadyStarted) {
            await waitForPrivateEngineReady(page, 600_000);
            await startBenchmarkRecording(page, label, undefined, { beforeClick: () => gate.confirm() });
        }
        gate.recordPass();
        recorded = await isRecording(page, 600_000);
        if (!recorded) return { ...firstTakeVerdict({ recorded, stopped, savedId: null, reason: 'first-take-did-not-record' }), savedId: null };
        await page.waitForTimeout(o.recordMs ?? Math.round(fixture.entry.speechSeconds * 1000) + TAKE_TAIL_MS);
        await stopBenchmarkRecording(page, label, 180_000);
        stopped = true;
        if (earlier.length > 0) {
            await page.waitForFunction((known) => {
                const id = document.documentElement.getAttribute('data-session-persisted-id');
                return document.documentElement.getAttribute('data-session-persisted') === 'true' && !!id && !known.includes(id);
            }, [...earlier], { timeout: 180_000 }).catch(() => undefined);
        } else {
            await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
        }
        const savedId = newSavedId(await persistedId(page), earlier);
        return { ...firstTakeVerdict({ recorded, stopped, savedId, reason: null }), savedId };
    } catch (error) {
        if (isConsentStop(error)) throw error;
        return { ...firstTakeVerdict({ recorded, stopped, savedId: null, reason: `first-take-${errorClass(error).toLowerCase()}` }), savedId: null };
    }
}

function newJourney(suite: string, page: Page): OwnJourney {
    const j: OwnJourney = { receipt: new RwtReceipt(suite), tap: new AnalyticsTap(), generations: new CoachingGenerationTap(),
        parity: new HarnessParityTap(), cloud: { requests: 0 }, owner: { email: '', uid: '' }, claimed: false, takes: [],
        probe: suite === J1C_OWN_SUITE ? { hold: 'J1.c\'s first take was not reached, so its probe pair was not reached' } : null };
    j.tap.attach(page); j.generations.attach(page); observeCloudStt(page, j.cloud);
    return j;
}

/** J1.c on its own run-owned account: one normal take, then the short Stop, judged by the nightly oracle (`shortStopRow`). */
export async function runJ1cOwnAccount(page: Page, testInfo: TestInfo): Promise<void> {
    const j = newJourney(J1C_OWN_SUITE, page);
    const watch = armWatchdog({ page, tap: j.tap, profile: watchProfileFor(J1C_OWN_SUITE), label: J1C_OWN_SUITE });
    const finish = finalizeOwnJourney(j, testInfo, J1C_START_PRESS_BUDGET, watch);
    try {
        await suppressPageSnapshot(testInfo);
        const gate = await prepareOwnJourney(page, j, 'j1c-own');
        if (!gate) return;
        const first = await firstTake(page, gate, `${J1C_OWN_SUITE}-first`);
        if (first.savedId) j.takes.push(first.savedId);
        j.receipt.row(J1C_FIXTURE_ROW, first.status, first.detail, { leg: J1C_LEG, reason: first.reason });
        if (first.status !== 'PASS') {
            j.probe = j1cProbeOf(null, 'not-reached');
            j.receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop was not reached on its own account (${first.reason})`, { leg: J1C_LEG, reason: first.reason });
            return;
        }
        // A selected nightly may end here (J1.c), with the take saved and the server holding no lease for the owner. The probe pair stays unproven.
        if (await leaseGoneForCheckpoint(admin as never, j.owner.uid, CHECKPOINT_LEASE_MS)) {
            j.probe = j1cProbeOf(first.savedId, 'not-reached');
            stopAtCheckpoint(j.receipt, 'the short Stop');
        }
        try {
            const obs = await shortStopEvidence(page, `${J1C_OWN_SUITE}-short-stop`, sessionRowsReader(admin as never, j.owner.uid),
                () => gate.confirm(), j.tap);
            j.probe = j1cProbeOf(first.savedId, shortStopTakeOf(obs));
            shortStopRow(j.receipt, obs);
        } catch (error) {
            j.probe = j1cProbeOf(first.savedId, 'unknown');
            j.receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop did not complete (${errorClass(error)})`, { leg: J1C_LEG });
            if (isConsentStop(error)) throw error;
        }
    } catch (error) {
        endAtCheckpoint(error);
    } finally {
        await finish();
    }
}

/**
 * J1.d's Practice-again options: the takes it makes must be comparison-eligible, as J1's were when J1.d read them there, not
 * merely long enough to save. Progress eligibility is >= 30 s and >= 75 words (buildProgressEvaluation.ts), and the shared
 * runner's defaults (a 7 s save take B, and a repeat C stopped just past the 5 s save minimum) sit below it by construction, so
 * `repeat-page-shows-saved-target-no-clarity` would HOLD `no_stored_comparison` on a correct product. So B records a full loop
 * of the device's audio, and so does C: its own recording cap is J1D_SAVE_TAKE_MS (the runner's `repeatHoldMaxMs`, the same
 * C-only cap J1's repeat uses, J1_REPEAT_HOLD_MAX_MS), and it keeps recording until 60 s after it started. The save take's claim
 * window (`closesAt`, 45 s) is unchanged. A 45 s C held only >= 29.9 s of speech at the worst loop phase (about 84 scripted
 * words), within recognition loss of the 75-word gate, so a correct product could resolve its attempt `not_comparable`.
 * Sizing (scripted words, before any recognition loss): open_mic_tts.wav loops every 60.65 s (45.6 s speech + 15.1 s silence,
 * 129 words; rwtJourney.ts OPEN_MIC_COMPARABLE_SAVE_TAKE_MS). A 60 s window misses at most 15.1 s of speech at any loop phase,
 * so B holds >= 44.9 s of it (about 127 words); J1's 42 s holds only >= 26.9 s (about 76), too close to the 75-word gate.
 */
export const J1D_SAVE_TAKE_MS = 60_000;
export function j1dPracticeAgainOptions(confirm: () => Promise<void>, sleep: (ms: number) => Promise<void>, now: () => number = Date.now) {
    return {
        beforeCapture: confirm, holdRepeatPastSaveMinimum: true, saveTakeMs: J1D_SAVE_TAKE_MS, repeatHoldMaxMs: J1D_SAVE_TAKE_MS,
        // `closesAt` is the repeat's start plus REPEAT_HOLD_MAX_MS; C records a full loop from that same start.
        duringRepeatHold: async ({ closesAt }: { closesAt: number }) => {
            const left = closesAt - REPEAT_HOLD_MAX_MS + J1D_SAVE_TAKE_MS - now(); if (left > 0) await sleep(left);
        },
    };
}

/** A saved id the journey has not seen before: an id already read for an earlier take is never taken for a later one. */
export function newSavedId(id: string | null | undefined, earlier: readonly string[]): string | null {
    return typeof id === 'string' && id.length > 0 && !earlier.includes(id) ? id : null;
}

/**
 * The inventory the leg runs on (#2315 review): exactly J1D_OWN_DESIGNED_SAVES distinct ids the journey itself read as saved,
 * each among the owner's saved takes, and nothing else. null when it holds; otherwise a closed hold reason that names no id.
 */
export function j1dOwnInventoryHold(known: { takeIds: readonly string[]; hold: string | null }, journey: ReadonlyArray<string | null>): string | null {
    if (known.hold) return known.hold;
    const mine = journey.filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (mine.length !== J1D_OWN_DESIGNED_SAVES || new Set(mine).size !== mine.length) {
        return `the journey read ${new Set(mine).size} distinct saved take(s), not its ${J1D_OWN_DESIGNED_SAVES} designed saves`;
    }
    if (known.takeIds.length !== J1D_OWN_DESIGNED_SAVES || !mine.every((id) => known.takeIds.includes(id))) {
        return "the owner's saved takes are not exactly the journey's own designed saves";
    }
    return null;
}

/** Progress's Session improvement card once it says whose score it shows, or as it is when the wait ends. */
async function latestScoredOnProgress(page: Page): Promise<LatestScoredCard | null> {
    await page.goto('/progress').catch(() => undefined);
    let card: LatestScoredCard | null = null;
    for (const until = Date.now() + 45_000; Date.now() < until && !card?.note; await page.waitForTimeout(500)) {
        card = await page.evaluate(readLatestScoredInPage, undefined).catch(() => null);
    }
    return card;
}

/** J1.d on its own run-owned account and its own four saved takes, then the unchanged J1.d leg on them. */
export async function runJ1dOwnAccount(page: Page, testInfo: TestInfo): Promise<void> {
    const j = newJourney(J1D_OWN_SUITE, page);
    const watch = armWatchdog({ page, tap: j.tap, profile: watchProfileFor(J1D_OWN_SUITE), label: J1D_OWN_SUITE });
    const finish = finalizeOwnJourney(j, testInfo, J1D_START_PRESS_BUDGET, watch);
    const holdAll = (reason: string) => { for (const r of j1dRowsNotReached(reason)) j.receipt.row(r.step, r.verdict, r.detail, r.evidence); };
    try {
        await suppressPageSnapshot(testInfo);
        const gate = await prepareOwnJourney(page, j, 'j1d-own');
        if (!gate) return;
        const first = await firstTake(page, gate, `${J1D_OWN_SUITE}-first`);
        const takeA = first.savedId;
        let takeD: string | null = null;
        let again: Awaited<ReturnType<typeof practiceAgainEvidence>> | null = null;
        let takeB: string | null = null;
        let takeC: string | null = null;
        let improvement: AfterRecordingImprovement | null = null;
        let changeB: RepeatChangeRead | null = null;
        let changeC: RepeatChangeRead | null = null;
        if (takeA) {
            j.takes.push(takeA);
            // The second normal take D, right after A (a fresh session page, the comparable window), so the account holds the four
            // saves the leg's weekly goal needs while B and C stay its two newest. A D that did not save holds the leg's rows below
            // (the inventory), never stops B and C.
            takeD = (await firstTake(page, gate, `${J1D_OWN_SUITE}-second`,
                { open: async () => { await page.goto('/session'); }, recordMs: J1D_SAVE_TAKE_MS, earlier: [takeA] })).savedId;
            if (takeD) j.takes.push(takeD);
            try {
                // The same shared runner J1.b uses: Analytics → Practice again (save take B) → the review's repeat C, both comparison-eligible.
                again = await practiceAgainEvidence(page, `${J1D_OWN_SUITE}-again`, takeA, 'open_mic', [], undefined,
                    { ...j1dPracticeAgainOptions(() => gate.confirm(), (ms) => page.waitForTimeout(ms)),
                        // Still on B's own review, before its button starts C.
                        beforeRepeatPress: async () => { changeB = await readRepeatChange(page as never, REPEAT_CHANGE_ROOT.after); } });
            } catch (error) {
                if (isConsentStop(error)) throw error;
                again = null;
            }
            takeB = newSavedId(again?.savedSessionId, j.takes);
            if (takeB) j.takes.push(takeB);
            if (again?.stopped && takeB) {
                const earlier = [...j.takes];
                takeC = newSavedId(await page.waitForFunction((known) => {
                    const id = document.documentElement.getAttribute('data-session-persisted-id');
                    return document.documentElement.getAttribute('data-session-persisted') === 'true' && id && !known.includes(id) ? id : null;
                }, earlier, { timeout: 60_000 }).then((h) => h.jsonValue() as Promise<string>).catch(() => null), earlier);
            }
            if (takeC) {
                j.takes.push(takeC);
                // Finding 51: still on C's own review, one bounded read of its after-recording Session improvement (judged by the leg).
                improvement = await readAfterRecordingImprovement(page as never, { admin: admin as never, takeId: takeC, ownerUid: j.owner.uid }).catch(() => null);
                changeC = await readRepeatChange(page as never, REPEAT_CHANGE_ROOT.after);
            }
        }
        j.receipt.forbid(...j.takes);
        const fx = j1dFixtureVerdict({ first, saveTakeId: takeB,
            saveTakePersisted: again?.saveTakePersisted ?? null, repeatStopped: again?.stopped === true, repeatTakeId: takeC, againReason: again?.reason ?? null });
        j.receipt.row(J1D_FIXTURE_ROW, fx.status, fx.detail, { leg: J1D_LEG, reason: fx.reason });
        if (fx.status !== 'PASS') { holdAll(fx.reason); return; }
        // A selected nightly may end here (J1.d), with its takes saved and the server holding no lease for the owner, before anything of the leg itself.
        if (await leaseGoneForCheckpoint(admin as never, j.owner.uid, CHECKPOINT_LEASE_MS)) stopAtCheckpoint(j.receipt, 'the return and sign-out leg');
        const origin = (() => { try { return new URL(SUPABASE_URL).origin; } catch { return ''; } })();
        try {
            if (!j.owner.signInOnShownForm || !origin) throw new Error('no sign-in closure or backend origin');
            // The captured pair first (A, then the save take B), as J1 hands J1.d its own; the inventory is exactly the four designed saves.
            const captured = [takeA, takeB].filter((id): id is string => typeof id === 'string' && id.length > 0);
            const known = j1dKnownTakes(captured, await sessionRowsReader(admin as never, j.owner.uid)(), J1D_OWN_DESIGNED_SAVES);
            const knownTakesHold = j1dOwnInventoryHold(known, [takeA, takeD, takeB, takeC]);
            const savedTakes = await readSavedTakeFacts(admin as never, j.owner.uid, known.takeIds);
            const obs = await runJ1dLeg({ page, backendOrigin: origin, ownerUid: j.owner.uid, takeIds: known.takeIds, knownTakesHold,
                signInOnShownForm: j.owner.signInOnShownForm, savedTakes, linkedRepeatTakeId: takeB, linkedRepeatOriginalId: takeA, improvementTakeId: takeC, afterRecordingImprovement: improvement,
                improvementAdmin: admin as never,
                // B repeats A from the saved review; C repeats B from the button under B's own review.
                repeats: takeA && takeB && takeC ? [{ takeId: takeB, originalId: takeA, name: 'from the saved review', afterRecording: changeB },
                    { takeId: takeC, originalId: takeB, name: 'from the review after recording', afterRecording: changeC }] : [] });
            // Last, on the same account: the leg above ends signed out, so sign in again, then one take too short to score and what Progress shows.
            const signIn = j.owner.signInOnShownForm;
            obs.latestScored = await latestScoredAfterShortTake({
                signIn: async () => { await page.goto('/auth/signin'); await signIn(); },
                recordShort: async () => {
                    const shortId = (await firstTake(page, gate, `${J1D_OWN_SUITE}-short`,
                        { open: async () => { await page.goto('/session'); }, recordMs: SHORT_TAKE_MS, earlier: [...j.takes] })).savedId;
                    if (shortId) { j.takes.push(shortId); j.receipt.forbid(shortId); }
                    return shortId;
                },
                readCard: () => latestScoredOnProgress(page),
                want: improvement?.shown?.kind === 'score' ? improvement.shown.label : null, wantTake: takeC,
            });
            const verdicts = j1dVerdicts(obs);
            for (const a of j1dCaseAssertions(verdicts)) {
                const v = verdicts[a.id.slice(J1D_LEG.length + 1) as keyof typeof verdicts];
                j.receipt.row(a.id, a.result, v.detail, typeof v.reason === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(v.reason) ? { reason: v.reason } : undefined);
            }
        } catch (error) {
            if (!j.receipt.rows.some((r) => r.step.startsWith(`${J1D_LEG}:`))) holdAll(`leg-${errorClass(error).toLowerCase()}`);
        }
    } catch (error) {
        endAtCheckpoint(error);
    } finally {
        await finish();
    }
}
