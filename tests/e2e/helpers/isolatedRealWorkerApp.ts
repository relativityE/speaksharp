/**
 * The isolated real-worker app two browser proofs share (turn-key STT; the ten-minute take): this checkout's app is built with fake
 * loopback Supabase values, the real Private worker runs (no E2E manifest), and every non-loopback request is refused.
 */
import { test as base, expect, type Page, type Route } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createE2eApp } from '../../../scripts/serve-e2e.mjs';
import { assertNoRootDotenv } from './isolatedBuildDotenv';
import { MOCK_SESSION } from '@shared/test-fixtures';
import { navigateToRoute } from '../helpers';

/** The ONE checked-in selection, read exactly as the build reads it, and the self-hosted pins it names. */
export const CONFIG = JSON.parse(readFileSync(join(process.cwd(), 'frontend', 'src', 'config', 'private-stt.config.json'), 'utf8')) as { candidate: string };
const PIN_FILES: Record<string, string> = { 'v2:base.en': 'selfHostedAssetPins.json' };
export const PINS = JSON.parse(readFileSync(join(process.cwd(), 'frontend', 'src', 'services', 'transcription', PIN_FILES[CONFIG.candidate] ?? 'missing.json'), 'utf8')) as
    { servedFrom: string; files: Array<{ path: string }> };
export const MODEL_PREFIX = `${PINS.servedFrom}/`;
export const LOCAL_MODEL_ID = PINS.servedFrom.replace(/^\/models\//, '');
export const PIPELINE_FILES = ['config.json', 'generation_config.json', 'onnx/decoder_model_merged_quantized.onnx', 'onnx/encoder_model_quantized.onnx',
    'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json'];
export const REAL_WORKER = /^\/assets\/transformers-js\.worker-.*\.js$/;

/**
 * Every spec on this app launches Chrome with this: no name resolves except this computer, so nothing, a WebSocket included, can
 * reach a real service.
 */
export const OFFLINE_CHROME = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
/** What the site's enforced Content-Security-Policy blocked, as Chrome reports it. A spec asserts that this stays empty. */
export function policyViolations(page: Page): string[] {
    const seen: string[] = [];
    page.on('console', (message) => { if (/Content Security Policy/i.test(message.text())) seen.push(message.text().slice(0, 300)); });
    return seen;
}
/**
 * The ONLY Supabase identity the isolated build may carry. It has the shape the site's policy allows, so the app runs under that exact
 * policy. It is no real project (a project name is 20 letters), it never resolves (`OFFLINE_CHROME`), and the network fakes answer
 * every Supabase path.
 */
const FAKE_SUPABASE_URL = 'https://isolated-local.supabase.co';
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
export const isolatedTest = base.extend<object, { isolatedApp: { url: string } }>({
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
const isLoopback = (url: URL) => url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
const isFakedSupabase = (url: URL) => /\/(auth|rest|functions|storage|realtime)\/v1\//.test(url.pathname);

/**
 * Fails closed on every non-loopback request except faked Supabase paths, recording the host. Registered at both levels and LAST:
 * a page route registered last is consulted first (the shared fakes' page catch-all would otherwise continue a non-Supabase
 * request to the network), and the context route covers what no page route handles.
 */
export async function isolate(page: Page, blocked: string[]) {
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
export async function realPathFakes(page: Page) {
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
export async function signIn(page: Page) {
    const key = `sb-${new URL(FAKE_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = (MOCK_SESSION as { user: { id: string } }).user;
    const session = { ...(MOCK_SESSION as object), expires_at: exp,
        access_token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: user.id, role: 'authenticated', exp })}.isolated` };
    await page.addInitScript(({ k, s }) => { try { localStorage.setItem(k, JSON.stringify(s)); } catch { /* fresh origin */ } }, { k: key, s: session });
}

/** To the Open Mic session's cold Private card, with the microphone granted. */
export async function toPrivateDownload(page: Page, appUrl: string) {
    await navigateToRoute(page, '/practice');
    expect(new URL(page.url()).origin, 'not served by the isolated app').toBe(appUrl);
    await page.getByTestId('practice-card-freeform').click();
    await expect(page.getByTestId('mic-download')).toBeVisible({ timeout: 30_000 });
    await page.context().grantPermissions(['microphone']);
}
