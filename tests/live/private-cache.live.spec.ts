import { test, expect, type Page } from '@playwright/test';
import {
  AUDIO_ARGS, preparePrivateModelIfPrompted, selectBenchmarkMode,
  startBenchmarkRecording, stopBenchmarkRecording,
} from './helpers/benchmark-utils';
import { RECORDER_STOP } from '../helpers/micControls';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CANDIDATES, candidateForRuntime, type Candidate } from '../../frontend/src/services/transcription/candidateRegistry';
import { HARVARD_BENCHMARK_LONG_AUDIO } from './helpers/audio-fixtures';
import { blockPrivateModelNetwork } from './helpers/zeroHuggingFaceAudit.mjs';

// #1258: read at runtime — a bare ESM `.json` import fails to load under Playwright on Node 22 ("type": "module").
const privateSttConfig = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../frontend/src/config/private-stt.config.json', import.meta.url)), 'utf8',
)) as { candidate: string };

const BASE_URL = process.env.BASE_URL;
const E2E_PRO_EMAIL = process.env.PRO_TEST_EMAIL ?? process.env.E2E_PRO_EMAIL;
const E2E_PRO_PASSWORD = process.env.PRO_TEST_PASSWORD ?? process.env.E2E_PRO_PASSWORD;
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
    sessionPath: '/session',
    expectedCandidateId: privateSttConfig.candidate,
    /** v2-only surface; asserted only when the configured engine actually publishes it. */
    expectedV2ModelKey: CONFIGURED_IS_V2 ? 'whisper-base.en' : null,
  },
] as const;

test.use({
  permissions: ['microphone'],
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
  test('Configured Private model records after reload without a model network request', async ({ page }) => {
    test.skip(!BASE_URL || !E2E_PRO_EMAIL || !E2E_PRO_PASSWORD, 'BASE_URL and Pro test credentials are required.');
    test.setTimeout(300_000);

    await page.addInitScript(() => {
      window.__E2E_CONTEXT__ = true;
      window.REAL_WHISPER_TEST = true;
      window.__FORCE_TRANSFORMERS_JS__ = true;
      window.__STT_LOAD_TIMEOUT__ = 180000;
    });

    page.on('console', (message) => {
      const text = message.text();
      if (/ModelManager|TransformersJS|PrivateWhisper|Downloading private model|Private model cached|SpeechRuntime/i.test(text)) {
        console.log(`[browser:${message.type()}] ${text}`);
      }
    });

    await signInAsPro(page);

    const modelEvidence = [];
    for (const modelCase of PRIVATE_MODEL_CASES) {
      await clearPrivateModelStorage(page);
      await page.goto(modelCase.sessionPath);
      await page.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 45_000 });

      await selectBenchmarkMode(page, 'private');
      const zeroHfAudit = ZERO_HF_AUDIT_REQUIRED ? await startZeroHuggingFaceAudit(page) : null;
      const { recordingAlreadyStarted: coldStarted } = await preparePrivateModelIfPrompted(page, 180_000);
      await waitForPrivateReady(page);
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

      await recordAndStopPrivateTake(page, 'private-cache-cold', coldStarted);

      // Start blocking before a new document and its worker can initialize. The app and save API
      // stay online. This is deliberately stronger than an HTTP-cache-hit or a cache-key count.
      const pinnedUrls = pinnedModelUrls(CONFIGURED_CANDIDATE, page.url());
      const warmNetwork = await blockPrivateModelNetwork(page.context(), pinnedUrls);
      let secondReady: CacheSnapshot;
      try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 45_000 });
        await selectBenchmarkMode(page, 'private');
        await waitForPrivateReady(page);

        secondReady = await getCacheSnapshot(page);
        expect(observedCandidateId(secondReady), JSON.stringify({ modelCase, secondReady }))
          .toBe(modelCase.expectedCandidateId);
        if (modelCase.expectedV2ModelKey) {
          expect(secondReady.privateModelTelemetry?.model, JSON.stringify({ modelCase, secondReady }))
            .toBe(modelCase.expectedV2ModelKey);
        }
        await recordAndStopPrivateTake(page, 'private-cache-warm');
      } finally {
        await warmNetwork.stop();
      }
      expect(warmNetwork.attemptedPaths, 'warm reload through Stop must not attempt a model fetch').toEqual([]);
      const zeroHfResult = zeroHfAudit
        ? await zeroHfAudit.assertZeroHuggingFace({ requireModelsFromOrigin: true })
        : null;
      zeroHfAudit?.stop();

      const evidence = {
        model: modelCase.label,
        expectedCandidateId: modelCase.expectedCandidateId,
        firstStart: firstReady,
        secondStart: secondReady,
        cachePersisted: secondReady.transformerCacheKeyCount >= firstReady.transformerCacheKeyCount,
        secondStartReadyWithoutDownloadPrompt: isPrivateReadySnapshot(secondReady) && !secondReady.downloadVisible,
        warmModelRequests: warmNetwork.attemptedPaths.length,
        coldRecordAndStopConfirmed: true,
        warmRecordAndStopConfirmed: true,
        zeroHfAudit: zeroHfResult,
      };

      expect(evidence.cachePersisted, JSON.stringify(evidence)).toBe(true);
      expect(evidence.secondStartReadyWithoutDownloadPrompt, JSON.stringify(evidence)).toBe(true);
      modelEvidence.push(evidence);
    }

    const evidence = {
      models: modelEvidence,
    };

    console.log(`LIVE_PRIVATE_CACHE_EVIDENCE ${JSON.stringify(evidence)}`);
  });
});

async function signInAsPro(page: Page) {
  await page.goto('/auth/signin');
  await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('email-input').fill(E2E_PRO_EMAIL!);
  await page.getByTestId('password-input').fill(E2E_PRO_PASSWORD!);
  await page.getByTestId('sign-in-submit').click();
  await expect(page).toHaveURL(/\/session/, { timeout: 30_000 });
  await expect(page.getByTestId('pro-badge')).toBeVisible({ timeout: 20_000 });
}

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

async function recordAndStopPrivateTake(page: Page, label: string, started = false) {
  // A cold Download & start press already owns its recording. Do not add a second Start.
  if (started) {
    await expect(page.getByTestId(RECORDER_STOP), label + ': cold press starts recording')
      .toBeVisible({ timeout: 120_000 });
  } else {
    await startBenchmarkRecording(page, label);
  }
  // Preserve the existing short disposable recording; this standing-account spec must not add
  // a durable-save requirement. The existing looping 120-second fixture covers both short takes.
  await page.waitForTimeout(2_000);
  await stopBenchmarkRecording(page, label);
  await expect(page.locator('html'), label + ': Stop settles the recorder')
    .toHaveAttribute('data-runtime-state', /^(IDLE|READY)$/, { timeout: 90_000 });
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
