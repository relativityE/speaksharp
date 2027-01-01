/// <reference types="vite/client" />
import { chromium, type Browser, type Page } from 'playwright';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AdapterContext, DecodedClip, ModelAdapter } from '../adapter';
import type { PrivateFillerStages } from '../../../frontend/src/contracts/fillerMethod';
import type { ModelIdentity } from '../../../tests/evidence/modelEvaluator';
import { AssetTransferRecorder } from '../asset-transfer';
import { closeBrowser, launchOwned } from '../browser-close';
import { type CandidateId } from '../../../frontend/src/services/transcription/candidateRegistry';
import { readCandidateCatalog } from '../product-campaign';
import { expectedModelIdentity, verifyModelPackage } from '../../../frontend/src/services/transcription/modelPackage';
import { isApprovedUpstreamPin } from '../../../frontend/src/services/transcription/moonshineAssetPins';
import type { PrivateRuntimeEvidence } from '../../../frontend/src/contracts/IPrivateSTTEngine';
import { sha256 } from '../source-binding';
import { verifyServedSource } from '../served-source';

export async function configuredAssetDigest(root: string, candidateId: CandidateId, modelId: string): Promise<string> {
  const candidate = readCandidateCatalog(root)[candidateId];
  if (!candidate || candidate.model.id !== modelId) throw new Error('Candidate/model identity mismatch');
  if (candidate.modelPackage) {
    const pkg = await verifyModelPackage(candidate.modelPackage.descriptor);
    for (const asset of pkg.assets.files) {
      // An approved upstream pin (the same rule the importer applies) is verified by the runtime loader on
      // download, after consent; local /models/ assets are verified here. Anything else is refused.
      if (asset.url.startsWith('https://')) {
        if (!isApprovedUpstreamPin(pkg.engine, asset.url)) throw Error('diagnostic_package_upstream_host_not_approved');
        continue;
      }
      if (!asset.url.startsWith('/models/')) throw Error('diagnostic_package_requires_verified_local_assets');
      const bytes = await readFile(join(root,'frontend/public',asset.url));
      if (bytes.length!==asset.bytes || sha256(bytes)!==asset.sha256) throw Error('Package local asset bytes differ');
    }
    return pkg.assetDigest;
  }
  const source = candidate.assets.pinSource;
  if (!source) throw new Error('Descriptor has no asset inventory source');
  if (candidate.assets.provenance === 'self_hosted') {
    const directory = join(root, source);
    const files: string[] = [];
    const walk = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const child = join(path, entry.name);
        if (entry.isDirectory()) await walk(child);
        else if (entry.isFile()) files.push(child);
        else throw new Error(`Non-file model asset: ${child}`);
      }
    };
    await walk(directory);
    if (!files.length || files.length !== candidate.assets.componentCount) {
      throw new Error('Self-hosted asset count differs from descriptor');
    }
    const hash = createHash('sha256');
    let totalBytes = 0;
    for (const path of files.sort()) {
      const bytes = await readFile(path);
      totalBytes += bytes.length;
      hash.update(`${relative(directory, path).split('\\').join('/')}:${createHash('sha256').update(bytes).digest('hex')}\n`);
    }
    const digest = hash.digest('hex');
    if (digest !== candidate.assets.pinDigest ||
        (candidate.assets.totalBytes != null && totalBytes !== candidate.assets.totalBytes)) {
      throw new Error('Self-hosted asset bytes differ from descriptor');
    }
    return digest;
  }
  const pins = JSON.parse(await readFile(join(root, source), 'utf8')) as {
    assets: Record<string, string | { sha256: string }>;
    files?: Array<{ path: string; bytes: number; sha256: string; url?: string }>;
  };
  if (candidate.assets.files?.length) {
    const files = candidate.assets.files;
    if (!pins.files || pins.files.length !== files.length || files.length !== candidate.assets.componentCount ||
        new Set(files.map(file => file.path)).size !== files.length ||
        new Set(files.map(file => file.url)).size !== files.length ||
        new Set(pins.files.map(file => file.path)).size !== pins.files.length) {
      throw new Error('Explicit asset inventory differs from descriptor');
    }
    const hash = createHash('sha256');
    let totalBytes = 0;
    for (const file of [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      const pin = pins.files.find(entry => entry.path === file.path);
      if (!pin || pin.url !== file.url || pin.bytes !== file.bytes || pin.sha256 !== file.sha256 ||
          !(file.url?.startsWith('https://') || (file.url && /^\/models\/[A-Za-z0-9_./-]+$/.test(file.url) &&
            !file.url.split('/').includes('..'))) || !/^[a-f0-9]{64}$/.test(file.sha256) ||
          !Number.isSafeInteger(file.bytes) || file.bytes <= 0) {
        throw new Error(`Explicit asset pin differs from descriptor: ${file.path}`);
      }
      if (file.url!.startsWith('/models/')) {
        const bytes = await readFile(join(root, 'frontend/public', file.url!));
        if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
          throw new Error(`Local runtime bytes differ from descriptor: ${file.path}`);
        }
      }
      totalBytes += file.bytes;
      hash.update(`${file.path}:${file.sha256}\n`);
    }
    const digest = hash.digest('hex');
    if (digest !== candidate.assets.pinDigest || totalBytes !== candidate.assets.totalBytes) {
      throw new Error('Explicit asset digest/bytes differ from descriptor');
    }
    // Configured pins only: actual downloaded bytes are verified by the shared engine loader.
    return digest;
  }
  const keys = candidate.assets.pinKeys ? [...candidate.assets.pinKeys]
    : candidate.assets.pinKeyPrefix
      ? Object.keys(pins.assets).filter((key) => key.startsWith(candidate.assets.pinKeyPrefix!)) : [];
  if (!keys.length || new Set(keys).size !== keys.length || keys.length !== candidate.assets.componentCount) {
    throw new Error('Asset inventory differs from the candidate descriptor');
  }
  const hash = createHash('sha256');
  for (const key of keys.sort()) {
    const value = pins.assets[key];
    const digest = typeof value === 'string' ? value : value?.sha256;
    if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`missing/invalid pin: ${key}`);
    hash.update(`${key}:${digest}\n`);
  }
  const digest = hash.digest('hex');
  if (digest !== candidate.assets.pinDigest) throw new Error('Asset digest differs from the candidate descriptor');
  return digest;
}

type BrowserRuntime = {
  candidateId: CandidateId | null;
  runtime: PrivateRuntimeEvidence | null;
  workerAcquisition: unknown;
};

declare global {
  interface Window {
    __MODEL_EVALUATOR__?: {
      initialize: (id: CandidateId, backend: 'wasm' | 'webgpu', consentToDownload?: boolean) => Promise<BrowserRuntime>;
      decodePcmBase64: (base64: string) => Promise<{ transcript: string; inputSha256: string; stages: PrivateFillerStages | null }>;
      dispose: () => Promise<void>;
    };
    __PRIVATE_V2_GAP_CHECK_ONLY__?: boolean;
  }
}

/**
 * Moonshine's runtime runs on several threads. The dev server copies neither its binary nor its thread script, and the page is not
 * cross-origin isolated, so without these local-only routes the runtime waits forever and the model is blamed for it.
 */
export async function serveMoonshineRuntime(page: Page, repositoryRoot: string): Promise<void> {
  const isolated = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };
  const runtime = (file: string) => readFile(join(repositoryRoot, 'node_modules/@moonshine-ai/moonshine-wasm/dist', file));
  const [wasm, threads] = await Promise.all([runtime('moonshine.wasm'), runtime('moonshine.mjs')]);
  // On the context, not the page: a page route does not see what a worker asks for.
  await page.context().route('**/moonshine.wasm', (route) => route.fulfill({ status: 200, contentType: 'application/wasm', body: wasm }));
  await page.context().route('**/moonshine.mjs?worker_file*', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', headers: isolated, body: threads }));
  await page.route('**/model-evaluator.local.html', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), ...isolated } });
  });
}

/** Model-only browser adapter using the product facade; the page is local and internal-only. */
export function createAdapter(context: AdapterContext): ModelAdapter {
  if (!context.source) throw new Error('candidate-browser requires source binding');
  const source = context.source;
  const candidateId = context.options.candidateId as CandidateId | undefined;
  const CANDIDATES = readCandidateCatalog(context.repositoryRoot);
  if (!candidateId || !Object.prototype.hasOwnProperty.call(CANDIDATES, candidateId)) {
    throw new Error('candidate-browser needs a registered candidateId adapter option');
  }
  const candidate = CANDIDATES[candidateId];
  if (candidate.engine === 'transformers-js-v4') throw Error('diagnostic_candidate_retired');
  if (!candidate.browser.ok) {
    throw new Error(`PREREQUISITE_CANDIDATE_UNAVAILABLE: ${candidate.browser.reason}`);
  }
  const backend = context.expected.backend;
  if (candidate.engine === 'granite-ctc' && backend !== candidate.model.device) {
    throw new Error('Granite product backend mismatch: use the registered WebGPU arm');
  }
  // A WASM-pinned descriptor admits only WASM; an unpinned (null) device admits either declared backend.
  if ((backend !== 'wasm' && backend !== 'webgpu') ||
      (candidate.model.device === 'wasm' && backend !== 'wasm')) {
    throw new Error('candidate-browser needs a supported declared backend');
  }
  let browser: Browser | null = null;
  let launching: Promise<Browser> | null = null;
  let closed = false;
  let page: Page | null = null;
  let pending: DecodedClip | null = null;
  let acquisition: unknown | null = null;
  let runtimeObservation: PrivateRuntimeEvidence | null = null;
  let browserVersion: string | null = null;
  let servedRelease: unknown = null;
  let verifiedSourceFiles = 0;
  const timings: Record<string, number | null> = {
    pinVerificationMs: null, browserLaunchMs: null, pageReadyMs: null,
    facadeInitializeMs: null, servedSourceVerificationMs: null,
  };
  let gpuAdapter: { vendor: string; architecture: string; device: string } | null = null;
  const transfer = new AssetTransferRecorder();
  return {
    async initialize(): Promise<ModelIdentity> {
      const packageName = candidate.runtime.package;
      // Pinned browser code is verified by the shared loader, not an unrelated node_modules copy.
      // This version remains configured provenance; init/backend evidence is checked separately below.
      const installed = candidate.runtime.distribution === 'pinned-assets' ? { version: candidate.runtime.version }
        : JSON.parse(await readFile(join(context.repositoryRoot, 'node_modules', packageName, 'package.json'), 'utf8')) as {
        version: string;
      };
      const runtime = `${packageName}@${installed.version}`;
      if (runtime !== context.expected.runtime) {
        throw new Error(`PREREQUISITE_RUNTIME_VERSION_MISMATCH: expected ${context.expected.runtime}, installed ${runtime}`);
      }
      const pinStarted = performance.now();
      const digest = await configuredAssetDigest(context.repositoryRoot, candidateId, context.expected.modelId);
      timings.pinVerificationMs = performance.now() - pinStarted;
      const browserStarted = performance.now();
      // A fresh automation context uses installed Chrome, with no personal profile or browser download.
      if (closed) throw new Error('adapter_closed');
      launching = launchOwned(chromium, { channel: 'chrome', headless: context.headless, chromiumSandbox: true });
      browser = await launching;
      timings.browserLaunchMs = performance.now() - browserStarted;
      browserVersion = browser.version();
      const pageStarted = performance.now();
      page = await browser.newPage();
      page.setDefaultTimeout(180_000);
      await transfer.attach(page);
      if (candidate.engine === 'moonshine-streaming') await serveMoonshineRuntime(page, context.repositoryRoot);
      await page.goto(new URL('/model-evaluator.local.html', context.baseUrl).toString());
      const sourceStarted = performance.now();
      ({ release: servedRelease, files: verifiedSourceFiles } = await verifyServedSource(page, context.baseUrl, source));
      timings.servedSourceVerificationMs = performance.now() - sourceStarted;
      await page.waitForFunction(() => Boolean(window.__MODEL_EVALUATOR__));
      timings.pageReadyMs = performance.now() - pageStarted;
      if (context.expected.backend === 'webgpu') {
        gpuAdapter = await page.evaluate(async () => {
          const gpu = (navigator as Navigator & { gpu?: {
            requestAdapter(): Promise<{ info: { vendor: string; architecture: string; device: string } } | null>;
          } }).gpu;
          const adapter = await gpu?.requestAdapter();
          return adapter ? {
            vendor: adapter.info.vendor,
            architecture: adapter.info.architecture,
            device: adapter.info.device,
          } : null;
        });
        if (!gpuAdapter || gpuAdapter.vendor.toLowerCase() !== context.expectedGpuVendor?.toLowerCase() ||
            /swiftshader|software/i.test(`${gpuAdapter.vendor} ${gpuAdapter.architecture} ${gpuAdapter.device}`)) {
          throw new Error('real WebGPU adapter unavailable or differs from device manifest');
        }
      }
      if (context.options.fillerSteps !== undefined) {
        if (context.options.fillerSteps !== 'gap_check_only' || candidateId !== 'v2:base.en') throw new Error('filler_steps_unsupported');
        await page.evaluate(() => { window.__PRIVATE_V2_GAP_CHECK_ONLY__ = true; });
      }
      const initializeStarted = performance.now();
      const state = await page.evaluate(({ id, backend, consentToDownload }) =>
        window.__MODEL_EVALUATOR__!.initialize(id, backend, consentToDownload),
        { id: candidateId, backend, consentToDownload: context.options.consentToDownload === true } as const) as BrowserRuntime;
      timings.facadeInitializeMs = performance.now() - initializeStarted;
      runtimeObservation = state.runtime;
      acquisition = state.workerAcquisition ?? null;
      if (acquisition &&
          (acquisition as { candidateId?: string }).candidateId !== candidateId) {
        throw new Error('Worker acquisition named a different candidate');
      }
      if (state.candidateId !== candidateId || !state.runtime) {
        throw new Error('browser candidate did not publish runtime identity');
      }
      const observed = state.runtime;
      if (!observed.initSucceeded || observed.backend !== backend || observed.fallbackOccurred) {
        throw new Error('Runtime did not initialize on the requested backend without fallback');
      }
      if (observed.modelId !== null && observed.modelId !== candidate.model.id) {
        throw new Error('Runtime model differs from the frozen descriptor');
      }
      // Historical report tokens describe runtime families, never individual model choices.
      const reportEngine = expectedModelIdentity(candidate).engine;
      // Model/revision remain configured provenance when the runtime cannot introspect them.
      return {
        engine: reportEngine, modelId: candidate.model.id, revision: candidate.model.revision,
        assetDigest: digest, runtime, backend: observed.backend,
      };
    },
    async decode(pcm16k: Float32Array): Promise<void> {
      if (!page || pending) throw new Error('candidate browser is unavailable or has an unfinalized take');
      const bytes = Buffer.from(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength);
      const { transcript, inputSha256, stages } = await page.evaluate((base64) => window.__MODEL_EVALUATOR__!.decodePcmBase64(base64),
        bytes.toString('base64'));
      pending = { transcript, inputSha256, ...(stages ? { stages: [
        { name: 'pause_cuts', ...stages.plain },
        ...(stages.secondListen ? [{ name: 'second_listen', ...stages.secondListen }] : []),
        ...(stages.gapCheck ? [{ name: 'gap_check', ...stages.gapCheck }] : []),
      ] } : {}) };
    },
    async finalize() {
      if (!pending) throw new Error('no pending candidate decode');
      const result = pending;
      pending = null;
      return result;
    },
    assetTransfer: () => transfer.snapshot(),
    async workerAcquisition() { return acquisition; },
    async deviceEvidence() { return gpuAdapter; },
    async executionEvidence() {
      return {
        browser: { channel: 'chrome', version: browserVersion, isolatedContext: true },
        servingSource: { release: servedRelease, expected: source,
          verifiedSourceFiles, method: 'Vite raw source SHA-256 plus release equality' },
        runtimeObservation,
        configuredIdentity: {
          candidateId, modelId: candidate.model.id, revision: candidate.model.revision,
          runtime: candidate.runtime,
        },
        identityLimitations: 'Model, revision, runtime version and inventory pins are configured provenance. '
          + 'runtimeObservation retains exactly what the shared facade reported; null modelId is not replaced '
          + 'with a claim of observed weights. Backend reflects successful requested-provider initialization, '
          + 'not per-operator placement.',
        timings: { ...timings },
        timingLimitations: 'facadeInitializeMs includes availability, acquisition and warmup; it is not isolated model-load time. '
          + 'Only completed stages have durations; total attempted initialization is retained by the runner.',
      };
    },
    async dispose() {
      closed = true;
      const open = page;
      await closeBrowser(launching, open && (() => open.evaluate(() => window.__MODEL_EVALUATOR__?.dispose())));
      browser = null; page = null; pending = null;
    },
  };
}
