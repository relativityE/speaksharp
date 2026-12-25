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
import { readdirSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { Page, TestInfo } from '@playwright/test';
import { expect } from './rwtProductionTest';
import { cleanupRunOwnedAccount } from './runOwnedCleanup';
import {
    AnalyticsTap, RWT_ACCOUNT_PREFIX, RwtReceipt, loadRwtFixture, practiceAgainEvidence, shortStopEvidence, suppressPageSnapshot,
    telemetryClassRows,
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
import { HarnessParityTap, type StartPressBudget } from './rwtHarnessParity';
import { J1C_LEG, J1C_ROW, sessionRowsReader, shortStopRow } from './rwtShortStop';
import { J1D_LEG, J1D_ROWS, J1D_SUITE, j1dCaseAssertions, j1dKnownTakes, j1dVerdicts, readSavedTakeFacts } from './rwtJ1dJourney';
import { runJ1dLeg } from './rwtJ1dLeg';
import { type AfterRecordingImprovement, readAfterRecordingImprovement } from './rwtSessionImprovementShown';

/** J1.c's own receipt (its own suite; J1's `open-mic-first-session` no longer proves J1.c). */
export const J1C_OWN_SUITE = 'short-stop-own-account-j1c';
/** J1.d keeps its suite name: its rows, reason codes and allowlists are unchanged; only the account is now its own. */
export const J1D_OWN_SUITE = J1D_SUITE;
/** Save: Yes, AI coaching: No. No provider request is ever made by either journey. */
export const OWN_ACCOUNT_CONSENT_MODE: ConsentMode = 'save_on';
/** The one fixture row each journey writes before its leg: whether the takes the leg needs were made and saved. */
export const J1C_FIXTURE_ROW = 'J1.c fixture: a normal take saved before the short Stop';
export const J1D_FIXTURE_ROW = 'J1.d fixture: its own three takes saved';
/** J1.d's designed saves on its own account: A, the Practice-again save take B and the review's repeat C (J1 designs four). */
export const J1D_OWN_DESIGNED_SAVES = 3;
/** The journeys' Start presses by design: one cold `mic-download` (or a warm `mic-start`), then J1.c's short-Stop Start. */
export const J1C_START_PRESS_BUDGET: StartPressBudget = { total: 2, perControl: { 'mic-download': 1, 'mic-start': 2 } };
/** J1.d: the first take, the Practice-again save take (`mic-start`) and the review's repeat (`verdict-practice-again`). */
export const J1D_START_PRESS_BUDGET: StartPressBudget = { total: 3, perControl: { 'mic-download': 1, 'mic-start': 2, 'verdict-practice-again': 1 } };
/** The page-close step's own bound (each close is bounded at 15 s inside it), as in the other ordinary journeys. */
const PARITY_CLOSE_STEP_MS = 60_000;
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

interface OwnJourney {
    receipt: RwtReceipt; tap: AnalyticsTap; generations: CoachingGenerationTap; parity: HarnessParityTap;
    cloud: { requests: number }; owner: RunOwner; claimed: boolean; takes: string[];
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
async function firstTake(page: Page, gate: CaptureConsentGate, label: string): Promise<FixtureVerdict & { savedId: string | null }> {
    let recorded: boolean | null = null;
    let stopped = false;
    try {
        await openProductsItem(page, 'open-mic');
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
        await page.waitForTimeout(Math.round(fixture.entry.speechSeconds * 1000) + TAKE_TAIL_MS);
        await stopBenchmarkRecording(page, label, 180_000);
        stopped = true;
        await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
        const savedId = await persistedId(page);
        return { ...firstTakeVerdict({ recorded, stopped, savedId, reason: null }), savedId };
    } catch (error) {
        if (isConsentStop(error)) throw error;
        return { ...firstTakeVerdict({ recorded, stopped, savedId: null, reason: `first-take-${errorClass(error).toLowerCase()}` }), savedId: null };
    }
}

function newJourney(suite: string, page: Page): OwnJourney {
    const j: OwnJourney = { receipt: new RwtReceipt(suite), tap: new AnalyticsTap(), generations: new CoachingGenerationTap(),
        parity: new HarnessParityTap(), cloud: { requests: 0 }, owner: { email: '', uid: '' }, claimed: false, takes: [] };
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
            j.receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop was not reached on its own account (${first.reason})`, { leg: J1C_LEG, reason: first.reason });
            return;
        }
        try {
            const obs = await shortStopEvidence(page, `${J1C_OWN_SUITE}-short-stop`, sessionRowsReader(admin as never, j.owner.uid),
                () => gate.confirm(), j.tap);
            shortStopRow(j.receipt, obs);
        } catch (error) {
            j.receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop did not complete (${errorClass(error)})`, { leg: J1C_LEG });
            if (isConsentStop(error)) throw error;
        }
    } finally {
        await finish();
    }
}

/** J1.d on its own run-owned account and its own three saved takes, then the unchanged J1.d leg on them. */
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
        let again: Awaited<ReturnType<typeof practiceAgainEvidence>> | null = null;
        let takeB: string | null = null;
        let takeC: string | null = null;
        let improvement: AfterRecordingImprovement | null = null;
        if (takeA) {
            j.takes.push(takeA);
            try {
                // The same shared runner J1.b uses: Analytics → Practice again (save take B, past the 5 s minimum) → the review's repeat C.
                again = await practiceAgainEvidence(page, `${J1D_OWN_SUITE}-again`, takeA, 'open_mic', [], undefined,
                    { beforeCapture: () => gate.confirm(), holdRepeatPastSaveMinimum: true });
            } catch (error) {
                if (isConsentStop(error)) throw error;
                again = null;
            }
            takeB = again?.savedSessionId && again.savedSessionId !== takeA ? again.savedSessionId : null;
            if (takeB) j.takes.push(takeB);
            if (again?.stopped && takeB) {
                takeC = await page.waitForFunction(([a, b]) => {
                    const id = document.documentElement.getAttribute('data-session-persisted-id');
                    return document.documentElement.getAttribute('data-session-persisted') === 'true' && id && id !== a && id !== b ? id : null;
                }, [takeA, takeB] as const, { timeout: 60_000 }).then((h) => h.jsonValue() as Promise<string>).catch(() => null);
            }
            if (takeC) {
                j.takes.push(takeC);
                // Finding 51: still on C's own review, one bounded read of its after-recording Session improvement (judged by the leg).
                improvement = await readAfterRecordingImprovement(page as never, { admin: admin as never, takeId: takeC, ownerUid: j.owner.uid }).catch(() => null);
            }
        }
        j.receipt.forbid(...j.takes);
        const fx = j1dFixtureVerdict({ first, saveTakeId: takeB,
            saveTakePersisted: again?.saveTakePersisted ?? null, repeatStopped: again?.stopped === true, repeatTakeId: takeC, againReason: again?.reason ?? null });
        j.receipt.row(J1D_FIXTURE_ROW, fx.status, fx.detail, { leg: J1D_LEG, reason: fx.reason });
        if (fx.status !== 'PASS') { holdAll(fx.reason); return; }
        const origin = (() => { try { return new URL(SUPABASE_URL).origin; } catch { return ''; } })();
        try {
            if (!j.owner.signInOnShownForm || !origin) throw new Error('no sign-in closure or backend origin');
            // The captured pair first (A, then the save take B), as J1 hands J1.d its own; the inventory is exactly the three designed saves.
            const captured = [takeA, takeB].filter((id): id is string => typeof id === 'string' && id.length > 0);
            const known = j1dKnownTakes(captured, await sessionRowsReader(admin as never, j.owner.uid)(), J1D_OWN_DESIGNED_SAVES);
            const savedTakes = await readSavedTakeFacts(admin as never, j.owner.uid, known.takeIds);
            const obs = await runJ1dLeg({ page, backendOrigin: origin, ownerUid: j.owner.uid, takeIds: known.takeIds, knownTakesHold: known.hold,
                signInOnShownForm: j.owner.signInOnShownForm, savedTakes, improvementTakeId: takeC, afterRecordingImprovement: improvement,
                improvementAdmin: admin as never });
            const verdicts = j1dVerdicts(obs);
            for (const a of j1dCaseAssertions(verdicts)) {
                const v = verdicts[a.id.slice(J1D_LEG.length + 1) as keyof typeof verdicts];
                j.receipt.row(a.id, a.result, v.detail, typeof v.reason === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(v.reason) ? { reason: v.reason } : undefined);
            }
        } catch (error) {
            if (!j.receipt.rows.some((r) => r.step.startsWith(`${J1D_LEG}:`))) holdAll(`leg-${errorClass(error).toLowerCase()}`);
        }
    } finally {
        await finish();
    }
}
