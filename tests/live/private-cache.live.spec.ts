import { expect, type Page } from '@playwright/test';
import {
  AUDIO_ARGS, expectBenchmarkRecordingStarted, preparePrivateModelIfPrompted, selectBenchmarkMode,
  startBenchmarkRecording,
} from './helpers/benchmark-utils';
import { RECORDER_STOP } from '../helpers/micControls';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CANDIDATES, candidateForRuntime, type Candidate } from '../../frontend/src/services/transcription/candidateRegistry';
import { HARVARD_BENCHMARK_LONG_AUDIO } from './helpers/audio-fixtures';
import { blockPrivateModelNetwork, observeColdPrivateModelFetch } from './helpers/zeroHuggingFaceAudit.mjs';
import { PrivateBenchmarkHold, privateBenchmarkTest as test, readPrivateBenchmarkTake, type PrivateBenchmarkAccount } from '../helpers/longformCredentials';
import { holdThenStop } from './helpers/rwtSaveHold';
import { warmObservationLine, warmStartObservationLine, type WarmStartProbe, type WarmStartSnapshot } from './helpers/privateWarmObservation';

// #1258: read at runtime — a bare ESM `.json` import fails to load under Playwright on Node 22 ("type": "module").
const privateSttConfig = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../frontend/src/config/private-stt.config.json', import.meta.url)), 'utf8',
)) as { candidate: string };

const BASE_URL = process.env.BASE_URL;
const ZERO_HF_AUDIT_REQUIRED = process.env.ZERO_HF_AUDIT_REQUIRED === 'true';

type CacheSnapshot = {
  cacheNames: string[]
  transformerCacheKeyCount: number
  indexedDbNames: string[]
  modelStatus: string | null
  runtimeProvider: string | null
  runtimeVariant: string | null
  runtimeState: string | null
  sttReady: string | null
  downloadVisible: boolean
  privateModelTelemetry: {
    model?: string
    selectionSource?: string
    overridden?: boolean
    fallbackPath?: string
  } | null
}

// THE EXPECTATION COMES FROM THE CONFIG PLANE, NOT A LITERAL.
//
// This hardcoded `whisper-base.en` and `selectionSource: 'default'`, and additionally read
// `__PRIVATE_MODEL_TELEMETRY__` — a surface published ONLY by TransformersJSEngine. Under a config that
// selects distil or Moonshine the v2 engine never runs, so that object is never published and the
// proof would fail or, worse, assert v2's identity for a session decoded by another model.
//
// The proof's subject is CACHE behaviour, which is model-agnostic. Model identity is asserted against
// whatever the checked-in config actually names, through a surface every engine publishes.
const CONFIGURED_CANDIDATE = CANDIDATES[privateSttConfig.candidate as keyof typeof CANDIDATES];
const CONFIGURED_IS_V2 = CONFIGURED_CANDIDATE?.engine === 'transformers-js';

// Playwright collects this spec in Node, not Vite. Read the same pin inventory without
// loading candidateAssetRequests and its browser-only WASM URL imports.
function pinnedModelUrls(candidate: Candidate, pageUrl: string): string[] {
  const { files, servedFrom, pinKeys, pinKeyPrefix } = candidate.assets;
  if (files?.length) return files.map((file) => new URL(file.url ?? `${servedFrom}/${file.path}`, pageUrl).href);
  if (!pinKeys && !pinKeyPrefix) return [];

  const { assets } = JSON.parse(readFileSync(new URL('../fixtures/hf-asset-pins.json', import.meta.url), 'utf8')) as {
    assets: Record<string, string | { sha256: string }>;
  };
  const keys = pinKeys ?? Object.keys(assets).filter((key) => key.startsWith(pinKeyPrefix ?? ''));
  return keys.map((key) => {
    const pin = assets[key];
    if (!(typeof pin === 'string' ? pin : pin?.sha256)) throw new Error('MODEL_RESPONSE_PIN_MISSING');
    return 'https://huggingface.co/' + key;
  });
}

/**
 * The candidate the ENGINE actually initialised, as a full id.
 *
 * Reconstructed through the registry's own reverse mapping so the harness and the product share one
 * definition of what a (provider, variant) pair means. Returns null when the pair maps to nothing —
 * unattributable, which must fail rather than default to anything.
 */
function observedCandidateId(snapshot: { runtimeProvider: string | null; runtimeVariant: string | null }): string | null {
  try {
    return candidateForRuntime({ engineType: snapshot.runtimeProvider, variant: snapshot.runtimeVariant });
  } catch {
    return null;
  }
}

const PRIVATE_MODEL_CASES = [
  {
    label: `configured-${privateSttConfig.candidate}`,
    expectedCandidateId: privateSttConfig.candidate,
    /** v2-only surface; asserted only when the configured engine actually publishes it. */
    expectedV2ModelKey: CONFIGURED_IS_V2 ? 'whisper-base.en' : null,
  },
] as const;

test.use({
  permissions: ['microphone'],
  trace: 'off',
  screenshot: 'off',
  video: 'off',
  serviceWorkers: 'block',
  baseURL: BASE_URL,
  launchOptions: {
    args: [
      ...AUDIO_ARGS,
      '--disable-gpu',
      '--disable-webgpu',
      `--use-file-for-fake-audio-capture=${HARVARD_BENCHMARK_LONG_AUDIO}`,
    ],
  },
});

test.describe.serial('Private first-start and second-start cache proof @live', () => {
  test('Configured Private model records after reload without a model network request', async ({ page, withPrivateBenchmarkAccount }) => {
    test.setTimeout(420_000);
    await withPrivateBenchmarkAccount(page, 'cache', async (account) => {
      const modelEvidence = [];
      for (const modelCase of PRIVATE_MODEL_CASES) {
        account.markStage('session');
        await clearPrivateModelStorage(page);
        await page.getByTestId('practice-card-freeform').click();
        await expect(page).toHaveURL(/\/session/, { timeout: 45_000 });
        await page.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 45_000 });

        await account.assertSurface();
        account.markStage('cold-model');
        await selectBenchmarkMode(page, 'private');
        const zeroHfAudit = ZERO_HF_AUDIT_REQUIRED ? await startZeroHuggingFaceAudit(page) : null;
        const pinnedUrls = pinnedModelUrls(CONFIGURED_CANDIDATE, page.url());
        const cold = observeColdPrivateModelFetch(page.context(), pinnedUrls);
        let coldModelFetches: number;
        try {
          const { recordingAlreadyStarted: coldStarted } = await preparePrivateModelIfPrompted(page, 180_000, {
            beforeClick: async () => { await account.beforeCapture(); cold.arm(); },
          });
          // #2262 review item 3 (Sam's mapping): without a positive cold witness (the cold download CTA started the first
          // recording AND a pinned model weight fetch succeeded) the cold stage is unproven: an explicit HOLD, never a pass.
          if (!coldStarted) throw new PrivateBenchmarkHold('cold-unproven');
          await waitForPrivateReady(page);
          coldModelFetches = cold.successfulWeightFetches();
          if (!(coldModelFetches > 0)) throw new PrivateBenchmarkHold('cold-unproven');
        } finally {
          cold.stop();
        }
        account.markStage('cache-witness');
        const firstReady = await getCacheSnapshot(page);

        expect(isPrivateReadySnapshot(firstReady), JSON.stringify({ modelCase, firstReady })).toBe(true);
        expect(firstReady.transformerCacheKeyCount, JSON.stringify({ modelCase, firstReady })).toBeGreaterThan(0);
        // FULL CANDIDATE ID, both sides. Expected comes from the config; observed is reconstructed from
        // what the ENGINE published (provider + variant) through the registry's own reverse mapping. A
        // provider-only comparison would accept base_q4 for a distil configuration.
        expect(observedCandidateId(firstReady), JSON.stringify({ modelCase, firstReady }))
          .toBe(modelCase.expectedCandidateId);
        if (modelCase.expectedV2ModelKey) {
          expect(firstReady.privateModelTelemetry?.model, JSON.stringify({ modelCase, firstReady })).toBe(modelCase.expectedV2ModelKey);
          expect(firstReady.privateModelTelemetry?.selectionSource, JSON.stringify({ modelCase, firstReady })).toBe('default');
        }

        account.markStage('cold-save');
        const coldTakeId = await recordAndStopPrivateTake(page, 'private-cache-cold', account, null, true);

        // Start blocking before a new document and its worker can initialize. The app and save API
        // stay online. This is deliberately stronger than an HTTP-cache-hit or a cache-key count.
        account.markStage('warm-ready');
        const warmNetwork = await blockPrivateModelNetwork(page.context(), pinnedUrls);
        let secondReady: CacheSnapshot;
        try {
          // Report-only: installed before the reload so the probe watches the warm document from its start (Sam, #2281).
          await installWarmStartProbe(page);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 45_000 });
          await account.assertSurface();
          await selectBenchmarkMode(page, 'private');
          await waitForPrivateReady(page);

          secondReady = await getCacheSnapshot(page);
          expect(observedCandidateId(secondReady), JSON.stringify({ modelCase, secondReady }))
            .toBe(modelCase.expectedCandidateId);
          if (modelCase.expectedV2ModelKey) {
            expect(secondReady.privateModelTelemetry?.model, JSON.stringify({ modelCase, secondReady }))
              .toBe(modelCase.expectedV2ModelKey);
          }
          await recordAndStopPrivateTake(page, 'private-cache-warm', account, coldTakeId);
        } catch (error) {
          // #2272: the blocked-download list is only asserted after the warm take, so a warm failure used to lose it.
          // Report it here, content-free, then rethrow the original error unchanged (no assertion changes).
          // Report-only cached-Start capture in the SAME bounded read: what the warm Start offered, closed values only.
          for (const line of await warmFailureObservations(page, warmNetwork.attemptedPaths.length)) console.log(line);
          throw error;
        } finally {
          await warmNetwork.stop();
        }
        account.markStage('warm-network');
        expect(warmNetwork.attemptedPaths, 'warm reload through Stop must not attempt a model fetch').toEqual([]);
        const zeroHfResult = zeroHfAudit
          ? await zeroHfAudit.assertZeroHuggingFace({ requireModelsFromOrigin: true })
          : null;
        zeroHfAudit?.stop();

        const evidence = {
          model: modelCase.label,
          expectedCandidateId: modelCase.expectedCandidateId,
          firstCacheKeys: firstReady.transformerCacheKeyCount,
          secondCacheKeys: secondReady.transformerCacheKeyCount,
          cachePersisted: secondReady.transformerCacheKeyCount >= firstReady.transformerCacheKeyCount,
          secondStartReadyWithoutDownloadPrompt: isPrivateReadySnapshot(secondReady) && !secondReady.downloadVisible,
          coldModelFetches,
          warmModelRequests: warmNetwork.attemptedPaths.length,
          coldPersistedPrivateTakeWithWords: true,
          warmPersistedPrivateTakeWithWords: true,
          zeroHfAudit: zeroHfResult,
        };

        expect(evidence.cachePersisted, JSON.stringify(evidence)).toBe(true);
        expect(evidence.secondStartReadyWithoutDownloadPrompt, JSON.stringify(evidence)).toBe(true);
        modelEvidence.push(evidence);
      }

      return { release: account.release, models: modelEvidence };
    });
  });
});

async function startZeroHuggingFaceAudit(page: Page): Promise<{
  stop: () => void
  assertZeroHuggingFace: (opts?: { requireModelsFromOrigin?: boolean }) => Promise<{
    ok: true
    totalRequests: number
    modelsFromOrigin: number
    huggingFaceRequests: 0
  }>
}> {
  // JS helper intentionally lives outside the app bundle. It uses Playwright request
  // events so worker model fetches are visible to the live release matrix.
  const { trackPrivateModelRequests } = await import('./helpers/zeroHuggingFaceAudit.mjs');
  return trackPrivateModelRequests(page);
}

function isPrivateReadySnapshot(snapshot: CacheSnapshot) {
  return snapshot.sttReady === 'true' ||
    snapshot.runtimeState === 'RECORDING' ||
    snapshot.modelStatus === 'ready';
}

async function clearPrivateModelStorage(page: Page) {
  await page.evaluate(async () => {
    if ('caches' in window) {
      for (const name of await caches.keys()) {
        if (/transformers|whisper|model/i.test(name)) {
          await caches.delete(name);
        }
      }
    }

    if ('indexedDB' in window && 'databases' in indexedDB) {
      const databases = await indexedDB.databases();
      await Promise.all(databases
        .map((database) => database.name)
        .filter((name): name is string => typeof name === 'string' && /transformers|whisper|model/i.test(name))
        .map((name) => new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        })));
    }
  });
}

async function waitForPrivateReady(page: Page) {
  await page.waitForFunction(() => {
    const root = document.documentElement;
    const runtimeState = root.getAttribute('data-runtime-state');
    const sttReady = root.getAttribute('data-stt-ready');
    const modelStatus = root.getAttribute('data-model-status');

    return (
      sttReady === 'true' ||
      runtimeState === 'RECORDING' ||
      modelStatus === 'ready'
    );
  }, undefined, { timeout: 180_000 });
}

// Report-only: a passive observer installed with addInitScript BEFORE the warm reload, so it runs from the warm document's
// start (top frame only). It notes when a pressable Start or Download control (or the recorder) first appears, and when
// that control is pressed (a capture-phase listener that never prevents or changes the click). It never clicks, and never
// feeds a wait or an assertion. Later documents in this page reinstall it fresh; only the failing document is read.
async function installWarmStartProbe(page: Page): Promise<void> {
  await page.addInitScript((stopId) => {
    if (window !== window.top) return;
    const probe = { firstEnabledMs: null as number | null, pressedMs: null as number | null };
    (window as unknown as { __warmStartProbe?: typeof probe }).__warmStartProbe = probe;
    const CONTROL = '[data-testid="mic-card"] [data-testid="mic-start"], [data-testid="mic-card"] [data-testid="mic-download"]';
    const check = () => {
      if (probe.firstEnabledMs !== null) return;
      const control = document.querySelector<HTMLButtonElement>(CONTROL);
      if (document.querySelector(`[data-testid="${stopId}"]`) || (control && !control.disabled)) {
        probe.firstEnabledMs = performance.now();
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'data-testid'] });
    setTimeout(() => observer.disconnect(), 120_000);
    document.addEventListener('click', (event) => {
      if (probe.pressedMs === null && event.target instanceof Element && event.target.closest(CONTROL)) probe.pressedMs = performance.now();
    }, { capture: true, passive: true });
  }, RECORDER_STOP);
}

// One bounded read (5 s): readiness, the Start snapshot and the probe come from the same evaluate, so the capture reflects
// one moment and a hung page costs one bound, never a timeout in place of the original failure. Unreadable: `missing` /
// `none` / probe=unavailable.
async function warmFailureObservations(page: Page, attempted: number): Promise<[string, string]> {
  const read = page.evaluate((stopId) => {
    const card = document.querySelector('[data-testid="mic-card"]');
    const control = card?.querySelector<HTMLButtonElement>('[data-testid="mic-start"], [data-testid="mic-download"], [data-testid="mic-checking"], [data-testid="mic-retry"]') ?? null;
    const probe = (window as unknown as { __warmStartProbe?: { firstEnabledMs: number | null; pressedMs: number | null } }).__warmStartProbe;
    return {
      status: document.documentElement.getAttribute('data-model-status'),
      snapshot: {
        controlTestId: control?.getAttribute('data-testid') ?? null,
        disabled: control ? control.disabled : null,
        statusLabel: card?.querySelector('[data-testid="mic-status"]')?.textContent ?? null,
        recording: document.querySelector(`[data-testid="${stopId}"]`) !== null,
      },
      probe: probe ? { firstEnabledMs: probe.firstEnabledMs, pressedMs: probe.pressedMs, nowMs: performance.now() } : null,
    };
  }, RECORDER_STOP).catch(() => null);
  const result = await Promise.race([read, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000))]);
  const none: WarmStartSnapshot = { controlTestId: null, disabled: null, statusLabel: null, recording: false };
  const probe: WarmStartProbe | null = result?.probe ?? null;
  return [warmObservationLine(attempted, result?.status ?? null), warmStartObservationLine(result?.snapshot ?? none, probe)];
}

async function recordAndStopPrivateTake(page: Page, label: string, account: PrivateBenchmarkAccount, previousTakeId: string | null, started = false) {
  // #2272 item 3: the warm take (the one after the cold take) names which of its own steps ended the proof. Only the stage
  // code is finer; no assertion, wait or order changes, and the cold take keeps its single `cold-save` stage.
  //   warm-start: Start was not accepted within its bound (including the pre-capture surface check);
  //   warm-recording: the rendered recorder was not proven, or the pinned hold itself threw;
  //   warm-stop: the hold did not survive or Stop was not clicked;
  //   warm-readback: the persisted warm take (with words, after the cold take) was not read back.
  const step = (value: 'start' | 'recording' | 'stop' | 'readback') => {
    if (previousTakeId !== null) account.markStage(`warm-${value}`);
  };
  // A cold Download & start press already owns its recording. Do not add a second Start.
  if (started) {
    await expect(page.getByTestId(RECORDER_STOP), label + ': cold press starts recording')
      .toBeVisible({ timeout: 120_000 });
  } else {
    step('start');
    await startBenchmarkRecording(page, label, 30_000, { beforeClick: account.beforeCapture });
    // A pinned Start confirms the click, not that the async recording has mounted.
    // Start the save-minimum clock only after the rendered recorder is proven.
    step('recording');
    await expectBenchmarkRecordingStarted(page, label);
  }
  account.recordCapture();
  const stop = await holdThenStop(page, Date.now());
  step('stop');
  if (!stop.hold.ok || !stop.clicked) throw new Error('recording did not survive the save hold');
  step('readback');
  const take = await readPrivateBenchmarkTake(page, account, previousTakeId);
  return take.takeId;
}

async function getCacheSnapshot(page: Page): Promise<CacheSnapshot> {
  return await page.evaluate(async () => {
    const cacheNames = 'caches' in window ? await caches.keys() : [];
    const transformerCache = cacheNames.find((name) => /transformers/i.test(name));
    const transformerCacheKeyCount = transformerCache
      ? (await (await caches.open(transformerCache)).keys()).length
      : 0;
    const indexedDbNames = 'indexedDB' in window && 'databases' in indexedDB
      ? (await indexedDB.databases()).map((database) => database.name).filter((name): name is string => Boolean(name))
      : [];
    const root = document.documentElement;
    // Setup UI is now the first-run note (the separate download button was removed).
    const setupNote = document.querySelector('[data-testid="private-first-run-note"]');
    const telemetry = (window as unknown as {
      __PRIVATE_MODEL_TELEMETRY__?: {
        model?: string
        selectionSource?: string
        overridden?: boolean
        fallbackPath?: string
      }
    }).__PRIVATE_MODEL_TELEMETRY__ ?? null;

    return {
      cacheNames,
      transformerCacheKeyCount,
      indexedDbNames,
      modelStatus: root.getAttribute('data-model-status'),
      runtimeState: root.getAttribute('data-runtime-state'),
      sttReady: root.getAttribute('data-stt-ready'),
      downloadVisible: Boolean(setupNote && getComputedStyle(setupNote).display !== 'none'),
      privateModelTelemetry: telemetry,
      // Published by publishPrivateRuntimeDebug for EVERY private engine, so identity can be checked
      // without depending on the v2-only model-telemetry object.
      runtimeProvider: (window as unknown as { __PRIVATE_STT_RUNTIME_DEBUG__?: { provider?: string } })
        .__PRIVATE_STT_RUNTIME_DEBUG__?.provider ?? null,
      // The VARIANT as well. `provider` is `transformers-js-v4` for base_q4, base_int8 AND distil_q4,
      // so a provider-only check cannot tell a distil run from a base run — it would pass while the
      // wrong model decoded the take.
      runtimeVariant: (window as unknown as { __PRIVATE_STT_RUNTIME_DEBUG__?: { v4Variant?: string | null } })
        .__PRIVATE_STT_RUNTIME_DEBUG__?.v4Variant ?? null,
    };
  });
}
