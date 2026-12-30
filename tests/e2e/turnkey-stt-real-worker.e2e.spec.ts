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
import { expect } from '@playwright/test';
import { join } from 'node:path';
import { navigateToRoute } from './helpers';
import { setupE2EMocks } from './mock-routes';
import {
    CONFIG, LOCAL_MODEL_ID, MODEL_PREFIX, OFFLINE_CHROME, PINS, PIPELINE_FILES, REAL_WORKER, isolate, isolatedTest, policyViolations, realPathFakes, signIn, toPrivateDownload,
} from './helpers/isolatedRealWorkerApp';

const SPEECH = join(process.cwd(), 'tests', 'fixtures', 'rwt', 'open_mic_tts.wav');
// One build per run: both tests share the worker that built it.
isolatedTest.describe.configure({ mode: 'serial' });

isolatedTest.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', OFFLINE_CHROME, `--use-file-for-fake-audio-capture=${SPEECH}`] } });

isolatedTest.describe(`turn-key STT: the configured candidate (${CONFIG.candidate}) runs through the unchanged app`, () => {
    isolatedTest('setup → record → Stop → save → Retry → save → reopen, attributed to exactly the model that ran', async ({ page, isolatedApp }) => {
        isolatedTest.setTimeout(420_000);
        const blocked: string[] = [];
        const violations = policyViolations(page);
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
        // How each new take says its fillers were found: the current full way, never the way kept only for drafts from before an update.
        const fillerMarks: unknown[] = [];
        page.on('request', (r) => {
            if (r.method() !== 'POST' || !/\/rest\/v1\/rpc\/complete_session_v2(\?.*)?$/.test(r.url())) return;
            const sent = r.postDataJSON() as { p_status?: string; p_pause_metrics?: { fillerPass?: unknown } | null };
            if ((sent.p_status ?? 'completed') === 'completed') fillerMarks.push(sent.p_pause_metrics?.fillerPass ?? null);
        });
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
        expect(violations, 'the live site policy blocked nothing').toEqual([]);
        // CONTROL: the policy is really on here, and a block is really seen.
        await page.evaluate(() => fetch('https://not-allowed.invalid/').catch(() => undefined));
        await expect.poll(() => violations.length, { timeout: 5_000 }).toBeGreaterThan(0);
        // The pre-recording DECLARATION sent to the attestation producer names the configured model too.
        const declared = attestations.map((b) => (b as { op?: string; expectedModel?: string } | null))
            .filter((b) => b?.op === 'register').map((b) => b?.expectedModel ?? null);
        expect(declared.length).toBeGreaterThan(0);
        expect(declared.every((m) => m === LOCAL_MODEL_ID), `declared ${JSON.stringify(declared)}`).toBe(true);
        expect(fillerMarks).toEqual([2, 2]);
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
