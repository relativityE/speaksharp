import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import {
    AUDIO_ARGS,
    assertPreStartMode,
    selectBenchmarkMode,
    preparePrivateModelIfPrompted,
    expectBenchmarkRecordingStarted,
    expectBenchmarkTranscriptOutput,
    waitForBenchmarkSaveCandidate,
    startBenchmarkRecording,
    stopBenchmarkRecording,
    readBenchmarkTranscript,
} from './helpers/benchmark-utils';
import { FILLER_SENTENCES } from '../fixtures/stt-isomorphic/filler-sentences';
import { HARVARD_SENTENCES } from '../fixtures/stt-isomorphic/harvard-sentences';
import {
    isPrivateV2PersistedDeviceType, extractUidFromAuthStorage, isPrivateRuntimeIdentity,
    matchesPrivatePersistedArm, contentSafeSessionSnapshot, contentSafeSnapshotsEqual, sha256Hex,
} from './helpers/proofAuthority';
import { cleanupFailureStep, cleanupRunOwnedAccount } from './helpers/runOwnedCleanup';
import { EgressRecorder, SERVED, analyticsKeysIn, contentFreeLogs, contentFreeRun, errorKeysIn, filesOf, netLogArgs, ownedIdsOf, proofReceipt, publicKeysIn, signInOf, webTransportsIn, type Boundary, type EgressReport, type TakeScope } from './helpers/privateEgressProof';
import { RWT_BROWSER_IDENTITY_ARGS, applyRwtIdentity, botSignals, rwtIdentityFor } from './helpers/rwtBrowserIdentity';
import { RWT_ACCOUNT_PREFIX, newDisposableEmail, runOwnedIdentityFailures, signOutThroughProduct } from './helpers/rwtJourney';
import { HarnessParityTap } from './helpers/rwtHarnessParity';
import { openProductsItem } from './helpers/productsMenu';
import {
    CONSENT_MODES, answerPracticePrivacyPrompt, consentReadbackVerdict, privacyChoiceVerdict, readPracticeChoice,
    type ChoiceClient, type ConsentMode,
} from './helpers/rwtPracticeConsent';

// #1089 / #1129 — exact-production-SHA Private recording proof (rigorous).
//
// Proves the DEPLOYED build, on the exact merged SHA, drives the real customer loop with NO shortcut, NO
// mocks and NO Cloud, and DURABLY persists a Private recording whose SERVER-recorded attribution authority is
// trusted (not the advisory sessions.attribution_status):
//   fail-closed preconditions → fresh signup → /practice → visible entry → /session → Private (runtime
//   identity: Transformers.js/WASM, no fallback, no HTTP/WS provider contact) → real fixture-fed recording →
//   durable persisted row (completed, non-empty transcript, engine=private) with the EXACT runtime↔persisted
//   arm mapping (fix 3) and a #1163 `session_attribution_authority` row (engine_class='private',
//   authority_version='attrib_v1' — fix 5) → HARD RELOAD content-safe re-read (fix 4) → UID-scoped fail-closed
//   cleanup with explicit auth/profile/session/attribution ZERO readback (fix 1 + fix 5 residue).
//
// R8 (#2172): three takes on this one account, each under a real choice made on screen and read back from the server before
// Start: Open Mic with saving off, Open Mic with saving and coaching on, Focus Points with coaching off. Everything the
// browser sends in each take is judged by privateEgressProof.ts. Coaching requests are read and then stopped before the
// network, so no provider is asked. This shows what the browser sends, not what an Edge function sends to a provider.
//
// Content-free evidence only. Never merged/dispatched until the workflow is on main and explicitly authorized.

const APPROVED_ORIGIN = 'https://speaksharp-public.vercel.app';
const BASE_URL = process.env.BASE_URL || '';
const EXPECT_RELEASE_SHA = (process.env.EXPECT_RELEASE_SHA || '').trim();
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
// Cloud/provider hosts that must NEVER be contacted during a Private recording.
const PROVIDER_RE = /assemblyai|generativelanguage|openai|deepgram|cognitiveservices|speech\.googleapis|api\.anthropic/i;

/** What is said in each take, in order. Every take says something different, so an earlier take's words in a later one are seen. */
const SPOKEN = ['h1_4', 'conv_01', 'h1_2'].map((id) => ({
    audio: fileURLToPath(new URL(`../fixtures/stt-isomorphic/audio/${id}.wav`, import.meta.url)),
    words: [...HARVARD_SENTENCES, ...FILLER_SENTENCES].find((s) => s.id === id)!.transcript,
}));

/** The browser's own network log: metadata only, in a folder only this run can read, counted once, then removed. Never uploaded or printed. */
const NET_LOG_DIR = join(tmpdir(), `r8-net-log-${process.pid}`);
const NET_LOG = join(NET_LOG_DIR, 'net.json');
/** What the browser's microphone plays on a loop. The browser reads it again each time a page opens the microphone. */
const MIC = join(NET_LOG_DIR, 'mic.wav');
const dropNetLog = () => rmSync(NET_LOG_DIR, { recursive: true, force: true });

/** What the Focus take types. None of it is in the recording, so a Focus field can only hold exactly these. */
const FOCUS_GOAL = 'Weekly garden volunteers';
const FOCUS_TYPED = ['Volunteers meet on Saturday.', 'Bring gloves and water.'] as const;

// P1.5 — fail closed BEFORE any credential enters the page. Hard errors, never skip/warn.
function assertPreconditions(): void {
    let origin = '';
    try { origin = new URL(BASE_URL).origin; } catch { origin = ''; }
    if (origin !== APPROVED_ORIGIN) throw new Error(`ORIGIN GATE: BASE_URL origin "${origin}" must be exactly ${APPROVED_ORIGIN}`);
    if (!/^[0-9a-f]{40}$/i.test(EXPECT_RELEASE_SHA)) throw new Error('SHA GATE: EXPECT_RELEASE_SHA must be a full 40-character commit SHA');
    if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error('CAPABILITY GATE: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are required for persisted-row proof and UID-scoped cleanup');
}

const admin = (SUPABASE_URL && SERVICE_ROLE_KEY)
    ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;


test.use({
    permissions: ['microphone'],
    baseURL: BASE_URL,
    // P1.4 — no credential-bearing artifacts for this proof.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    // The app has none. One could send a save that neither the egress record nor the cleanup's save record would see.
    serviceWorkers: 'block',
    launchOptions: {
        args: [...AUDIO_ARGS, ...RWT_BROWSER_IDENTITY_ARGS, ...netLogArgs(NET_LOG), '--disable-gpu', '--disable-webgpu', `--use-file-for-fake-audio-capture=${MIC}`],
    },
});

test.describe('#1089 exact-SHA Private recording proof @live', () => {
    let createdEmail = '';
    let capturedUid = '';
    let writers = new HarnessParityTap();

    test.beforeAll(() => { assertPreconditions(); }); // fail closed, never skip

    test.beforeAll(() => { mkdirSync(NET_LOG_DIR, { mode: 0o700 }); process.once('exit', dropNetLog); });
    test.afterAll(dropNetLog);

    test.afterEach(async () => {
        // P1.3 — UID-scoped, fail-closed cleanup, now the SHARED implementation so this proof and the
        // #1306 three-session retention proof cannot drift apart on the residue guarantee.
        // A failure mid-recording leaves a take open, and the account cannot be deleted while it is. Close every page first, so the
        // cleanup may close that take: only this run's own account, and never a take whose save was sent and not answered.
        // No proof that every page closed, no cleanup: it would claim the account's save records before finding that out.
        if (writers.ownedPagesClosedAt === null) await contentFreeRun(() => writers.ownedPagesClosedRow({ row: () => undefined }));
        if (createdEmail && writers.ownedPagesClosedAt === null) throw new Error('cleanup not started: the pages are not proven closed (fail closed)');
        // A failed cleanup is named by its step alone: the database's own error text never reaches this public log.
        try {
            await contentFreeLogs(() => cleanupRunOwnedAccount({
                admin: admin as never, capturedUid, createdEmail, runOwnedPrefix: RWT_ACCOUNT_PREFIX,
                stoppedTakes: { writersClosedAt: () => writers.ownedPagesClosedAt, unsettledSaves: () => writers.unsettledSaves },
            }));
        } catch (error) { throw new Error(`cleanup failed (fail closed): ${cleanupFailureStep(error)}`); }
        capturedUid = '';
        createdEmail = '';
        writers = new HarnessParityTap();
    });

    test('signup → /practice → visible entry → Private (no Cloud) → durable verified persisted row', async ({ page, context, browser }) => contentFreeRun(async () => {
        test.setTimeout(900_000);

        // The browser's own identity without its headless signals: otherwise the analytics library discards every event it would
        // send, and there would be nothing to judge.
        const identity = await rwtIdentityFor(browser);
        await applyRwtIdentity(context, page, identity);
        // The keys come from the served release's own scripts and the sign-ins from the app's own storage, both below. Memory only.
        const signIns = new Set<string>();
        const boundary: Boundary = { ...SERVED, supabase: new URL(SUPABASE_URL).origin, agent: identity.userAgent, key: '', analyticsKey: '', errorsKey: '', sessions: signIns, release: EXPECT_RELEASE_SHA,
            files: await filesOf(APPROVED_ORIGIN, execFileSync('git', ['ls-tree', '-r', '--name-only', EXPECT_RELEASE_SHA, 'frontend/public'], { encoding: 'utf8' }).split('\n')), ids: new Set() };
        const keepSignIn = async (): Promise<void> => {
            const entries = await page.evaluate(() => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })));
            const token = signInOf(entries, capturedUid);
            if (!token) throw new Error("this run's own sign-in could not be read from the app's storage (fail closed)");
            signIns.add(token);
        };
        expect(boundary.app, 'the judged app is the approved one').toBe(APPROVED_ORIGIN);
        const recorder = new EgressRecorder(context, page, boundary);
        await recorder.start();
        await writers.attach(context);
        // What the person is known to say and what the page showed them, in this take and in the earlier ones. Never printed.
        let heard: string[] = [];
        const earlier: string[] = [];
        /** Before a take's page opens the microphone: what was said so far belongs to earlier takes, and this take says its own words. */
        const nextTake = (take: 0 | 1 | 2) => {
            earlier.push(...heard);
            copyFileSync(SPOKEN[take]!.audio, MIC);
            heard = [`${SPOKEN[take]!.words} ${SPOKEN[take]!.words}`];
        };
        let lastPersistedId: string | null = null;

        /** The choice on record for this owner, read from the server, is exactly this take's. */
        const confirmChoice = async (mode: ConsentMode) => {
            const read = privacyChoiceVerdict(await readPracticeChoice(admin as unknown as ChoiceClient, capturedUid), capturedUid, CONSENT_MODES[mode]);
            expect(read.verdict, `the recorded choice before Start (${mode}): ${read.reason}`).toBe('PASS');
        };
        /** Change the choice as a person does, in Account → Privacy & data, then read it back. */
        const chooseInAccount = async (mode: ConsentMode) => {
            const choice = CONSENT_MODES[mode];
            for (const [id, on] of [['privacy-save-switch', choice.transcriptSave], ['privacy-ai-switch', choice.aiCoaching]] as const) {
                const control = page.getByTestId(id);
                await expect(control).toBeEnabled({ timeout: 30_000 });
                if ((await control.getAttribute('aria-checked')) !== String(on)) await control.click();
                await expect(control, `${id} shows the choice`).toHaveAttribute('aria-checked', String(on), { timeout: 30_000 });
            }
            await expect(page.getByTestId('privacy-settings-error')).toHaveCount(0);
            await confirmChoice(mode);
        };
        /** Start, speak until words show, Stop, and wait for this take's own row. Keeps every word the page showed. */
        const recordTake = async (label: string, mode: ConsentMode, whileRecording: () => Promise<void> = async () => undefined) => {
            const beforeClick = () => confirmChoice(mode);
            const setup = await preparePrivateModelIfPrompted(page, 180_000, { beforeClick });
            await assertPreStartMode(page, 'private', { takeAlreadyRunning: setup.recordingAlreadyStarted });
            await startBenchmarkRecording(page, label, 30_000, { beforeClick });
            await expectBenchmarkRecordingStarted(page, label);
            await whileRecording();
            await expectBenchmarkTranscriptOutput(page, label, 60_000, 6);
            const keep = async () => { const read = await readBenchmarkTranscript(page); if (read.ok) heard.push(read.text); };
            await keep();
            await page.waitForTimeout(6_000); // past the five-second minimum, so the take completes
            await keep();
            await stopBenchmarkRecording(page, label);
            await waitForBenchmarkSaveCandidate(page, label, 120_000);
            // This take's own row: a new page starts with no id, and an earlier take's id never counts.
            await expect.poll(async () => {
                const saved = await page.evaluate(() => (document.documentElement.getAttribute('data-session-persisted') === 'true'
                    ? document.documentElement.getAttribute('data-session-persisted-id') : null));
                return Boolean(saved) && saved !== lastPersistedId;
            }, { timeout: 120_000, message: `${label}: this take was saved` }).toBe(true);
            const id = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
            expect(/^[0-9a-f-]{36}$/i.test(id ?? ''), `${label}: a saved session id`).toBe(true);
            lastPersistedId = id;
            await keep();
            return id!;
        };
        /** Leave the take's page, so what the page sends on leaving is included, then judge everything this take sent. */
        const judgeTake = async (label: string, scope: Omit<TakeScope, 'heard' | 'earlier' | 'owned'>, expectedCalls: readonly string[]): Promise<EgressReport> => {
            for (const path of expectedCalls) await expect.poll(() => recorder.saw(path), { timeout: 60_000, message: `${label}: ${path} was sent` }).toBe(true);
            await page.waitForTimeout(5_000);
            await page.goto('/account');
            await expect(page.getByTestId('privacy-settings')).toBeVisible({ timeout: 45_000 });
            await page.waitForTimeout(3_000);
            await keepSignIn(); // in case the app renewed it during the take
            // Which take, lease and save key these requests must name: read from the server's own rows, not from the requests.
            if (!lastPersistedId) throw new Error(`${label}: no saved take to bind the requests to (fail closed)`);
            const report = await recorder.settle({ ...scope, heard, earlier, owned: await ownedIdsOf(admin as never, capturedUid, lastPersistedId) });
            console.log(proofReceipt('PRIVATE_EGRESS_PROOF', { take: label, release: EXPECT_RELEASE_SHA, ...report, coachingStopped: { ...recorder.stopped },
                limit: 'browser side only: not what an Edge function sends to a provider, nor words a page encodes on purpose as valid numbers or ids' }));
            expect.soft(report.verdict, `${label}: what left the browser`).toBe('proven');
            return report;
        };

        // P1.2 (fix 2) — any Cloud/provider contact during the run is a hard failure, over BOTH transports: an
        // HTTP(S) request AND a WebSocket upgrade (AssemblyAI realtime streams over WS, so an HTTP-only sentinel
        // would miss a live Cloud session). Both feed the same zero-tolerance list.
        // Counted only: an address can carry words or ids, so none is kept or printed.
        let providerHits = 0;
        const noteIfProvider = (rawUrl: string) => {
            if (PROVIDER_RE.test(rawUrl)) providerHits += 1;
        };
        page.on('request', (req) => noteIfProvider(req.url()));
        page.on('websocket', (ws) => noteIfProvider(ws.url()));

        // Cross-step state: the INSTANTIATED runtime arm (fix 3), the persisted id + its content-safe snapshot
        // (fix 4 reload equality).
        let runtimeIdentity: { runtimeProvider: string | null; modelId: string | null } = { runtimeProvider: null, modelId: null };
        let persistedId: string | null = null;
        let preReloadSnapshot: Record<string, unknown> | null = null;
        let persistedTranscriptSha = '';   // SHA-256 of the DB transcript (fix 2 — compare digests, never raw text)

        await test.step('Open signup and assert NO test/mock injection + exact SHA before credentials', async () => {
            await page.goto('/auth/signup');
            await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 20_000 });
            const surface = await page.evaluate(() => {
                const w = window as unknown as Record<string, unknown> & { __APP_RELEASE__?: string; __APP_RUNTIME_CONFIG__?: { testMode?: boolean } };
                return {
                    release: w.__APP_RELEASE__ ?? null,
                    testMode: w.__APP_RUNTIME_CONFIG__?.testMode ?? false,
                    injected: Object.keys(w).some((k) => /__E2E|__MOCK|__MSW|TEST_MODE/i.test(k)),
                    origin: location.origin,
                };
            });
            expect(surface.origin, 'exact approved origin').toBe(APPROVED_ORIGIN);
            expect(surface.release, `deployed __APP_RELEASE__ must equal EXPECT_RELEASE_SHA (${EXPECT_RELEASE_SHA})`).toBe(EXPECT_RELEASE_SHA);
            expect(surface.injected, 'no test/mock injection surfaces on production').toBe(false);
            expect(surface.testMode, 'runtime config must not be test-mode').toBe(false);
            const scripts = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.startsWith(`${location.origin}/assets/`) && n.endsWith('.js')));
            const texts = await Promise.all(scripts.map(async (url) => (await fetch(url)).text()));
            const keys = [publicKeysIn(texts), analyticsKeysIn(texts), errorKeysIn(texts)];
            expect(keys.map((k) => k.length), "the served release's scripts hold exactly one app, analytics and error-report key").toEqual([1, 1, 1]);
            [boundary.key, boundary.analyticsKey, boundary.errorsKey] = keys.map((k) => k[0]!) as [string, string, string];
            const signals = await botSignals(page);
            expect(signals.webdriver || /headless/i.test([signals.userAgent, ...signals.brands].join(' ')), 'analytics treats this as a real browser').toBe(false);
        });

        await test.step('Fresh signup — capture cleanup UID from the session BEFORE any nav/list assertion', async () => {
            createdEmail = newDisposableEmail('private-proof');
            await page.getByTestId('email-input').fill(createdEmail);
            const password = `Proof-${randomBytes(18).toString('base64url')}-9a!`;
            await page.getByTestId('password-input').fill(password);
            await page.getByTestId('sign-up-submit').click();
            // P1.2(new): the instant the session exists, capture cleanup authority from auth storage — before
            // the /practice nav assertion or any admin list-users call — so ANY later failure still deletes
            // exactly this run's account.
            await expect.poll(async () => {
                const entries = await page.evaluate(() => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })));
                return extractUidFromAuthStorage(entries);
            }, { timeout: 45_000, message: 'must capture session UID immediately after signup' }).toBeTruthy();
            const entries = await page.evaluate(() => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })));
            capturedUid = extractUidFromAuthStorage(entries) ?? '';
            expect(Boolean(capturedUid), 'cleanup UID captured from session').toBe(true);
            await keepSignIn();
            // The account is this run's own, and is tagged to this run before anything is recorded (fail closed).
            expect(await runOwnedIdentityFailures(admin as never, capturedUid, createdEmail), 'the account belongs to this run').toEqual([]);
            await expect(page).toHaveURL(/\/practice/, { timeout: 45_000 });
            await expect(page.getByTestId('practice-root')).toBeVisible({ timeout: 20_000 });
            // A fresh owner is asked on this first visit; the prompt's own controls are checked as it is answered.
            expect(await answerPracticePrivacyPrompt(page, CONSENT_MODES.save_off), 'the privacy question was asked').toBe(true);
            await confirmChoice('save_off');
            // This run's analytics must not count as a person's: label this account (only) as a canary, then sign in again,
            // which is when the label takes effect.
            const { error: labelError } = await admin!.auth.admin.updateUserById(capturedUid, { app_metadata: { canary: true } });
            if (labelError) throw new Error(`canary label could not be set (fail closed): ${labelError.code ?? 'unknown'}`);
            await signOutThroughProduct(page as never);
            await page.goto('/auth/signin');
            await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
            await page.getByTestId('email-input').fill(createdEmail);
            await page.getByTestId('password-input').fill(password);
            await page.getByTestId('sign-in-submit').click();
            await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => {
                if (!/^sb-.*-auth-token$/.test(key)) return false;
                try { return JSON.parse(localStorage.getItem(key) ?? '{}').user?.app_metadata?.canary === true; } catch { return false; }
            })), { timeout: 60_000, message: 'the new sign-in carries the canary label' }).toBe(true);
            await keepSignIn();
            await expect(page.getByTestId('practice-root')).toBeVisible({ timeout: 45_000 });
        });

        await test.step('Click the visible practice entry → /session, select Private (never Cloud)', async () => {
            await expect(page.getByTestId('practice-card-freeform')).toBeVisible({ timeout: 20_000 });
            nextTake(0);
            await page.getByTestId('practice-card-freeform').click();
            await expect(page).toHaveURL(/\/session/, { timeout: 45_000 });
            await selectBenchmarkMode(page, 'private');
        });

        await test.step('R8 take 1 — Open Mic with saving off: the numbers are saved, the words never leave', async () => {
            const id = await recordTake('private-proof-save-off', 'save_off');
            const { data: row, error } = await admin!.from('sessions').select('id,user_id,status,duration,transcript,transcript_state')
                .eq('id', id).eq('user_id', capturedUid).single();
            if (error) throw new Error(`save-off row query failed (fail closed): ${error.code ?? 'unknown'}`);
            const saved = consentReadbackVerdict({ build: 'includes_1835', choice: CONSENT_MODES.save_off, row, ownerId: capturedUid, sessionId: id, minDurationSeconds: 5 });
            expect(saved.verdict, `the save-off row holds numbers and no transcript: ${saved.reason}`).toBe('PASS');
            await judgeTake('open-mic-save-off', { saving: false, coaching: false, focus: false }, ['/rest/v1/rpc/complete_session_v2']);
            expect(recorder.stopped, 'no coaching request of any kind while coaching is off').toEqual({ atStart: 0, coaching: 0 });
        });

        await test.step('R8 — turn saving and coaching on in Account, and open the Open Mic session', async () => {
            await chooseInAccount('save_on_coaching_on');
            nextTake(1);
            await page.goto('/session');
            await selectBenchmarkMode(page, 'private');
        });

        await test.step('Mock-free Private recording — prove Private runtime identity WHILE recording', async () => {
            // Started and stopped through the controls the product renders (#1519): the helpers resolve them by state.
            persistedId = await recordTake('private-proof', 'save_on_coaching_on', async () => {
                // P1.2 runtime identity during recording — anchored on the ACTUAL INSTANTIATED engine, not a
                // serviceMode label. Read the producing mode (serviceMode) AND the running engine's OWN provider from
                // __PRIVATE_STT_RUNTIME_DEBUG__.provider (published by PrivateSTT's PrivateRuntimeDecision; carries
                // v2 'transformers-js' and v4 'transformers-js-v4') AND the running model (__STT_IDENTITY__.modelId,
                // P1.1) + fallback flags. A 'private' serviceMode with a Browser/Cloud/missing/ambiguous running
                // engine is rejected. Device type is NOT constrained here (the persisted row proves device_type='browser').
                const identity = await page.evaluate(() => {
                    const w = window as unknown as {
                        __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown>;
                        __STT_IDENTITY__?: () => Record<string, unknown>;
                        __PRIVATE_STT_RUNTIME_DEBUG__?: { provider?: unknown };
                        __PRIVATE_V4_RUNTIME__?: { fallbackOccurred?: boolean };
                    };
                    const dbg = typeof w.__SPEECH_RUNTIME_DEBUG__ === 'function' ? w.__SPEECH_RUNTIME_DEBUG__() : null;
                    const id = typeof w.__STT_IDENTITY__ === 'function' ? w.__STT_IDENTITY__() : null;
                    return {
                        serviceMode: (dbg?.serviceMode ?? id?.mode) ?? null,
                        // The INSTANTIATED running engine's own provider (ground truth), NOT a serviceMode-derived label.
                        runtimeProvider: w.__PRIVATE_STT_RUNTIME_DEBUG__?.provider ?? null,
                        // The model actually running (P1.1 — the real field, not the nonexistent privateModelKey).
                        modelId: id?.modelId ?? null,
                        // Any fallback/handoff fails: the v4 runtime flag OR the engine identity's own fallback.
                        fallbackOccurred: (w.__PRIVATE_V4_RUNTIME__?.fallbackOccurred === true) || (id?.fallbackOccurred === true),
                    };
                });
                const runtimeVerdict = isPrivateRuntimeIdentity(identity);
                expect(runtimeVerdict.ok, `Private runtime identity: ${runtimeVerdict.reason}`).toBe(true);
                // fix 3: remember the INSTANTIATED arm/model so the persisted row can be checked to MATCH it exactly.
                runtimeIdentity = { runtimeProvider: runtimeVerdict.runtimeProvider, modelId: runtimeVerdict.modelId };
            });
            // The review asks for coaching by itself. Wait for that request (not only the check at Start) before leaving the page.
            await expect.poll(() => recorder.stopped.coaching, { timeout: 90_000, message: 'the coaching request was read and stopped' }).toBeGreaterThan(0);
            expect(providerHits, 'no Cloud/provider requests allowed').toBe(0);
        });

        await test.step('Prove DURABLE persistence: exact row + SERVER authority (not advisory status) + exact arm', async () => {
            if (!admin) throw new Error('admin client required for persisted-row proof (fail closed)');
            const { data: row, error } = await admin
                .from('sessions')
                .select('id,user_id,status,transcript,engine,engine_version,model_name,device_type,attribution_status')
                .eq('id', persistedId).eq('user_id', capturedUid).single();
            if (error) throw new Error(`persisted-row query failed (fail closed): ${error.code ?? 'unknown'}`);
            expect(row!.status === 'completed', 'completed session').toBe(true);
            expect((row!.transcript ?? '').trim().length, 'non-empty persisted transcript').toBeGreaterThan(0);
            expect(String(row!.engine).toLowerCase().includes('private'), 'engine=private').toBe(true);
            expect(isPrivateV2PersistedDeviceType(row!.device_type), "Private persisted device_type must be exactly 'browser'").toBe(true);

            // fix 2/3 (RETURN) — EXACT Private v2/v4 identity via the repository dictionaries + exact string
            // equality (engine_version === `${variant}:${model}`, model ∈ the arm's exact set, engine==='private',
            // device==='browser'); a runtime↔persisted arm mismatch or a tiny/fallback model fails.
            const armVerdict = matchesPrivatePersistedArm({
                runtimeProvider: runtimeIdentity.runtimeProvider, runtimeModelId: runtimeIdentity.modelId,
                persistedEngine: row!.engine, persistedEngineVersion: row!.engine_version,
                persistedModelName: row!.model_name, persistedDeviceType: row!.device_type,
            });
            expect(armVerdict.ok, `exact Private identity mapping: ${armVerdict.reason}`).toBe(true);

            // fix 5 — the trusted verdict is the SERVER-recorded #1163 authority, NOT the advisory
            // sessions.attribution_status. A clean Private run MUST have an attrib_v1 authority with class 'private'.
            const { data: authority, error: aErr } = await admin
                .from('session_attribution_authority')
                .select('engine_class,authority_version')
                .eq('session_id', persistedId).eq('user_id', capturedUid).single();
            if (aErr) throw new Error(`authority-row query failed (fail closed): ${aErr.code ?? 'unknown'}`);
            expect(authority!.authority_version === 'attrib_v1', 'server authority is attrib_v1').toBe(true);
            expect(authority!.engine_class === 'private', 'server authority engine_class=private').toBe(true);

            preReloadSnapshot = contentSafeSessionSnapshot(row as Record<string, unknown>);
            persistedTranscriptSha = sha256Hex(row!.transcript);   // digest for the customer-UI equality proof below
            // Content-free evidence: NO identifiers. Booleans + release SHA + engine identity + authority verdict +
            // provider-call count only.
            console.log(proofReceipt('PRIVATE_RECORDING_PROOF_EVIDENCE', {
                release: EXPECT_RELEASE_SHA, engine: row!.engine, engineVersion: row!.engine_version,
                deviceType: row!.device_type, arm: armVerdict.arm, expectedEngineVersion: armVerdict.expectedEngineVersion,
                authorityVersion: authority!.authority_version, engineClass: authority!.engine_class,
                transcriptPersisted: (row!.transcript ?? '').trim().length > 0, providerRequests: providerHits,
            }));
        });

        await test.step('fix 2 (RETURN) — customer-UI REOPEN: RENDERED transcript digest == saved, before + after HARD RELOAD', async () => {
            if (!admin) throw new Error('admin client required for reopen readback (fail closed)');
            // Reopen the EXACT session through the CUSTOMER UI route and prove the UI RENDERS the saved transcript —
            // by SHA-256 digest equality (rendered vs the persisted digest computed above), NEVER by raw text or by
            // mere presence/length. Only digests appear in any assertion message.
            // #1548: the legacy /analytics/<id> link is kept deliberately; it must land on the canonical /progress/<id>.
            await page.goto(`/analytics/${persistedId}`);
            try {
                await expect(page).toHaveURL((url) => url.pathname === `/progress/${persistedId}`, { timeout: 45_000 });
            } catch { throw new Error("the saved take's link did not open its own progress page"); } // the browser's own message names the take's id
            const detail = page.getByTestId('session-detail-transcript');
            await expect(detail, 'the exact session reopens in the customer UI').toBeVisible({ timeout: 45_000 });
            const uiShaBefore = sha256Hex(await detail.innerText());
            expect(uiShaBefore === persistedTranscriptSha, 'the reopened transcript is the saved one (before reload)').toBe(true);

            // HARD RELOAD: re-boot from scratch on the exact SHA; the RENDERED transcript digest must STILL match.
            await page.reload({ waitUntil: 'domcontentloaded' });
            const reloadRelease = await page.evaluate(() => (window as unknown as { __APP_RELEASE__?: string }).__APP_RELEASE__ ?? null);
            expect(reloadRelease, 'still the exact deployed SHA after reload').toBe(EXPECT_RELEASE_SHA);
            const detailAfter = page.getByTestId('session-detail-transcript');
            await expect(detailAfter, 'the session detail survives a hard reload').toBeVisible({ timeout: 45_000 });
            const uiShaAfter = sha256Hex(await detailAfter.innerText());
            expect(uiShaAfter === persistedTranscriptSha, 'the reopened transcript is the saved one (after reload)').toBe(true);

            // Structural DB re-read equality (non-transcript fields) + the DB transcript digest is stable + the
            // server authority persists + zero provider contact throughout reopen/reload.
            const { data: reread, error } = await admin
                .from('sessions')
                .select('id,user_id,status,transcript,engine,engine_version,model_name,device_type')
                .eq('id', persistedId).eq('user_id', capturedUid).single();
            if (error) throw new Error(`post-reload re-read failed (fail closed): ${error.code ?? 'unknown'}`);
            expect(sha256Hex(reread!.transcript) === persistedTranscriptSha, 'DB transcript digest stable across reload').toBe(true);
            const after = contentSafeSessionSnapshot(reread as Record<string, unknown>);
            const eq = contentSafeSnapshotsEqual(preReloadSnapshot as Record<string, unknown>, after);
            expect(eq.ok, `content-safe session equality across reopen+reload: ${eq.reason}`).toBe(true);
            const { count: authCount, error: aErr } = await admin
                .from('session_attribution_authority')
                .select('session_id', { count: 'exact', head: true })
                .eq('session_id', persistedId).eq('user_id', capturedUid);
            if (aErr) throw new Error(`post-reload authority re-read failed (fail closed): ${aErr.code ?? 'unknown'}`);
            expect(authCount ?? 0, 'authority row persists across reopen+reload').toBe(1);
            expect(providerHits, 'no Cloud/provider contact during reopen/reload').toBe(0);
        });

        await test.step('R8 take 2 — judge the take above: the transcript left only in its save, coaching carried ids only', async () => {
            await judgeTake('open-mic-save-and-coaching', { saving: true, coaching: true, focus: false },
                ['/rest/v1/rpc/complete_session_v2', '/functions/v1/get-ai-suggestions']);
            expect(recorder.stopped.atStart, 'the coaching check at Start was read and stopped').toBeGreaterThan(0);
            expect(recorder.stopped.coaching, 'the coaching request was read and stopped').toBeGreaterThan(0);
        });

        await test.step('R8 take 3 — Focus Points with saving on and coaching off', async () => {
            await chooseInAccount('save_on');
            nextTake(2);
            const stoppedBefore = { ...recorder.stopped };
            await openProductsItem(page, 'focus-points');
            await expect(page.getByTestId('objective-setup-dialog')).toBeVisible({ timeout: 30_000 });
            await page.getByTestId('objective-goal-select').selectOption('other');
            await page.getByTestId('objective-goal-input').fill(FOCUS_GOAL);
            for (const [i, point] of FOCUS_TYPED.entries()) {
                if ((await page.getByTestId(`objective-point-label-${i}`).count()) === 0) await page.getByTestId('objective-add-point').click();
                await page.getByTestId(`objective-point-label-${i}`).fill(point);
            }
            await page.getByTestId('objective-setup-submit').click();
            await expect(page).toHaveURL(/\/session/, { timeout: 45_000 });
            await expect(page.getByTestId('focus-points-rail')).toBeVisible({ timeout: 45_000 });
            await selectBenchmarkMode(page, 'private');
            await recordTake('private-proof-focus', 'save_on');
            await judgeTake('focus-points-coaching-off', { saving: true, coaching: false, focus: true, typed: [FOCUS_GOAL, ...FOCUS_TYPED] },
                ['/rest/v1/rpc/complete_session_v2', '/rest/v1/rpc/objective_finalize_evidence_v1']);
            expect(recorder.stopped, 'no coaching request in the Focus take').toEqual(stoppedBefore);
            expect(providerHits, 'no Cloud/provider contact in any take').toBe(0);
            await recorder.stop();
        });

        await test.step('R8 — no page or worker opened a WebTransport in the whole run', async () => {
            await writers.ownedPagesClosedRow({ row: () => undefined }); // timed before the browser goes, for the cleanup
            await browser.close(); // the log is complete only then
            const opened = ((): number => { try { return webTransportsIn(NET_LOG); } finally { dropNetLog(); } })();
            expect(opened, 'WebTransport connections in the browser network log').toBe(0);
        });
    }));
});
