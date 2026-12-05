/**
 * Turn-key STT browser proof (PO directive 2026-12-01). The SAME build and test commands run at three steps — baseline,
 * one-line swap of `candidate` in frontend/src/config/private-stt.config.json, revert — and every assertion is derived from
 * that one line, so the spec itself never changes between steps. It reuses the J7.c isolated real-worker harness: this
 * checkout's app is built with fake loopback Supabase values, the real Private worker runs (no E2E manifest), and every
 * non-loopback request is refused. Speech comes from the canonical Open Mic fixture through Chrome's fake microphone.
 *
 * Proves, for whatever the config line selects: the real worker loads exactly that candidate's pinned self-hosted files and
 * reports that model as the one it LOADED (runtime evidence, never the selection); live text appears; Stop saves; Retry
 * records and saves a second take; reopening the newest session shows its transcript; and every save and attestation
 * verdict names exactly the model that ran (none unattributed). Nothing reaches a production service.
 */
import { test as base, expect, type Page, type Route } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createE2eApp } from '../../scripts/serve-e2e.mjs';
import { assertNoRootDotenv } from './helpers/isolatedBuildDotenv';
import { MOCK_SESSION } from '@shared/test-fixtures';
import { navigateToRoute } from './helpers';
import { setupE2EMocks } from './mock-routes';

/** The ONE checked-in selection, read exactly as the build reads it, and the self-hosted pins it names. */
const CONFIG = JSON.parse(readFileSync(join(process.cwd(), 'frontend', 'src', 'config', 'private-stt.config.json'), 'utf8')) as { candidate: string };
const PIN_FILES: Record<string, string> = { 'v2:base.en': 'selfHostedAssetPins.json', 'xenova:whisper-tiny.en': 'selfHostedTinyAssetPins.json' };
const PINS = JSON.parse(readFileSync(join(process.cwd(), 'frontend', 'src', 'services', 'transcription', PIN_FILES[CONFIG.candidate] ?? 'missing.json'), 'utf8')) as
    { servedFrom: string; files: Array<{ path: string }> };
const MODEL_PREFIX = `${PINS.servedFrom}/`;
const LOCAL_MODEL_ID = PINS.servedFrom.replace(/^\/models\//, '');
const PIPELINE_FILES = ['config.json', 'generation_config.json', 'onnx/decoder_model_merged_quantized.onnx', 'onnx/encoder_model_quantized.onnx',
    'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json'];
const REAL_WORKER = /^\/assets\/transformers-js\.worker-.*\.js$/;
const SPEECH = join(process.cwd(), 'tests', 'fixtures', 'rwt', 'open_mic_tts.wav');

/** The ONLY Supabase identity the isolated build may carry (nothing listens there; the network fakes answer every Supabase path). */
const FAKE_SUPABASE_URL = 'http://127.0.0.1:54321';
const FAKE_ANON_KEY = 'isolated-local-anon-key';
const PROJECT_URL = /https:\/\/[a-z0-9]{20}\.supabase\.co/;
/** The isolated build's Vite mode; it also names the repo-root dotenv files the build's own config would read. */
const BUILD_MODE = 'production';
const BUILD_SCRIPT = `import { build } from 'vite';
await build({ configFile: process.env.J7C_CONFIG, mode: '${BUILD_MODE}', envDir: process.env.J7C_ENV_DIR, logLevel: 'warn',
  build: { outDir: process.env.J7C_OUT, emptyOutDir: true } });`;

/** This commit's app, built with the fake config only (a child process with a from-nothing environment), into `out`. */
async function buildIsolatedApp(out: string, envDir: string) {
    const frontend = join(process.cwd(), 'frontend');
    // vite.config.mjs reads the repo root's dotenv files itself (loadEnv(mode, repoRoot, '')), whatever envDir says.
    // Refuse before spawning if any exists; existence only, never read.
    assertNoRootDotenv(process.cwd(), BUILD_MODE);
    const env = {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir(),
        VITE_SUPABASE_URL: FAKE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: FAKE_ANON_KEY, STT_CROSS_ORIGIN_ISOLATED: '0', BUILD_ID: 'turnkey-isolated',
        J7C_CONFIG: join(frontend, 'vite.config.mjs'), J7C_ENV_DIR: envDir, J7C_OUT: out,
    };
    await new Promise<void>((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', BUILD_SCRIPT],
        { cwd: frontend, env, maxBuffer: 64 * 1024 * 1024, timeout: 280_000 },
        (error) => (error ? reject(new Error(`isolated build failed (exit ${String((error as { code?: unknown }).code)})`)) : resolve())));
}

/** Before any navigation: the built bundle carries the exact fake URL and key, and no Supabase project URL or inherited value. */
function assertIsolatedBundle(out: string) {
    const assets = readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(out, 'assets', f), 'utf8'));
    const text = [readFileSync(join(out, 'index.html'), 'utf8'), ...assets].join('\n');
    expect(text.includes(FAKE_SUPABASE_URL), 'isolated bundle lacks the fake Supabase URL').toBe(true);
    expect(text.includes(FAKE_ANON_KEY), 'isolated bundle lacks the fake anon key').toBe(true);
    expect(PROJECT_URL.test(text), 'isolated bundle names a Supabase project URL').toBe(false);
    const inherited = [process.env.VITE_SUPABASE_URL, process.env.SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, process.env.SUPABASE_ANON_KEY]
        .filter((v): v is string => typeof v === 'string' && v.length >= 8 && v !== FAKE_SUPABASE_URL && v !== FAKE_ANON_KEY);
    expect(inherited.some((v) => text.includes(v)), 'isolated bundle carries an inherited Supabase value').toBe(false);
}

/** One isolated app per worker: built, checked, served on its own loopback port; closed and deleted afterwards. */
const isolatedTest = base.extend<object, { isolatedApp: { url: string } }>({
    isolatedApp: [async ({ playwright }, use) => {
        void playwright;
        const root = mkdtempSync(join(tmpdir(), 'turnkey-isolated-'));
        const out = join(root, 'dist');
        let server: Server | null = null;
        try {
            await buildIsolatedApp(out, mkdtempSync(join(root, 'env-')));
            assertIsolatedBundle(out);
            const listening = createE2eApp(out).listen(0, '127.0.0.1');
            server = listening;
            await new Promise<void>((resolve, reject) => { listening.once('listening', () => resolve()); listening.once('error', reject); });
            await use({ url: `http://127.0.0.1:${(listening.address() as AddressInfo).port}` });
        } finally {
            const open = server;
            if (open) await new Promise<void>((resolve) => open.close(() => resolve()));
            rmSync(root, { recursive: true, force: true });
        }
    }, { scope: 'worker', timeout: 300_000 }],
    baseURL: async ({ isolatedApp }, use) => use(isolatedApp.url),
});
// One build per run: both tests share the worker that built it.
isolatedTest.describe.configure({ mode: 'serial' });

const isLoopback = (url: URL) => url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
const isFakedSupabase = (url: URL) => /\/(auth|rest|functions|storage|realtime)\/v1\//.test(url.pathname);

/**
 * Fails closed on every non-loopback request except faked Supabase paths, recording the host. Registered at both levels and LAST:
 * a page route registered last is consulted first (the shared fakes' page catch-all would otherwise continue a non-Supabase
 * request to the network), and the context route covers what no page route handles.
 */
async function isolate(page: Page, blocked: string[]) {
    const guard = async (route: Route) => {
        const url = new URL(route.request().url());
        if (isFakedSupabase(url) || isLoopback(url)) return route.fallback();
        blocked.push(url.host);
        return route.abort('blockedbyclient');
    };
    await page.context().route('**/*', guard);
    await page.route('**/*', guard);
}

/** What the real start path asks that the shared network fakes do not answer (spec-local). */
async function realPathFakes(page: Page) {
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    // An explicit owner choice, read by the real client: Save Yes / Coaching No (no coaching provider involved).
    await page.route(/\/rest\/v1\/practice_privacy_choices(\?.*)?$/, (route) =>
        route.fulfill(json({ transcript_save: true, ai_coaching: false, consent_version: 1, choice_revision: 1 })));
    // No Progress debt owed (the in-page harness answers the same).
    await page.route(/\/rest\/v1\/rpc\/get_progress_obligations$/, (route) => route.fulfill(json([])));
    await page.route(/\/rest\/v1\/session_progress_evaluations(\?.*)?$/, (route) => route.fulfill(json([])));
    await page.route(/\/rest\/v1\/rpc\/(open|renew|close)_app_instance$/, (route) => route.fulfill(json(true)));
    await page.route(/\/rest\/v1\/rpc\/acquire_recording_lease$/, (route) => route.fulfill(json({ acquired: true, took_over: false })));
    await page.route(/\/rest\/v1\/rpc\/heartbeat_recording_lease$/, (route) => route.fulfill(json({ valid: true })));
    await page.route(/\/rest\/v1\/rpc\/release_recording_lease$/, (route) => route.fulfill(json({ released: true })));
}

/** A signed-in fake session: the app requires a JWT-SHAPED access token (unsigned; only the fakes ever see it). */
async function signIn(page: Page) {
    const key = `sb-${new URL(FAKE_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = (MOCK_SESSION as { user: { id: string } }).user;
    const session = { ...(MOCK_SESSION as object), expires_at: exp,
        access_token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: user.id, role: 'authenticated', exp })}.isolated` };
    await page.addInitScript(({ k, s }) => { try { localStorage.setItem(k, JSON.stringify(s)); } catch { /* fresh origin */ } }, { k: key, s: session });
}

/** To the Open Mic session's cold Private card, with the microphone granted. */
async function toPrivateDownload(page: Page, appUrl: string) {
    await navigateToRoute(page, '/practice');
    expect(new URL(page.url()).origin, 'not served by the isolated app').toBe(appUrl);
    await page.getByTestId('practice-card-freeform').click();
    await expect(page.getByTestId('mic-download')).toBeVisible({ timeout: 30_000 });
    await page.context().grantPermissions(['microphone']);
}


isolatedTest.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${SPEECH}`] } });

isolatedTest.describe(`turn-key STT: the configured candidate (${CONFIG.candidate}) runs through the unchanged app`, () => {
    isolatedTest('setup → record → Stop → save → Retry → save → reopen, attributed to exactly the model that ran', async ({ page, isolatedApp }) => {
        isolatedTest.setTimeout(420_000);
        const blocked: string[] = [];
        await setupE2EMocks(page, { userType: 'pro' });
        await realPathFakes(page);
        await signIn(page);
        const workers: string[] = [];
        page.on('worker', (w) => workers.push(new URL(w.url()).pathname));
        const modelFiles = new Set<string>();
        const otherModelFiles = new Set<string>();
        page.context().on('requestfinished', (r) => {
            const p = new URL(r.url()).pathname;
            if (p.startsWith(MODEL_PREFIX)) modelFiles.add(p.slice(MODEL_PREFIX.length));
            else if (p.startsWith('/models/')) otherModelFiles.add(p);
        });

        // The trusted attestation producer (an Edge function) is faked locally; its request carries the app's runtime evidence.
        const attestations: unknown[] = [];
        await page.route(/\/functions\/v1\/attest-session-engine$/, async (route) => {
            try { attestations.push(route.request().postDataJSON()); } catch { attestations.push(null); }
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ attributed: true }) });
        });
        await isolate(page, blocked);
        // What the app SENDS at save (the fakes keep no model columns): each take's create call and its new session id.
        const saves: Array<{ p_model_name?: unknown; p_engine_version?: unknown }> = [];
        const savedIds: string[] = [];
        page.on('request', (r) => {
            if (r.method() === 'POST' && /\/rest\/v1\/rpc\/create_session_and_update_usage/.test(r.url())) {
                try { saves.push(r.postDataJSON()); } catch { saves.push({}); }
            }
        });
        page.on('response', async (r) => {
            if (r.request().method() === 'POST' && /\/rest\/v1\/rpc\/create_session_and_update_usage/.test(r.url())) {
                try { const id = (await r.json() as { new_session?: { id?: string } }).new_session?.id; if (id) savedIds.push(id); } catch { /* recorded as missing */ }
            }
        });
        // The app refuses to save a take shorter than its 5 s minimum; the fake mic's backlog yields words within ~2 s, so each
        // take is held until the on-screen recording timer passes 7 s before Stop.
        const recordedSeconds = async () => {
            const m = /(?:(\d+):)?(\d+):(\d{2})/.exec((await page.getByTestId('recorder-timer').first().textContent()) ?? '');
            return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
        };
        const liveWordCount = async () => Number(/(\d+)\s+words/.exec((await page.getByTestId('transcript-header-meta').first().textContent()) ?? '')?.[1] ?? 0);

        await toPrivateDownload(page, isolatedApp.url);
        await page.getByTestId('mic-download').click();
        await expect.poll(() => PIPELINE_FILES.every((f) => modelFiles.has(f)), { timeout: 180_000 }).toBe(true);
        // Runtime evidence: the worker reports the model it LOADED; it must be the configured one.
        await expect.poll(() => page.evaluate(() => (window as unknown as { __PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?: { model?: string } })
            .__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?.model ?? null), { timeout: 120_000 }).toBe(LOCAL_MODEL_ID);
        // Recording on that model: live text appears from the speech fixture.
        await expect(page.getByTestId('recorder-stop')).toBeVisible({ timeout: 60_000 });
        await expect.poll(liveWordCount, { timeout: 90_000 }).toBeGreaterThan(8);
        const liveWords = await liveWordCount();
        await expect.poll(recordedSeconds, { timeout: 60_000 }).toBeGreaterThanOrEqual(7);
        await page.getByTestId('recorder-stop').click();
        await expect(page.getByTestId('recorder-stop')).toBeHidden({ timeout: 120_000 });
        // Take 1 saved.
        await expect(page.getByTestId('post-save-review-session-link')).toBeVisible({ timeout: 60_000 });

        // RETRY: a second take on the same page, same model, saved on its own.
        await page.getByTestId('verdict-practice-again').click();
        // Practice again starts the next take itself (Start shows a disabled "Starting…"); press Start only if it is enabled
        // and no take began.
        const enabledStart = page.locator('[data-testid="mic-start"]:not([disabled])');
        await expect(page.getByTestId('recorder-stop').or(enabledStart)).toBeVisible({ timeout: 60_000 });
        if (!(await page.getByTestId('recorder-stop').isVisible())) await enabledStart.click();
        await expect(page.getByTestId('recorder-stop')).toBeVisible({ timeout: 60_000 });
        await expect.poll(liveWordCount, { timeout: 90_000 }).toBeGreaterThan(8);
        const retryWords = await liveWordCount();
        await expect.poll(recordedSeconds, { timeout: 60_000 }).toBeGreaterThanOrEqual(7);
        await page.getByTestId('recorder-stop').click();
        await expect(page.getByTestId('recorder-stop')).toBeHidden({ timeout: 120_000 });
        await expect(page.getByTestId('post-save-review-session-link')).toBeVisible({ timeout: 60_000 });
        await expect.poll(() => savedIds.length, { timeout: 30_000 }).toBe(2);
        // The verdict for each saved take: attested with the model the worker reported, never resolved as unattributed.
        await expect.poll(() => attestations.filter((b) => (b as { runtimeEvidence?: unknown } | null)?.runtimeEvidence).length,
            { timeout: 60_000 }).toBeGreaterThanOrEqual(2);

        // REOPEN: the newest saved session (the only one whose transcript newest-one retention keeps) shows its transcript.
        await navigateToRoute(page, `/progress/${savedIds[1]}`);
        await expect(page.getByTestId('session-detail-transcript')).toBeVisible({ timeout: 30_000 });
        const reopenedChars = ((await page.getByTestId('session-detail-transcript').textContent()) ?? '').trim().length;
        expect(reopenedChars, 'the reopened session shows its saved transcript').toBeGreaterThan(20);

        expect(await page.evaluate(() => Boolean((window as unknown as { __SS_E2E__?: unknown }).__SS_E2E__))).toBe(false);
        expect(workers.some((w) => REAL_WORKER.test(w))).toBe(true);
        const pinned = new Set(PINS.files.map((f) => f.path));
        expect([...modelFiles].every((f) => pinned.has(f))).toBe(true);
        expect([...otherModelFiles], 'no other candidate\'s files were fetched').toEqual([]);
        expect(blocked).toEqual([]);
        // The pre-recording DECLARATION sent to the attestation producer names the configured model too.
        const declared = attestations.map((b) => (b as { op?: string; expectedModel?: string } | null))
            .filter((b) => b?.op === 'register').map((b) => b?.expectedModel ?? null);
        expect(declared.length).toBeGreaterThan(0);
        expect(declared.every((m) => m === LOCAL_MODEL_ID), `declared ${JSON.stringify(declared)}`).toBe(true);
        // SAVED ATTRIBUTION: both takes were saved, and attested, as exactly the model the worker loaded.
        expect(saves.map((b) => [b.p_model_name, b.p_engine_version])).toEqual([
            [LOCAL_MODEL_ID, `private_v2:${LOCAL_MODEL_ID}`], [LOCAL_MODEL_ID, `private_v2:${LOCAL_MODEL_ID}`]]);
        const verdicts = attestations.map((b) => b as { op?: string; runtimeEvidence?: { model_id?: string } } | null)
            .filter((b) => b?.runtimeEvidence || b?.op === 'resolve_unattributed');
        expect(verdicts.map((b) => b?.runtimeEvidence?.model_id ?? `unattributed:${b?.op}`)).toEqual(verdicts.map(() => LOCAL_MODEL_ID));
        console.log(JSON.stringify({ configured: CONFIG.candidate, loaded: LOCAL_MODEL_ID, modelFiles: [...modelFiles].sort(), liveWords, retryWords,
            saved: saves.map((b) => b.p_model_name), savedIds, reopenedChars,
            verdicts: verdicts.map((b) => b?.runtimeEvidence?.model_id ?? b?.op), declared }));
    });
});
