/**
 * RWT two-product journey suites — shared, content-free helpers (PO script 2026-09-24, #1258).
 *
 * The two suites (`rwt-open-mic-first-session`, `rwt-focus-points-session`) and the tiny Products bridge are
 * INDEPENDENT: each signs up its own disposable account, plays its own pinned fixture, writes its own receipt and
 * cleans up its own rows. Nothing here holds state shared between suites.
 *
 * What this module guarantees, so each suite does not have to re-argue it:
 *   - the audio is the manifest's pinned file (sha256 checked) and is labelled synthetic or human;
 *   - telemetry is read from the page's own outgoing PostHog requests for CORRELATION KEYS ONLY (event name,
 *     journey/attempt/boot ids, release, traffic class). A captured event is "sent", never "received": receipt is
 *     proven afterwards by scripts/telemetry-readback-qualification.mts against PostHog;
 *   - the receipt holds verdicts, counts, durations, ids and booleans — never a transcript, coaching text, point
 *     text, feedback text, email or credential.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';
import { expect, type Locator, type Page, type Request, type TestInfo } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COACHING_DEPENDENT_ANALYTICS_ROWS, guardReceiptOutput, humanWorksheet, receiptAcceptance, rowAfterHalt, runScopeMeta, runScopeVerdict, scopedAcceptance, type ReadbackActionBinding, type ReadbackActionStage, type ReceiptRow, type Verdict } from './rwtAcceptance';
import { validateNextActionSignal } from '../../../frontend/src/contracts/nextActionSignal';
import { RWT_BROWSER_IDENTITY_ARGS } from './rwtBrowserIdentity';
import { documentTrackerOf, isPosthogControl } from './rwtDocumentIdentity';
import {
    coachingAttemptsEvidence, coachingFailureReason, coachingParentVerdict, coachingRequestBindingRow, focusExternalDependentRows, providerStatusFrom, takeExchangeEvidence,
    isCoachingUnavailableHeadline, successDependentRow, type CoachingParentVerdict,
} from './coachingExternal';
import { type SaveHold, MIC_LIVE_AFTER_STOP_REASON, REPEAT_HOLD_MAX_MS, REPEAT_NOT_STOPPED_REASON, holdThenStop, repeatStopFailure } from './rwtSaveHold';
import { FOCUS_COACHING_HELPS_ROW, INVENTED_DETAIL_ROWS, coachingPairDigest, evidenceRunId, exchangeProvenance, inventedDetailVerdict, readDetailSources, readReviewEvidence, readTakeTranscript, recordNoAnswerPacket, type FocusCoachingJudgeInput } from './rwtCoachingJudge';
import type { CoachingGenerationTap } from './coachingGenerationTap';
import type { ActionCaptureAttempt, ActionCaptureOutcome } from './rwtOracles';
import {
    AUDIO_ARGS,
    PrivateModelReadinessError,
    confirmBenchmarkStopped,
    expectBenchmarkRecordingStarted,
    startBenchmarkRecording,
    stopBenchmarkRecording,
    type StartActivationOptions,
} from './benchmark-utils';
import { extractUidFromAuthStorage } from './proofAuthority';
import { waitForAppVisibleReady } from '../../e2e/helpers';
import { isProgressRoutePathname } from '../../e2e/canaryLanding';
import {
    acquisitionTimingVerdict, feedbackRetentionVerdict, focusCoachingProvenanceVerdict, runJourneyIds, surfaceReadinessFailures,
    type AcquisitionTiming, type ReadbackPlan, isNewPersistedSession } from './rwtOracles';
import { evaluateThreeRecordingEntitlement } from './entitlementAuthority';
import { readFeedbackUiState, readPracticeActionState, type PracticeActionState } from './rwtStepDiagnostics';
import { activeHumanReflexMs } from './rwtHumanReflex';
import { resolveProductsTrigger } from './productsMenu';
import { WATCHED_FIELDS } from './rwtWatchdog';
import { FOCUS_DECIDED_CONTRACT, focusDecidedFieldsOf, type FocusDecidedFields } from './rwtFocusDecidedEvent';
import { runBindingState, sameRunBinding } from './runBinding';
import {
    SHORT_STOP_SETTLE_MS, ShortStopSaveTap, TERMINAL_RUNTIME_STATES, armShortStopProbe, awaitShortStopSettled, awaitStopUsable, emptyShortStopObservation, readPersistedId, readShortStopProbe, runtimeStateWord,
    sentFrom, sessionSavedSince, shownFacts, stopFacts, type SentEventsView, type SessionRow, type ShortStopObservation,
} from './rwtShortStop';

export const APPROVED_ORIGIN = 'https://speaksharp-public.vercel.app';
/** The disposable-account prefix these suites own; `runOwnedCleanup` refuses any other. */
export const RWT_ACCOUNT_PREFIX = 'rwt-journey-';
/**
 * The exact acknowledgement a dispatch must pass (rc-gates.yml input `rwt_writes_ack`). These suites create and
 * delete a Production account, save sessions, call the coaching function and (Open Mic) file one feedback report.
 * Without this value they refuse before any navigation — an unacknowledged run is a HOLD, never a silent write.
 */
export const RWT_WRITES_ACK_VALUE = 'RWT-DISPOSABLE-ACCOUNT-WRITES';

export { humanWorksheet, receiptAcceptance, type ReceiptRow, type Verdict };
// #1258 (PM 6174134686): the closed coaching failure vocabulary lives with the EXTERNAL classifier, which publishes it.
export { COACHING_FAILURE_REASONS, coachingFailureReason } from './coachingExternal';
import { COACHING_CHARACTER_CEILING, characterCeilingVerdict, omissionClaimVerdict, openPointReferenceVerdict, passOnResponse } from './rwtCoachingConsistency';
import { FOCUS_COACHING_INTEGRITY_ROW, focusCoachingIntegrityVerdict, readCoachingClipInPage } from './rwtFocusCoachingIntegrity';
import { FOCUS_UNDETECTED_PRAISE_ROW, undetectedPraiseVerdict } from './rwtJ3Strengthen';
import { finalRailByEngineVerdict, legendBeforeVerdict } from './rwtRailByEngine';
import { coachingFallbackRow } from './rwtCoachingFallback';
import { expectedLiveFocusNext, expectedLiveFocusWell, expectedReopenedFocus, nextStepShownFor, readShownNext, shownNextAgrees, type ExpectedNext } from './rwtShownNext';

/**
 * #1258 (Codex r4188372882 / r4188372897) — read a failed coaching response's closed reason as a PROMISE the spec
 * awaits before writing the receipt row. A Playwright listener does not await what it returns, so a fire-and-forget
 * parse could still be pending when the row is written, and a named reason would be receipted as null. Never throws:
 * a body that is not JSON (an intermediary's HTML error page) reads 'unrecognized', inside the closed contract.
 */
/**
 * #1258 (Codex r4189408872) — which side of the 8-10-word band the out-of-band phrase(s) fall on, so the receipt text
 * never contradicts its own word counts ("over" for a 3-word phrase did).
 */
export function bandSide(well: number, next: number, min: number, max: number): 'below' | 'above' | 'below and above' {
    const below = well < min || next < min;
    const above = well > max || next > max;
    return below && above ? 'below and above' : below ? 'below' : 'above';
}

export async function readCoachingFailureReason(response: { json(): Promise<unknown> }): Promise<string | null> {
    return (await readCoachingFailureEvidence(response)).reason;
}

/**
 * #1258 (PM 6171519534) — the failed response read ONCE, keeping only allowlisted scalars: the closed reason and the
 * provider's integer HTTP status from `diagnostics.provider_status`. Never throws; an unparseable body is `unrecognized`
 * with no provider status, so it can never prove an external outage.
 */
export async function readCoachingFailureEvidence(response: { json(): Promise<unknown> }): Promise<{ reason: string | null; providerStatus: number | null }> {
    try {
        const body = await response.json();
        return { reason: coachingFailureReason(body), providerStatus: providerStatusFrom(body) };
    } catch {
        return { reason: 'unrecognized', providerStatus: null };
    }
}

/**
 * Receipt-side value for a failure reason whose read did not settle within the bound (PM 6003371116): explicitly
 * UNKNOWN, a HOLD for classification — never `null`, which would claim the response carried no reason.
 */
export const COACHING_REASON_UNKNOWN = 'unknown';

/**
 * Wait for a pending reason read, bounded so a body that never completes cannot hold the receipt. Returns whether the
 * read SETTLED: `false` means the caller must record COACHING_REASON_UNKNOWN, not a confirmed absence.
 */
export async function settleCoachingReason(pending: Promise<unknown> | null | undefined, boundMs = 5_000): Promise<boolean> {
    if (!pending) return true;
    return Promise.race([
        pending.then(() => true, () => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), boundMs)),
    ]);
}

/** #1258 (PO 2026-10-02) — the Edge coaching contract's SOFT word target per phrase: measured, never a failure. */
const COACHING_PHRASE_TARGET_WORDS = 10;
/** #1258 (Codex r4188372867): the target is ABOUT 8-10 words; a shorter phrase is not within it. */
const COACHING_PHRASE_TARGET_MIN_WORDS = 8;

export type FixtureKey = 'open_mic_tts' | 'focus_points_tts' | 'focus_points_partial_tts' | 'focus_points_partial_repeat_tts' | 'open_mic_repeat_tts'
    | 'open_mic_save_fast_tts' | 'open_mic_repeat_slow_tts';

const FIXTURE_DIR = fileURLToPath(new URL('../../fixtures/rwt/', import.meta.url));
const MANIFEST = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'rwt-fixtures.manifest.json'), 'utf8')) as {
    fixtures: Record<string, FixtureEntry>;
};

export interface FixtureEntry {
    file: string;
    sha256: string;
    kind: 'synthetic' | 'human';
    speechSeconds: number;
    trailingSilenceSeconds: number;
    groundTruthFillers?: Record<string, number>;
    topic?: string;
    points?: string[];
    expectedFinal?: string[];
    /** Per point, [start, end] seconds in the audio where it is spoken; null when never spoken. */
    pointAudioWindows?: Array<[number, number] | null>;
    /** The words that make each point in this recording, in point order; null when it is never made. */
    pointSentences?: Array<string | null>;
    knownFixtureLimits?: string[];
}

export interface LoadedFixture { key: string; path: string; entry: FixtureEntry }

const sha256File = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * The pinned fixture, checksum-verified. A PRIVATE human recording (never committed — this repository is public)
 * replaces the synthetic Open Mic file only when BOTH its path and its expected sha256 are supplied; it is then
 * labelled `human` and its filler ground truth is judged count-only (no synthetic annotations).
 */
export function loadRwtFixture(key: FixtureKey): LoadedFixture {
    const entry = MANIFEST.fixtures[key];
    if (!entry) throw new Error(`FIXTURE GATE: no manifest entry for ${key}`);
    const humanPath = key === 'open_mic_tts' ? process.env.RWT_OPEN_MIC_HUMAN_WAV : undefined;
    const humanSha = key === 'open_mic_tts' ? process.env.RWT_OPEN_MIC_HUMAN_SHA256 : undefined;
    if (humanPath || humanSha) {
        if (!humanPath || !/^[0-9a-f]{64}$/.test(humanSha ?? '')) {
            throw new Error('FIXTURE GATE: a human Open Mic fixture needs both RWT_OPEN_MIC_HUMAN_WAV and its sha256');
        }
        const actual = sha256File(humanPath);
        if (actual !== humanSha) throw new Error('FIXTURE GATE: the human Open Mic fixture does not match its pinned sha256');
        return { key: 'open_mic_human', path: humanPath, entry: { ...entry, kind: 'human', knownFixtureLimits: [] } };
    }
    const file = path.join(FIXTURE_DIR, entry.file);
    const actual = sha256File(file);
    if (actual !== entry.sha256) throw new Error(`FIXTURE GATE: ${entry.file} sha256 ${actual} != manifest ${entry.sha256}`);
    return { key, path: file, entry };
}

/**
 * Chromium launch args feeding the fixture to the fake microphone. `webgpu: false` forces the no-WebGPU (WASM)
 * route — GitHub's Linux runners have no GPU, so a WebGPU result can only come from a GPU-capable runner/device
 * and is reported separately, never inferred.
 */
export function rwtLaunchArgs(fixture: LoadedFixture, opts: { webgpu: boolean }): string[] {
    return [
        ...AUDIO_ARGS,
        ...(opts.webgpu ? ['--enable-unsafe-webgpu'] : ['--disable-gpu', '--disable-webgpu']),
        `--use-file-for-fake-audio-capture=${fixture.path}`,
        // #1258: `navigator.webdriver` off, so PostHog's bot filter does not discard the run's telemetry.
        ...RWT_BROWSER_IDENTITY_ARGS,
    ];
}

/** Hard preconditions. Returned as a list so the suite can refuse with every reason at once. */
export function rwtPreconditionFailures(): string[] {
    const failures: string[] = [];
    let origin = '';
    try { origin = new URL(process.env.BASE_URL ?? '').origin; } catch { origin = ''; }
    if (origin !== APPROVED_ORIGIN) failures.push(`ORIGIN GATE: BASE_URL origin must be exactly ${APPROVED_ORIGIN}`);
    const expected = (process.env.EXPECTED_RELEASE_SHA ?? process.env.EXPECT_RELEASE_SHA ?? '').trim();
    if (!/^[0-9a-f]{40}$/.test(expected)) failures.push('SHA GATE: EXPECTED_RELEASE_SHA must be the full 40-character deployed SHA');
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        failures.push('CAPABILITY GATE: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are required for server rows and UID-scoped cleanup');
    }
    if (process.env.RWT_WRITES_ACK !== RWT_WRITES_ACK_VALUE) {
        failures.push('AUTHORIZATION GATE: RWT_WRITES_ACK is not the exact acknowledgement; no Production write is attempted');
    }
    return failures;
}

export const expectedReleaseSha = (): string => (process.env.EXPECTED_RELEASE_SHA ?? process.env.EXPECT_RELEASE_SHA ?? '').trim();

/** The run-owned address, minted BEFORE the form is touched so cleanup can recover the account by exact email. */
export function newDisposableEmail(label: string): string {
    const unique = `${label}-${Date.now()}-${process.env.GITHUB_RUN_ID ?? 'local'}`;
    return `${RWT_ACCOUNT_PREFIX}${unique}@${process.env.LIVE_TEST_EMAIL_DOMAIN || 'example.com'}`;
}

/** The part of a Playwright locator the sign-out helper uses (so it can be exercised offline). */
interface SignOutLocator {
    or(other: SignOutLocator): SignOutLocator;
    first(): SignOutLocator;
    isVisible(): Promise<boolean>;
    waitFor(options: { state: 'visible'; timeout: number }): Promise<void>;
    click(options?: { timeout?: number }): Promise<void>;
}

/**
 * #1601 compatibility (PM 6149152089, P1 r4252374522) — sign out through the product's OWN control on either header:
 * the direct Sign Out button shipped today, or the account menu (#1601) that opens from the signed-in avatar. A visible
 * direct button is used as-is; otherwise the avatar is REQUIRED, opened, and its `nav-sign-out-button` item REQUIRED
 * and clicked. Throws when neither path is present, so a caller can report the failure instead of passing silently.
 */
export async function signOutThroughProduct(page: { getByTestId(id: string): SignOutLocator }, timeoutMs = 30_000): Promise<'direct' | 'menu'> {
    const direct = page.getByTestId('sign-out-button').or(page.getByTestId('nav-sign-out-button')).first();
    const avatar = page.getByTestId('nav-account-avatar');
    await direct.or(avatar).first().waitFor({ state: 'visible', timeout: timeoutMs });
    if (await direct.isVisible()) {
        await direct.click({ timeout: 10_000 });
        return 'direct';
    }
    await avatar.click({ timeout: 10_000 });
    const item = page.getByTestId('nav-sign-out-button');
    await item.waitFor({ state: 'visible', timeout: 10_000 });
    await item.click({ timeout: 10_000 });
    return 'menu';
}

/**
 * J6 (run 50698025460 on d5399fd4): sign out the way a person does. The product's sign-out sends this document's app-instance
 * closes (the direct close, and the SDK close when the lease unmounts); the harness used to leave the document the instant the
 * login was cleared, so neither answer could reach the page. A person reads the signed-out page before choosing Sign in. This
 * waits until no close from this page is in flight for `quietMs`, at most `limitMs`. It never throws and hides nothing: a close
 * still unfinished at the bound stays unanswered in the journey's own strict trace.
 */
type CloseWatchRequest = { url(): string };
type CloseWatchPage = {
    on(event: 'request' | 'requestfinished' | 'requestfailed', fn: (request: CloseWatchRequest) => void): unknown;
    off(event: 'request' | 'requestfinished' | 'requestfailed', fn: (request: CloseWatchRequest) => void): unknown;
};
const SIGN_OUT_CLOSE_PATH = /\/rest\/v1\/rpc\/close_app_instance$/;
export function watchSignOutCloses(page: CloseWatchPage) {
    const inFlight = new Set<CloseWatchRequest>();
    let seen = 0;
    const isClose = (request: CloseWatchRequest) => { try { return SIGN_OUT_CLOSE_PATH.test(new URL(request.url()).pathname); } catch { return false; } };
    const onRequest = (request: CloseWatchRequest) => { if (isClose(request)) { inFlight.add(request); seen += 1; } };
    const onDone = (request: CloseWatchRequest) => { inFlight.delete(request); };
    page.on('request', onRequest);
    page.on('requestfinished', onDone);
    page.on('requestfailed', onDone);
    const dispose = () => {
        page.off('request', onRequest);
        page.off('requestfinished', onDone);
        page.off('requestfailed', onDone);
    };
    return {
        /** Remove the listeners without waiting (the sign-out itself failed). */
        dispose,
        settle: async ({ quietMs = 1_000, limitMs = 10_000, now = Date.now,
            pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }) }: {
            quietMs?: number; limitMs?: number; now?: () => number; pause?: (ms: number) => Promise<void>;
        } = {}): Promise<{ seen: number; unfinished: number; settled: boolean }> => {
            const end = now() + limitMs;
            let quietSince: number | null = null;
            let settled = false;
            try {
                while (now() < end) {
                    if (inFlight.size === 0) {
                        quietSince ??= now();
                        if (now() - quietSince >= quietMs) { settled = true; break; }
                    } else quietSince = null;
                    await pause(50);
                }
            } finally {
                dispose();
            }
            return { seen, unfinished: inFlight.size, settled };
        },
    };
}

/**
 * Fresh disposable signup through the real form. The generated password exists only inside the returned
 * `signInAgain` closure (trace, video and screenshots are off in both suites, so no artifact can hold it); the UID
 * is captured from the session the moment it exists, so cleanup has authority even if a later step fails.
 */
export async function signUpDisposableAccount(page: Page, email: string): Promise<{
    uid: string;
    signupMs: number;
    /** Sign out through the product's own control, then sign back in through the real sign-in form. */
    signOutAndSignIn: () => Promise<{ signinMs: number }>;
    /**
     * #1258 R2 (PM 6207105255): sign THIS account in on another page (an isolated browser context: another device) through
     * the real sign-in form. The password never leaves this closure.
     */
    signInOn: (other: Page) => Promise<void>;
    /**
     * J1.d (Sam 1a, 16 Nov): sign THIS account back in through the real sign-in form the page is ALREADY showing (a protected deep
     * link redirected the signed-out page there), without navigating, so the product's own return-to-deep-link is exercised. The
     * password never leaves this closure. Resolves once the page holds this account's session again.
     */
    signInOnShownForm: () => Promise<void>;
}> {
    const password = `Rwt-${randomBytes(18).toString('base64url')}-9a!`;
    const startedAt = Date.now();
    await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('email-input').fill(email);
    // Random, never derived from anything observable, never logged; the account is deleted at the end of the run.
    await page.getByTestId('password-input').fill(password);
    await page.getByTestId('sign-up-submit').click();
    const readUid = async () => extractUidFromAuthStorage(await page.evaluate(
        () => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })),
    ));
    await expect.poll(readUid, { timeout: 60_000, message: 'signup must produce a session (UID captured for cleanup)' }).toBeTruthy();
    const uid = (await readUid()) ?? '';
    const signupMs = Date.now() - startedAt;
    const signOutAndSignIn = async () => {
        const closes = watchSignOutCloses(page as never);
        try {
            await signOutThroughProduct(page as never);
            await expect.poll(readUid, { timeout: 30_000, message: 'sign-out must clear the session' }).toBeFalsy();
        } catch (error) {
            closes.dispose();
            throw error;
        }
        await closes.settle();
        const signinStarted = Date.now();
        await page.goto('/auth/signin');
        await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
        await page.getByTestId('email-input').fill(email);
        await page.getByTestId('password-input').fill(password);
        await page.getByTestId('sign-in-submit').click();
        await expect.poll(readUid, { timeout: 60_000, message: 'sign-in must produce a session' }).toBe(uid);
        return { signinMs: Date.now() - signinStarted };
    };
    const signInOn = async (other: Page) => {
        const otherUid = async () => extractUidFromAuthStorage(await other.evaluate(
            () => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })),
        ));
        await other.goto('/auth/signin');
        await expect(other.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
        await other.getByTestId('email-input').fill(email);
        await other.getByTestId('password-input').fill(password);
        await other.getByTestId('sign-in-submit').click();
        await expect.poll(otherUid, { timeout: 60_000, message: 'the other device must sign in to the same account' }).toBe(uid);
    };
    const signInOnShownForm = async () => {
        await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
        await page.getByTestId('email-input').fill(email);
        await page.getByTestId('password-input').fill(password);
        await page.getByTestId('sign-in-submit').click();
        await expect.poll(readUid, { timeout: 60_000, message: 'sign-in must restore this account\'s session' }).toBe(uid);
    };
    return { uid, signupMs, signOutAndSignIn, signInOn, signInOnShownForm };
}

/**
 * The separate acknowledgement for the canary claim (rc-gates.yml input `rwt_canary_claim_ack`). PM ruling
 * 2026-09-24 (#1258): automated browser journeys are `canary` traffic (`internal_test` is reserved for a human
 * tester), and setting the claim is its own Production write, authorized separately from the run's other writes.
 */
export const RWT_CANARY_CLAIM_ACK_VALUE = 'RWT-CANARY-CLAIM-RUN-OWNED';
export const canaryClaimAuthorized = (): boolean => process.env.RWT_CANARY_CLAIM_ACK === RWT_CANARY_CLAIM_ACK_VALUE;

/**
 * CONTROLLED TRAFFIC CLASS. The readback qualifies only `canary` or `internal_test` traffic, and a fresh signup is
 * `user`. With the separate acknowledgement, the service role sets the product's own server-issued claim
 * (`app_metadata.canary`, read by AuthProvider — never user-writable metadata) on THIS run's account only, after the
 * UID/email cross-check. It takes effect at the next sign-in. Events sent before it stay `user` and are reported as
 * the signup stage, never as canary. Without the acknowledgement nothing is written and the readback rows HOLD.
 */
/**
 * Review of #2015 (privacy): the evidence-specific claim (`rwt_evidence_run`) is issued ONLY when the run's loaded fixture is a
 * checksum-verified SYNTHETIC recording; a human recording never makes exact-text review evidence. Plain canary telemetry is
 * unchanged for every run.
 */
/** The dispatch's Claude grant id (`rwt_claude_grant` → RWT_CLAUDE_GRANT): a v4 UUID or nothing. */
export function claudeGrantId(env: NodeJS.ProcessEnv = process.env): string | null {
    const value = (env.RWT_CLAUDE_GRANT ?? '').trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value) ? value : null;
}
export async function markRunOwnedAccountCanary(
    admin: { auth: { admin: { getUserById: (id: string) => Promise<{ data: { user: { email?: string | null } | null }; error: { code?: string } | null }>; updateUserById: (id: string, attrs: { app_metadata: Record<string, unknown> }) => Promise<{ error: { code?: string } | null }> } } },
    uid: string,
    email: string,
    evidence: { syntheticFixture?: boolean; claudeJourney?: 'J3.b' | 'J1.b' } = {},
): Promise<boolean> {
    if (!canaryClaimAuthorized()) return false;
    if (!email.startsWith(RWT_ACCOUNT_PREFIX)) throw new Error('refusing to mark an account this run does not own');
    const { data, error } = await admin.auth.admin.getUserById(uid);
    if (error) throw new Error(`UID/email cross-check failed (fail closed): ${error.code ?? 'unknown'}`);
    if ((data.user?.email ?? '').toLowerCase() !== email.toLowerCase()) throw new Error('captured UID does not match the created email (fail closed)');
    // PR 2: the same server-issued claim names THIS run, so the Edge can bind short-lived review evidence to it (and only it).
    const run = evidence.syntheticFixture === true ? evidenceRunId() : null;
    // Claude adapter (Sam on #2018): a synthetic run dispatched with a PO-approved grant id may draw from that grant (and only it),
    // and only as the verified journey slot its caller names (J3.b or J1.b); any other synthetic fixture gets no grant claim.
    const journey = evidence.claudeJourney === 'J3.b' || evidence.claudeJourney === 'J1.b' ? evidence.claudeJourney : null;
    const grant = run && journey ? claudeGrantId() : null;
    const { error: updateError } = await admin.auth.admin.updateUserById(uid, { app_metadata: { canary: true,
        ...(run ? { rwt_evidence_run: run } : {}), ...(grant ? { rwt_claude_grant: grant, rwt_claude_journey: journey } : {}) } });
    if (updateError) throw new Error(`canary claim could not be set (fail closed): ${updateError.code ?? 'unknown'}`);
    return true;
}

/**
 * Telemetry classes, reported separately (PM ruling): the pre-claim signup stage is `user`; the journey after the
 * claim is `canary`. Rows only — the readback of each journey is a workflow step.
 */
/**
 * `qualifies` (#1532 Codex P1 r4121232394): a suite that qualifies no journey (the returning-user navigation suite never
 * claims and declares no stages) writes no canary-class or received rows — they could only ever be HOLD by construction,
 * which would make its receipt permanently INCOMPLETE. Its journeys are still reported by the readback step.
 */
export function telemetryClassRows(receipt: RwtReceipt, tap: AnalyticsTap, claimed: boolean, qualifies = true): { canaryJourneys: string[]; userJourneys: string[] } {
    const canaryJourneys = tap.journeyIds('canary');
    const userJourneys = tap.journeyIds('user');
    // Codex r4199883459: the claim is limited to bodies the browser EXPOSES; Blob beacons are counted, never claimed decoded.
    const decoded = tap.undecodable === 0 && tap.events.length > 0;
    const decodeDetail = tap.undecodable > 0 ? 'at least one exposed analytics body could not be decoded'
        : tap.events.length === 0 ? (tap.eventlessBodies > 0 ? 'analytics bodies decoded but none held an event record'
            : tap.blindBeacons > 0 ? 'no event was decoded; some beacon bodies were not exposed' : 'no analytics event was observed')
            : tap.blindBeacons === 0 ? 'every analytics body decoded'
                : `every exposed analytics body decoded; ${tap.blindBeacons} beacon body(ies) not exposed by the browser (not claimed — the received readback decides)`;
    receipt.row('telemetry decodable', decoded ? 'PASS' : 'FAIL', decodeDetail,
        { events: tap.events.length, undecodable: tap.undecodable, blindBeacons: tap.blindBeacons, eventlessBodies: tap.eventlessBodies });
    receipt.row('signup-stage telemetry (user class)', userJourneys.length > 0 ? 'PASS' : 'HOLD',
        'pre-claim signup events were sent as ordinary user traffic (sent, not yet received)',
        { userEvents: tap.events.filter((e) => e.trafficType === 'user').length, userJourneys: userJourneys.length });
    receipt.row('signup-stage telemetry received', 'HOLD', 'reported by the report-only user-stage readback step (received counts per family; never qualifying)');
    if (!qualifies) return { canaryJourneys, userJourneys };
    if (!claimed) {
        receipt.row('journey telemetry (canary class)', 'HOLD', 'the canary claim was not authorized for this run; no journey is readback-eligible');
    } else {
        const stray = tap.trafficTypes().filter((t) => t !== 'user' && t !== 'canary');
        receipt.row('journey telemetry (canary class)', canaryJourneys.length > 0 && stray.length === 0 ? 'PASS' : 'FAIL',
            canaryJourneys.length > 0 ? 'post-claim journey events were sent as canary' : 'no canary-class journey after the claim',
            { canaryEvents: tap.events.filter((e) => e.trafficType === 'canary').length, canaryJourneys: canaryJourneys.length, otherClasses: stray.join(',') });
    }
    receipt.row('journey telemetry received', 'HOLD', 'proven by the readback step and merged at finalization (pnpm rwt:finalize --readback)');
    return { canaryJourneys, userJourneys };
}

/**
 * FIRST-VISIT IDENTITY (PM contract #1258 §3). Immediately after signup — and regardless of any canary claim — the
 * captured UID must belong to exactly the address this run minted, and the signup must have produced its profile.
 * Returns failures, content-free; the caller turns any failure into a hard stop before the journey writes anything else.
 */
export { currentRunBinding, runBindingState, sameRunBinding, type RunBinding } from './runBinding';

/**
 * Identity of the freshly signed-up account (UID ↔ email, run-owned prefix, profile), then — in GitHub Actions — its run binding:
 * app_metadata.ct_run is written once and read back. A run-owned account is never re-bound: one already carrying another run's
 * binding is a failure.
 */
export async function runOwnedIdentityFailures(
    admin: {
        auth: { admin: {
            getUserById: (id: string) => Promise<{ data: { user: { email?: string | null; app_metadata?: Record<string, unknown> } | null }; error: { code?: string } | null }>;
            updateUserById?: (id: string, attrs: { app_metadata: Record<string, unknown> }) => Promise<{ error: { code?: string } | null }>;
        } };
        from: (table: string) => { select: (cols: string) => { eq: (c: string, v: string) => { maybeSingle: () => Promise<{ data: unknown; error: { code?: string } | null }> } } };
    },
    uid: string,
    email: string,
): Promise<string[]> {
    const failures: string[] = [];
    if (!email.startsWith(RWT_ACCOUNT_PREFIX)) failures.push('the account is not run-owned');
    const { data, error } = await admin.auth.admin.getUserById(uid);
    if (error) failures.push(`UID lookup failed (${error.code ?? 'unknown'})`);
    else if ((data.user?.email ?? '').toLowerCase() !== email.toLowerCase()) failures.push('captured UID does not match the created email');
    const { data: profile, error: pErr } = await admin.from('user_profiles').select('id').eq('id', uid).maybeSingle();
    if (pErr) failures.push(`profile lookup failed (${pErr.code ?? 'unknown'})`);
    else if (!profile) failures.push('signup produced no user profile');
    const state = runBindingState();
    if ('error' in state) failures.push(`run binding unavailable in GitHub Actions (${state.error})`);
    const binding = 'binding' in state ? state.binding : null;
    if (failures.length === 0 && binding) {
        const existing = (data?.user?.app_metadata as { ct_run?: unknown } | undefined)?.ct_run;
        if (existing !== undefined && !sameRunBinding(data?.user?.app_metadata, binding)) {
            failures.push('the account already carries another run binding');
        } else if (existing === undefined) {
            const { error: wErr } = admin.auth.admin.updateUserById
                ? await admin.auth.admin.updateUserById(uid, { app_metadata: { ct_run: { ...binding } } })
                : { error: { code: 'no_update' } };
            if (wErr) failures.push(`run binding could not be written (${wErr.code ?? 'unknown'})`);
            else {
                const { data: back, error: rErr } = await admin.auth.admin.getUserById(uid);
                if (rErr || !sameRunBinding(back?.user?.app_metadata, binding)) failures.push('run binding did not read back');
            }
        }
    }
    return failures;
}

/**
 * ENTITLEMENT AS THE PRODUCT SAW IT. Captures the `check-usage-limit` responses the page itself received (closed
 * fields only), the same server authority `three-session-retention-proof` reads. A new account must be allowed to
 * start and must have room for this journey's recordings; the decision reuses `evaluateThreeRecordingEntitlement`.
 */
/**
 * One `check-usage-limit` response as the page received it. #1593 Case 15 follow-up (Sam 1792503928): the HTTP status and
 * whether the body was a JSON object are kept, because an error body, a non-JSON body or a missing field used to be read
 * as `false` (`=== true`), which made an unavailable answer look like an account that cannot start.
 */
export interface EntitlementResponse {
    http: number;
    parsed: boolean;
    can_start?: unknown;
    is_pro?: unknown;
    trial_active?: unknown;
    trial_seconds_remaining?: unknown;
}

export class EntitlementTap {
    readonly responses: EntitlementResponse[] = [];
    private readonly pending: Array<Promise<void>> = [];

    attach(page: Page): void {
        page.on('response', (res) => {
            let fn = '';
            try { fn = new URL(res.url()).pathname.split('/').pop() ?? ''; } catch { fn = ''; }
            if (fn !== 'check-usage-limit') return;
            const http = res.status();
            // The position is reserved when the page RECEIVES the response, so readers of responses[0] see the first
            // response the page got, not whichever body finished parsing first. A body that fails to parse stays unusable.
            const entry: EntitlementResponse = { http, parsed: false };
            this.responses.push(entry);
            this.pending.push(res.json().then((b: unknown) => {
                const parsed = b !== null && typeof b === 'object' && !Array.isArray(b);
                const body = (parsed ? b : {}) as Record<string, unknown>;
                Object.assign(entry, {
                    parsed,
                    can_start: body.can_start, is_pro: body.is_pro,
                    trial_active: body.trial_active, trial_seconds_remaining: body.trial_seconds_remaining,
                });
            }, () => undefined));
        });
    }

    async settle(): Promise<void> { await Promise.all(this.pending); }
}

/**
 * What one entitlement response PROVES. Only a 2xx JSON object with a boolean `can_start` is an observation; anything
 * else is `unavailable` (with a content-free reason) and must never be reported as an explicit "cannot start".
 */
export type EntitlementObservation =
    | { state: 'unobserved' }
    | { state: 'unavailable'; reason: string }
    | { state: 'observed'; canStart: boolean; trialActive: boolean | null; isPro: boolean | null };

export function observeEntitlement(response: EntitlementResponse | undefined): EntitlementObservation {
    if (!response) return { state: 'unobserved' };
    if (!Number.isInteger(response.http) || response.http < 200 || response.http > 299) return { state: 'unavailable', reason: `http_${response.http}` };
    if (!response.parsed) return { state: 'unavailable', reason: 'body_not_json_object' };
    if (typeof response.can_start !== 'boolean') {
        return { state: 'unavailable', reason: `can_start_${response.can_start === null ? 'null' : typeof response.can_start}` };
    }
    const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
    return { state: 'observed', canStart: response.can_start, trialActive: flag(response.trial_active), isPro: flag(response.is_pro) };
}

/** Receipt evidence for an observation: tri-state (`null` = not observed), never a coerced `false`. */
export function entitlementEvidence(o: EntitlementObservation): Record<string, string | boolean | null> {
    return o.state === 'observed'
        ? { entitlement: 'observed', canStart: o.canStart, trialActive: o.trialActive, isPro: o.isPro }
        : { entitlement: o.state, canStart: null, trialActive: null, isPro: null, ...(o.state === 'unavailable' ? { reason: o.reason } : {}) };
}

/**
 * The returning user's access as the session page received it (Case 15). The journey records nothing, so every outcome
 * other than an observed `can_start: true` is a HOLD — but an unusable answer says eligibility is UNVERIFIED, distinct
 * from an observed account that cannot start.
 */
export async function returningAccessRow(receipt: { row: RwtReceipt['row'] }, tap: EntitlementTap): Promise<void> {
    await tap.settle();
    const o = observeEntitlement(tap.responses[0]);
    const detail = o.state === 'unobserved' ? 'no check-usage-limit response was observed'
        : o.state === 'unavailable' ? `eligibility unverified: the check-usage-limit response was unusable (${o.reason})`
            : o.canStart ? 'the server lets this returning user start a recording'
                : 'this account cannot start a recording (expired or unentitled); not used for a recording journey';
    receipt.row('returning-user access', o.state === 'observed' && o.canStart ? 'PASS' : 'HOLD', detail, entitlementEvidence(o));
}

/**
 * The pre-credential surface: exact origin, exact deployed SHA, no test/mock injection — and, first, the app's own
 * centralized readiness authority (`data-app-visible-ready`; #1532 Codex P1 r4105978609): a visible form on a route the
 * app has not committed is not an approved surface. Returns failures, content-free.
 */
export async function approvedSurfaceFailures(page: Page): Promise<string[]> {
    const appVisibleReady = await waitForAppVisibleReady(page, 45_000).then(() => true, () => false);
    const surface = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown> & { __APP_RELEASE__?: string; __APP_RUNTIME_CONFIG__?: { testMode?: boolean } };
        return {
            origin: location.origin,
            release: w.__APP_RELEASE__ ?? null,
            testMode: w.__APP_RUNTIME_CONFIG__?.testMode ?? false,
            injected: Object.keys(w).some((k) => /__E2E|__MOCK|__MSW|TEST_MODE/i.test(k)),
        };
    });
    const failures: string[] = [...surfaceReadinessFailures(appVisibleReady)];
    if (surface.origin !== APPROVED_ORIGIN) failures.push('origin is not the approved Production origin');
    if (surface.release !== expectedReleaseSha()) failures.push(`deployed release ${String(surface.release)} != EXPECTED_RELEASE_SHA`);
    if (surface.injected) failures.push('a test/mock injection surface is present');
    if (surface.testMode) failures.push('runtime config is in test mode');
    return failures;
}

/**
 * The pre-write surface preflight (PM 5881740741). A refused surface halts the receipt before any Production write, so
 * every later row is HOLD "not reached" rather than a zero-count FAIL, and then raises the named HOLD.
 */
export async function requireApprovedSurface(page: Page, receipt: RwtReceipt): Promise<void> {
    const surface = await approvedSurfaceFailures(page);
    if (surface.length === 0) return;
    receipt.halt('surface preflight', `HOLD before any Production write: ${surface.join('; ')}`);
    throw new Error(`HOLD surface: ${surface.join('; ')}`);
}

/**
 * Playwright writes `error-context.md` (a full DOM snapshot) on failure unless an attachment of that name already
 * exists. After signup the DOM holds transcript and coaching text, so a content-free one is attached up front.
 */
export async function suppressPageSnapshot(testInfo: TestInfo): Promise<void> {
    await testInfo.attach('error-context', {
        contentType: 'text/markdown',
        body: '# Page snapshot suppressed\n\nThis journey runs against an authenticated Production session whose DOM holds '
            + 'transcript and coaching text. The failure reason is in the receipt and the assertion message, both content-free.',
    });
}

/**
 * Counts microphone acquisitions (time only, no stream data). Open Mic's contract is that visiting a page never
 * opens the microphone; only the person's explicit consent/Start does.
 */
export async function installMicAcquisitionCounter(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const marks: number[] = [];
        const streams: MediaStream[] = [];
        // #1593 (Sam, #1662 RETURN): the acquisition boundary's own REJECTIONS, by closed DOMException name only — the
        // product learns "blocked" from a NotAllowedError here, so a denial case must observe one, not a permission query.
        // Sam, #1662 RETURN on f527a033 (item 5): each audio acquisition gets its ID at INVOCATION, and its own settlement
        // is recorded against that ID — an older pending acquisition rejecting later can never be read as this press's.
        const log: { id: number; outcome: string }[] = [];
        const NAMES = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'AbortError', 'SecurityError', 'OverconstrainedError', 'TypeError'];
        const w = window as unknown as { __rwtMicAcquisitions__?: number[]; __rwtMicStreams__?: MediaStream[]; __rwtMicAcquisitionLog__?: { id: number; outcome: string }[] };
        w.__rwtMicAcquisitions__ = marks;
        w.__rwtMicAcquisitionLog__ = log;
        w.__rwtMicStreams__ = streams; // references only, to read track readyState; never audio data
        const media = navigator.mediaDevices;
        if (!media?.getUserMedia) return;
        const original = media.getUserMedia.bind(media);
        // J1.b (PO 12-20 condition 2; Sam): a test-only audio SOURCE beneath this counter. When armed (rwtRepeatMicSource.ts) it
        // serves an audio acquisition instead of the device, so the count, IDs, outcomes and stream references above stay exact.
        // Each acquisition records which source served it; unarmed, behaviour is unchanged.
        const src = window as unknown as { __rwtMicSource__?: (c?: MediaStreamConstraints) => Promise<MediaStream>; __rwtMicSourceLog__?: string[] };
        const sources: string[] = [];
        src.__rwtMicSourceLog__ = sources;
        media.getUserMedia = (constraints?: MediaStreamConstraints) => {
            const audio = Boolean(constraints && (constraints as { audio?: unknown }).audio);
            const entry = audio ? { id: log.length, outcome: 'pending' } : null;
            const fixture = audio && typeof src.__rwtMicSource__ === 'function' ? src.__rwtMicSource__ : null;
            if (entry) { marks.push(Date.now()); log.push(entry); sources.push(fixture ? 'fixture' : 'device'); }
            return (fixture ? fixture(constraints) : original(constraints)).then((stream) => { if (entry) { streams.push(stream); entry.outcome = 'granted'; } return stream; }, (error: unknown) => {
                if (entry) {
                    const name = (error as { name?: unknown } | null)?.name;
                    entry.outcome = typeof name === 'string' && NAMES.includes(name) ? name : 'other';
                }
                throw error;
            });
        };
    });
}

/** Which source served each audio acquisition, by invocation order (`device` or `fixture`); [] when unreadable. */
export async function micAcquisitionSources(page: Page): Promise<string[]> {
    return page.evaluate(() => ((window as unknown as { __rwtMicSourceLog__?: string[] }).__rwtMicSourceLog__ ?? []).slice()).catch(() => []);
}

/** Audio tracks the page acquired that are still live. Zero means the microphone is really off. */
export async function liveMicTracks(page: Page): Promise<number> {
    return page.evaluate(() => ((window as unknown as { __rwtMicStreams__?: MediaStream[] }).__rwtMicStreams__ ?? [])
        .flatMap((stream) => stream.getAudioTracks())
        .filter((track) => track.readyState === 'live').length);
}

/** Every audio acquisition the page started, by invocation ID, with its own closed outcome (`pending`, `granted` or a DOMException name). */
export async function micAcquisitionLog(page: Page): Promise<{ id: number; outcome: string }[]> {
    return page.evaluate(() => ((window as unknown as { __rwtMicAcquisitionLog__?: { id: number; outcome: string }[] }).__rwtMicAcquisitionLog__ ?? [])
        .map((a) => ({ id: a.id, outcome: a.outcome }))).catch(() => []);
}

export async function micAcquisitions(page: Page): Promise<number[]> {
    return page.evaluate(() => ((window as unknown as { __rwtMicAcquisitions__?: number[] }).__rwtMicAcquisitions__ ?? []).slice());
}

export const sha256Hex = (value: unknown): string => createHash('sha256').update(String(value ?? '')).digest('hex');

export interface SentEvent {
    event: string;
    at: number;
    /** #1258 R11: when the PAGE captured the event (PostHog `timestamp` / `$time`), so order survives flush reordering. */
    capturedAt?: number;
    /**
     * #1258 R11 (Browser PM RETURN 6145711360): which decoded PostHog request carried the event, and its position in that
     * payload. One payload is the page's FIFO queue at flush, so position within it IS capture order; arrival order across
     * payloads is not. Memory only, like `journeyId`.
     */
    batch?: number;
    batchIndex?: number;
    /**
     * #1258 R11 (PM RETURN 6144366004): `ai_coaching_diagnostic` — the opaque request id and the closed outcome, so a
     * later `practice_loop_review_failed` can be bound to ITS request. In memory like `journeyId`; never in OUTCOME_FIELDS,
     * whose keys can reach receipt evidence.
     */
    diagnosticRequestId?: string;
    diagnosticOutcome?: string;
    // J3.b diagnostic (Sam, Dec 20): `ai_coaching_lifecycle` rows also carry `diagnosticRequestId`; every reader filters by event.
    /**
     * #1258 (Codex P2 r4286195504, PM 6198278021): `model_attribution_receipt` only — the take it SETTLED (`subject_*`).
     * A Retry Save can settle take A while take B is current, so the envelope names B; the subject names A
     * (telemetryAllowlist contract, completenessGate binding). In memory like `journeyId`; never written to a receipt.
     */
    subjectJourneyId?: string;
    subjectAttemptId?: string;
    /** `model_attribution_receipt` only: its governed closed `receipt_path` enum. Memory only; counted, never written raw. */
    receiptPath?: string;
    /** `ai_coaching_lifecycle` only (J3.b diagnostic, Sam Dec 20): the take and boot the request names. Memory only, never written. */
    originAttemptId?: string;
    originBootId?: string;
    /** The page's own producer time (`producer_ts`, epoch ms), apart from observation order. Memory only. */
    producerTs?: number;
    journeyId?: string;
    attemptId?: string;
    bootId?: string;
    releaseSha?: string;
    trafficType?: string;
    /** Closed enums / opaque ids only — never content. */
    reason?: string;
    stage?: string;
    /** Closed route-transition fields retained only to bind a later action before its own event is sent. */
    journeyStep?: string;
    toRoute?: string;
    /** `private_model_acquisition_success` timing only (integers and closed enums; v12 download-vs-setup row). */
    acquisition?: AcquisitionTiming;
    /** #14 (#2302): `focus_points_decided` only — engine, reason, count and per-position results (closed enums). Memory only. */
    focusDecided?: FocusDecidedFields;
    /** #1258: closed enum / integer fields of the outcome events (OUTCOME_FIELDS only) — never content. */
    fields?: Readonly<Record<string, string | number | boolean>>;
    /** #1593 fail-early: the watched lifecycle events' closed enums (`WATCHED_FIELDS`). Memory only, never in a receipt. */
    watch?: Readonly<Record<string, string>>;
    /** Non-enumerable; same wire event proof for the watchdog only. Never written to a log or receipt. */
    readonly recordingDelivery?: { readonly uuid: string; readonly digest: string };
}

/** #1258 (#1563): the ONLY properties kept from these events, so a press can be paired with its arrival and a feedback
 * attempt with its outcome inside the receipt. Every key is a governed closed enum or bounded integer. */
export const OUTCOME_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    saved_review_practice_action: ['action', 'action_seq', 'intended_route', 'link_state'],
    saved_review_practice_arrived: ['action_seq', 'route_class'],
    saved_review_linked_attempt: ['outcome', 'action_seq', 'intended_route'],
    feedback_submit: ['outcome', 'submit_seq', 'error_category'],
});
function outcomeFields(event: string, props: Record<string, unknown>): SentEvent['fields'] {
    const keys = OUTCOME_FIELDS[event];
    if (!keys) return undefined;
    const kept: Record<string, string | number | boolean> = {};
    for (const key of keys) {
        const v = props[key];
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') kept[key] = v;
    }
    return kept;
}

function watchedFields(event: string, props: Record<string, unknown>): Record<string, string> {
    const kept: Record<string, string> = {};
    for (const key of WATCHED_FIELDS[event] ?? []) if (typeof props[key] === 'string') kept[key] = props[key] as string;
    return kept;
}

/**
 * #1258 (RWT run 37514078995, F2): a "sent" row may FAIL only when the tap could read every PostHog body that could carry
 * the event. posthog-js flushes its queue on page-hide with `navigator.sendBeacon(url, new Blob([body]))`, and Chromium
 * exposes no body for a Blob beacon — neither `postDataBuffer()` nor CDP `Network.getRequestPostData` (verified locally).
 * Those events DID leave the page (PostHog received `feedback_submit` and `session_pdf_downloaded` that the tap reported as
 * unsent), so an event missing while a beacon that could carry it was blind is missing EVIDENCE — HOLD, decided by the
 * received readback — never FAIL.
 * Codex r4199883470: only a blind beacon sent AT OR AFTER the step that emits the event can carry it, so `sinceMs` scopes
 * the uncertainty: an earlier reload's blind beacon never turns a later genuine absence into HOLD.
 */
type BlindTimes = Pick<AnalyticsTap, 'blindAt'>;
const blindSince = (tap: BlindTimes, sinceMs: number): number => tap.blindAt.filter((t) => t >= sinceMs).length;
export function sentVerdict(allSeen: boolean, tap: BlindTimes, sinceMs: number): 'PASS' | 'FAIL' | 'HOLD' {
    if (allSeen) return 'PASS';
    return blindSince(tap, sinceMs) > 0 ? 'HOLD' : 'FAIL';
}
/**
 * #1258 (#1570, Codex r4201644107; CLI PM option 1a, 6029321428) — a blind HOLD is settled only by RECEIVED evidence the
 * finalizer can actually read: `receivedBy` names the qualification stages whose readback requires these events
 * (`QUALIFICATION_STAGES` in completenessGate.ts). Rows whose events no stage receives say so and stay HOLD.
 */
export function sentDetail(detail: string, allSeen: boolean, tap: BlindTimes, sinceMs: number, receivedBy: readonly string[] = []): string {
    const blind = blindSince(tap, sinceMs);
    if (allSeen || blind === 0) return detail;
    const unseen = `${detail} — not seen, but ${blind} PostHog beacon(s) sent after this step carried a body the browser does not expose`;
    return receivedBy.length > 0
        ? `${unseen}; settled at finalization only if every bound journey declaring ${receivedBy.join(', ')} qualifies in the PostHog readback`
        : `${unseen}; no readback stage receives these events, so this row stays HOLD`;
}

/** Flat evidence that lets `finalizeReceipt --readback` settle this row's blind HOLD from the named received stages. */
export function readbackSettlement(receivedBy: readonly string[], tap: BlindTimes, sinceMs: number): { receivedByStages: string; blindSinceStep: number } {
    return { receivedByStages: receivedBy.join(','), blindSinceStep: blindSince(tap, sinceMs) };
}

/**
 * #1258 (#1570, Codex r4200925124) — an EXACT-count "sent" claim (e.g. "the Analytics revisit generated no second review")
 * is proven only when no beacon that could carry an extra event was blind. Counted between `fromMs` (the step that starts
 * the window, e.g. Stop) and `toMs` (when the count was snapshotted): an observed EXTRA is definitive (FAIL); the expected
 * count — or fewer — with an in-window blind beacon is unproven (HOLD); the expected count with every body exposed PASSes.
 */
export function exactCountVerdict(count: number, expected: number, tap: BlindTimes, fromMs: number, toMs: number): 'PASS' | 'FAIL' | 'HOLD' {
    if (count > expected) return 'FAIL';
    const blind = tap.blindAt.filter((t) => t >= fromMs && t <= toMs).length;
    if (blind > 0) return 'HOLD';
    return count === expected ? 'PASS' : 'FAIL';
}

/** Canonical/legacy Progress paths, including normalized /id; internal Analytics identities stay unchanged. */
export function analyticsRoute(path: string | null | undefined): boolean {
    return typeof path === 'string' && isProgressRoutePathname(path);
}

/**
 * #1258 smoke item 2 (PM 6182446740) — the closed HTTP outcome of ONE PostHog request, taken from that same Playwright
 * request object. A `2xx` is an HTTP acknowledgement, NOT proof of ingestion. `failed`/`aborted` only when the browser
 * reported that request failed; `pending` while no outcome is known; `unobservable` when capture ended first.
 */
export type TransportOutcome = '2xx' | '3xx' | '4xx' | '5xx' | 'other_status' | 'failed' | 'aborted' | 'pending' | 'unobservable';
/**
 * What one recognized capture request's body turned out to hold (Sam, 15 Dec, #9): `events` (at least one named event
 * decoded), `eventless` (decoded, but no named event: an empty array or an unrecognized envelope), `undecodable` (bytes no
 * known encoding reads) or `opaque` (the browser exposed no body). Recorded per request, beside that request's outcome.
 */
export type TransportBody = 'events' | 'eventless' | 'undecodable' | 'opaque';
/** One recognized PostHog capture request, its body state and its outcome. Names only. */
export interface BatchTransport {
    /** Every decoded batch number taken from this request (a repeated attach decodes the same request again). */
    batches: number[]; names: string[]; blind: boolean; body: TransportBody; outcome: TransportOutcome;
    /** #2262 review item 5: the test clock when the response arrived (non-enumerable; diagnostic timing only). */
    readonly answeredAt?: number;
}
export function statusClass(status: number | null | undefined): TransportOutcome {
    if (typeof status !== 'number' || !Number.isInteger(status)) return 'other_status';
    return status >= 200 && status < 300 ? '2xx' : status >= 300 && status < 400 ? '3xx'
        : status >= 400 && status < 500 ? '4xx' : status >= 500 && status < 600 ? '5xx' : 'other_status';
}
/** A request failure reported by the browser: an abort only when its error text says so; anything else is a failure. */
export function failureClass(errorText: string | null | undefined): TransportOutcome {
    return typeof errorText === 'string' && /ERR_ABORTED|NS_BINDING_ABORTED|\babort/i.test(errorText) ? 'aborted' : 'failed';
}

/**
 * The take a decoded event belongs to, for transport evidence. `model_attribution_receipt` is bound by its SUBJECT take
 * (Codex P2 r4286195504) — and only by a complete subject identity: an absent or partial subject is unbound, never
 * rescued by the envelope. Every other family is bound by its envelope journey/attempt.
 */
function transportIdentityOf(e: SentEvent): { journeyId: string; attemptId: string } | null {
    const [journeyId, attemptId] = e.event === 'model_attribution_receipt' ? [e.subjectJourneyId, e.subjectAttemptId] : [e.journeyId, e.attemptId];
    return journeyId && attemptId ? { journeyId, attemptId } : null;
}

/** Reads correlation keys from the page's own PostHog requests. "Sent", not "received". */
// #1593 (Sam, #1662 RETURN on 2cab5b0c): document identity is proven by the browser — see rwtDocumentIdentity.ts.
export { DocumentProvenance, trackDocuments, type DocumentRef } from './rwtDocumentIdentity';

/** The most one analytics body may expand to. A larger one does not decode, so it counts as undecodable. */
const DECODE_BOUND = { maxOutputLength: 8 * 1024 * 1024 } as const;

/** Same reading as the readback's producer time: a finite number, or a plain numeric string. Anything else is absent. */
export function producerTsOf(v: unknown): number | undefined {
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v);
    return undefined;
}

export class AnalyticsTap {
    /** #1258 smoke item 2: every event-carrying PostHog request and its outcome, in send order (retries are new entries). */
    readonly transports: BatchTransport[] = [];
    private readonly transportByRequest = new Map<Request, BatchTransport>();
    private listeners: Array<[string, (...args: never[]) => void]> = [];
    private attachedTo: Page | null = null;
    /** PM 6182647952 §2: transport capture is open only between `attach` and `detachTransport`; a callback started under one
     * capture never writes after it closed (the generation it captured no longer matches). */
    private transportOpen = false;
    private transportGeneration = 0;
    readonly events: SentEvent[] = [];
    readonly actionBindings: ReadbackActionBinding[] = [];
    /** #1258 F3: every capture attempt's closed outcome, so a missing binding says WHY in the receipt (content-free). */
    readonly actionCaptures: ActionCaptureAttempt[] = [];
    undecodable = 0;
    /**
     * Sam, 15 Dec (#9): exposed analytics bodies that DID decode but held no record with an event name (an opaque or
     * wrapped batch). Counted per request, never per event: nothing inside such a body is claimed. Before this, such a
     * request left no trace, so a run with only opaque bodies read the same as one that sent nothing.
     */
    eventlessBodies = 0;
    /** #1258 R11: sequence number of decoded event payloads, so each event keeps its batch (see `SentEvent.batch`). */
    private batchSeq = 0;
    /** PostHog POSTs whose body the browser does not expose (a Blob `sendBeacon` on page-hide). See `sentVerdict`. */
    blindBeacons = 0;
    /** When each blind request was sent (ms), so uncertainty is scoped to the step that could have produced it. */
    readonly blindAt: number[] = [];
    /** Codex P1 r4314310162: each blind beacon with the page that sent it (memory-only), so a watchdog can HOLD on its own pages' unknowns. */
    readonly blindSent: { at: number; page: Page }[] = [];
    /** The latest main-frame document load (ms) and its path: every boot after it is the page the person is on now. */
    documentAt = 0;
    documentPath: string | null = null;

    noteDocument(url: string, at = Date.now()): void {
        this.documentAt = at;
        try { this.documentPath = new URL(url).pathname; } catch { this.documentPath = null; }
    }

    attach(page: Page): void {
        // A repeated attach replaces the outcome listeners instead of stacking a second set.
        this.removeTransportListeners();
        this.attachedPages.add(page);
        this.attachedTo = page;
        this.transportOpen = true;
        const generation = ++this.transportGeneration;
        const live = () => this.transportOpen && this.transportGeneration === generation;
        // #1593 (Sam, #1662 RETURNs on f527a033 / 76a0bf6e / 46ebed0f / 814d2e25 / 2cab5b0c / 65dd8b8f): which document of
        // this page sent each event — a boot IS a document load — from the browser's own record of each request
        // (`documentTrackerOf`, rwtDocumentIdentity.ts), for the PAGE's lifetime and independently of the transport-outcome
        // listeners below: re-attaching the tap to another page must never stop tracking this one.
        const documents = documentTrackerOf(page);
        const mainNavigation = (request: Request): boolean => {
            try { return request.isNavigationRequest() && request.frame() === page.mainFrame(); } catch { return false; }
        };
        // Smoke item 2: the outcome is read from the SAME request object the batch was decoded from.
        const onFinished = (request: Request) => {
            const transport = this.transportByRequest.get(request);
            if (!transport || !live()) return;
            // The response may resolve after capture closed: only a still-open capture may write it.
            void request.response().then((response) => {
                if (!live()) return;
                transport.outcome = response ? statusClass(response.status()) : 'unobservable';
                if (response) Object.defineProperty(transport, 'answeredAt', { value: Date.now(), enumerable: false, configurable: true });
            })
                .catch(() => { if (live()) transport.outcome = 'unobservable'; });
        };
        const onFailed = (request: Request) => {
            const transport = this.transportByRequest.get(request);
            if (!transport || !live()) return;
            let text: string | null = null;
            try { text = request.failure()?.errorText ?? null; } catch { text = null; }
            transport.outcome = failureClass(text);
        };
        page.on('requestfinished', onFinished);
        page.on('requestfailed', onFailed);
        this.listeners.push(['requestfinished', onFinished as never], ['requestfailed', onFailed as never]);
        page.on('request', (request) => {
            if (mainNavigation(request)) { this.noteDocument(request.url()); return; }
            if (request.method() !== 'POST') return;
            let url: URL;
            try { url = new URL(request.url()); } catch { return; }
            if (!/(^|\.)posthog\.com$/i.test(url.hostname)) return;
            // The SDK POSTs to /flags/ on the analytics host too. A control response is never a telemetry flush,
            // even when the browser hides the body. Keep all actual event payloads subject to decoding.
            if (isPosthogControl(url.pathname)) return;
            const body = request.postDataBuffer();
            if (!body || body.length === 0) {
                const sent = { at: Date.now(), page };
                this.blindBeacons += 1; this.blindAt.push(sent.at); this.blindSent.push(sent); this.notePosthogRequest(sent.at, page);
                const opaque = this.track(request, { batches: [], names: [], blind: true, body: 'opaque', outcome: 'pending' });
                // Unknown unless the browser states the bytes of exactly this request, joined by the browser's own id for it.
                documents.onHidden(request, (exact) => {
                    this.blindBeacons -= 1;
                    this.blindAt.splice(this.blindAt.indexOf(sent.at), 1);
                    this.blindSent.splice(this.blindSent.indexOf(sent), 1);
                    if (opaque) { opaque.record.blind = false; opaque.record.body = 'eventless'; }
                    this.readEvents(request, page, documents, exact, opaque, sent.at);
                });
                return;
            }
            // Sam, 15 Dec (#9): track the recognized request BEFORE decoding, so a malformed, empty or unrecognized body
            // still gets its own same-request outcome; its body state is filled in once decoding has run.
            this.readEvents(request, page, documents, body, this.track(request, { batches: [], names: [], blind: false, body: 'eventless', outcome: 'pending' }), Date.now());
        });
    }

    /** Decodes one PostHog request's exact body into events, with the request's own transport record and document. */
    private readEvents(
        request: Request, page: Page, documents: ReturnType<typeof documentTrackerOf>, body: Buffer,
        tracked: { record: BatchTransport; fresh: boolean } | null, at: number,
    ): void {
        const before = this.events.length;
        const undecodableBefore = this.undecodable;
        const batch = ++this.batchSeq;
        let batchIndex = 0;
        for (const entry of this.decode(body)) {
            const record = entry as { event?: unknown; properties?: Record<string, unknown>; timestamp?: unknown; uuid?: unknown };
            if (typeof record?.event !== 'string') continue;
            const props = record.properties ?? {};
            const text = (key: string) => (typeof props[key] === 'string' ? props[key] as string : undefined);
            const capturedAt = typeof record.timestamp === 'string' && Number.isFinite(Date.parse(record.timestamp)) ? Date.parse(record.timestamp)
                : typeof props.$time === 'number' && Number.isFinite(props.$time) ? Math.round(props.$time * 1000) : undefined;
            this.events.push({
                event: record.event,
                at,
                batch,
                batchIndex: batchIndex++,
                ...(capturedAt === undefined ? {} : { capturedAt }),
                ...(record.event === 'ai_coaching_diagnostic' ? { diagnosticRequestId: text('diagnostic_request_id'), diagnosticOutcome: text('outcome') } : {}),
                ...(record.event === 'model_attribution_receipt'
                    ? { subjectJourneyId: text('subject_journey_id'), subjectAttemptId: text('subject_attempt_id'), receiptPath: text('receipt_path') } : {}),
                ...(record.event === 'ai_coaching_lifecycle' ? { originAttemptId: text('origin_attempt_id'), originBootId: text('origin_boot_id'), diagnosticRequestId: text('diagnostic_request_id') } : {}),
                ...(producerTsOf(props.producer_ts) === undefined ? {} : { producerTs: producerTsOf(props.producer_ts) }),
                journeyId: text('journey_id'),
                attemptId: text('attempt_id'),
                bootId: text('boot_id'),
                releaseSha: text('release_sha'),
                trafficType: text('traffic_type'),
                reason: text('reason'),
                stage: text('stage'),
                journeyStep: text('step'),
                toRoute: text('to_route'),
                ...(OUTCOME_FIELDS[record.event] ? { fields: outcomeFields(record.event, props) } : {}),
                ...(WATCHED_FIELDS[record.event] ? { watch: watchedFields(record.event, props) } : {}),
                ...(record.event === FOCUS_DECIDED_CONTRACT.event ? { focusDecided: focusDecidedFieldsOf(props) } : {}),
                ...(record.event === 'private_model_acquisition_success' ? { acquisition: {
                    cacheResult: text('cache_result'), completeness: text('measurement_completeness'),
                    downloadMs: typeof props.download_ms === 'number' ? props.download_ms : null,
                    initMs: typeof props.init_ms === 'number' ? props.init_ms : null,
                    totalMs: typeof props.total_ms === 'number' ? props.total_ms : null,
                } } : {}),
            });
            // PostHog repeats the same top-level UUID and event body when it retries a failed POST. Keep identity
            // only as a non-enumerable in-memory field, and digest the complete event, not just its watched enums.
            if (record.event === 'recording_state' && typeof record.uuid === 'string'
                && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(record.uuid)) {
                Object.defineProperty(this.events[this.events.length - 1], 'recordingDelivery', {
                    value: Object.freeze({ uuid: record.uuid, digest: sha256Hex(JSON.stringify(entry)) }), enumerable: false,
                });
            }
        }
        // #1593 (Sam, #1662 RETURN): which page SENT each event, so a watchdog can refuse evidence from pages it does not
        // watch. Non-enumerable and memory-only: it never reaches a receipt, a log or JSON.
        // Sam, #1662 RETURNs on b0dd763a / 65dd8b8f: the document is the loader the BROWSER says sent this request,
        // read through a reference that settles when that record is joined (never the harness's clock or arrival order).
        // Every bodied PostHog POST joins its record (flag and other non-event posts too, so none is left waiting).
        const ref = body && body.length > 0 && request.method() === 'POST' ? documents.refFor(request.url(), body) : null;
        for (let i = before; i < this.events.length; i += 1) {
            Object.defineProperty(this.events[i], 'sourcePage', { value: page, enumerable: false });
            if (!ref) continue;
            Object.defineProperty(this.events[i], 'sourceDocumentRef', { value: ref, enumerable: false });
            Object.defineProperty(this.events[i], 'sourceDocument', { get: () => (ref.resolved ? ref.generation : undefined), enumerable: false });
            Object.defineProperty(this.events[i], 'sourceDocumentAt', { get: () => (ref.resolved ? ref.committedAt : undefined), enumerable: false });
        }
        const decodedEvents = this.events.length > before;
        const state: TransportBody = decodedEvents ? 'events' : this.undecodable > undecodableBefore ? 'undecodable' : 'eventless';
        if (state === 'eventless') this.eventlessBodies += 1;
        if (tracked) {
            // A request that ever decoded events stays `events` (a repeated attach can't downgrade it).
            if (tracked.record.body !== 'events') tracked.record.body = state;
            if (decodedEvents) {
                tracked.record.batches.push(batch);
                if (tracked.fresh) tracked.record.names.push(...this.events.slice(before).map((e) => e.event));
            }
        }
        if (decodedEvents) this.notePosthogRequest(Date.now(), page);
    }

    /** The request's transport record (`fresh` when this call created it), or null once capture has closed. */
    private track(request: Request, transport: BatchTransport): { record: BatchTransport; fresh: boolean } | null {
        // After capture closed no new transport record is made; the sent-event capture itself is unchanged.
        if (!this.transportOpen) return null;
        // The SAME request decoded again (a repeated attach) joins its existing record — one request, one outcome.
        const existing = this.transportByRequest.get(request);
        if (existing) { existing.batches.push(...transport.batches); return { record: existing, fresh: false }; }
        this.transports.push(transport);
        this.transportByRequest.set(request, transport);
        return { record: transport, fresh: true };
    }

    private removeTransportListeners(): void {
        if (this.attachedTo) for (const [name, fn] of this.listeners) this.attachedTo.off(name as 'requestfinished', fn as never);
        this.listeners = [];
    }

    /**
     * Smoke item 2: stop listening for outcomes; every request still `pending` becomes `unobservable` — capture ended before
     * the browser reported it, which is never read as delivered or as lost.
     */
    detachTransport(): void {
        this.transportOpen = false;
        this.transportGeneration += 1;
        this.removeTransportListeners();
        this.attachedTo = null;
        for (const t of this.transports) if (t.outcome === 'pending') t.outcome = 'unobservable';
    }

    /**
     * Content-free transport evidence for named event families of ONE take: for each, the outcome of the request that
     * carried each of that take's decoded events, as `outcome:count` sorted (`none` when none was decoded; `take_unknown`
     * when the take's identity is unknown). Opaque (blind) requests are counted separately: they may have carried any
     * family, so they can never prove one was or was not sent.
     */
    transportEvidence(take: { journeyId: string; attemptId: string } | null, names: readonly string[]): Record<string, string | number> {
        // PM 6182647952 §1: ONLY the selected take's own decoded events — the exact journey AND attempt its `session_started`
        // named (`takeStartedAfter`) — each mapped back through its batch to the request that carried it. Never inferred from
        // the event name or the newest take; a mixed batch contributes its outcome for the selected events only.
        const out: Record<string, string | number> = {};
        const byBatch = new Map<number, BatchTransport>();
        for (const t of this.transports) for (const b of t.batches) byBatch.set(b, t);
        for (const name of names) {
            if (!take) { out[`transport_${name}`] = 'take_unknown'; continue; }
            // Counted per distinct REQUEST, so a decoded duplicate of one request never counts twice.
            const requests = new Set<BatchTransport>();
            let untracked = 0;
            for (const e of this.events) {
                const id = transportIdentityOf(e);
                if (e.event !== name || !id || id.journeyId !== take.journeyId || id.attemptId !== take.attemptId || e.batch === undefined) continue;
                const transport = byBatch.get(e.batch);
                if (transport) requests.add(transport); else untracked += 1;
            }
            const counts = new Map<TransportOutcome, number>();
            for (const r of requests) counts.set(r.outcome, (counts.get(r.outcome) ?? 0) + 1);
            if (untracked > 0) counts.set('unobservable', (counts.get('unobservable') ?? 0) + untracked);
            out[`transport_${name}`] = counts.size === 0 ? 'none' : [...counts].map(([o, n]) => `${o}:${n}`).sort().join(',');
        }
        // Same-family events that carry no journey/attempt identity cannot be attributed to any take: counted, never bound.
        out.transport_unbound_events = this.events.filter((e) => names.includes(e.event) && !transportIdentityOf(e)).length;
        const blind = this.transports.filter((t) => t.blind);
        out.transport_blind_requests = blind.length;
        out.transport_blind_outcomes = blind.length === 0 ? 'none'
            : [...blind.reduce((m, t) => m.set(t.outcome, (m.get(t.outcome) ?? 0) + 1), new Map<TransportOutcome, number>())].map(([o, n]) => `${o}:${n}`).sort().join(',');
        // Sam, 15 Dec (#9): requests whose exposed body held no readable event, each with its OWN outcome, as
        // `state/outcome:count`. Request-level only: nothing in such a body is claimed or attributed to a take.
        const unread = this.transports.filter((t) => t.body === 'eventless' || t.body === 'undecodable');
        out.transport_unread_requests = unread.length;
        out.transport_unread_outcomes = unread.length === 0 ? 'none'
            : [...unread.reduce((m, t) => m.set(`${t.body}/${t.outcome}`, (m.get(`${t.body}/${t.outcome}`) ?? 0) + 1), new Map<string, number>())].map(([o, n]) => `${o}:${n}`).sort().join(',');
        return out;
    }

    /** Same encodings as the practice-loop journey: JSON, form `data=` (base64, maybe gzip), gzip, deflate, base64. */
    private decode(raw: Buffer | null): unknown[] {
        if (!raw || raw.length === 0) return [];
        const attempts: Array<() => unknown> = [
            () => JSON.parse(raw.toString('utf8')),
            () => {
                const data = new URLSearchParams(raw.toString('utf8')).get('data');
                if (!data) throw new Error('no data field');
                const decoded = Buffer.from(data, 'base64');
                try { return JSON.parse(gunzipSync(decoded, DECODE_BOUND).toString('utf8')); } catch { /* not gzipped */ }
                return JSON.parse(decoded.toString('utf8'));
            },
            () => JSON.parse(gunzipSync(raw, DECODE_BOUND).toString('utf8')),
            () => JSON.parse(inflateSync(raw, DECODE_BOUND).toString('utf8')),
            () => JSON.parse(Buffer.from(raw.toString('utf8'), 'base64').toString('utf8')),
        ];
        for (const attempt of attempts) {
            try {
                const parsed = attempt();
                return Array.isArray(parsed) ? parsed : [parsed];
            } catch { /* next encoding */ }
        }
        this.undecodable += 1;
        return [];
    }

    sent(event: string): SentEvent[] { return this.events.filter((e) => e.event === event); }

    /** #1258 F3: when the page last sent a PostHog request (decoded or blind), so `settleQueuedTelemetry` sees a flush. */
    lastPosthogRequestAt = 0;
    /** Sam, #1662 review of 845401a5: when EACH attached page last sent an event-carrying PostHog request. */
    private readonly lastPosthogRequestAtByPage = new Map<object, number>();
    /** Every page the tap was attached to (memory-only), so a settle can wait for each one's own flush. */
    private readonly attachedPages = new Set<Pick<Page, 'isClosed'>>();
    notePosthogRequest(at = Date.now(), page?: object): void {
        this.lastPosthogRequestAt = at;
        if (page) this.lastPosthogRequestAtByPage.set(page, at);
    }

    /**
     * #1258 F3 (run 38104864048, PostHog readback 6108757201): PostHog batches events for ~3 s, so right after a reload
     * the CURRENT boot's positive control and its latest route were still queued in the page when the PDF click and the
     * feedback submit happened (control emitted 02:23:23.362, sent 02:23:26.307; both actions before that). The capture
     * then found no current-boot control and refused. Before an action, wait — bounded — until PostHog has flushed
     * whatever was queued: the first request sent after `started` carries the whole queue (plus a short grace for a
     * sibling batch request of the same flush), or, when nothing was queued, a quiet period longer than the flush
     * interval. Identity is still snapshotted BEFORE the action's own anchor exists.
     */
    async settleQueuedTelemetry(
        wait: (ms: number) => Promise<unknown>,
        opts: { quietMs?: number; graceMs?: number; pollMs?: number; now?: () => number } = {},
    ): Promise<'flushed' | 'quiet'> {
        const { quietMs = 5_000, graceMs = 500, pollMs = 100, now = Date.now } = opts;
        const started = now();
        while (now() - started < quietMs) {
            if (this.lastPosthogRequestAt > started) {
                await wait(graceMs);
                return 'flushed';
            }
            await wait(pollMs);
        }
        return 'quiet';
    }

    /**
     * Sam, #1662 review of 845401a5 (Codex P2 r4313846488 follow-up): the settle before a watchdog verdict waits for EVERY
     * attached, still-open page's own flush — one page's benign batch must not end the wait while another page's fatal is
     * still queued. Returns `flushed` once each such page sent a request after the settle began (plus a grace for sibling
     * batches), else `quiet` at the bound. A closed page cannot flush any more and is not waited on. Never throws.
     */
    async settleEveryPage(
        wait: (ms: number) => Promise<unknown>,
        opts: { quietMs?: number; graceMs?: number; pollMs?: number; now?: () => number } = {},
    ): Promise<'flushed' | 'quiet'> {
        const { quietMs = 5_000, graceMs = 500, pollMs = 100, now = Date.now } = opts;
        const started = now();
        const closed = (p: Pick<Page, 'isClosed'>) => { try { return p.isClosed(); } catch { return true; } };
        const pending = () => [...this.attachedPages].filter((p) => !closed(p) && (this.lastPosthogRequestAtByPage.get(p) ?? Number.NEGATIVE_INFINITY) <= started);
        while (now() - started < quietMs) {
            if (pending().length === 0) {
                await wait(graceMs);
                return 'flushed';
            }
            await wait(pollMs);
        }
        return pending().length === 0 ? 'flushed' : 'quiet';
    }

    /**
     * #1258 R8/R9 (PM review): before a journey leaves the page or ends, wait — BOUNDED — until the tap has OBSERVED the
     * events this step must have sent, and say whether it did. One elapsed batching interval is not delivery proof.
     * PostHog batches for ~3 s; scenario 1 navigated 0.9 s after Share Feedback and scenario 4 ended under 7 s after
     * sign-in, before their events were seen. An offline Chromium + posthog-js 1.298.1 run showed events captured < 3 s
     * before a page or context close were never sent. Staying until the events are observed lets them leave on the
     * ordinary flush this tap decodes. `observed` false is reported, never converted into PASS. Never throws.
     */
    async awaitObserved(
        page: Pick<Page, 'waitForTimeout' | 'isClosed'>, expected: Readonly<Record<string, number>>, opts: { timeoutMs?: number; pollMs?: number } = {},
    ): Promise<{ observed: boolean; missing: string[] }> {
        const { timeoutMs = 8_000, pollMs = 100 } = opts;
        const missing = () => Object.entries(expected).filter(([event, count]) => this.sent(event).length < count).map(([event]) => event);
        const deadline = Date.now() + timeoutMs;
        while (missing().length > 0 && Date.now() < deadline && !page.isClosed()) {
            try { await page.waitForTimeout(pollMs); } catch { break; }
        }
        const left = missing();
        return { observed: left.length === 0, missing: left };
    }

    /** `captureActionBinding` after `settleQueuedTelemetry` — what live call sites use before the feedback/PDF action. */
    async captureActionBindingSettled(
        page: Pick<Page, 'waitForTimeout' | 'url'>, stage: ReadbackActionStage, releaseSha: string, runId: string, runAttempt: string,
    ): Promise<ReadbackActionBinding | null> {
        await this.settleQueuedTelemetry((ms) => page.waitForTimeout(ms));
        return this.captureActionBinding(stage, releaseSha, runId, runAttempt, page.url());
    }

    /**
     * Snapshot the current Analytics journey immediately BEFORE the feedback/PDF event is serialized.
     * The identity must already be visible on decoded events of the CURRENT boot; the action anchor is deliberately not
     * consulted, so a blind Blob beacon cannot erase the readback target or supply its own identity.
     * #1570 Codex P1 r4212726964: the current boot is the one whose positive control was sent after the latest document
     * load. A hard reload emits no `route_change` on its first render, so a boot without one is bound to the journey its
     * own positive control carries (entered directly on Analytics) — never to the pre-reload boot's route.
     */
    captureActionBinding(stage: ReadbackActionStage, releaseSha: string, runId: string, runAttempt: string, pageUrl: string): ReadbackActionBinding | null {
        const refuse = (outcome: Exclude<ActionCaptureOutcome, 'captured'>): null => {
            this.actionCaptures.push({ stage, outcome, at: Date.now() });
            return null;
        };
        if (!/^[a-f0-9]{40}$/.test(releaseSha) || !/^\d{1,20}$/.test(runId) || !/^\d{1,4}$/.test(runAttempt)) return refuse('invalid_identity_input');
        let pagePath: string | null = null;
        try { pagePath = new URL(pageUrl).pathname; } catch { pagePath = null; }
        if (!analyticsRoute(pagePath)) return refuse('not_analytics_page');
        const control = [...this.events].reverse().find((e) => e.event === 'telemetry_positive_control'
            && e.at >= this.documentAt && e.trafficType === 'canary' && e.releaseSha === releaseSha);
        if (!control?.bootId || !control.journeyId) return refuse('no_current_boot_control');
        const route = [...this.events].reverse().find((e) => e.event === 'journey_step' && e.journeyStep === 'route_change'
            && e.bootId === control.bootId);
        let journeyId: string | undefined;
        let entry: ReadbackActionBinding['entry'];
        if (route) {
            if (!analyticsRoute(route.toRoute) || route.releaseSha !== releaseSha || route.trafficType !== 'canary') return refuse('route_not_analytics');
            journeyId = route.journeyId;
            entry = 'route_change';
        } else {
            if (!analyticsRoute(this.documentPath)) return refuse('boot_not_on_analytics');
            journeyId = control.journeyId;
            entry = 'boot_load';
        }
        if (!journeyId) return refuse('no_journey');
        const binding: ReadbackActionBinding = {
            stage, journeyId, bootId: control.bootId, releaseSha,
            trafficType: 'canary', runId, runAttempt, entry, capturedAt: Date.now(),
        };
        this.actionBindings.push(binding);
        this.actionCaptures.push({ stage, outcome: 'captured', at: binding.capturedAt });
        return binding;
    }
    /** Journeys to read back. With a class, only journeys whose events carried it (the pre-claim signup is `user`). */
    journeyIds(trafficType?: string): string[] {
        return [...new Set(this.events
            .filter((e) => trafficType === undefined || e.trafficType === trafficType)
            .map((e) => e.journeyId).filter((v): v is string => Boolean(v)))];
    }
    trafficTypes(): string[] { return [...new Set(this.events.map((e) => e.trafficType).filter((v): v is string => Boolean(v)))]; }
}

/** The runtime's own identity accessor — the model that ACTUALLY ran, never the configured intent. */
export async function readSttIdentity(page: Page): Promise<Record<string, unknown> | null> {
    return page.evaluate(() => {
        const w = window as unknown as { __STT_IDENTITY__?: () => Record<string, unknown> };
        try { return w.__STT_IDENTITY__ ? w.__STT_IDENTITY__() : null; } catch { return null; }
    });
}

/**
 * #1258 (Open Mic Stop stall, #1546): the CPU engine's thread configuration as the page reports it — numbers and a flag
 * only, never content. Recorded as evidence on the model-identity row so a rerun can be read against the thread policy
 * that actually ran (reported hardware threads, isolation, and the threads the worker configured). Diagnostic only: it
 * changes no verdict.
 */
export async function readCpuRuntime(page: Page): Promise<Record<string, number | boolean | null>> {
    return page.evaluate(() => {
        const w = window as unknown as { __PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?: Record<string, unknown> };
        const e = w.__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__ ?? {};
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        return {
            hardwareConcurrency: num(navigator.hardwareConcurrency),
            crossOriginIsolated: globalThis.crossOriginIsolated === true,
            requestedThreads: num(e.requestedThreads),
            configuredThreads: num(e.configuredThreads),
            workerReportedThreads: num(e.workerReportedThreads),
        };
    }).catch(() => ({ hardwareConcurrency: null, crossOriginIsolated: null, requestedThreads: null, configuredThreads: null, workerReportedThreads: null }));
}

export const countWords = (value: string): number => value.trim().split(/\s+/).filter(Boolean).length;


/**
 * One product's receipt. A FAIL is recorded AND raised as a soft expectation, so the suite keeps collecting the
 * remaining rows and still ends red; a HOLD is recorded and never raised (it is not a pass and not a finding).
 */
export class RwtReceipt {
    readonly rows: ReceiptRow[] = [];
    readonly meta: Record<string, string | number | boolean | null> = {};
    /** Values this receipt must never publish (#1532 Codex P1 r4125567004); registered as soon as each exists. */
    private readonly forbidden = new Set<string>();

    constructor(readonly suite: string) {
        // #1258 PO 2026-10-12: the think-time this journey pressed with, so a reader knows human vs machine timing.
        this.meta.humanReflexMs = activeHumanReflexMs();
    }

    forbid(...values: Array<string | null | undefined>): void {
        for (const value of values) if (typeof value === 'string' && value.length > 3) this.forbidden.add(value);
    }

    /** The preflight step this journey stopped at, before any Production write; later rows are "not reached". */
    private haltedAt: string | null = null;

    /** Records a pre-write preflight HOLD. Every row recorded after it is HOLD "not reached" (`rowAfterHalt`). */
    halt(step: string, detail: string): void {
        this.rows.push({ step, verdict: 'HOLD', detail });
        this.haltedAt = step;
    }

    /** #1593 (Sam, #1662 RETURN on f527a033 item 1): once written, the receipt is sealed — a late row can never change it. */
    private sealed = false;

    row(step: string, verdict: Verdict, detail: string, evidence?: ReceiptRow['evidence']): void {
        // A late FAIL still fails the test; it never edits the receipt already published.
        if (this.sealed) { if (verdict === 'FAIL') expect.soft(verdict, `${step} (after the receipt was written): ${detail}`).toBe('PASS'); return; }
        const recorded = rowAfterHalt({ step, verdict, detail, evidence }, this.haltedAt);
        this.rows.push(recorded);
        if (recorded.verdict === 'FAIL') expect.soft(recorded.verdict, `${step}: ${recorded.detail}`).toBe('PASS');
    }

    /**
     * #1532 Codex P1 r4119969323: the readback plan binds each stage set to the journey that exercised it
     * (`bindReadbackJourneys`). A required binding with no anchor event is a HOLD row here as well as in the workflow.
     */
    write(testInfo: TestInfo, plan: ReadbackPlan, trafficTypes: string[], userStageJourneyIds: string[] = []): void {
        if (plan.missingBindings.length > 0) {
            // #1258 F3: the closed reason per missing binding (e.g. `share_feedback=no_capture/no_current_boot_control`).
            const reasons = plan.missingBindings.map((label) => `${label}=${plan.bindingReasons?.[label] ?? 'unknown'}`).join(',');
            this.row('readback journey binding', 'HOLD', `no journey emitted the anchor for: ${plan.missingBindings.join(', ')}`,
                { missingBindings: plan.missingBindings.join(','), reasons, sequence: plan.bindingSequence ?? '' });
        }
        // #1593 (live run 2026-10-18, cases 4/8) — the finalizer requires `receipt content-free` on EVERY suite
        // (`ALWAYS_AUTOMATED_ROWS`), documented as written here; only the suites with their own content scan wrote it, so every
        // other suite's receipt failed finalization on a missing row whatever the journey did. For those, the leak guard below
        // IS the content check: any registered value replaces this whole receipt with the redacted failure receipt (no rows),
        // so this PASS can only ever be published when the guard found nothing. A suite's own row is never duplicated.
        if (!this.rows.some((r) => r.step === 'receipt content-free')) {
            this.row('receipt content-free', 'PASS', 'the leak guard found no registered value in the receipt, worksheet or log line');
        }
        const journeyIds = runJourneyIds(plan);
        // Sam, 16 Nov (B): the run's scope, exactly as the workflow set it; the receipt's own acceptance is bounded by it.
        Object.assign(this.meta, runScopeMeta(process.env));
        const acceptance = receiptAcceptance(this.rows);
        const dir = path.resolve('test-results', 'rwt');
        mkdirSync(dir, { recursive: true });
        const body = {
            suite: this.suite,
            release: expectedReleaseSha(),
            meta: this.meta,
            rows: this.rows,
            summary: {
                pass: this.rows.filter((r) => r.verdict === 'PASS').length,
                fail: this.rows.filter((r) => r.verdict === 'FAIL').length,
                hold: this.rows.filter((r) => r.verdict === 'HOLD').length,
                human: this.rows.filter((r) => r.verdict === 'HUMAN').length,
            },
            /**
             * PO 2026-09-25 — ACCEPTANCE, not a count. PASS only when every row passed, including every named human
             * observation (recorded PASS). Any open HOLD or HUMAN row makes it INCOMPLETE, so an all-green automated
             * part can never be read as a completed runbook. `automatedRowsAllPass` states the automated part alone.
             */
            ...acceptance,
            acceptance: scopedAcceptance(acceptance.acceptance, runScopeVerdict(this.meta)),
            // For the readback step: which journeys to read back, under which traffic class and declared stages.
            readback: {
                journeys: plan.journeys, reportedJourneyIds: plan.reportedJourneyIds, missingBindings: plan.missingBindings,
                trafficType: 'canary', trafficTypes, userStageJourneyIds,
            },
            testStatus: testInfo.status ?? null,
        };
        // The leak check runs HERE, over the final outputs, after every row (including the binding HOLD above) exists.
        const out = guardReceiptOutput({
            suite: this.suite, release: body.release, body, worksheet: humanWorksheet(this.suite, body.release, journeyIds, this.rows),
            forbidden: this.forbidden, testStatus: body.testStatus,
        });
        writeFileSync(path.join(dir, `${this.suite}.receipt.json`), out.receiptText);
        this.sealed = true;
        const worksheetPath = path.join(dir, `${this.suite}.human-worksheet.md`);
        if (out.worksheetText === null) rmSync(worksheetPath, { force: true });
        else writeFileSync(worksheetPath, out.worksheetText);
        console.log(out.logLine);
        if (out.leakCount > 0) {
            throw new Error(`RWT receipt contaminated: ${out.leakCount} registered value(s) found; only a redacted failure receipt was written`);
        }
    }
}

/**
 * A named human RWT observation. Content-free: the question and criterion are product copy, never the speech or the
 * coaching text. The run always writes it as `HUMAN` (to be judged — not a pass). The human records PASS/FAIL and an
 * observer in the run's worksheet, and `pnpm rwt:finalize` binds that worksheet to this receipt (suite, deployed SHA,
 * journey ids) and emits the final verdict. There is deliberately NO in-run shortcut: a result supplied during the
 * run would skip that binding.
 */
export function humanObservation(receipt: RwtReceipt, id: string, runbookRow: string, question: string, passCriterion: string): void {
    receipt.row(`human: ${question}`, 'HUMAN', 'named human RWT observation; record PASS/FAIL in this run\'s worksheet, then run pnpm rwt:finalize',
        { observationId: id, runbookRow, passCriterion, recorded: 'pending' });
}

/** v12 preflight: first-use model download vs engine setup timing, from the app's own acquisition receipt(s). */
export function acquisitionTimingRow(receipt: RwtReceipt, tap: AnalyticsTap, journeyIds: readonly string[]): void {
    // Bound to the deployed release and to this run's own journeys (PM 5860859136).
    const release = expectedReleaseSha();
    const own = tap.sent('private_model_acquisition_success')
        .filter((e) => e.releaseSha === release && typeof e.journeyId === 'string' && journeyIds.includes(e.journeyId));
    const v = acquisitionTimingVerdict(own.map((e) => e.acquisition ?? {}));
    receipt.row('model download vs setup timing', v.verdict, v.detail, v.evidence);
}

/** Serialized evidence must never carry these; a match is itself a FAIL row. */
export function receiptContentLeaks(receipt: RwtReceipt, forbidden: readonly string[]): string[] {
    receipt.forbid(...forbidden);   // write() re-checks the final outputs against every registered value
    const serialized = JSON.stringify({ meta: receipt.meta, rows: receipt.rows });
    return forbidden.filter((needle) => needle.length > 3 && serialized.includes(needle));
}

/**
 * WHICH MODEL THIS RUN TARGETS — through the repository's existing one-run switch, never a flag or default change.
 *
 * rc-gates.yml mints a per-run authorization for exactly one cell (`candidate/journey`, e.g. `v4:distil:q4/open_mic`)
 * when dispatched with `comparison_cell`. With no cell, the run records the DEPLOYED DEFAULT and labels it a
 * diagnostic. With a cell, the authorization is checked in Node against GitHub's own record of this run attempt
 * (the same check the #1437 journey uses) and the page is switched to that candidate. Any refusal is a named HOLD
 * — an operator/evidence state, never a finding about a model.
 *
 * Neither path proves the intended base_q4 primary: the switch cannot select base_q4 yet (PM 2026-09-24), so the
 * base_q4 row of every receipt stays HOLD.
 */
export type RunTarget =
    | { mode: 'default'; label: string }
    | { mode: 'switch'; target: string; label: string; authorization: unknown };

export async function resolveRunTarget(journey: 'open_mic' | 'focus_points'): Promise<RunTarget> {
    const file = process.env.MODEL_COMPARISON_AUTHORIZATION_FILE;
    if (!file) return { mode: 'default', label: 'deployed default (diagnostic)' };
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch { throw new Error('HOLD comparison_authorization_unreadable'); }
    const { diagnosticAuthorizationFor } = await import('./practiceLoopJourney');
    const { checkRunAuthority, githubApiGetter, loadRunAuthority } = await import('../../../scripts/human-test/modelComparisonRunAuthority.mjs');
    const runId = process.env.GITHUB_RUN_ID ?? null;
    const runAttempt = process.env.GITHUB_RUN_ATTEMPT ?? null;
    const parsed = JSON.parse(text) as { candidateId?: unknown; journey?: unknown };
    if (parsed.journey !== journey) throw new Error(`HOLD comparison_authorization_wrong_journey (authorized ${String(parsed.journey)}, suite ${journey})`);
    let bundle = null;
    if (runId && /^\d{1,20}$/.test(runId) && runAttempt && /^\d{1,4}$/.test(runAttempt)) {
        try {
            bundle = await loadRunAuthority({
                runId: Number(runId),
                runAttempt: Number(runAttempt),
                githubGet: githubApiGetter({ token: process.env.MODEL_COMPARISON_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN ?? null }),
                fetchRunArtifact: () => Promise.resolve(parsed),
            });
        } catch { bundle = null; }
    }
    const target = String(parsed.candidateId ?? '');
    const decision = diagnosticAuthorizationFor({
        authorizationText: text, runId, runAttempt, bundle, target, origin: APPROVED_ORIGIN, now: Date.now(), check: checkRunAuthority, journey,
    });
    if (!decision.ok) throw new Error(`HOLD ${decision.hold}: ${decision.problems.join('; ')}`);
    const label = target.startsWith('v4:') ? `${target} (comparison evidence, not the base_q4 primary)` : `${target} (diagnostic)`;
    return { mode: 'switch', target, label, authorization: decision.authority.authorization };
}

/** Arms the page (before navigating to /practice) and performs the guarded switch. Returns the switch outcome. */
export async function armCandidateSwitch(page: Page, run: RunTarget, authKey: string): Promise<void> {
    if (run.mode !== 'switch') return;
    await page.addInitScript(({ key, authorization }) => {
        if (location.pathname !== '/practice') return;
        Object.defineProperty(globalThis, Symbol.for(key), { value: authorization, enumerable: false, configurable: true, writable: false });
    }, { key: authKey, authorization: run.authorization });
}

export async function performCandidateSwitch(page: Page, run: RunTarget, journey: string): Promise<string> {
    if (run.mode !== 'switch') return 'not_requested';
    const installed = await expect.poll(async () => page.evaluate(
        () => typeof (window as unknown as { __SS_SWITCH_CANDIDATE__?: unknown }).__SS_SWITCH_CANDIDATE__,
    ), { timeout: 60_000 }).toBe('function').then(() => true).catch(() => false);
    if (!installed) return 'switch_surface_not_installed';
    return page.evaluate(async ({ id, j }) => {
        const w = window as unknown as { __SS_SWITCH_CANDIDATE__?: (c: string, jj: string) => Promise<{ ok: boolean; code?: string }> };
        const result = await w.__SS_SWITCH_CANDIDATE__!(id, j);
        return result.ok ? 'ok' : (result.code ?? 'unknown_failure');
    }, { id: run.target, j: journey });
}

/**
 * #1835 (Sam, #1916 review hold): a capture-capable press inside a shared helper runs the caller's consent readback
 * (`beforeCapture`, e.g. `CaptureConsentGate.confirm`) INSIDE the activation path, immediately before the actual click —
 * after the control wait, the reflex pause and the click guard (`StartActivationOptions.beforeClick`). A refused readback
 * clicks nothing and is never recorded as a product step that failed: it propagates to the journey unchanged. The readback's
 * own time is excluded from every press timing these helpers report. No hook: nothing is read and every path is unchanged.
 */
class CaptureConsentStop extends Error {
    constructor(readonly original: unknown) { super('capture consent stop'); }
}
interface ConsentAtClick extends StartActivationOptions { spentMs(): number }
function consentAtClick(beforeCapture: (() => Promise<void>) | undefined): ConsentAtClick {
    let spent = 0;
    if (!beforeCapture) return { spentMs: () => 0 };
    return {
        beforeClick: async () => {
            const t = Date.now();
            try { await beforeCapture(); } catch (error) { throw new CaptureConsentStop(error); } finally { spent += Date.now() - t; }
        },
        spentMs: () => spent,
    };
}
function rethrowConsentStop(error: unknown): void {
    if (error instanceof CaptureConsentStop) throw error.original;
}

/**
 * The completed review's repeat action (Practice Again / Focus retry). Without a consent hook this is the plain locator
 * click it always was (the RWT reflex wrapper pauses inside it). With one (#1835, Sam's #1916 hold), the node is pinned,
 * the same reflex pause is taken explicitly (an ElementHandle click is not wrapped, so it still happens exactly once), the
 * SAME node is re-checked as the one enabled repeat action, and only then is consent read back and the node clicked, with
 * nothing in between. A refusal clicks nothing.
 */
async function pressRepeatAction(page: Page, again: ReturnType<Page['getByTestId']>, testId: string, consent: StartActivationOptions): Promise<void> {
    if (!consent.beforeClick) { await again.click(); return; }
    const handle = await again.elementHandle({ timeout: 15_000 });
    if (!handle) throw new Error('the repeat action disappeared before activation');
    try {
        const reflexMs = activeHumanReflexMs();
        if (reflexMs > 0) await new Promise((resolve) => setTimeout(resolve, reflexMs));
        const requireSameAction = async (): Promise<void> => {
            const identity = await handle.evaluate((element, expected) => ({
                connected: element.isConnected, control: element.getAttribute('data-testid'),
                disabled: element instanceof HTMLButtonElement ? element.disabled : element.hasAttribute('disabled'),
                unique: document.querySelectorAll(`[data-testid="${expected}"]`).length === 1,
            }), testId);
            if (!identity.connected || identity.control !== testId || identity.disabled || !identity.unique) {
                throw new Error(`the repeat action changed before activation (${JSON.stringify(identity)})`);
            }
        };
        await requireSameAction();
        await consent.beforeClick();
        // The readback is a server read and can take a while: the action must still be the same enabled node when it returns.
        await requireSameAction();
        await handle.click({ timeout: 15_000 });
    } finally {
        await handle.dispose().catch(() => undefined);
    }
}

/**
 * Whether the app has finished with a stopped take, from its runtime state: true only in a state recognised as terminal; false
 * when it is still in a recognised unfinished state at the bound; null when no recognised state was read last (never a finish).
 */
async function waitForTakeFinished(page: Page, timeoutMs = 120_000): Promise<boolean | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const state = runtimeStateWord(await page.evaluate(() => document.documentElement.getAttribute('data-runtime-state')).catch(() => null));
        if (state !== null && TERMINAL_RUNTIME_STATES.has(state)) return true;
        if (Date.now() >= deadline) return state === null ? null : false;
        await page.waitForTimeout(250);
    }
}

/**
 * THE NEXT START (#1471 / #1521 pattern). From a fresh `/session`, the next take must begin without the Progress
 * hold: no "Finishing up your last session" at rest or during Start, recording within the ceiling, and the actual wait
 * reported. It must then STOP and the microphone must be confirmed OFF (every acquired audio track ended). A take
 * that cannot be stopped, or a microphone left live, is a failure (PM 2026-09-25) — never a successful next Start.
 * On any failure a bounded teardown is attempted before run-owned cleanup; its outcome is reported, not assumed.
 */
export async function nextStartEvidence(page: Page, label: string, beforeCapture?: () => Promise<void>,
    /** J1 option B: hold the take past the 5 s save minimum before its Stop (default: Stop at once, as Focus designs it). */
    opts: { holdPastSaveMinimum?: boolean;
        /** #2055 (#2106): open /session in the caller's admitted document (router move, no new document). false: it did not
         *  open there, and nothing is pressed. Default (every other caller): unchanged `page.goto`. */
        openSession?: (route: string) => Promise<boolean> } = {}): Promise<{
    /** The hold past the 5 s save minimum; null when no hold was asked for. */
    saveHold: SaveHold | null;
    holdSeen: boolean; nextStartMs: number | null; stopped: boolean; liveTracksAfterStop: number | null; reason: string | null;
    startFailure: StartFailureState | null;
    /** After a completed Stop: the app finished with the take (null: its state was not read). Absent when no Stop completed. */
    finished?: boolean | null;
    /** A take held past the save minimum: its own new saved session showed (null: the session before it was not read, so no new one can be told). Absent for any other take. */
    savedNew?: boolean | null;
}> {
    const FINISHING_UP = /Finishing up your last session/;
    if (opts.openSession) {
        if (!(await opts.openSession('/session'))) {
            return { saveHold: null, holdSeen: false, nextStartMs: null, stopped: false, liveTracksAfterStop: null, reason: 'the session page did not open in the journey\'s own document', startFailure: null };
        }
    } else {
        await page.goto('/session');
    }
    try {
        await expect(page.getByTestId('mic-status')).toContainText('Mic ready on this device', { timeout: 60_000 });
    } catch {
        return { saveHold: null, holdSeen: false, nextStartMs: null, stopped: false, liveTracksAfterStop: null, reason: 'the session page did not reach rest (mic-status)', startFailure: null };
    }
    let holdSeen = (await page.getByText(FINISHING_UP).count()) > 0;
    const watch = setInterval(() => {
        void page.getByText(FINISHING_UP).count().then((n) => { if (n > 0) holdSeen = true; }).catch(() => undefined);
    }, 250);
    const savedBefore = opts.holdPastSaveMinimum ? await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id')).catch(() => undefined) : undefined;
    const consent = consentAtClick(beforeCapture);
    const startedAt = Date.now();
    let nextStartMs: number | null = null;
    let recordingAt = 0;
    try {
        await startBenchmarkRecording(page, label, undefined, consent);
        await expectBenchmarkRecordingStarted(page, label);
        recordingAt = Date.now();
        nextStartMs = recordingAt - startedAt - consent.spentMs();
    } catch (error) {
        clearInterval(watch);
        // A refused readback clicked nothing: no take, so no teardown and no start-failure evidence; the journey stops.
        rethrowConsentStop(error);
        const startFailure = await readStartFailureState(page);
        const tracks = await boundedTeardown(page, label);
        return { saveHold: null, holdSeen, nextStartMs: null, stopped: false, liveTracksAfterStop: tracks, reason: 'the next Start did not begin recording', startFailure };
    }
    clearInterval(watch);
    // J1 option B: the hold clicks the validated recorder's own Stop itself; a failed hold still stops whatever is recording.
    const held = opts.holdPastSaveMinimum ? await holdThenStop(page, recordingAt) : null;
    const saveHold = held?.hold ?? null;
    try {
        if (held?.clicked) await confirmBenchmarkStopped(page, label);
        else await stopBenchmarkRecording(page, label);
    } catch {
        const tracks = await boundedTeardown(page, label);
        return { saveHold, holdSeen, nextStartMs, stopped: false, liveTracksAfterStop: tracks, reason: 'the next take could not be stopped', startFailure: null };
    }
    const live = await expect.poll(() => liveMicTracks(page), { timeout: 10_000 }).toBe(0).then(() => 0).catch(async () => liveMicTracks(page));
    // Nightly 51804393186: the recorder leaves the page as soon as Stop is pressed, while the take is still being saved. The journey
    // moved on 0.04 s later and a new document cut that save off, so the take was never saved and its account could not be deleted.
    // Wait, bounded, until the app itself has finished with the take. nextTakeOutcome judges it; nothing leaves the page unproven.
    const finished = await waitForTakeFinished(page);
    // A take held past the save minimum must also show its own saved session, distinct from the one before it.
    const savedNew = !opts.holdPastSaveMinimum ? undefined : savedBefore === undefined ? null
        : finished === true && await waitForNewPersistedSession(page, savedBefore, 30_000) !== null;
    return { saveHold, holdSeen, nextStartMs, stopped: true, finished, ...(savedNew === undefined ? {} : { savedNew }), liveTracksAfterStop: live, reason: live === 0 ? (saveHold?.reason ?? null) : 'the microphone stayed live after Stop', startFailure: null };
}

/**
 * J1.c (Sam, 21 Nov) — THE SHORT STOP, a separately addressable substep of the shared runner. From a fresh `/session`: arm the
 * page's own probe, read the account's rows, press Start once, Stop as soon as the recorder is recording, then wait (bounded)
 * until the recorder is gone, no save request is pending and the page has said what happened. It returns observations only;
 * the verdict is the nightly oracle's (`shortStopRow` in rwtShortStop.ts feeds `shortStopVerdict`). Anything it could not
 * observe stays null, which the oracle holds. Like the next Start, a take that will not stop gets the bounded teardown, and a
 * refused consent readback clicked nothing and stops the journey.
 * Nightly audit Dec 23 (#8): it also reads the page's persisted session id at rest and after settling (same-page attribute reads),
 * and, from the journey's own analytics tap (`telemetry`), the `session_saved` events sent after its Start. No new wait.
 */
export async function shortStopEvidence(page: Page, label: string, readRows: () => Promise<SessionRow[] | null>,
    beforeCapture?: () => Promise<void>, telemetry?: SentEventsView): Promise<ShortStopObservation> {
    const obs = emptyShortStopObservation();
    await page.goto('/session');
    try {
        await expect(page.getByTestId('mic-status')).toContainText('Mic ready on this device', { timeout: 60_000 });
    } catch {
        return { ...obs, startPressed: false, reason: 'the session page did not reach rest (mic-status)' };
    }
    const tap = new ShortStopSaveTap();
    tap.attach(page.context());
    const counts = (): Partial<ShortStopObservation> => ({ acceptedCompletingSaves: tap.acceptedCompletingSaves, acceptedFailedMarks: tap.acceptedFailedMarks,
        acceptedUnreadableSaves: tap.acceptedUnreadable, pendingSaves: tap.pending, coachingRequests: tap.coachingRequests });
    try {
        await armShortStopProbe(page);
        obs.rowsBefore = await readRows();
        obs.persistedIdBefore = await readPersistedId(page);
        const consent = consentAtClick(beforeCapture);
        const sentWindow = telemetry ? sentFrom(telemetry, Date.now()) : null;
        try {
            await startBenchmarkRecording(page, label, undefined, consent);
            await awaitStopUsable(page);
        } catch (error) {
            // A refused readback clicked nothing: no take, so no teardown; the journey stops.
            rethrowConsentStop(error);
            const probe = await readShortStopProbe(page);
            const tracks = await boundedTeardown(page, label);
            return { ...obs, ...stopFacts(probe), ...shownFacts(probe), ...counts(), liveTracksAfterStop: tracks, reason: 'the short-Stop take did not begin recording' };
        }
        try {
            await stopBenchmarkRecording(page, label, SHORT_STOP_SETTLE_MS);
        } catch {
            const probe = await readShortStopProbe(page);
            const tracks = await boundedTeardown(page, label);
            return { ...obs, ...stopFacts(probe), ...shownFacts(probe), ...counts(), liveTracksAfterStop: tracks, reason: 'the short-Stop take could not be stopped' };
        }
        const { probe, settled, finalizing, runtimeState } = await awaitShortStopSettled({
            readProbe: () => readShortStopProbe(page),
            recorderGone: async () => (await page.getByTestId('recorder-bar').count()) === 0,
            pendingSaves: () => tap.pending,
            runtimeState: () => page.evaluate(() => document.documentElement.getAttribute('data-runtime-state')),
        });
        obs.settled = settled;
        obs.finalizing = finalizing;
        obs.runtimeState = runtimeState;
        obs.rowsAfter = await readRows();
        obs.persistedIdAfter = await readPersistedId(page);
        const live = await expect.poll(() => liveMicTracks(page), { timeout: 10_000 }).toBe(0).then(() => 0).catch(async () => liveMicTracks(page).catch(() => null));
        obs.sessionSavedSent = telemetry ? sessionSavedSince(telemetry, sentWindow) : null;
        return { ...obs, ...stopFacts(probe), ...shownFacts(probe), ...counts(), liveTracksAfterStop: live };
    } finally {
        tap.detach();
    }
}

/**
 * Last-resort teardown: one more Stop attempt, read the live-track count ON THIS PAGE (a new document has no
 * counter, so a later read would prove nothing), then leave the page so the browser releases the capture.
 */
async function boundedTeardown(page: Page, label: string): Promise<number | null> {
    await stopBenchmarkRecording(page, `${label}-teardown`, 20_000).catch(() => undefined);
    const live = await liveMicTracks(page).catch(() => null);
    await page.goto('about:blank').catch(() => undefined);
    return live;
}

/**
 * #1258 PM 6132878919 — FAIL FAST AFTER A FATAL START FAILURE. Alpha run 38304068207 hung for 32 minutes: the next
 * Start failed, `boundedTeardown` left the page on about:blank, and the Focus-only product-switch step then waited
 * forever for the Products menu on that blank page. A step that drives the CURRENT page (no fresh navigation of its own)
 * first calls `stopIfPageTornDown`: on a torn-down page it records one FAIL row naming why and throws
 * `RwtJourneyStopped`, so the spec's `finally` still writes the receipt and runs run-owned cleanup, and the test fails.
 */
export const JOURNEY_STOPPED_ROW = 'journey stopped after a fatal failure';
export class RwtJourneyStopped extends Error {
    constructor(readonly afterStep: string) {
        super(`${JOURNEY_STOPPED_ROW}: the page was torn down after "${afterStep}"`);
        this.name = 'RwtJourneyStopped';
    }
}
export function stopIfPageTornDown(receipt: RwtReceipt, page: Page, afterStep: string, nextStep: string): void {
    if (!page.isClosed() && page.url() !== 'about:blank') return;
    receipt.row(JOURNEY_STOPPED_ROW, 'FAIL',
        `the page was torn down after "${afterStep}", so "${nextStep}" and the steps after it did not run`,
        { afterStep, nextStep });
    throw new RwtJourneyStopped(afterStep);
}

/**
 * #2262 review items 1–2 (Sam's mapping): what preparing the on-device model ended in, as the journey's stop row.
 * - `model-init-failed`: the app reported a settled terminal model failure. A PRODUCT FAIL with the fixed reason
 *   `private-model-start-failed`, never a harness INVALID_SETUP.
 * - `setup-deadline` / `setup-unobserved` / `setup-ambiguous`: the harness could not establish a settled state. An explicit
 *   HOLD with that reason, so it is never read as a pass or as a product failure.
 * Either way the journey stops so its `finally` still writes the receipt and runs run-owned cleanup. Other errors pass through.
 */
export const PRIVATE_MODEL_STOP_REASONS = Object.freeze({
    'model-init-failed': { verdict: 'FAIL', reason: 'private-model-start-failed' },
    'setup-deadline': { verdict: 'HOLD', reason: 'private-setup-deadline' },
    'setup-unobserved': { verdict: 'HOLD', reason: 'private-setup-unobserved' },
    'setup-ambiguous': { verdict: 'HOLD', reason: 'private-setup-ambiguous' },
} as const);
export async function stopOnPrivateModelStartFailure<T>(receipt: RwtReceipt, step: string, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (!(error instanceof PrivateModelReadinessError) || !Object.prototype.hasOwnProperty.call(PRIVATE_MODEL_STOP_REASONS, error.code)) throw error;
        const { verdict, reason } = PRIVATE_MODEL_STOP_REASONS[error.code];
        receipt.row(JOURNEY_STOPPED_ROW, verdict, verdict === 'FAIL'
            ? `the on-device model did not start, so "${step}" and the steps after it did not run`
            : `the on-device model's setup state could not be established (${error.code}), so "${step}" and the steps after it did not run`,
            { afterStep: step, reason });
        throw new RwtJourneyStopped(step);
    }
}

/**
 * One entitlement row from the first `check-usage-limit` verdict the page received. `requiredSeconds` is the
 * recording time this journey needs; no observed verdict is a HOLD (the gate proves nothing), never a pass.
 */
export async function entitlementRow(receipt: RwtReceipt, tap: EntitlementTap, requiredSeconds: number): Promise<void> {
    await tap.settle();
    const first = tap.responses[0];
    const o = observeEntitlement(first);
    if (o.state === 'unobserved') { receipt.row('new-account entitlement', 'HOLD', 'no check-usage-limit response was observed'); return; }
    // #1593 (Sam 1792503928): an unusable answer proves nothing about the account, so it is a HOLD, never "not entitled".
    if (o.state === 'unavailable') {
        receipt.row('new-account entitlement', 'HOLD', `entitlement unverified: the check-usage-limit response was unusable (${o.reason})`, entitlementEvidence(o));
        return;
    }
    const verdict = evaluateThreeRecordingEntitlement(first as EntitlementResponse, requiredSeconds);
    const canStart = o.canStart;
    receipt.row('new-account entitlement', canStart && verdict.ok ? 'PASS' : 'FAIL',
        canStart && verdict.ok ? 'the server let the new account start, with room for this journey'
            : `the server did not entitle the new account (${verdict.ok ? 'can_start false' : verdict.reason})`,
        entitlementEvidence(o));
}

/**
 * "PRACTICE AGAIN", THROUGH THE CONTROLS A PERSON PRESSES (PM 2026-09-26, after #1533).
 *
 * The fresh-session next Start (`nextStartEvidence`) never touches the two repeat actions the runbook uses, and
 * #1533 showed that is where a stale "Finishing up" could land. So, from the saved session's Analytics detail:
 *   1. press the ONE practice action (`saved-review-practice`): the same product opens — for Focus Points the same set,
 *      every point pending again (compared in memory; only booleans reach the receipt);
 *   2. record a short take that SAVES (≥ the 5 s no-persist guard), so the completed-session review appears;
 *   3. press that review's own repeat action (Open Mic "Practice this again" / Focus "Retry this set") at once — the
 *      just-saved take's own evaluation must not hold it: it is enabled, no "Finishing up" shows, recording starts;
 *   4. stop within the no-persist guard (nothing more is saved) and confirm every microphone track ended.
 * A step the page never reached is a HOLD with its reason — never a PASS. The detail is opened by URL; the list path
 * into it is proven by the reopen rows.
 */
/**
 * #1258 R6 (PM 6134474736) — the reopened Focus set is the SAME set, in the SAME order, every point pending again:
 * exactly as many rows as points, each row's own label equal to its point, and every status `pending`.
 */
export function sameOrderedPendingSet(labels: readonly string[], statuses: readonly (string | null)[], points: readonly string[]): boolean {
    return labels.length === points.length && statuses.length === points.length
        && points.every((point, i) => labels[i].trim() === point.trim())
        && statuses.every((status) => status === 'pending');
}

/** #1258 (PM 5944997435): one outer bound per diagnostic read, and a short per-call timeout inside it. */
const STEP_DIAGNOSTIC_BOUND_MS = 10_000;
const STEP_DIAGNOSTIC_READ_MS = 3_000;

/**
 * #1258 alpha run 38298685079: the review's repeat Start and a fresh next Start both failed to begin recording, and the
 * helper's catch swallowed WHY. When a Start does not begin, the page's visible state is classified into a closed enum.
 * The status text is read only to classify it and is never recorded. Product copy: `ENGINE_RETIRE_UNCONFIRMED_MESSAGE`
 * (useSessionLifecycle.ts), the lease block (recordingLeasePolicy.ts) and the Progress hold.
 */
export type StartRefusalClass = 'engine_unconfirmed' | 'lease_blocked' | 'finishing_up' | 'prior_unsaved' | 'start_error' | 'none_visible';
const START_REFUSAL_PATTERNS: ReadonlyArray<readonly [StartRefusalClass, RegExp]> = [
    ['engine_unconfirmed', /could not confirm the last recording stopped/i],
    // J5.c copy first; the older wordings stay so a run against an older release is still classified.
    ['lease_blocked', /A recording on your account is still running elsewhere|A recording is active on .+?\. Stop it there(?:, or press Start again to take over here| before trying again here)/i],
    ['finishing_up', /Finishing up your last session/i],
    // #1600 review (6133231405): the controller's refusal while a previous recording is unresolved — the likely next-Start
    // refusal in runs 38298685079 / 38304068207. Before `start_error`, whose generic "save" wording it would otherwise hit.
    ['prior_unsaved', /Finish saving your previous recording before starting a new one/i],
    ['start_error', /(?:could ?n[o']t|unable to|failed to) (?:start|record|save)|microphone (?:access )?(?:is )?(?:blocked|denied)/i],
];
export function classifyStartRefusal(texts: readonly string[]): StartRefusalClass {
    for (const [kind, pattern] of START_REFUSAL_PATTERNS) if (texts.some((t) => pattern.test(t))) return kind;
    return 'none_visible';
}

/** Content-free page state when a Start did not begin recording: closed enums, booleans and the controller's own states. */
export interface StartFailureState {
    refusalClass: StartRefusalClass | null; runtimeState: string | null; sessionState: string | null;
    persisted: boolean | null; modelStatus: string | null;
    micStartPresent: boolean | null; micStartDisabled: boolean | null; recorderStopPresent: boolean | null;
    repeatActionPresent: boolean | null; repeatActionDisabled: boolean | null;
    controllerState: string | null; serviceState: string | null; readTimedOut: boolean;
}
const UNREAD_START_FAILURE: StartFailureState = {
    refusalClass: null, runtimeState: null, sessionState: null, persisted: null, modelStatus: null,
    micStartPresent: null, micStartDisabled: null, recorderStopPresent: null, repeatActionPresent: null, repeatActionDisabled: null,
    controllerState: null, serviceState: null, readTimedOut: true,
};
export async function readStartFailureState(page: Page): Promise<StartFailureState> {
    const read = page.evaluate(() => {
        const root = document.documentElement;
        const node = (tid: string) => document.querySelector(`[data-testid="${tid}"]`) as HTMLElement | null;
        const control = (tid: string) => { const n = node(tid); return { present: !!n, disabled: n ? n.hasAttribute('disabled') : null }; };
        const short = (v: unknown) => (typeof v === 'string' && /^[A-Za-z_-]{1,40}$/.test(v) ? v : null);
        const debug = (window as unknown as { __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown> }).__SPEECH_RUNTIME_DEBUG__?.() ?? {};
        const texts = Array.from(document.querySelectorAll('[role="alert"],[role="status"],[data-testid="mic-status"]'))
            .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').slice(0, 400));
        const start = control('mic-start'); const repeat = control('verdict-practice-again');
        return {
            texts,
            runtimeState: short(root.getAttribute('data-runtime-state')),
            sessionState: short(document.querySelector('[data-testid="session-shell"]')?.getAttribute('data-session-state')),
            persisted: root.hasAttribute('data-session-persisted') ? root.getAttribute('data-session-persisted') === 'true' : null,
            modelStatus: short(document.querySelector('[data-model-status]')?.getAttribute('data-model-status')),
            micStartPresent: start.present, micStartDisabled: start.disabled, recorderStopPresent: !!node('recorder-stop'),
            repeatActionPresent: repeat.present, repeatActionDisabled: repeat.disabled,
            controllerState: short(debug.controllerState), serviceState: short(debug.serviceState),
        };
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), STEP_DIAGNOSTIC_READ_MS));
    const raw = await Promise.race([read, timeout]).catch(() => null);
    if (!raw) return UNREAD_START_FAILURE;
    // The status texts are classified here and dropped: only the closed enum leaves this function.
    const { texts, ...state } = raw;
    return { ...state, refusalClass: classifyStartRefusal(texts), readTimedOut: false };
}

/** Flat receipt evidence for a Start that did not begin; every field null when the Start was not a failure. */
export function startFailureEvidence(s: StartFailureState | null): Record<string, string | boolean | null> {
    const v = s ?? { ...UNREAD_START_FAILURE, readTimedOut: false };
    return {
        refusalClass: v.refusalClass, runtimeState: v.runtimeState, sessionState: v.sessionState, persisted: v.persisted,
        modelStatus: v.modelStatus, micStartPresent: v.micStartPresent, micStartDisabled: v.micStartDisabled,
        recorderStopPresent: v.recorderStopPresent, repeatActionPresent: v.repeatActionPresent, repeatActionDisabled: v.repeatActionDisabled,
        controllerState: v.controllerState, serviceState: v.serviceState, startFailureReadTimedOut: s ? s.readTimedOut : null,
    };
}

export interface PracticeAgainEvidence {
    /** J1 option B (Sam, 21 Nov): the repeated take's hold past the 5 s save minimum; null when the caller asked for no hold. */
    saveHold?: SaveHold | null;
    analyticsActionOpened: boolean | null; sameSetPending: boolean | null;
    reviewReached: boolean | null; afterActionEnabledMs: number | null; holdSeen: boolean;
    /** The session id of the short take this pass saved (for the saved-product-marker row); null when not reached. */
    savedSessionId: string | null;
    afterStartMs: number | null; stopped: boolean; liveTracksAfterStop: number | null; reason: string | null;
    /** #1258 (PM 5944997435): the practice action's content-free state before the click, and after a click that did not open /session. */
    actionBefore: PracticeActionState | null; actionAfter: PracticeActionState | null;
    /** #1258 run 38298685079: did the short (save) take persist as a NEW session, read from the page's own attributes. */
    saveTakePersisted: boolean | null; saveTakeNewSession: boolean | null;
    /**
     * #1258 (PM 6200778538) — the gate assertions that replace "no Finishing up copy at all": was the repeat action ever
     * ENABLED while the honest "Finishing up" wait was still shown (a fence violation), and the four separately recorded
     * timings. Null where not observed; `pressToWarmupDoneMs` is null when the product's native trace is unavailable.
     */
    enabledWhileHolding: boolean | null;
    stopToSaveMs: number | null; saveToGateClearMs: number | null; pressToWarmupDoneMs: number | null; pressToRecordingMs: number | null;
    /** Content-free page state when the review's repeat Start did not begin recording; null when it began or was not tried. */
    startFailure: StartFailureState | null;
    /** AHT-01 Option 1: epoch ms when the review's repeat take (B) was observed RECORDING; null when not reached. */
    repeatRecordingAt?: number | null;
    /**
     * #1258 smoke run 38654466793 (PM 6181247850): the closed sub-step at which the SAVE take stopped progressing — the step
     * being attempted when it failed. Null when the review was reached or the save take was never tried.
     */
    saveTakeFailedStep: PracticeSaveTakeStep | null;
    /** Whether the save take's Start and Stop presses were actually completed (never inferred from teardown). */
    saveTakeStartPressed: boolean; saveTakeStopPressed: boolean;
    /** Content-free page state read BEFORE teardown when the save take did not reach the review (bounded; may be unread). */
    saveTakeFailure: StartFailureState | null;
}
/** The save take's sub-steps, in order: mic ready → Start pressed → recording confirmed → Stop pressed → review shown. */
export type PracticeSaveTakeStep = 'mic_ready' | 'start' | 'recording_started' | 'stop' | 'review';
/**
 * #1593 — the saved take's identity as the page reports it NOW (`data-session-persisted-id` / `data-session-persisted`).
 * Read after the persistence wait; `saveTakeNewSession` is null while no id is reported.
 */
export async function savedTakeIdentity(
    page: Pick<Page, 'evaluate'>, previousSessionId: string | null,
): Promise<{ savedSessionId: string | null; saveTakePersisted: boolean; saveTakeNewSession: boolean | null }> {
    const savedSessionId = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
    const saveTakePersisted = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted') === 'true');
    return { savedSessionId, saveTakePersisted, saveTakeNewSession: savedSessionId !== null ? savedSessionId !== previousSessionId : null };
}

/** The default Practice-again save take: just past the product's 5 s no-persist guard, so the take saves. */
export const SAVE_TAKE_PERSIST_MS = 7_000;
/**
 * AHT-01 same-target-numeric: a CANDIDATE Open Mic save-take duration intended to make the repeat comparable. Progress
 * eligibility is >= 30 s and >= 75 words (buildProgressEvaluation.ts PROGRESS_ELIGIBILITY); the 7 s take sits below it by
 * construction. Candidate sizing only (uniform-rate arithmetic, not a guarantee): open_mic_tts.wav loops every 60.65 s
 * (45.6 s speech + 15.1 s silence, 129 scripted words), so a 42 s window holds >= 26.9 s of scripted speech at any loop phase
 * and is shorter than the script. Neither proves a recognised word count, eligibility or unequal stored counts: the repeat's
 * stored evaluation is read and reported, the numeric adapter's own checks decide, and an ineligible or unread repeat stays
 * HOLD; "coaching differs between takes" keeps its equal-count HOLD.
 *
 * Time budget: NOT proven here. It adds 35 s inside the unchanged AHT-01 test budget (1,500 s, pinned in the cloud-test config).
 * Observed reference only: run 43065574631's whole spec step took 250 s (17:11:44–17:15:54 UTC). Validating the budget and the
 * finalize-cleanup reserve against this duration is an explicit integration requirement.
 */
export const OPEN_MIC_COMPARABLE_SAVE_TAKE_MS = 42_000;
export const saveTakeDuration = (ms: unknown): number =>
    typeof ms === 'number' && Number.isInteger(ms) && ms >= SAVE_TAKE_PERSIST_MS && ms <= 120_000 ? ms : SAVE_TAKE_PERSIST_MS;

export async function practiceAgainEvidence(
    page: Page, label: string, sessionId: string, product: 'open_mic' | 'focus_points', pointLabels: readonly string[] = [],
    /** #1532 Codex P1 r4124290575: called right after the SAVE take's Stop, so the caller can close that take's sent-stream window. */
    onSaveTakeStopped?: () => void,
    /** How long the save take records (default SAVE_TAKE_PERSIST_MS; out-of-range values fall back to it). `beforeCapture`
     *  (#1835): the caller's consent readback, awaited immediately before the save take's Start and the repeat action's press. */
    opts: { saveTakeMs?: number; beforeCapture?: () => Promise<void>;
        /** J3.b controlled fixture only: feed the original audio once the save take can hear it. */
        onSaveTakeRecording?: () => Promise<void>;
        /** J1 option B: hold the repeated take past the 5 s save minimum before its Stop (default: Stop at once). */
        holdRepeatPastSaveMinimum?: boolean;
        /** J1.b D2 (PO 2026-12-20): awaited once the repeat action is enabled (after the save take's Stop), before the press's
         *  timers and its consent readback, so it never moves press → recording or the readback away from the click. */
        beforeRepeatPress?: () => Promise<void>;
        /** Focus (PO 2026-12-23, item 7): awaited once the review's repeat is recording, after its press timings are taken. */
        onRepeatRecording?: () => Promise<void>;
        /** J1.b (Sam, 22 Nov): a side check of the SAVE take, started once the repeat records and run inside its hold. PO
         *  12-20: the repeat keeps recording until the check settles, never past `closesAt` (45 s). Awaited after the Stop, on every path. */
        duringRepeatHold?: (w: { savedSessionId: string | null; closesAt: number; saveTakeStoppedAt: number | null }) => Promise<void>;
        /** PO 2026-12-22 (J1.b pace proof): the repeat's own recording cap (default REPEAT_HOLD_MAX_MS). The side check's
         *  `closesAt` stays at REPEAT_HOLD_MAX_MS, so the save take's claim window is unchanged; only the repeat records longer. */
        repeatHoldMaxMs?: number;
        /** #2055 (J3.b): open the Analytics detail in the caller's admitted document (router move, no new document). false:
         *  the detail did not open there, and the take is never started. Default (every other caller): unchanged `page.goto`. */
        openDetail?: (route: string) => Promise<boolean> } = {},
): Promise<PracticeAgainEvidence> {
    const FINISHING_UP = /Finishing up your last session/;
    const ev: PracticeAgainEvidence = {
        analyticsActionOpened: null, sameSetPending: null, reviewReached: null, afterActionEnabledMs: null,
        holdSeen: false, afterStartMs: null, stopped: false, liveTracksAfterStop: null, reason: null, savedSessionId: null,
        actionBefore: null, actionAfter: null, saveTakePersisted: null, saveTakeNewSession: null, enabledWhileHolding: null, stopToSaveMs: null, saveToGateClearMs: null, pressToWarmupDoneMs: null, pressToRecordingMs: null, startFailure: null,
        saveTakeFailedStep: null, saveTakeStartPressed: false, saveTakeStopPressed: false, saveTakeFailure: null,
    };
    if (opts.openDetail) {
        if (!(await opts.openDetail(`/analytics/${sessionId}`))) {
            ev.reason = 'the Analytics detail did not open in the journey\'s own document';
            return ev;
        }
    } else {
        await page.goto(`/analytics/${sessionId}`);
    }
    const practice = page.getByTestId('saved-review-practice');
    try {
        await expect(practice).toBeEnabled({ timeout: 30_000 });
    } catch {
        ev.reason = 'the Analytics detail showed no enabled practice action';
        return ev;
    }
    ev.actionBefore = await readPracticeActionState(page, { boundMs: STEP_DIAGNOSTIC_BOUND_MS, readTimeoutMs: STEP_DIAGNOSTIC_READ_MS });
    await practice.click();
    ev.analyticsActionOpened = await page.waitForURL('**/session', { timeout: 30_000 }).then(() => true).catch(() => false);
    if (!ev.analyticsActionOpened) {
        ev.actionAfter = await readPracticeActionState(page, { boundMs: STEP_DIAGNOSTIC_BOUND_MS, readTimeoutMs: STEP_DIAGNOSTIC_READ_MS });
        ev.reason = 'the practice action did not open the session page';
        return ev;
    }
    if (product === 'focus_points') {
        const rail = page.getByTestId('focus-points-rail');
        const shown = await rail.waitFor({ timeout: 30_000 }).then(async () => {
            const rows = await rail.getByTestId(/^focus-point-\d+$/).all();
            // #1258 R6: the row's text starts with its numbered marker ("1", "2", …), so the label is read from the row's
            // own label paragraph, never the whole row (run 38304068207 failed the same pending set on that prefix).
            const labels = await Promise.all(rows.map((r) => r.locator('p').first().innerText({ timeout: 5_000 }).catch(() => '')));
            const statuses = await Promise.all(rows.map((r) => r.getAttribute('data-status')));
            return sameOrderedPendingSet(labels, statuses, pointLabels);
        }).catch(() => false);
        ev.sameSetPending = shown;
    }
    // PM 6181247850: one catch used to cover the whole save take and lose which boundary failed. Each sub-step is now
    // named before it is attempted, and the presses that actually completed are recorded.
    let step: PracticeSaveTakeStep = 'mic_ready';
    let savedAtForGate: number | null = null;
    let stopClickedAt: number | null = null;
    try {
        await expect(page.getByTestId('mic-status')).toContainText('Mic ready on this device', { timeout: 60_000 });
        step = 'start';
        await startBenchmarkRecording(page, `${label}-save`, undefined, consentAtClick(opts.beforeCapture));
        ev.saveTakeStartPressed = true;
        step = 'recording_started';
        await expectBenchmarkRecordingStarted(page, `${label}-save`);
        await opts.onSaveTakeRecording?.();
        await page.waitForTimeout(saveTakeDuration(opts.saveTakeMs)); // past the 5 s no-persist guard, so this take saves
        step = 'stop';
        // Codex P2 r4278702635: the flag is set when the CLICK resolves, inside the helper — so `stop` with the flag true
        // means the click happened and the post-Stop settle failed; false means the click itself failed.
        await stopBenchmarkRecording(page, `${label}-save`, undefined, () => { ev.saveTakeStopPressed = true; stopClickedAt = Date.now(); });
        onSaveTakeStopped?.();
        step = 'review';
        await expect(page.locator('[data-testid="session-shell"][data-session-state="after"]')).toBeVisible({ timeout: 60_000 });
        ev.reviewReached = true;
        ev.savedSessionId = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
        ev.saveTakePersisted = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted') === 'true');
        ev.saveTakeNewSession = ev.savedSessionId !== null ? ev.savedSessionId !== sessionId : null;
        // Stop → save: when the take is actually persisted (bounded; null when it never was within the wait).
        // A timing is evidence only: its read can never change the step's outcome.
        const savedAt = await Promise.resolve()
            .then(() => page.waitForFunction(() => document.documentElement.getAttribute('data-session-persisted') === 'true',
                null, { timeout: 60_000 }))
            .then(() => Date.now()).catch(() => null);
        ev.stopToSaveMs = stopClickedAt !== null && savedAt !== null ? savedAt - stopClickedAt : null;
        savedAtForGate = savedAt;
        // #1593 (Sam case-1 diagnosis, run 39136771332): the identity read above is a snapshot taken when the review
        // appeared — BEFORE persistence (`saveTakePersisted:false` there while the take saved 7.9 s later). Re-read it after
        // the bounded persistence wait, so downstream readers (the two-take coaching read, product markers) bind the take
        // that was actually saved, never a stale pre-save value.
        Object.assign(ev, await savedTakeIdentity(page, sessionId));
    } catch (error) {
        rethrowConsentStop(error);
        ev.reviewReached = false;
        ev.saveTakeFailedStep = step;
        // Read WHY before teardown navigates away; a timed-out read stays marked unread and the failure stands.
        ev.saveTakeFailure = await readStartFailureState(page).catch(() => UNREAD_START_FAILURE);
        ev.liveTracksAfterStop = await boundedTeardown(page, `${label}-save`);
        ev.reason = `the practice take did not reach the completed-session review (stopped at: ${step})`;
        return ev;
    }
    // The completed review's own repeat action, pressed as soon as it is offered.
    const again = page.getByTestId(product === 'focus_points' ? 'focus-points-retry' : 'verdict-practice-again');
    ev.holdSeen = (await page.getByText(FINISHING_UP).count()) > 0;
    ev.enabledWhileHolding = false;
    // The FENCE, observed: the action must never be enabled while the honest "Finishing up" wait is still shown.
    const watch = setInterval(() => {
        void Promise.all([page.getByText(FINISHING_UP).count(), again.isEnabled().catch(() => false)]).then(([n, enabled]) => {
            if (n > 0) ev.holdSeen = true;
            if (n > 0 && enabled) ev.enabledWhileHolding = true;
        }).catch(() => undefined);
    }, 250);
    const offeredAt = Date.now();
    try {
        await expect(again).toBeEnabled({ timeout: 15_000 });
        ev.afterActionEnabledMs = Date.now() - offeredAt;
        ev.saveToGateClearMs = savedAtForGate !== null ? Math.max(0, Date.now() - savedAtForGate) : null;
        await opts.beforeRepeatPress?.();
        // The product's own controller trace, armed just before the press, times press → warm-up done.
        const pressPerf = await Promise.resolve().then(() => page.evaluate(() => {
            const w = window as unknown as { __NATIVE_BROWSER_TRACE__?: unknown[] };
            w.__NATIVE_BROWSER_TRACE__ = w.__NATIVE_BROWSER_TRACE__ ?? [];
            return performance.now();
        })).catch(() => null);
        const pressedAt = Date.now();
        const consent = consentAtClick(opts.beforeCapture);
        await pressRepeatAction(page, again, product === 'focus_points' ? 'focus-points-retry' : 'verdict-practice-again', consent);
        await expectBenchmarkRecordingStarted(page, `${label}-again`);
        // #1835: the readback's own time is excluded, so press → recording and press → warm-up measure what they did before.
        ev.afterStartMs = Date.now() - pressedAt - consent.spentMs();
        ev.repeatRecordingAt = Date.now();
        ev.pressToRecordingMs = ev.afterStartMs;
        ev.pressToWarmupDoneMs = pressPerf === null ? null : await Promise.resolve().then(() => page.evaluate((from) => {
            const trace = (window as unknown as { __NATIVE_BROWSER_TRACE__?: Array<{ t: number; event: string }> }).__NATIVE_BROWSER_TRACE__ ?? [];
            const done = trace.find((e) => e.event === 'controller_warmup_done' && e.t >= from);
            return done ? Math.round(done.t - from) : null;
        }, pressPerf)).then((ms) => (ms === null ? null : Math.max(0, ms - consent.spentMs()))).catch(() => null);
        await opts.onRepeatRecording?.();
    } catch (error) {
        clearInterval(watch);
        rethrowConsentStop(error);
        // Read WHY before teardown navigates away (#1258 run 38298685079: the reason was swallowed here).
        if (ev.afterActionEnabledMs !== null) ev.startFailure = await readStartFailureState(page);
        ev.liveTracksAfterStop = await boundedTeardown(page, `${label}-again`);
        ev.reason = ev.afterActionEnabledMs === null ? 'the review\'s repeat action was not enabled within 15 s' : 'the repeat action did not begin recording';
        return ev;
    }
    clearInterval(watch);
    // J1.b: the side check starts with the hold and is bounded by its deadline. The hold ends as soon as the check settles.
    let checking = Boolean(opts.holdRepeatPastSaveMinimum && opts.duringRepeatHold && ev.repeatRecordingAt);
    const side = opts.holdRepeatPastSaveMinimum && opts.duringRepeatHold && ev.repeatRecordingAt
        ? Promise.resolve().then(() => opts.duringRepeatHold!({ savedSessionId: ev.savedSessionId,
            closesAt: ev.repeatRecordingAt! + REPEAT_HOLD_MAX_MS, saveTakeStoppedAt: stopClickedAt })).catch(() => undefined).finally(() => { checking = false; })
        : Promise.resolve();
    try {
        // J1 option B: the hold clicks the validated recorder's own Stop itself; a failed hold still stops whatever is recording.
        const held = opts.holdRepeatPastSaveMinimum && ev.repeatRecordingAt ? await holdThenStop(page, ev.repeatRecordingAt, () => checking, opts.repeatHoldMaxMs) : null;
        ev.saveHold = held?.hold ?? null;
        if (ev.saveHold && !ev.saveHold.ok) ev.reason = ev.saveHold.reason;
        try {
            if (held?.clicked) await confirmBenchmarkStopped(page, `${label}-again`);
            else await stopBenchmarkRecording(page, `${label}-again`);
        } catch {
            ev.liveTracksAfterStop = await boundedTeardown(page, `${label}-again`);
            ev.reason = REPEAT_NOT_STOPPED_REASON;
            return ev;
        }
        ev.stopped = true;
        ev.liveTracksAfterStop = await expect.poll(() => liveMicTracks(page), { timeout: 10_000 }).toBe(0).then(() => 0).catch(async () => liveMicTracks(page));
        if (ev.liveTracksAfterStop !== 0) ev.reason = MIC_LIVE_AFTER_STOP_REASON;
        return ev;
    } finally {
        await side;
    }
}

/**
 * #1258 / #1537 — THE SAVED PRODUCT MARKER, on Production. Every session row this run-owned journey created and evaluated
 * (the journey's take, and the Practice-again pass's take when it saved one) must carry exactly the journey's product.
 * Read through the existing service-role seam, scoped to the disposable run-owned account and these ids only; the receipt
 * carries counts and a boolean — never row content.
 */
export async function productMarkerRows(
    receipt: RwtReceipt,
    admin: { from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { in: (k: string, v: string[]) => PromiseLike<{ data: Array<{ id: string; product: string | null }> | null; error: { code?: string } | null }> } } } } | null,
    ownerUid: string | null,
    expected: 'open_mic' | 'focus_points',
    sessionIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
    const ids = [...new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (!admin || !ownerUid || ids.length === 0) {
        receipt.row('saved product marker', 'HOLD', !admin ? 'no service-role seam in this run' : 'no saved session id to check', { checked: ids.length });
        return;
    }
    const { data, error } = await admin.from('sessions').select('id,product').eq('user_id', ownerUid).in('id', ids);
    if (error || !data) {
        receipt.row('saved product marker', 'FAIL', `the saved-product read failed (fail closed): ${error?.code ?? 'no data'}`, { checked: ids.length });
        return;
    }
    const matched = data.filter((r) => r.product === expected).length;
    const ok = data.length === ids.length && matched === ids.length;
    receipt.row('saved product marker', ok ? 'PASS' : 'FAIL',
        ok ? `every session this journey saved carries product ${expected}` : `a saved session is missing or does not carry product ${expected}`,
        { checked: ids.length, found: data.length, matched, expected });
}

/** The practice action's closed-enum state as flat receipt evidence: which click branch the page was in. */
export function practiceActionEvidence(ev: Pick<PracticeAgainEvidence, 'actionBefore' | 'actionAfter'>): Record<string, string | boolean | null> {
    const b = ev.actionBefore; const a = ev.actionAfter;
    return {
        beforeLinkState: b?.linkState ?? null, beforeLabel: b?.label ?? null,
        afterRoute: a?.route ?? null, afterLinkState: a?.linkState ?? null, afterLabel: a?.label ?? null, afterEnabled: a?.enabled ?? null,
        diagnosticTimedOut: Boolean(b?.timedOut || a?.timedOut),
    };
}

/** Rows from one Practice-again pass: the Analytics action, the review's repeat action, and the microphone off. */
export const REPEAT_START_ROW = 'review Practice again starts after the gate clears';
/** Ceiling for the gate to clear after the take saved, and for recording to begin after the press. */
export const REPEAT_START_CEILING_MS = 15_000;

/**
 * #1258 (PM ruling): an honest "Finishing up your last session" wait is allowed. The repeat action must stay fenced while
 * it shows, the gate must clear, and recording must begin after the press. FAIL when the action was enabled while the wait
 * showed, when the gate never cleared within the ceiling, or when recording did not begin within the ceiling.
 */
export function repeatStartVerdict(ev: Pick<PracticeAgainEvidence,
    'afterActionEnabledMs' | 'afterStartMs' | 'holdSeen' | 'enabledWhileHolding' | 'reason'>): { status: 'PASS' | 'FAIL'; detail: string } {
    if (ev.enabledWhileHolding === true) {
        return { status: 'FAIL', detail: 'the repeat action was enabled while "Finishing up your last session" was still shown' };
    }
    if (ev.afterActionEnabledMs === null || ev.afterActionEnabledMs >= REPEAT_START_CEILING_MS) {
        return { status: 'FAIL', detail: 'the start gate did not clear: the repeat action was not enabled within 15 s of the review' };
    }
    if (ev.afterStartMs === null) return { status: 'FAIL', detail: ev.reason ?? 'recording did not begin' };
    if (ev.afterStartMs >= REPEAT_START_CEILING_MS) return { status: 'FAIL', detail: 'recording did not begin within 15 s of the press' };
    return {
        status: 'PASS',
        detail: ev.holdSeen
            ? 'the honest "Finishing up" wait kept the action fenced, the gate cleared, and recording began'
            : 'the repeat action was offered at once and recording began',
    };
}

export function practiceAgainRows(receipt: RwtReceipt, product: 'open_mic' | 'focus_points', ev: PracticeAgainEvidence): void {
    if (ev.analyticsActionOpened === null) {
        receipt.row('Analytics Practice again opens the product', 'HOLD', ev.reason ?? 'not reached');
    } else {
        const ok = ev.analyticsActionOpened && (product === 'open_mic' || ev.sameSetPending === true);
        receipt.row('Analytics Practice again opens the product', ok ? 'PASS' : 'FAIL',
            ok ? (product === 'focus_points' ? 'the same Focus set opened, every point pending' : 'Open Mic opened, ready to record')
                : !ev.analyticsActionOpened ? (ev.reason ?? 'the session page did not open') : 'the Focus set that opened was not the saved set, or not pending',
            { sameSetPending: ev.sameSetPending, ...practiceActionEvidence(ev) });
    }
    if (ev.reviewReached !== true) {
        // The sub-step and page state EXPLAIN an incomplete save take; they never turn it into PASS. A zero live-track count
        // after teardown does not prove the repeated take stopped, so that row stays HOLD as well.
        const saveTake = {
            saveTakeFailedStep: ev.saveTakeFailedStep, saveTakeStartPressed: ev.saveTakeStartPressed, saveTakeStopPressed: ev.saveTakeStopPressed,
            ...startFailureEvidence(ev.saveTakeFailure),
        };
        receipt.row(REPEAT_START_ROW, 'HOLD', ev.reason ?? 'the completed-session review was not reached', saveTake);
        receipt.row('repeated take stopped, microphone off', 'HOLD', ev.reason ?? 'not reached', { liveTracksAfterStop: ev.liveTracksAfterStop, ...saveTake });
        return;
    }
    const verdict = repeatStartVerdict(ev);
    receipt.row(REPEAT_START_ROW, verdict.status, verdict.detail,
        {
            afterActionEnabledMs: ev.afterActionEnabledMs, afterStartMs: ev.afterStartMs, holdSeen: ev.holdSeen,
            enabledWhileHolding: ev.enabledWhileHolding, stopToSaveMs: ev.stopToSaveMs, saveToGateClearMs: ev.saveToGateClearMs,
            pressToWarmupDoneMs: ev.pressToWarmupDoneMs, pressToRecordingMs: ev.pressToRecordingMs,
            saveTakePersisted: ev.saveTakePersisted, saveTakeNewSession: ev.saveTakeNewSession, ...startFailureEvidence(ev.startFailure),
        });
    const offOk = ev.stopped && ev.liveTracksAfterStop === 0 && (ev.saveHold == null || ev.saveHold.ok);
    receipt.row('repeated take stopped, microphone off', offOk ? 'PASS' : 'FAIL',
        offOk ? 'the take stopped and every microphone track ended' : (ev.reason ?? 'the take could not be stopped'),
        { stopped: ev.stopped, liveTracksAfterStop: ev.liveTracksAfterStop, ...(ev.saveHold ? { saveHeldMs: ev.saveHold.heldMs, saveHoldOk: ev.saveHold.ok } : {}),
            // Evidence only (PO 2026-12-22): which predicate failed, as one closed code; offOk above is unchanged.
            stopFailure: repeatStopFailure(ev) });
}

/**
 * The next take's one outcome, for its row and for leaving its page: the take stopped, every microphone track ended, a hold held,
 * the app finished with it and, for a take held past the save minimum, its own new saved session showed. A contradiction is a
 * FAIL; a finish or save that was not read is a HOLD; neither is ever a pass.
 */
export function nextTakeOutcome(next: Awaited<ReturnType<typeof nextStartEvidence>>): { verdict: Verdict; detail: string } {
    const holdOk = next.saveHold == null || next.saveHold.ok;
    const offOk = next.stopped && next.liveTracksAfterStop === 0 && holdOk;
    if (!offOk) {
        return { verdict: 'FAIL', detail: !next.stopped ? (next.reason ?? 'the take could not be stopped')
            : !holdOk ? (next.saveHold!.reason ?? 'the take was not held past the 5 s save minimum') : 'the microphone stayed live after Stop' };
    }
    if (next.finished === false) return { verdict: 'FAIL', detail: 'the app was still finishing the take at the end of the bounded wait' };
    if (next.finished !== true) return { verdict: 'HOLD', detail: 'whether the app finished with the take was not read' };
    if (next.saveHold != null && next.savedNew === false) return { verdict: 'FAIL', detail: 'the take was held past the save minimum, but no new saved session showed' };
    if (next.saveHold != null && next.savedNew !== true) return { verdict: 'HOLD', detail: 'the saved session before the take was not read, so its own save could not be told apart' };
    return { verdict: 'PASS', detail: 'the take stopped, every microphone track ended and the app finished with it' };
}

/**
 * Every later step leaves the session page or opens a new document, which would cut off a take or save still in progress (nightly
 * 51804393186: that take was never saved and blocked its account's deletion). So anything but a PASS above stops this journey
 * here: the spec's `finally` still writes the receipt and runs cleanup, and other legs go on.
 */
export function stopIfNextTakeUnproven(receipt: RwtReceipt, next: Awaited<ReturnType<typeof nextStartEvidence>>, afterStep: string): void {
    if (nextTakeOutcome(next).verdict === 'PASS') return;
    receipt.row(JOURNEY_STOPPED_ROW, 'HOLD',
        `the take in "${afterStep}" was not proven stopped, finished and saved, so the steps after it, which leave its page, did not run`,
        { afterStep, reason: 'next_take_unproven', takeFinished: next.finished ?? null, takeSavedNew: next.savedNew ?? null });
    throw new RwtJourneyStopped(afterStep);
}

/** Two rows from one next-Start attempt: the Start itself, and the Stop with the microphone confirmed off. */
export function nextStartRows(receipt: RwtReceipt, next: Awaited<ReturnType<typeof nextStartEvidence>>): void {
    const started = next.nextStartMs !== null;
    const startOk = started && !next.holdSeen && next.nextStartMs! < 15_000;
    receipt.row('next Start', startOk ? 'PASS' : 'FAIL',
        startOk ? 'the next take started without "Finishing up"'
            : !started ? (next.reason ?? 'the next Start did not begin') : next.holdSeen ? '"Finishing up" was shown' : 'the next Start exceeded the 15 s ceiling',
        { nextStartMs: next.nextStartMs, holdSeen: next.holdSeen, ...startFailureEvidence(next.startFailure) });
    const outcome = nextTakeOutcome(next);
    receipt.row('next take stopped, microphone off', outcome.verdict, outcome.detail,
        { stopped: next.stopped, liveTracksAfterStop: next.liveTracksAfterStop, ...(next.finished === undefined ? {} : { takeFinished: next.finished }), ...(next.savedNew === undefined ? {} : { takeSavedNew: next.savedNew }), ...(next.saveHold ? { saveHeldMs: next.saveHold.heldMs, saveHoldOk: next.saveHold.ok } : {}) });
}

/** The saved coaching response (`sessions.ai_suggestions`), held in memory only. */
export interface SavedCoaching {
    /** What a reopened review shows as "What went well": the coach's sentence, or for Focus Points the line that credits no point. */
    well: string;
    /** The AI's saved tip, kept as evidence; shown only when it verifiably names the take's own saved target. */
    next: string;
    /** The one next step the take's saved row gives; every review of this take must show exactly it. */
    nextStep: ExpectedNext;
}
export interface CoachingShown {
    /**
     * Each saved phrase is the text inside the saved review block, word for word (G20). #2187: `next` is also true when the
     * take's own saved action is shown in place of the AI's step (Sam's call on review P2), never when both are shown.
     */
    well: boolean; next: boolean;
    /** The saved review is the FIRST block of the detail, ahead of the Progress panel. */
    first: boolean;
    /** A "From this session" evidence line is shown, and matches the product's expected measurement. */
    evidenceShown: boolean; evidenceMatches: boolean;
    /** Open Mic: the one measurement sentence the line shows, compared in memory with the saved signal and never written out. */
    evidenceLine?: string | null;
    /** ONE practice action: the review's own, with no competing Progress sentence or button. */
    oneAction: boolean;
}

/** Case, spacing and sentence-final punctuation do not change a phrase. */
export const normalisePhraseText = (t: string): string =>
    t.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+(\s|$)/g, '$1').trim();

/** The one "… a minute" sentence in the shown block, or null when there is none or more than one. */
export function shownMeasurement(evidence: string): string | null {
    const lines = evidence.split('\n').map((l) => l.trim()).filter((l) => /\ba minute\b/i.test(l));
    return lines.length === 1 ? lines[0] : null;
}

/**
 * The saved review on the Analytics detail (G20), read from its own block. Compared in Node; only booleans leave.
 * `evidencePattern` is the product's measurement shape (Open Mic: per-minute delivery; Focus Points: detected points).
 */
async function coachingShownOnPage(page: Page, saved: SavedCoaching, sessionId: string, evidencePattern?: RegExp): Promise<CoachingShown> {
    const none: CoachingShown = { well: false, next: false, first: false, evidenceShown: false, evidenceMatches: false, oneAction: false };
    const block = page.getByTestId('saved-review');
    if (!(await block.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false))) return none;
    await expect.poll(async () => block.getAttribute('data-review-state'), { timeout: 30_000 }).not.toBe('loading').catch(() => undefined);
    const text = async (id: string) => (await block.getByTestId(id).innerText().catch(() => '')).trim();
    const same = (a: string, b: string) => a !== '' && normalisePhraseText(a) === normalisePhraseText(b);
    const evidence = await text('review-evidence');
    const first = await page.evaluate(() => {
        const review = document.querySelector('[data-testid="saved-review"]');
        const progress = document.querySelector('[data-testid="progress-panel"]');
        return Boolean(review) && (!progress || Boolean(review!.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    const actions = await page.getByTestId('saved-review-practice').count();
    const competing = (await page.getByTestId('progress-accept').count()) + (await page.getByTestId('progress-practice-next').count());
    return {
        well: same(await text('review-what-went-well'), saved.well),
        next: shownNextAgrees(await readShownNext(block), sessionId, saved.next, saved.nextStep),
        first,
        evidenceShown: /From this session/i.test(evidence),
        evidenceMatches: evidencePattern ? evidencePattern.test(evidence) : evidence !== '',
        evidenceLine: shownMeasurement(evidence),
        oneAction: actions === 1 && competing === 0,
    };
}

/**
 * ANALYTICS THROUGH THE CONTROLS THE PERSON USES (PM 2026-09-25). From the post-save screen: click the on-screen
 * Analytics action, confirm the destination lists THIS saved session, open it through its own control and compare
 * the rendered transcript to the saved one by digest; then reload and compare again. No direct URL navigation into
 * the detail — that would skip the button the PO clicks. Digests only; the text is never returned.
 */
/**
 * J1.a run 49299045098: "reopen after reload" FAILED while the post-reload PDF still held the saved transcript. What the
 * reloaded page showed, as closed codes only: where it landed, Session Not Found, how many transcript elements, which
 * transcript state rendered and whether the digest matched. The best-effort probe runs after the existing checks.
 * No text and no ids leave. The row's verdict is unchanged.
 */
export interface ReloadDiagnostic {
    route: 'detail' | 'list' | 'signin' | 'other';
    notFound: boolean;
    admission: 'none' | 'checking' | 'occupied' | 'unavailable_or_reconnecting' | 'unknown';
    transcriptCount: number;
    stateKind: 'available' | 'expired' | 'unavailable' | 'not_captured' | 'none' | 'several';
    digestEqual: boolean | null;
}

const TRANSCRIPT_STATES = ['expired', 'unavailable', 'not_captured'] as const;

async function reloadState(page: Page, sessionId: string, savedDigest: string): Promise<ReloadDiagnostic> {
    const pathname = (() => { try { return new URL(page.url()).pathname.replace(/\/$/, ''); } catch { return ''; } })();
    const route: ReloadDiagnostic['route'] = pathname === `/progress/${sessionId}` || pathname === `/analytics/${sessionId}` ? 'detail'
        : pathname === '/progress' || pathname === '/analytics' ? 'list'
            : pathname.startsWith('/auth') ? 'signin' : 'other';
    // One snapshot, no locator wait. Raw text stays in the test process, never in a receipt.
    const sample = await page.evaluate((states) => {
        const byId = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
        const transcript = byId('session-detail-transcript');
        const [admission] = byId('app-instance-admission');
        return {
            admissionNotice: admission ? admission.querySelector('p')?.innerText ?? '' : null,
            notFound: byId('session-not-found-heading').length > 0,
            transcriptCount: transcript.length,
            alternativeStates: states.filter(kind => byId(`session-detail-transcript-${kind}`).length > 0),
            transcriptText: transcript.length === 1 ? transcript[0].innerText : null,
        };
    }, TRANSCRIPT_STATES);
    const { notFound, transcriptCount, alternativeStates, transcriptText, admissionNotice } = sample;
    const admission: ReloadDiagnostic['admission'] = admissionNotice === null ? 'none'
        : admissionNotice.startsWith('Checking if SpeakSharp is already open') ? 'checking'
            : admissionNotice.startsWith('SpeakSharp is open elsewhere on your account') ? 'occupied'
                : admissionNotice.startsWith('SpeakSharp couldn’t confirm this is your only open instance') ? 'unavailable_or_reconnecting'
                    : 'unknown';
    const kinds: ReloadDiagnostic['stateKind'][] = transcriptCount > 0 ? ['available', ...alternativeStates] : alternativeStates;
    const stateKind = transcriptCount > 1 || kinds.length > 1 ? 'several' : kinds[0] ?? 'none';
    const digestEqual = transcriptText === null ? null : sha256Hex(transcriptText) === savedDigest;
    return { route, notFound, admission, transcriptCount, stateKind, digestEqual };
}

/**
 * `afterReload` (PM RETURN 5870036039: the PO's manual v12 order) runs AFTER the detail's reload checks — the Open Mic
 * PDF is downloaded there, as the person does it. The reload minted a new journey, so its receipt is qualified in that
 * journey (`bindReadbackJourneys` … `pdfExport`), never claimed for the recording journey.
 */
export async function analyticsThroughActions(page: Page, sessionId: string, savedDigest: string, savedCoaching?: SavedCoaching, evidencePattern?: RegExp,
    afterReload?: () => Promise<void>): Promise<{
    actionClicked: boolean; listed: boolean; detailOpened: boolean; detailMatches: boolean; reloadMatches: boolean;
    coachingBefore: CoachingShown | null; coachingAfter: CoachingShown | null; reloadDiagnostic: ReloadDiagnostic | null;
}> {
    const result = {
        actionClicked: false, listed: false, detailOpened: false, detailMatches: false, reloadMatches: false,
        coachingBefore: null as CoachingShown | null, coachingAfter: null as CoachingShown | null,
        reloadDiagnostic: null as ReloadDiagnostic | null,
    };
    // The live after state's review link, or — after Back restored the session (#1258 D1) — its "See all sessions".
    const action = page.getByTestId('post-save-review-session-link').or(page.getByTestId('saved-session-return-see-all')).first();
    if (!(await action.waitFor({ state: 'visible', timeout: 60_000 }).then(() => true).catch(() => false))) return result;
    await action.click();
    result.actionClicked = await page.waitForURL(url => {
        const pathname = url.pathname.replace(/\/$/, '');
        return pathname === '/progress' || pathname === '/analytics';
    }, { timeout: 30_000 }).then(() => true).catch(() => false);
    const open = page.getByTestId(`open-session-detail-${sessionId}`).or(page.getByTestId(`open-session-detail-mobile-${sessionId}`)).first();
    result.listed = await open.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false);
    if (!result.listed) return result;
    await open.click();
    result.detailOpened = await page.waitForURL(url => {
        const pathname = url.pathname.replace(/\/$/, '');
        return pathname === `/progress/${sessionId}` || pathname === `/analytics/${sessionId}`;
    }, { timeout: 30_000 }).then(() => true).catch(() => false);
    const detail = page.getByTestId('session-detail-transcript');
    const shown = await detail.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false);
    result.detailMatches = shown && savedDigest !== '' && sha256Hex(await detail.innerText()) === savedDigest;
    if (savedCoaching) result.coachingBefore = await coachingShownOnPage(page, savedCoaching, sessionId, evidencePattern);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const again = await page.getByTestId('session-detail-transcript').waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false);
    result.reloadMatches = again && sha256Hex(await page.getByTestId('session-detail-transcript').innerText()) === savedDigest;
    if (savedCoaching) result.coachingAfter = await coachingShownOnPage(page, savedCoaching, sessionId, evidencePattern);
    // Snapshot the detail before the PDF callback navigates away. Never wait for a transcript here.
    let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;
    try {
        result.reloadDiagnostic = await Promise.race([
            reloadState(page, sessionId, savedDigest).catch(() => null),
            new Promise<null>(resolve => { diagnosticTimer = setTimeout(() => resolve(null), 1_000); }),
        ]);
    } finally {
        clearTimeout(diagnosticTimer);
    }
    if (afterReload) await afterReload();
    return result;
}

/**
 * #1258 D1 (PO 2026-10-09) — the person's own repro, on the deployed real engine: after a saved take, open Progress from the
 * header, stay until it has rendered, press the browser's Back. The page must restore THAT saved session read-only (never
 * the idle recorder) and its review must be the saved coaching, or — when none was saved and the transcript is still kept
 * — an explicit Try again. Nothing is pressed here, so no coaching is requested. Only booleans leave.
 */
/**
 * #1576 Codex P1 4237614257 — wait for a NEW durable save (see `isNewPersistedSession`). Returns its id, or null when none
 * is proven within the timeout: a caller never inspects a stale or missing take as if it were the new one.
 */
export async function waitForNewPersistedSession(page: Page, previous: string | null, timeoutMs = 120_000): Promise<string | null> {
    const read = () => page.evaluate(() => ({
        persisted: document.documentElement.getAttribute('data-session-persisted'),
        id: document.documentElement.getAttribute('data-session-persisted-id'),
    }));
    const proven = await expect.poll(async () => isNewPersistedSession(await read(), previous), { timeout: timeoutMs })
        .toBe(true).then(() => true).catch(() => false);
    if (!proven) return null;
    const state = await read();
    return isNewPersistedSession(state, previous) ? state.id : null;
}

export async function backFromProgressRestoresSession(page: Page, sessionId: string, savedCoaching?: SavedCoaching): Promise<{
    left: boolean; restored: boolean; idleShown: boolean; liveTracks: number | null; review: 'saved' | 'try_again' | 'not_available' | 'missing';
}> {
    const result = { left: false, restored: false, idleShown: false, liveTracks: null as number | null, review: 'missing' as 'saved' | 'try_again' | 'not_available' | 'missing' };
    const progress = page.getByTestId('nav-analytics-link').first();
    if (!(await progress.click({ timeout: 20_000 }).then(() => true).catch(() => false))) return result;
    result.left = await page.waitForURL(url => {
        const pathname = url.pathname.replace(/\/$/, '');
        return pathname === '/progress' || pathname === '/analytics';
    }, { timeout: 30_000 }).then(() => true).catch(() => false);
    if (!result.left) return result;
    await page.getByTestId('dashboard-heading').waitFor({ state: 'visible', timeout: 45_000 }).catch(() => undefined);
    await page.waitForTimeout(2_000); // past the session page's exit transition, as the person stayed on Progress
    await page.goBack();
    // #1576 Codex P1 4237614260 / Browser PM 6097554446: the capture state is the FIRST read after Back — before the restored
    // UI wait, the idle control or the review — so a transient or leaked track cannot end unseen during those waits.
    result.liveTracks = await liveMicTracks(page).catch(() => null);
    const restored = page.getByTestId('saved-session-return');
    result.restored = await restored.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false)
        && (await restored.getAttribute('data-session-id').catch(() => null)) === sessionId;
    result.idleShown = (await page.getByTestId('mic-start').count()) > 0;
    if (!result.restored) return result;
    result.review = await readRestoredReview(page, sessionId, savedCoaching);
    return result;
}

/**
 * The review a restored saved session shows: its saved coaching word for word, the Try again band (retry offered) or the
 * terminal not-available band. Shared by the Back and reload checks so both read the SAME state (Browser PM RETURN on
 * c76283d12). Only a label leaves.
 */
async function readRestoredReview(page: Page, sessionId: string, savedCoaching?: SavedCoaching): Promise<'saved' | 'try_again' | 'not_available' | 'missing'> {
    const retry = page.getByTestId('restored-review-retry');
    // #2187: "What went well" is shown with every saved pair; the next step may be the AI's or the take's saved action.
    const settled = page.getByTestId('review-what-went-well').or(retry).first();
    await settled.waitFor({ state: 'visible', timeout: 45_000 }).catch(() => undefined);
    if (await retry.isVisible().catch(() => false)) {
        return (await retry.getAttribute('data-retry').catch(() => null)) === 'available' ? 'try_again' : 'not_available';
    }
    if (savedCoaching) {
        const shown = await coachingShownOnPage(page, savedCoaching, sessionId);
        return shown.well && shown.next ? 'saved' : 'missing';
    }
    return 'missing';
}

/**
 * #1258 (Browser PM 6093772463) — after Back restored a saved session, a reload must restore the SAME session read-only:
 * its id, its saved transcript (digest compared in Node only), no idle recorder and no live microphone. Only booleans leave.
 */
export async function reloadRestoredSession(page: Page, sessionId: string, savedDigest: string, savedCoaching?: SavedCoaching): Promise<{
    restored: boolean; sameSession: boolean; idleShown: boolean; liveTracks: number | null; transcriptMatches: boolean;
    review: 'saved' | 'try_again' | 'not_available' | 'missing';
}> {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const restored = page.getByTestId('saved-session-return');
    const shown = await restored.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false);
    const sameSession = shown && (await restored.getAttribute('data-session-id').catch(() => null)) === sessionId;
    const idleShown = (await page.getByTestId('mic-start').count()) > 0;
    const liveTracks = await liveMicTracks(page).catch(() => null);
    const transcript = page.getByTestId('review-transcript');
    const transcriptMatches = savedDigest !== '' && await transcript.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
        && sha256Hex(await transcript.innerText()) === savedDigest;
    // The review is read AFTER the reload too, never inferred from the Back state.
    const review = sameSession ? await readRestoredReview(page, sessionId, savedCoaching) : 'missing';
    return { restored: shown, sameSession, idleShown, liveTracks, transcriptMatches, review };
}

export function backFromProgressRows(receipt: RwtReceipt, b: Awaited<ReturnType<typeof backFromProgressRestoresSession>>,
    coachingSaved: boolean, requestsBefore: number, requestsAfter: number): void {
    receipt.row('Back from Progress restores the session', b.left && b.restored && !b.idleShown && b.liveTracks === 0 ? 'PASS' : 'FAIL',
        !b.left ? 'the header Progress link did not open Progress'
            : !b.restored ? 'browser Back did not restore this saved session'
                : b.idleShown ? 'browser Back showed the idle recorder'
                    : b.liveTracks !== 0 ? 'a microphone was live (or unreadable) right after Back'
                        : 'browser Back from Progress restored this saved session read-only, microphone off', { liveTracksAfterBack: b.liveTracks });
    // A saved pair must come back word for word; with none saved, the newest session keeps its transcript, so Try again.
    const reviewOk = coachingSaved ? b.review === 'saved' : b.review === 'try_again';
    receipt.row('restored review', !b.restored ? 'HOLD' : reviewOk ? 'PASS' : 'FAIL',
        !b.restored ? 'no restored session to read'
            : coachingSaved ? (reviewOk ? 'the restored session shows its saved coaching' : `the saved coaching did not come back (${b.review})`)
                : (reviewOk ? 'no coaching was saved; the restored session offers Try again' : `no Try again offered (${b.review})`));
    receipt.row('Back requests no coaching', requestsAfter === requestsBefore ? 'PASS' : 'FAIL',
        requestsAfter === requestsBefore ? 'Progress and Back requested no review' : 'Back or Progress requested coaching',
        { coachingRequestsBefore: requestsBefore, coachingRequestsAfter: requestsAfter });
}

/**
 * #1532 Codex P1 r4121232419 (PO disposition: full loop 4) — open the header Products menu IN PLACE on the session
 * page (a product route, so no journey boundary) and close it again, so `products_menu_opened` is emitted inside the
 * recording journey where the `analytics_inventory` stage proves it was received. Navigates nowhere.
 */
export async function openProductsMenuInPlace(page: Page): Promise<boolean> {
    const resolved = await resolveProductsTrigger(page).catch(() => null);
    const opened = resolved ? await resolved.trigger.click({ timeout: 20_000 }).then(() => true).catch(() => false) : false;
    await page.keyboard.press('Escape').catch(() => undefined);
    return opened;
}

/** What the take saved for its "From this session" line, as one fixed name (the app shows a line for a pace or filler measurement only). */
export type SavedSignalState = 'saved-signal-unread' | 'saved-signal-none' | 'saved-signal-invalid' | 'saved-signal-without-a-line' | 'saved-signal-usable';
export function savedSignalState(read: { error: unknown; data: { next_action_signal?: unknown } | null } | null): SavedSignalState {
    if (!read || read.error || !read.data) return 'saved-signal-unread';
    const signal = read.data.next_action_signal;
    if (signal === null || signal === undefined) return 'saved-signal-none';
    const checked = validateNextActionSignal(signal);
    if (!checked.ok) return 'saved-signal-invalid';
    return checked.value.metric === 'filler_rate' || checked.value.metric === 'wpm' ? 'saved-signal-usable' : 'saved-signal-without-a-line';
}

const SAVED_COMPARATOR: Readonly<Record<string, string>> = { above_target: ', above your target', below_target: ', below your target',
    within_target: ', within your target', above_baseline: ', above your usual', below_baseline: ', below your usual' };
/** The saved signal's state and, when it has one to show, the exact sentence its saved metric, value and comparison must produce. */
export interface SavedSignal { state: SavedSignalState; line: string | null }
export function savedSignalOf(read: Parameters<typeof savedSignalState>[0]): SavedSignal {
    const state = savedSignalState(read);
    const checked = state === 'saved-signal-usable' ? validateNextActionSignal(read!.data!.next_action_signal) : null;
    if (!checked?.ok) return { state, line: null };
    const { metric, value, comparator } = checked.value;
    const measured = metric === 'filler_rate' ? `${value.toFixed(1)} filler words` : `${Math.round(value)} words`;
    return { state, line: `${measured} a minute${SAVED_COMPARATOR[comparator] ?? ''}.` };
}

export function analyticsRows(receipt: RwtReceipt, a: Awaited<ReturnType<typeof analyticsThroughActions>>, externalCoaching = false, saved?: SavedSignal): void {
    receipt.row('Analytics action', a.actionClicked && a.listed ? 'PASS' : 'FAIL',
        a.actionClicked ? (a.listed ? 'the on-screen Analytics action opened Analytics and it lists this session' : 'Analytics opened but does not list this session')
            : 'the post-save Analytics action was not shown or did not open Analytics');
    receipt.row('analytics session detail', a.detailOpened && a.detailMatches ? 'PASS' : 'FAIL',
        a.detailMatches ? 'the session opened from its own control with the saved transcript (digest equal)'
            : a.detailOpened ? 'the opened transcript differs from the saved one' : 'the session detail did not open from its control');
    receipt.row('reopen after reload', a.reloadMatches ? 'PASS' : 'FAIL',
        a.reloadMatches ? 'after a hard reload the detail still shows the saved transcript' : 'after reload the detail was missing or differed',
        a.reloadDiagnostic ? { ...a.reloadDiagnostic } : undefined);
    // Runbook (3) row 6 (PM 2026-09-25): the reopened session's Analytics detail shows BOTH saved AI suggestions,
    // before and after a reload. Home may show only the next-action teaser; it is not checked here.
    if (a.coachingBefore && a.coachingAfter) {
        const both = (c: CoachingShown) => c.well && c.next;
        const ok = both(a.coachingBefore) && both(a.coachingAfter);
        receipt.row('analytics detail shows both AI suggestions', ok ? 'PASS' : 'FAIL',
            ok ? 'the session detail shows both saved suggestions (or this take\'s saved next action in place of the AI\'s step), before and after reload'
                : 'the session detail does not show both saved suggestions (Practice Loop product repair)',
            { wellBefore: a.coachingBefore.well, nextBefore: a.coachingBefore.next, wellAfterReload: a.coachingAfter.well, nextAfterReload: a.coachingAfter.next });
        // G20 (runbook v12 row 6): the saved review leads the page, carries a product-specific "From this session"
        // measurement, and owns the ONE next action — before and after the reload.
        const after = a.coachingAfter;
        receipt.row('saved review is the first block', a.coachingBefore.first && after.first ? 'PASS' : 'FAIL',
            after.first ? 'the saved review sits above the Progress panel' : 'the saved review is not the first block');
        // PO 12-20 (Sam's review): Open Mic's line is checked against the take's own saved signal. It passes only when it is exactly the
        // sentence that signal produces, or when there is no line and the signal says there is none to show. An unread signal is HOLD;
        // any disagreement is FAIL. Focus Points passes no signal: its line is the saved point results, matched by shape.
        const state = saved?.state;
        const agrees = after.evidenceShown ? after.evidenceMatches && (!saved || (state === 'saved-signal-usable' && after.evidenceLine === saved.line))
            : state === 'saved-signal-without-a-line';
        const unproven = after.evidenceShown ? after.evidenceMatches && state === 'saved-signal-unread' : state !== 'saved-signal-usable';
        receipt.row('"From this session" evidence', agrees ? 'PASS' : unproven ? 'HOLD' : 'FAIL',
            agrees ? (after.evidenceShown ? 'a product-specific measured line is shown' : 'no evidence line, and the take saved no measurement to show')
                : unproven ? (after.evidenceShown ? 'an evidence line is shown, but the take\'s saved measurement was not read' : 'no evidence line, and the take\'s saved measurement was not read')
                    : after.evidenceShown && !after.evidenceMatches ? 'the evidence line is not this product\'s measurement' : 'the evidence line and the take\'s saved measurement disagree',
            { evidenceShown: after.evidenceShown, evidenceMatches: after.evidenceMatches, ...(state ? { savedSignal: state } : {}) });
        receipt.row('one practice action', a.coachingBefore.oneAction && after.oneAction ? 'PASS' : 'FAIL',
            after.oneAction ? 'exactly one practice action, with no competing Progress sentence or button' : 'zero or several practice actions, or a competing Progress action');
    } else if (externalCoaching) {
        for (const step of COACHING_DEPENDENT_ANALYTICS_ROWS) {
            receipt.row(step, 'EXTERNAL', 'not exercised: the take has no saved coaching because the provider was unavailable (external, non-blocking per PO)');
        }
    }
}

/**
 * After the fresh sign-in, the session the page holds must itself bear the server-issued canary claim (read from the
 * stored session's user.app_metadata; booleans only). Traffic class is checked separately by telemetryClassRows.
 */
export async function canaryClaimRow(page: Page, receipt: RwtReceipt, claimed: boolean): Promise<void> {
    if (!claimed) { receipt.row('session bears canary claim', 'HOLD', 'the canary claim was not authorized for this run'); return; }
    const bears = await page.evaluate(() => Object.keys(localStorage).some((key) => {
        if (!/^sb-.*-auth-token$/.test(key)) return false;
        try {
            const value = JSON.parse(localStorage.getItem(key) ?? '{}') as { user?: { app_metadata?: { canary?: unknown } } };
            return value.user?.app_metadata?.canary === true;
        } catch { return false; }
    }));
    receipt.row('session bears canary claim', bears ? 'PASS' : 'FAIL',
        bears ? 'after the fresh sign-in the session carries the server-issued canary claim' : 'the claim was set but the fresh session does not carry it');
}

/**
 * #2050: with the Share Feedback dialog open, select the exact saved take by its option value (never by inference).
 * When the take is not offered (absent or ambiguous), the step FAILs here, the dialog is dismissed and nothing is
 * submitted, so no "No session" report stands in for the one the chain expects. `sessionSelected` says only that the
 * option was selected; the diagnostic chain proves whether the stored report actually links to it.
 */
export async function selectFeedbackTake(
    page: Pick<Page, 'getByTestId' | 'keyboard'>,
    receipt: Pick<RwtReceipt, 'row'>,
    sessionId: string,
    timeoutMs = 10_000,
): Promise<boolean> {
    const selector = page.getByTestId('feedback-session-select');
    const offered = await selector.locator(`option[value="${sessionId}"]`).waitFor({ state: 'attached', timeout: timeoutMs })
        .then(() => true).catch(() => false);
    if (offered) { await selector.selectOption(sessionId); return true; }
    await page.keyboard.press('Escape').catch(() => undefined);
    receipt.row('feedback', 'FAIL', 'the saved take this report must link was not offered in the session picker, so nothing was submitted',
        { sessionSelected: false, submitted: false });
    return false;
}

/**
 * SHARE FEEDBACK through the product's own dialog: acknowledgement shown, stored exactly once for this account.
 * Returns the stored report's id (kept in memory only) so retention can be proven AFTER the account is deleted
 * (`feedbackRetentionAfterDeletionRow`, #1532 Codex P1 r4105978630) — a pre-deletion read proves only insertion.
 */
export async function shareFeedbackRows(
    page: Page,
    receipt: RwtReceipt,
    admin: { from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => { gte: (c: string, v: string) => Promise<{ data: Array<{ id: unknown }> | null; error: { code?: string } | null }> } } } },
    uid: string,
    tap?: AnalyticsTap,
    /**
     * #2050 made "No session" the dialog's default, so a report links to a take only when the person picks it. A caller
     * whose diagnostic chain expects the report to resolve to its saved take passes that take here; the helper selects it
     * by its exact option value (never by inference); if that take is not offered, the step FAILs without submitting.
     * Omitted or null keeps "No session".
     */
    linkSessionId?: string | null,
): Promise<string | null> {
    const since = new Date(Date.now() - 1_000).toISOString();
    const feedbackBefore = tap?.sent('feedback_submit').length ?? 0;
    await page.getByTestId('nav-report-issue-button').first().click();
    await expect(page.getByTestId('issue-report-dialog')).toBeVisible({ timeout: 20_000 });
    let sessionSelected: boolean | null = null;
    if (linkSessionId) {
        sessionSelected = await selectFeedbackTake(page, receipt, linkSessionId);
        if (!sessionSelected) return null;
    }
    await page.getByTestId('feedback-type-praise').click();
    await page.getByTestId('issue-report-description').fill('RWT automated journey check from a disposable account. Please ignore.');
    await tap?.captureActionBindingSettled(page, 'share_feedback', expectedReleaseSha(), process.env.GITHUB_RUN_ID ?? '', process.env.GITHUB_RUN_ATTEMPT ?? '');
    await page.getByTestId('issue-report-submit').click();
    const acknowledged = await page.getByText('Thanks — we’ve got it.').first()
        .waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
    // #1258 R8: before the next step navigates away, wait (bounded) until the tap has observed this submission's
    // feedback_submit events — `attempted` plus its outcome — so they leave on an ordinary flush, not at unload.
    const settled = tap ? await tap.awaitObserved(page, { feedback_submit: feedbackBefore + (acknowledged ? 2 : 1) }) : null;
    if (settled) receipt.meta.feedbackTelemetryObserved = settled.observed;
    const { data, error } = await admin.from('user_issue_reports').select('id').eq('user_id', uid).gte('created_at', since);
    if (error) throw new Error(`feedback read failed (fail closed): ${error.code ?? 'unknown'}`);
    const storedOnce = data?.length === 1;
    // #1258 (PM 5944997435): without an acknowledgement, say which branch the dialog is in (closed booleans only).
    const ui = acknowledged ? null
        : await readFeedbackUiState(page, { boundMs: STEP_DIAGNOSTIC_BOUND_MS, readTimeoutMs: STEP_DIAGNOSTIC_READ_MS, kindTestId: 'feedback-type-praise' });
    receipt.row('feedback', acknowledged && storedOnce ? 'PASS' : 'FAIL',
        acknowledged ? (storedOnce ? 'acknowledged and stored once' : 'acknowledged but not stored exactly once') : 'no acknowledgement shown',
        { stored: data?.length ?? 0, ...(sessionSelected === null ? {} : { sessionSelected }), ...(ui ? { errorShown: ui.errorShown, dialogOpen: ui.dialogOpen, submitEnabled: ui.submitEnabled, kindChosen: ui.kindChosen, diagnosticTimedOut: ui.timedOut } : {}) });
    const id = storedOnce ? data?.[0]?.id : null;
    return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

/**
 * FEEDBACK RETENTION, proven after deletion (#1532 Codex P1 r4105978630). Deletes the run-owned account (the shared
 * `cleanupRunOwnedAccount`, via `deleteAccount`), then reads the stored report by its id: PASS only when it still
 * exists with its user link cleared (user_issue_reports.user_id ON DELETE SET NULL, product policy). Returns whether
 * the deletion completed, so the caller's afterEach does not repeat it. The report is never deleted by this run.
 */
export async function feedbackRetentionAfterDeletionRow(
    receipt: RwtReceipt,
    admin: { from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: Array<{ user_id: unknown }> | null; error: { code?: string } | null }> } } },
    reportId: string | null,
    deleteAccount: () => Promise<unknown>,
): Promise<boolean> {
    let deleted = false;
    if (reportId) {
        try { await deleteAccount(); deleted = true; } catch { deleted = false; }
    }
    let read: { error: boolean; rows: Array<{ user_id: unknown }> } | null = null;
    if (reportId && deleted) {
        const { data, error } = await admin.from('user_issue_reports').select('user_id').eq('id', reportId);
        read = { error: Boolean(error), rows: data ?? [] };
    }
    const v = feedbackRetentionVerdict({ reportId, deletion: deleted ? 'deleted' : 'failed', read });
    receipt.row('feedback retention', v.verdict, v.detail, v.evidence);
    return deleted;
}

/**
 * MODEL TRUTH, one row for every product receipt (PM 2026-09-25). REQUESTED is what this run asked for (the deployed
 * default, or the authorized one-run switch target); OBSERVED is what the runtime reports actually ran. A switch run
 * PASSES only when the observed engine and model are the requested candidate with no fallback. A default run records
 * what ran — it is diagnostic, and never evidence for the base_q4 primary (that stays its own HOLD row).
 */
const CANDIDATE_EXPECTATION: Record<string, { engine: string; model: RegExp }> = {
    'v2:base.en': { engine: 'transformers-js', model: /base\.en/i },
    'v4:distil:q4': { engine: 'transformers-js-v4', model: /distil/i },
};

export function modelIdentityRow(receipt: RwtReceipt, run: RunTarget, identity: Record<string, unknown> | null, acquisitionMs: number, cpuRuntime: Record<string, number | boolean | null> | null = null): void {
    const text = (k: string) => (typeof identity?.[k] === 'string' ? identity[k] as string : null);
    const observed = {
        engine: text('engine'), modelId: text('modelId'), runtimeVersion: text('runtimeVersion'),
        resolvedDevice: text('resolvedDevice'), backend: text('backend'), fallback: identity?.fallbackOccurred === true,
    };
    const requested = run.mode === 'switch' ? run.target : 'deployed default';
    receipt.meta.requestedModel = requested;
    receipt.meta.observedModel = observed.modelId;
    receipt.meta.observedEngine = observed.engine;
    receipt.meta.runtimeVersion = observed.runtimeVersion;
    // Flat, prefixed keys: receipt evidence is one level of scalars.
    const cpu = cpuRuntime ? Object.fromEntries(Object.entries(cpuRuntime).map(([k, v]) => [`cpu_${k}`, v])) : {};
    const evidence = { requested, ...observed, acquisitionMs, ...cpu };
    if (!observed.modelId) { receipt.row('model identity', 'FAIL', 'the runtime reported no running model', evidence); return; }
    if (observed.fallback) { receipt.row('model identity', 'FAIL', 'a fallback engine ran instead of the requested model', evidence); return; }
    if (run.mode === 'switch') {
        const want = CANDIDATE_EXPECTATION[run.target];
        const matches = Boolean(want) && observed.engine === want.engine && want.model.test(observed.modelId);
        receipt.row('model identity', matches ? 'PASS' : 'FAIL',
            matches ? `the requested ${run.target} ran (${run.target.startsWith('v4:') ? 'comparison evidence' : 'diagnostic'})` : `requested ${run.target} but a different model ran`, evidence);
        return;
    }
    receipt.row('model identity', 'PASS', 'the deployed default ran and identified itself (diagnostic; not base_q4 evidence)', evidence);
}

/**
 * #1258 (runbook v12 Product 2 row 5) — the Focus Points coaching pair after Stop, as the person sees it. The same
 * contract as Open Mic (two distinct phrases (about 8–10 words: a soft target), visible = saved, server receipt) plus the Focus rules: the
 * request is marked focus_points, and neither phrase claims a point was missed or skipped. Relevance to the chosen
 * points stays a human judgement (HOLD). Text is compared in Node and returned only for the Analytics comparison.
 */
/** #1258 R3b: one coaching phrase by its test id, inside the card, bounded; '' when it is not there. */
export const COACHING_PHRASE_READ_MS = 5_000;
export async function readCoachingPhrase(card: Locator, testId: CoachingPhraseId): Promise<string> {
    const node = card.getByTestId(testId).first();
    if ((await node.count().catch(() => 0)) === 0) return '';
    return (await node.innerText({ timeout: COACHING_PHRASE_READ_MS }).catch(() => '')).trim();
}

/**
 * #1258 (Codex P1 r4277621600, PM 6182054477) — a BOUNDED tri-state observation of one review phrase node (the shared
 * `PracticeLoopReviewPair` test ids). `absent` only when the node count is a proved zero; `present` when the node exists
 * and its text was read; `unreadable` when the count or the text read failed, timed out or the node detached. Unlike
 * `readCoachingPhrase`, an error is never collapsed into '' — so it can never be taken for a confirmed absence. The text
 * itself is not returned (nothing visible is written to a receipt).
 */
/** Where coaching words can show: the strength, a free-standing AI step (never correct), or the label on an AI-worded action. */
export type CoachingPhraseId = 'review-what-went-well' | 'review-try-next' | 'review-next-action-source';
export type PhraseObservation = 'absent' | 'present' | 'unreadable';
export async function observeCoachingPhrase(card: Locator, testId: CoachingPhraseId): Promise<PhraseObservation> {
    const nodes = card.getByTestId(testId);
    const count = await Promise.race([
        nodes.count(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('phrase count timed out')), COACHING_PHRASE_READ_MS)),
    ]).catch(() => null);
    if (count === null) return 'unreadable';
    if (count === 0) return 'absent';
    return nodes.first().innerText({ timeout: COACHING_PHRASE_READ_MS }).then(() => 'present' as const).catch(() => 'unreadable' as const);
}

/** Confirmed VISIBLE absence of every coaching phrase: true only when all are proved absent; false if any is shown; else unknown. */
export function visibleCoachingAbsence(...phrases: [PhraseObservation, ...PhraseObservation[]]): boolean | null {
    if (phrases.includes('present')) return false;
    return phrases.every((phrase) => phrase === 'absent') ? true : null;
}
/** Every place coaching words can show on this card, read once. */
export async function coachingWordsAbsent(card: Locator): Promise<boolean | null> {
    return visibleCoachingAbsence(await observeCoachingPhrase(card, 'review-what-went-well'), await observeCoachingPhrase(card, 'review-try-next'),
        await observeCoachingPhrase(card, 'review-next-action-source'));
}

/**
 * #1258 (PM 6171519534) — the review card's own handling of a failed generation, read without pressing anything (a
 * press would be another provider request). Bounded reads; a missing control reads as not shown / not enabled.
 */
export async function readCoachingFailureUi(card: Locator): Promise<{ unavailableShown: boolean; retryEnabled: boolean }> {
    const headline = card.getByTestId('ai-suggestions-headline');
    const headlineVisible = await headline.isVisible().catch(() => false);
    const shown = headlineVisible ? (await headline.innerText({ timeout: 5_000 }).catch(() => '')).trim() : '';
    const retry = card.getByTestId('ai-suggestions-retry');
    const visible = await retry.isVisible().catch(() => false);
    const enabled = visible && await retry.isEnabled({ timeout: 5_000 }).catch(() => false);
    const label = visible ? (await retry.innerText({ timeout: 5_000 }).catch(() => '')).trim() : '';
    return { unavailableShown: headlineVisible && isCoachingUnavailableHeadline(shown), retryEnabled: enabled && label === 'Try again' };
}

/**
 * #1258 (Codex P1 r4277023741, PM 6180080622) — the FIRST-TAKE save proof for the Focus suites. Their account is a fresh
 * run-owned account and this checkpoint runs before Practice-again or any product switch, so the account must hold
 * EXACTLY ONE completed session, and it must be this take's exact owner/session row. A count filtered by the session id
 * could never see a duplicate saved under a second id. Any read error, null count, missing row or duplicate is NOT
 * proven — it can never authorize EXTERNAL.
 */
export async function firstTakeSavedExactlyOnce(admin: SupabaseClient, uid: string, sessionId: string): Promise<{
    proven: boolean; accountCompletedSessions: number | null; thisTakeCompleted: boolean | null;
}> {
    const account = await admin.from('sessions').select('id', { count: 'exact', head: true })
        .eq('user_id', uid).eq('status', 'completed');
    const accountCompletedSessions = account.error || typeof account.count !== 'number' ? null : account.count;
    const own = await admin.from('sessions').select('id').eq('id', sessionId).eq('user_id', uid).eq('status', 'completed').maybeSingle();
    const thisTakeCompleted = own.error ? null : (own.data as { id?: unknown } | null)?.id === sessionId;
    return { proven: accountCompletedSessions === 1 && thisTakeCompleted === true, accountCompletedSessions, thisTakeCompleted };
}

/**
 * J1.b (Open Mic first session) — the "coaching rendered" row exactly as the spec writes it, after the reason settle, the
 * take's exchange read, the save re-read and the parent verdict. Here so the real receipt writer runs offline.
 */
export function openMicCoachingRenderedRow(receipt: Pick<RwtReceipt, 'row'>, a: {
    state: string | null;
    coaching: { status: number | null; reason: string | null };
    take: ReturnType<typeof takeExchangeEvidence>;
    parent: CoachingParentVerdict;
    rendered: boolean;
    ui: { unavailableShown: boolean; retryEnabled: boolean };
    firstSave: { proven: boolean; accountCompletedSessions: number | null; thisTakeCompleted: boolean | null } | null;
    coachingMs: number;
}): void {
    const { state, coaching, take, parent, rendered, ui, firstSave } = a;
    receipt.row('coaching rendered', parent.verdict, parent.detail,
        { reviewState: state, httpStatus: coaching.status, failureReason: coaching.reason, providerStatus: take.evidence.providerStatus,
            ...coachingAttemptsEvidence(take.evidence),
            takeExchangeUnique: take.unique, externalOutcome: parent.external, unavailableShown: rendered ? null : ui.unavailableShown,
            savedTakeProven: rendered ? null : firstSave?.proven ?? false,
            accountCompletedSessions: firstSave?.accountCompletedSessions ?? null, thisTakeCompleted: firstSave?.thisTakeCompleted ?? null,
            retryEnabled: rendered ? null : ui.retryEnabled, stopToCoachingMs: a.coachingMs });
}

export async function focusCoachingRows(
    page: Page,
    receipt: RwtReceipt,
    admin: SupabaseClient,
    sessionId: string,
    uid: string,
    request: {
        product: string | null; status: number | null; acceptedVersions?: unknown; reason?: string | null; reasonRead?: Promise<void> | null;
        /** #1258 (PM 6173420642 §3): the request-boundary authority — each exchange is its own request/response tuple. */
        generations?: CoachingGenerationTap;
        /** #1258 R4: the set's labels and the rail's final statuses, so the advice can be checked against an open point. */
        openPoints?: { labels: readonly string[]; statuses: readonly (string | null)[] };
        /** The take's saved per-point results in set order, read from its own rows; null when unread. */
        savedVerdicts?: () => Promise<readonly (string | null)[] | null>;
        /** After `savedVerdicts`: whether its rows say the meaning check decided every point; null = not read. */
        savedByMeaning?: () => boolean | null;
        /**
         * J3.b (PO 2026-11-29): a fixture with a versioned coaching rubric is judged by the bot, not a named human. The pair
         * is handed over in memory and the judged rows are written after the timing-sensitive steps.
         */
        coachingJudge?: { record(input: FocusCoachingJudgeInput): void };
        /**
         * A synthetic fixture with NO rubric: the same in-memory hand-over, for the review packet only. It adds no row,
         * changes no verdict and leaves the human row below exactly as it is; a failed read or write is swallowed.
         */
        coachingReview?: { record(input: FocusCoachingJudgeInput): void };
    },
): Promise<SavedCoaching | null> {
    const card = page.getByTestId('ai-suggestions-card');
    const terminal = await expect.poll(async () => card.getAttribute('data-review-state'), { timeout: 180_000 })
        .toMatch(/^(ready|error|blocked)$/).then(() => true).catch(() => false);
    const state = await card.getAttribute('data-review-state').catch(() => null);
    // The failure response arrives during the terminal wait above, so its reason is settled HERE, after that wait and
    // before any row is written (Codex r4189408865). A read still pending at the bound is UNKNOWN, never `null`.
    if (!(await settleCoachingReason(request.reasonRead))) request.reason = COACHING_REASON_UNKNOWN;
    // PM 6173420642 §3: THIS take's own exchange from the request-boundary tap, after a bounded wait for its body. An
    // exchange still unread at the bound is simply absent, so nothing is proved from it.
    // #1474 (Codex r4305107827, Sam 6243698211): read through the tap's own bounded settle; a 5 s cap read early.
    const takeExchanges = request.generations ? await request.generations.settledForSession(sessionId) : [];
    const take = takeExchangeEvidence(takeExchanges);
    // #1258 R3b (run 38308997906 hung 24 min here): read each phrase from the review pair's own test id, bounded. The old
    // heading → div → <p> walk waited without limit when its structure did not resolve. A phrase that is absent reads as
    // '' and the row below FAILs; the rendered-vs-saved check is unchanged.
    const shownWell = await readCoachingPhrase(card, 'review-what-went-well');
    // PO 2026-12-23 (#40): the coaching has rendered when "What went well" and ONE next step are shown: this take's own saved
    // action, or the "no measured next step" sentence. Whether it is the right one is judged against the saved rows below.
    const shownNext = await readShownNext(card);
    const two = terminal && state === 'ready' && shownWell !== '' && nextStepShownFor(shownNext, sessionId);
    // #1258 (PO 2026-10-14, PM 6171519534): a PROVED provider outage that the app handled gracefully is EXTERNAL, never PASS.
    // Codex P1 r4277023741: exactly one completed save on the fresh run-owned account, and it is this take's row.
    const firstSave = two ? null : await firstTakeSavedExactlyOnce(admin, uid, sessionId);
    const savedTakeProven = firstSave?.proven ?? false;
    const ui = two ? { unavailableShown: false, retryEnabled: false } : await readCoachingFailureUi(card);
    // External proof comes ONLY from this take's exchange tuple; without one, nothing is proved.
    const parent = coachingParentVerdict({
        rendered: two,
        evidence: take.evidence,
        graceful: { savedTakeProven, reviewState: state, ...ui, requestBoundToSession: take.unique },
    });
    receipt.row('Focus coaching rendered', parent.verdict,
        two ? 'What went well and one next step rendered after Stop without any click' : parent.detail,
        { reviewState: state, httpStatus: take.unique ? take.evidence.httpStatus : request.status, failureReason: take.unique ? take.evidence.reason : request.reason ?? null,
            providerStatus: take.evidence.providerStatus, ...coachingAttemptsEvidence(take.evidence), externalOutcome: parent.external, savedTakeProven: two ? null : savedTakeProven,
            accountCompletedSessions: firstSave?.accountCompletedSessions ?? null, thisTakeCompleted: firstSave?.thisTakeCompleted ?? null,
            unavailableShown: two ? null : ui.unavailableShown, retryEnabled: two ? null : ui.retryEnabled, takeExchangeUnique: take.unique });
    // J3 `coaching_fallback_shown` (Elon, Sam 2026-11-21): its own row, read only, never pressed, and never a reason to pass the
    // coaching row above. NOT RUN (no row) when coaching rendered.
    await coachingFallbackRow(receipt, card, { settled: terminal, rendered: two, reviewState: state });
    receipt.row('Focus coaching request marked focus_points', request.product === 'focus_points' ? 'PASS' : 'FAIL',
        request.product === 'focus_points' ? 'the request asked for coaching about this take\'s chosen points' : 'the request was not marked focus_points',
        { requestProduct: request.product });
    // PM 6171519534 §4: request provenance is judged on its own, on every path — never waived by an external outcome.
    const binding = request.generations
        ? coachingRequestBindingRow(request.generations, sessionId)
        : { verdict: 'HOLD' as const, detail: 'no coaching request record was attached', bound: null };
    receipt.row('Focus coaching request bound to this take', binding.verdict, binding.detail, { requestBoundToSession: binding.bound });
    const packet = request.coachingJudge ?? request.coachingReview;
    if (!two && packet) {
        // PR 2 (PO 2026-11-29 / Sam): a take with no answer still leaves its review packet — inputs, attempts, timing and an
        // explicit "no output" with why — so it can be worked offline. Never a receipt row.
        const failedProvenance = exchangeProvenance(takeExchanges, take);
        const { transcript: failedTranscript, status: failedTranscriptStatus } = await readTakeTranscript(admin as never, sessionId, uid);
        const failedInput = { well: '', next: '', labels: request.openPoints?.labels ?? [], statuses: request.openPoints?.statuses ?? [],
            omission: 'HOLD' as const, transcript: failedTranscript, transcriptStatus: failedTranscriptStatus, provenance: failedProvenance,
            noOutputReason: take.unique ? (take.evidence.reason ?? `http_${take.evidence.httpStatus ?? 'unknown'}`) : `review_state_${state}` };
        // Review of #2015: the base packet first; optional enrichment (one shared deadline) can only add to it. Review of #2205:
        // a packet write or evidence read that throws never aborts the no-answer rows below.
        await recordNoAnswerPacket(packet, failedInput, () => readReviewEvidence(admin as never,
            { userId: uid, sessionId, product: 'focus_points', runId: evidenceRunId(), provenance: failedProvenance }));
    }
    if (!two) {
        if (parent.verdict === 'EXTERNAL') {
            // PM 6173420642 §1: the exact owner/session saved coaching is read BEFORE any row may be "not exercised" — an
            // answer saved for a failed request is FAIL, an unreadable one is unproven. The human check stays unobserved.
            const rows = await focusExternalDependentRows(parent, async () => {
                const { data, error: savedErr } = await admin.from('sessions').select('ai_suggestions').eq('id', sessionId).eq('user_id', uid).single();
                if (savedErr) return { ok: false as const };
                return { ok: true as const, raw: (data as { ai_suggestions?: unknown } | null)?.ai_suggestions ?? null };
            }, // Codex P1 r4277621600: a bounded tri-state read of the shared review-pair nodes — unreadable is never absence.
            await coachingWordsAbsent(card));
            for (const r of rows) receipt.row(r.step, r.verdict, r.detail, r.evidence);
            if (request.coachingJudge) {
                // No answer exists to judge: the judged row is "not exercised" under its proved EXTERNAL parent.
                const judged = successDependentRow(parent, { verdict: 'FAIL', detail: 'no coaching answer' });
                receipt.row(FOCUS_COACHING_HELPS_ROW, judged.verdict, judged.detail);
            } else {
                humanObservation(receipt, 'focus_coaching_covers_points', 'Product 2 row 5', 'Focus coaching helps cover the chosen points',
                    'both phrases address covering THESE points (placement, signposting or pace) supported by this speech; no invented miss');
            }
        }
        return null;
    }
    // The saved coaching, read once (it was read after the quality rows before #2187; nothing between depends on the order).
    const { data: row, error } = await admin.from('sessions').select('ai_suggestions').eq('id', sessionId).eq('user_id', uid).single();
    if (error) throw new Error(`saved coaching read failed (fail closed): ${error.code ?? 'unknown'}`);
    const saved = (row?.ai_suggestions ?? null) as { version?: unknown; what_worked?: unknown; what_to_try_next?: unknown } | null;
    const savedWell = typeof saved?.what_worked === 'string' ? saved.what_worked.trim() : '';
    const savedNext = typeof saved?.what_to_try_next === 'string' ? saved.what_to_try_next.trim() : '';
    // The model's own two sentences, from the saved pair: judged below at full strength whether or not they are on screen.
    const well = savedWell;
    const next = savedNext;
    // PO 2026-12-27: this take's response was received, so what it says is reviewed for quality and never fails or holds a row.
    const received = well !== '' && next !== '';
    // What this take's own saved per-point results require (unread never agrees): right after the take, the points its meaning
    // check missed, by name. The same take reopened later shows the same when its saved rows say meaning decided every point.
    const verdicts = await request.savedVerdicts?.().catch(() => null);
    const labels = request.openPoints?.labels;
    const livePoints = verdicts && labels && verdicts.length === labels.length ? labels.map((label, i) => ({ label, verdict: verdicts[i] })) : null;
    const liveNext = expectedLiveFocusNext(livePoints);
    const liveWell = expectedLiveFocusWell(livePoints, savedWell);
    const reopened = expectedReopenedFocus(livePoints, request.savedByMeaning?.() ?? null, savedWell);
    const inTarget = (n: number) => n >= COACHING_PHRASE_TARGET_MIN_WORDS && n <= COACHING_PHRASE_TARGET_WORDS;
    const withinTarget = inTarget(countWords(well)) && inTarget(countWords(next));
    // P1 (nightly audit Dec 23, PM): this row was always PASS. It is now coaching integrity: what What went well shows is the
    // text this take requires, whole (no cut-short text, no clipped box), and the saved pair is within the server's hard
    // character ceiling. #2302: on a Focus take that text is the coach's sentence only when every point was made, otherwise the
    // take's own results line (liveWell, the same expectation 'Focus coaching visible = saved' uses). #2300 never shows the AI's
    // own step, so only What went well is a coaching phrase on screen. The word band stays a SOFT target (PO 2026-10-02).
    const clip = await card.first().evaluate(readCoachingClipInPage, undefined, { timeout: COACHING_PHRASE_READ_MS }).catch(() => null);
    // The saved text untrimmed, so the ceiling is measured on exactly what the server served.
    const integrity = focusCoachingIntegrityVerdict({ shownWell, shownNext: '', actionShown: false, expectedWell: liveWell, clip,
        savedWell: typeof saved?.what_worked === 'string' ? saved.what_worked : '', savedNext: typeof saved?.what_to_try_next === 'string' ? saved.what_to_try_next : '',
        ceiling: COACHING_CHARACTER_CEILING });
    receipt.row(FOCUS_COACHING_INTEGRITY_ROW, integrity.status,
        integrity.status === 'PASS' ? (withinTarget ? `served whole and within the server ceiling; both phrases within the ${COACHING_PHRASE_TARGET_MIN_WORDS}-${COACHING_PHRASE_TARGET_WORDS}-word target`
            : `served whole and within the server ceiling; a phrase is outside the ${COACHING_PHRASE_TARGET_MIN_WORDS}-${COACHING_PHRASE_TARGET_WORDS}-word band (${bandSide(countWords(well), countWords(next), COACHING_PHRASE_TARGET_MIN_WORDS, COACHING_PHRASE_TARGET_WORDS)}; a quality measure, not a failure)`)
            : integrity.status === 'HOLD' ? 'the take\'s results or whether the phrase box clips its text were not read'
                : 'What went well is not the text this take requires, shown whole, or the saved coaching is over the server ceiling',
        { reason: integrity.reason, wellWords: countWords(well), nextWords: countWords(next), withinTarget, clipWell: clip?.well ?? null });
    const distinct = normalisePhraseText(well) !== normalisePhraseText(next);
    const distinctRow = passOnResponse(received, { verdict: distinct ? 'PASS' : 'FAIL', detail: distinct ? 'two different suggestions' : 'both headings show the same phrase' } as const);
    receipt.row('Focus coaching distinct', distinctRow.verdict, distinctRow.detail);
    // Live run 44941790511 failed the old word match and kept no phrase, so its cause is unknown; that match also failed harmless
    // advice such as "skip the filler words" (an example of a false positive, not the observed phrase). The verdict tells a stated
    // or implied omission of a chosen point from unrelated wording; the receipt keeps only its closed form token.
    const omission = omissionClaimVerdict({ well, next, labels: request.openPoints?.labels ?? null });
    const omissionRow = passOnResponse(received, { verdict: omission.status, detail: omission.detail });
    receipt.row('Focus coaching makes no omission claim', omissionRow.verdict, omissionRow.detail, { form: omission.form });
    // Whether either phrase names something the speech does not hold is recorded for the quality review. The take's saved transcript is read once,
    // bounded, and used by the judge and the review packet below; the check reads its own inputs. The pair and prompt
    // digests let the nightly report compare J3.a's coaching with J3.b's; only an answer made for this request, never a saved copy.
    const { transcript, status: transcriptStatus } = await readTakeTranscript(admin as never, sessionId, uid);
    const invented = passOnResponse(received, inventedDetailVerdict({ well, next, sources: await readDetailSources(admin as never, { userId: uid, sessionId, product: 'focus_points' }) }));
    const answered = exchangeProvenance(takeExchanges, take), fresh = answered.answerSource === 'fresh';
    receipt.row(INVENTED_DETAIL_ROWS.focus, invented.verdict, invented.detail, { ...invented.evidence,
        pairDigest: fresh ? coachingPairDigest({ well, next }, evidenceRunId()) : null, promptSha256: fresh ? answered.promptSha256 : null });
    // #16 (nightly audit Dec 23): the "What went well" the person SEES never praises a point this take saved as not detected
    // (#2302 shows the coach's sentence only when every point was made; this is the independent check on the shown line). Same
    // labels and final statuses the judge input gets; an unsettled or unverified rail is HOLD.
    const praise = request.openPoints ? undetectedPraiseVerdict({ well: shownWell, labels: request.openPoints.labels, statuses: request.openPoints.statuses })
        : { status: 'HOLD' as const, reason: 'rail_unread', praisedPoints: [] as number[] };
    receipt.row(FOCUS_UNDETECTED_PRAISE_ROW, praise.status, praise.status === 'PASS' ? 'What went well praises no point this take saved as not detected'
        : praise.status === 'FAIL' ? 'What went well praises a point this take saved as not detected' : 'the take\'s point verdicts or its What went well were not read',
    { reason: praise.reason, praisedPoints: praise.praisedPoints.join(',') });
    // #1258 R4: the provider schema's own ceiling, and an evident reference to a point that is still open (never a FAIL on
    // wording: the human check decides when no open point is named).
    const ceiling = characterCeilingVerdict(well, next);
    receipt.row('Focus coaching within the character ceiling', ceiling.status, ceiling.detail, { wellChars: well.length, nextChars: next.length });
    const openPoint = request.openPoints
        ? openPointReferenceVerdict({ well, next, labels: request.openPoints.labels, statuses: request.openPoints.statuses })
        : { status: 'HOLD' as const, detail: 'the rail\'s final statuses were not supplied' };
    if (request.coachingJudge && request.openPoints) {
        // J3.b: both judged rows come from the served-model rubric, written later by the judge (the phrases stay in memory).
        // The take's saved transcript (read above) is the speech each phrase must not contradict (unreadable = HOLD).
        const provenance = exchangeProvenance(takeExchanges, take);
        const judgeInput = { well, next, labels: request.openPoints.labels, statuses: request.openPoints.statuses, omission: omission.status, transcript, transcriptStatus, provenance };
        request.coachingJudge.record(judgeInput);
        const review = await readReviewEvidence(admin as never, { userId: uid, sessionId, product: 'focus_points', runId: evidenceRunId(), provenance });
        request.coachingJudge.record({ ...judgeInput, review });
    } else {
        const openPointRow = passOnResponse(received, { verdict: openPoint.status, detail: openPoint.detail });
        receipt.row('Focus coaching refers to an open point', openPointRow.verdict, openPointRow.detail);
        humanObservation(receipt, 'focus_coaching_covers_points', 'Product 2 row 5', 'Focus coaching helps cover the chosen points',
            'both phrases address covering THESE points (placement, signposting or pace) supported by this speech; no invented miss');
        if (request.coachingReview) {
            // Review packet only (synthetic fixture, no rubric): the real input and output for offline review. Never a row.
            try {
                const reviewProvenance = exchangeProvenance(takeExchanges, take);
                const reviewInput = { well, next, labels: request.openPoints?.labels ?? [], statuses: request.openPoints?.statuses ?? [],
                    omission: omission.status, transcript, transcriptStatus, provenance: reviewProvenance };
                request.coachingReview.record(reviewInput);
                request.coachingReview.record({ ...reviewInput, review: await readReviewEvidence(admin as never,
                    { userId: uid, sessionId, product: 'focus_points', runId: evidenceRunId(), provenance: reviewProvenance }) });
            } catch { /* the packet never changes the journey */ }
        }
    }

    // #1538 (PROPOSAL): the saved pair's provenance and the request's declared capability. Closed-set values only.
    const provenance = focusCoachingProvenanceVerdict({
        savedVersion: typeof saved?.version === 'string' ? saved.version : null, acceptedVersions: request.acceptedVersions,
    });
    receipt.row('Focus coaching provenance', provenance.verdict, provenance.detail,
        { savedVersion: typeof saved?.version === 'string' ? saved.version : null });
    const matches = savedWell !== '' && savedNext !== '' && liveWell !== null && normalisePhraseText(shownWell) === normalisePhraseText(liveWell)
        && shownNextAgrees(shownNext, sessionId, savedNext, liveNext);
    receipt.row('Focus coaching visible = saved', matches ? 'PASS' : 'FAIL',
        !matches ? 'What went well or the next step shown is not the one this take\'s own results require'
            : `What went well is ${liveWell === savedWell ? 'the saved coaching response' : 'taken from this take\'s results, as the coach\'s sentence could credit a missed point'}, and the one next step is ${liveNext === 'all_points_found' ? 'the "all of your points were found" sentence' : 'to make the points this take missed'}`,
        { shownNext: shownNext.kind, wellFrom: liveWell === savedWell ? 'coach' : 'results' });
    const { data: authority, error: aErr } = await admin.from('ai_suggestion_authority_receipts')
        .select('session_id,provider_request_made').eq('session_id', sessionId).eq('user_id', uid).maybeSingle();
    if (aErr) throw new Error(`coaching receipt query failed (fail closed): ${aErr.code ?? 'unknown'}`);
    receipt.row('Focus coaching server receipt', authority?.provider_request_made ? 'PASS' : 'FAIL',
        authority ? 'the server recorded the provider request for this session' : 'no server receipt for this session');
    return savedWell !== '' && savedNext !== '' ? { well: reopened.well ?? '', next: savedNext, nextStep: reopened.next } : null;
}

/**
 * #1258 (runbook v12 Product 2 row 3) — the rail's visible states: each marker's RENDERED colour (not only
 * data-status) against the product's colour roles, and its visible status word. Colours are read from the page's own
 * `--brand-*` roles so a palette change is followed, not hard-coded.
 */
export async function railStateRows(page: Page, receipt: RwtReceipt, count: number, phase: 'before' | 'after'): Promise<void> {
    const observed = await page.evaluate(({ n }) => {
        const toRgb = (value: string) => {
            const probe = document.createElement('span');
            probe.style.color = value.trim();
            document.body.appendChild(probe);
            const rgb = getComputedStyle(probe).color;
            probe.remove();
            return rgb;
        };
        const root = getComputedStyle(document.documentElement);
        const roles = {
            green: toRgb(root.getPropertyValue('--brand-progress-bar')),
            yellow: toRgb(root.getPropertyValue('--brand-signature')),
            red: toRgb(root.getPropertyValue('--brand-error')),
        };
        const rows = Array.from({ length: n }, (_, i) => {
            const marker = document.querySelector(`[data-testid="focus-point-${i}-marker"]`) as HTMLElement | null;
            const row = document.querySelector(`[data-testid="focus-point-${i}"]`) as HTMLElement | null;
            if (!marker || !row) return null;
            const cs = getComputedStyle(marker);
            return { kind: marker.getAttribute('data-marker'), status: row.getAttribute('data-status'), bg: cs.backgroundColor, border: cs.borderTopColor, text: row.innerText,
                label: row.querySelector('p')?.textContent?.trim() ?? '' };
        });
        const legend = document.querySelector('[data-testid="focus-points-legend"]') as HTMLElement | null;
        // #18 (#2302): the detection note says which engine the rail's verdicts come from ('nli' exactly when they are meaning's).
        const note = document.querySelector('[data-testid="focus-points-detection-note"]');
        return { roles, rows, legend: legend ? legend.innerText : null, engine: note ? note.getAttribute('data-engine') : null,
            action: document.querySelector('[data-testid="review-next-action-title"]')?.textContent ?? null };
    }, { n: count });
    const rows = observed.rows;
    if (phase === 'before') {
        // #2302: before a take the key explains only the pending state; it names no verdict colour that cannot appear yet.
        const legend = legendBeforeVerdict(observed.legend);
        receipt.row('rail legend', legend.status, legend.status === 'PASS' ? 'a visible legend explains the pending state and names no verdict before Stop'
            : 'the legend is missing, does not explain the pending state, or names a verdict before Stop', { reason: legend.reason });
        const pendingOk = rows.every((r) => r !== null && r.kind === 'pending' && /Not heard yet/.test(r.text));
        receipt.row('pending points labelled', pendingOk ? 'PASS' : 'FAIL', pendingOk ? 'each point starts pending with a visible "Not heard yet"' : 'a point lacks its visible pending label');
        return;
    }
    // #18 (#2302): verdict colours and words only for meaning-verified rows; under keywords every row is neutral, never red.
    const final = finalRailByEngineVerdict({
        engine: observed.engine, legend: observed.legend, action: observed.action,
        rows: rows.map((r) => r && ({ kind: r.kind, status: r.status, text: r.text, label: r.label,
            green: r.bg === observed.roles.green, yellow: r.bg === observed.roles.yellow, red: r.border === observed.roles.red || r.bg === observed.roles.red })),
    });
    receipt.row('final rail colours and words', final.status,
        final.status === 'PASS' ? (observed.engine === 'nli' ? 'each point checked by meaning shows its own colour and word, any other says "Meaning unverified", and the full key is shown'
            : 'every point is neutral "Meaning unverified": no red, no verdict colour or word under keywords')
            : 'a final row\'s rendered colour or visible word is wrong for the engine that decided it, or the key names a state it cannot show',
        { rows: rows.map((r) => r?.kind ?? 'absent').join(','), engine: observed.engine ?? 'none', reason: final.reason });
}
