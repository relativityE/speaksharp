#!/usr/bin/env node
/** Product lifecycle is canonical. Raw whole-clip decode is an explicitly selected diagnostic. */
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { isSilentClip, type CorpusClip, type EvaluatorPolicy, type ModelArm, type ModelIdentity } from '../../tests/evidence/modelEvaluator';
import { freezePairedRunPlan, plannedSample, evaluatePairedRun } from './paired-run';
import { decodeWav16kMono } from './wav';
import type { AdapterFactory, ModelAdapter } from './adapter';
import type { AssetTransfer } from './asset-transfer';
import { countFillerWords } from '../../frontend/src/utils/fillerWordUtils';
import { scoreCorpusUtterance } from '../../tests/evidence/benchmarkScore';
import { readSourceBinding, assertSameSource, type SourceBinding } from './source-binding';
import { prepareControlInput, type AudioControl } from './controls';
import { readCandidateCatalog } from './product-campaign';
import { expectedModelIdentity } from '../../frontend/src/services/transcription/modelPackage';
import { ensureModelFiles, ensureRuntimes, removeOwnedFiles, type LocalModel, type OwnedFile } from './preflight';
import { diskFloor, mayUseTestDisk, parseMinFreeBytes, requireFreeSpace, watchFreeSpace, type DiskFloor } from './disk-space';
import { StepTimedOut, withLimit } from './step-limit';
import { startLocalServer, type LocalServer } from './local-server';

type ArmManifest = {
  version: 1; candidateId?: string; identity: ModelIdentity; adapterModule: string;
  adapterOptions?: Record<string, unknown>;
};
type CorpusManifest = { version: 1; trials: number; clips: Array<CorpusClip & { path: string; wavSha256: string; control?: AudioControl }> };
type DeviceManifest = {
  version: 1; baseUrl: string; label: string; backend?: string;
  baselineBackend?: string; candidateBackend?: string;
  headless?: boolean; expectedGpuVendor?: string;
};

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const arg = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0 || !process.argv[index + 1]) throw new Error(`missing --${name}`);
  return process.argv[index + 1];
};
const root = process.cwd();
async function readManifest<T>(name: string): Promise<{ value: T; path: string; sha256: string }> {
  const path = resolve(arg(name));
  const bytes = await readFile(path);
  const value = JSON.parse(bytes.toString('utf8')) as T;
  if (!value || (value as { version?: number }).version !== 1) throw new Error(`${name} manifest version must be 1`);
  return { value, path, sha256: sha(bytes) };
}

async function loadAdapter(manifest: ArmManifest, device: DeviceManifest, source: SourceBinding): Promise<ModelAdapter> {
  const catalog = readCandidateCatalog(root);
  const candidateId = manifest.candidateId ?? manifest.adapterOptions?.candidateId;
  if (typeof candidateId === 'string') {
    const candidate = Object.hasOwn(catalog,candidateId) ? catalog[candidateId] : null;
    if (!candidate) throw Error('diagnostic_candidate_unknown');
    const derived = expectedModelIdentity(candidate);
    if (manifest.identity && Object.entries(derived).some(([key,value]) => manifest.identity[key as keyof ModelIdentity] !== value)) throw Error('diagnostic_duplicate_identity_mismatch');
    manifest.identity = derived;
  }
  if (!manifest.adapterModule.startsWith('./') && !manifest.adapterModule.startsWith('../')) {
    throw new Error('adapterModule must be a local relative path');
  }
  const modulePath = resolve(root, manifest.adapterModule);
  if (!modulePath.startsWith(`${root}/`)) throw new Error('adapterModule escapes repository root');
  const imported = await import(pathToFileURL(modulePath).href) as { createAdapter?: AdapterFactory };
  if (typeof imported.createAdapter !== 'function') throw new Error('adapter module has no createAdapter');
  return imported.createAdapter({
    baseUrl: device.baseUrl, expected: manifest.identity, repositoryRoot: root,
    options: manifest.adapterOptions ?? {},
    headless: device.headless !== false,
    expectedGpuVendor: device.expectedGpuVendor ?? null,
    source,
  });
}

// Generous ceilings, not performance targets: a first download is slow, a closed browser never answers.
const limitMs = (name: string, ms: number) => Number(process.env[`EVAL_TEST_${name}_LIMIT_MS`]) || ms;
const LOAD_LIMIT_MS = limitMs('LOAD', 600_000), DECODE_LIMIT_MS = limitMs('DECODE', 180_000), CLOSE_LIMIT_MS = limitMs('CLOSE', 30_000);
async function main({ serverUrl, floor, signal }: { serverUrl?: string; floor: DiskFloor; signal: AbortSignal }): Promise<void> {
  const source = readSourceBinding(root);
  const baselineManifest = await readManifest<ArmManifest>('baseline');
  const candidateManifest = await readManifest<ArmManifest>('candidate');
  // Candidate-only manifests are accepted; legacy duplicate identities must match,
  // and are replaced with the catalogue derivation before planning or scoring.
  const catalog=readCandidateCatalog(root);
  for(const manifest of [baselineManifest.value,candidateManifest.value]){
    const id=manifest.candidateId??manifest.adapterOptions?.candidateId;
    if(typeof id!=='string') {
      if (['private-v4', 'transformers-js-v4'].includes(manifest.identity?.engine ?? '')) throw Error('diagnostic_candidate_retired');
      continue; // Explicit third-party raw adapters remain diagnostic only.
    }
    if(!Object.hasOwn(catalog,id))throw Error('diagnostic_candidate_unknown');
    if (catalog[id].engine === 'transformers-js-v4') throw Error('diagnostic_candidate_retired');
    const derived=expectedModelIdentity(catalog[id]);
    if(manifest.identity&&Object.entries(derived).some(([key,value])=>manifest.identity[key as keyof ModelIdentity]!==value))throw Error('diagnostic_duplicate_identity_mismatch');
    manifest.identity=derived;manifest.adapterModule??='./scripts/model-evaluator/adapters/candidate-browser.ts';
    manifest.adapterOptions={...manifest.adapterOptions,candidateId:id};
  }
  const corpusManifest = await readManifest<CorpusManifest>('corpus');
  const deviceManifest = await readManifest<DeviceManifest>('device');
  if (serverUrl) deviceManifest.value.baseUrl = serverUrl;
  // One consent for the run, whichever way a model is fetched. A model that ships in this repository needs none.
  for (const { adapterOptions } of [baselineManifest.value, candidateManifest.value]) {
    const id = adapterOptions?.candidateId;
    if (typeof id === 'string' && (process.argv.includes('--download') || catalog[id].assets.provenance === 'self_hosted')) adapterOptions!.consentToDownload = true;
  }
  const policyPath = process.argv.includes('--policy') ? resolve(arg('policy')) : null;
  const policyBytes = policyPath ? await readFile(policyPath) : null;
  const policy = policyBytes ? JSON.parse(policyBytes.toString('utf8')) as EvaluatorPolicy : null;
  const out = resolve(arg('out'));
  const armBackends = {
    baseline: deviceManifest.value.backend === 'registered' ? baselineManifest.value.identity.backend
      : deviceManifest.value.baselineBackend ?? deviceManifest.value.backend,
    candidate: deviceManifest.value.backend === 'registered' ? candidateManifest.value.identity.backend
      : deviceManifest.value.candidateBackend ?? deviceManifest.value.backend,
  };
  if (baselineManifest.value.identity.backend !== armBackends.baseline ||
      candidateManifest.value.identity.backend !== armBackends.candidate) {
    throw new Error('device backend differs from an arm manifest');
  }
  if ([baselineManifest.value, candidateManifest.value].some(arm => arm.identity.backend === 'webgpu') &&
      (deviceManifest.value.headless !== false || !deviceManifest.value.expectedGpuVendor)) {
    throw new Error('real WebGPU evaluation needs a headed browser and expected GPU vendor');
  }
  const clips = corpusManifest.value.clips;
  if (!Array.isArray(clips) || !clips.length) throw new Error('empty corpus manifest');
  const pairedPlan=freezePairedRunPlan(clips,corpusManifest.value.trials);
  const prepared = await Promise.all(clips.map(async (clip) => {
    if (isAbsolute(clip.path)) throw new Error(`absolute clip path: ${clip.id}`);
    const filePath = resolve(dirname(corpusManifest.path), clip.path);
    if (!filePath.startsWith(`${root}/`)) throw new Error(`clip escapes repository root: ${clip.id}`);
    const bytes = await readFile(filePath);
    if (sha(bytes) !== clip.wavSha256) throw new Error(`WAV digest mismatch: ${clip.id}`);
    const pcm = prepareControlInput(decodeWav16kMono(bytes), clip.sha256, clip.control);
    return { ...clip, pcm };
  }));

  const baseline: ModelArm = { manifest: baselineManifest.value.identity, observed: null, results: [] };
  const candidate: ModelArm = { manifest: candidateManifest.value.identity, observed: null, results: [] };
  const adapters: [ModelAdapter, ModelAdapter] = [
    await loadAdapter(baselineManifest.value, deviceManifest.value, source),
    await loadAdapter(candidateManifest.value, deviceManifest.value, source),
  ];
  const arms = [baseline, candidate] as const;
  const oneAtATime = process.argv.includes('--one-at-a-time');
  const failures: string[] = [];
  const adapterInitializeMs: { baseline: number | null; candidate: number | null } = {
    baseline: null, candidate: null,
  };
  const assetTransfers: [AssetTransfer | null, AssetTransfer | null] = [null, null];
  const workerAcquisitions: [unknown | null, unknown | null] = [null, null];
  const deviceEvidence: [unknown | null, unknown | null] = [null, null];
  const executionEvidence: [unknown | null, unknown | null] = [null, null];
  const trials = pairedPlan.trials;
  const armName = (index: number) => index ? 'candidate' : 'baseline';
  /** A browser model stores its files in a temporary profile, whose size is known from the catalogue. */
  const browserBytes = [baselineManifest.value, candidateManifest.value].map(({ candidateId, adapterOptions }) => {
    const id = candidateId ?? adapterOptions?.candidateId;
    return typeof id === 'string' ? catalog[id].assets.totalBytes ?? (catalog[id].execution.expectedDownloadMb ?? 0) * 1e6 : null;
  });
  /** Why an arm takes no more recordings: a step stopped answering, or the model before it was never confirmed closed. */
  const stopped: [string | null, string | null] = [null, null];
  let closeUnconfirmed = false;
  /** A model that may still be running would spoil the other one's memory and timing, so nothing more runs. */
  const blocked = (armIndex: number): boolean => {
    if (closeUnconfirmed && !stopped[armIndex]) {
      stopped[armIndex] = 'stopped_other_model_not_confirmed_closed';
      failures.push(`${armName(armIndex)}_${stopped[armIndex]}`);
    }
    return stopped[armIndex] !== null;
  };
  const load = async (armIndex: number) => {
      if (blocked(armIndex)) return;
      const started = performance.now();
      try {
        console.error(`Loading ${arms[armIndex].manifest.modelId}...`);
        await requireFreeSpace(floor, browserBytes[armIndex] ?? 0);
        arms[armIndex].observed = await withLimit('load', LOAD_LIMIT_MS, () => adapters[armIndex].initialize(), signal);
        console.error(`  ready in ${((performance.now() - started) / 1000).toFixed(1)} s`);
        adapterInitializeMs[armIndex ? 'candidate' : 'baseline'] = performance.now() - started;
      }
      catch (error) {
        adapterInitializeMs[armIndex ? 'candidate' : 'baseline'] = performance.now() - started;
        console.error(`  could not load: ${String(error).split('\n')[0]}`);
        signal.throwIfAborted();
        failures.push(`${armIndex ? 'candidate' : 'baseline'}_init:${String(error)}`);
        // A load that failed or timed out can still hold a browser or half a model.
        await collect(armIndex);
        await dispose([armIndex]);
      }
  };
  const measure = async (clip: typeof prepared[number], trial: number, armIndex: number) => {
          const arm = arms[armIndex];
          const evidence=plannedSample(pairedPlan,clip.id,trial);
          let transcript: string | null = null;
          let inputSha256 = '';
          let error: string | undefined;
          let finalLatencyMs: number | null = null;
          if (blocked(armIndex)) error = stopped[armIndex]!;
          else if (arm.observed !== null) {
            try {
              const started = performance.now();
              await withLimit('decode', DECODE_LIMIT_MS, () => adapters[armIndex].decode(clip.pcm.slice()), signal);
              const result = await withLimit('finalize', DECODE_LIMIT_MS, () => adapters[armIndex].finalize(), signal);
              finalLatencyMs = performance.now() - started;
              transcript = result.transcript;
              inputSha256 = result.inputSha256;
            } catch (caught) {
              signal.throwIfAborted();
              error = String(caught);
              if (caught instanceof StepTimedOut) {
                // The decode is still running: nothing else may use this model.
                stopped[armIndex] = 'stopped_after_timeout';
                failures.push(`${armName(armIndex)}_${stopped[armIndex]}:${error}`);
                await collect(armIndex);
                await dispose([armIndex]);
              }
            }
          } else error = 'adapter_initialization_failed';
          const expectedFillers = countFillerWords(isSilentClip(clip) ? '' : clip.reference);
          const detectedFillers = transcript === null ? null : countFillerWords(transcript);
          const fillerDetection = detectedFillers === null ? null : {
            referenceCount: expectedFillers.total.count,
            detectedCount: detectedFillers.total.count,
            detectedByKey: Object.fromEntries(Object.entries(detectedFillers)
              .filter(([key, value]) => key !== 'total' && value.count > 0)
              .map(([key, value]) => [key, value.count])),
          };
          const audioDurationMs = clip.pcm.length / 16;
          arm.results.push({
            clipId: clip.id, trial, transcript, inputSha256, finalLatencyMs,
            audioDurationMs,
            realTimeFactor: finalLatencyMs === null ? null : finalLatencyMs / audioDurationMs,
            fillerDetection, error,
            evidence,
          });
  };
  const collected = [false, false];
  const collect = async (index: number) => {
      if (collected[index]) return;
      collected[index] = true;
      try { assetTransfers[index] = await withLimit('assetTransfer', CLOSE_LIMIT_MS, () => adapters[index].assetTransfer?.()) ?? null; }
      catch (error) { failures.push(`${index ? 'candidate' : 'baseline'}_asset_transfer:${String(error)}`); }
      try { workerAcquisitions[index] = await withLimit('workerAcquisition', CLOSE_LIMIT_MS, () => adapters[index].workerAcquisition?.()) ?? null; }
      catch (error) { failures.push(`${index ? 'candidate' : 'baseline'}_worker_acquisition:${String(error)}`); }
      try { deviceEvidence[index] = await withLimit('deviceEvidence', CLOSE_LIMIT_MS, () => adapters[index].deviceEvidence?.()) ?? null; }
      catch (error) { failures.push(`${index ? 'candidate' : 'baseline'}_device_evidence:${String(error)}`); }
      try { executionEvidence[index] = await withLimit('executionEvidence', CLOSE_LIMIT_MS, () => adapters[index].executionEvidence?.()) ?? null; }
      catch (error) { failures.push(`${index ? 'candidate' : 'baseline'}_execution_evidence:${String(error)}`); }
  };
  const disposed = [false, false];
  const dispose = async (indexes: number[]) => {
    const open = indexes.filter((index) => !disposed[index]);
    for (const index of open) disposed[index] = true;
    const disposal = await Promise.allSettled(open.map((index) => withLimit('close', CLOSE_LIMIT_MS, () => adapters[index].dispose())));
    for (const [position, result] of disposal.entries()) {
      if (result.status === 'rejected') closeUnconfirmed = true;
      if (result.status === 'rejected') failures.push(`${open[position] ? 'candidate' : 'baseline'}_dispose:${String(result.reason)}`);
    }
  };
  try {
    if (oneAtATime) {
      // Only one model is ever in memory, so a small computer does not swap. The arms are not alternated.
      for (const armIndex of [0, 1]) {
        await load(armIndex);
        for (let trial = 0; trial < trials; trial += 1) {
          console.error(`Pass ${trial + 1} of ${trials}: ${prepared.length} recordings`);
          for (const clip of prepared) await measure(clip, trial, armIndex);
        }
        await collect(armIndex);
        await dispose([armIndex]);
      }
    } else {
      for (const armIndex of [0, 1]) await load(armIndex);
      for (let trial = 0; trial < trials; trial += 1) {
        console.error(`Pass ${trial + 1} of ${trials}: ${prepared.length} recordings`);
        // AB, then BA: the arms see the exact same Float32 bytes and clip boundaries.
        for (const clip of prepared) for (const armIndex of trial % 2 ? [1, 0] : [0, 1]) await measure(clip, trial, armIndex);
      }
    }
  } finally {
    if (!signal.aborted) for (const index of [0, 1]) await collect(index);
    await dispose([0, 1]);
    if (signal.aborted && closeUnconfirmed) console.error(`Not confirmed closed: ${failures.join('; ')}`);
  }
  let sourceAfter: SourceBinding | null = null;
  try { sourceAfter = readSourceBinding(root); assertSameSource(source, sourceAfter); }
  catch (error) { failures.push(`source_binding:${String(error)}`); }
  const {pairedEvidence,comparison}=evaluatePairedRun(pairedPlan,clips,baseline,candidate,policy);
  const runtimePrerequisiteMissing = failures.some((failure) =>
    failure.includes('PREREQUISITE_RUNTIME_VERSION_MISMATCH'));
  const executionOrRetirementFailed = failures.some((failure) =>
    !/^(baseline|candidate)_init:/.test(failure));
  const acceptance = comparison===null
    ? {verdict:'HOLD' as const,reasons:['paired_evidence_invalid','product_path_and_required_metrics_not_run']}
    : executionOrRetirementFailed
    ? { verdict: 'FAIL' as const, reasons: ['adapter_execution_or_retirement_failed', ...failures] }
    : runtimePrerequisiteMissing
    ? { verdict: 'HOLD' as const, reasons: ['runtime_prerequisite_unavailable', 'product_path_and_required_metrics_not_run'] }
    : comparison.verdict === 'FAIL'
    ? { verdict: 'FAIL' as const, reasons: comparison.reasons }
    : { verdict: 'HOLD' as const, reasons: [...comparison.reasons, 'product_path_and_required_metrics_not_run'] };
  const scoredArm = (arm: ModelArm) => ({ ...arm, results: arm.results.map((row) => {
    const clip = clips.find((item) => item.id === row.clipId)!;
    return {
      ...row,
      score: isSilentClip(clip)
        ? { path: 'silence', ok: row.transcript !== null && !row.transcript.trim() }
        : scoreCorpusUtterance(`${row.clipId}:${row.trial}`, clip.reference, row.transcript),
    };
  }) });
  const report = {
    mode: 'raw-decode',
    modelsInMemory: oneAtATime ? 'one_at_a_time' : 'both_alternating',
    timingSemantics: 'finalLatencyMs is whole-clip adapter decode+finalize wall time; NOT product Stop-to-final latency',
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    source, sourceAfter,
    lane: 'model_only_corpus',
    productPath: 'NOT_RUN',
    device: { ...deviceManifest.value, resolvedArmBackends: armBackends },
    inputManifestSha256: {
      baseline: baselineManifest.sha256, candidate: candidateManifest.sha256,
      corpus: corpusManifest.sha256, device: deviceManifest.sha256,
      policy: policyBytes ? sha(policyBytes) : null,
    },
    inputFailures: failures,
    corpus: { trials: pairedPlan.trials, clips },
    adapterInitializeMs,
    modelAssetTransfer: { baseline: assetTransfers[0], candidate: assetTransfers[1] },
    workerAcquisition: { baseline: workerAcquisitions[0], candidate: workerAcquisitions[1] },
    deviceEvidence: { baseline: deviceEvidence[0], candidate: deviceEvidence[1] },
    adapterExecutionEvidence: { baseline: executionEvidence[0], candidate: executionEvidence[1] },
    baseline: scoredArm(baseline), candidate: scoredArm(candidate), comparison, pairedEvidence,
    declaredPopulation:pairedPlan,
    acceptance,
    identityLimitations: [
      'Arm observed fields are resolved compatibility identities. Configured model/revision/runtime/pin values '
        + 'are not proof of introspected loaded weights. Consult adapterExecutionEvidence for raw observations '
        + 'and adapter-specific limitations; null means unavailable.',
    ],
    scoring: {
      path: 'corpus', track: 'track_a',
      normalizer: 'openai/whisper@5f86d1d86363843179951550570367b37c5d6f78 EnglishTextNormalizer',
      wer: '(substitutions + deletions + insertions) / normalized reference words; pooled by word count',
      silence: 'A muted clip passes only when the model writes no words; it is never part of the WER',
      fillerDetection: 'Shipping regex counts on raw final transcript and written reference; acoustic labels unverified',
    },
    unsupportedMetrics: [
      'first_useful_partial', 'cold_model_load_isolated', 'persistent_cache_size',
      'browser_worker_memory', 'product_start_stop_next_take', 'focus_keyword_coverage',
      'acoustic_filler_reference_validation',
    ],
  };
  signal.throwIfAborted();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ out, verdict: acceptance.verdict, reasons: acceptance.reasons }));
  process.exitCode = acceptance.verdict === 'FAIL' ? 1 : 2;

}

/** Make the checkout ready, compare, then undo everything this run started or fetched, however it ended. */
async function compareModels(): Promise<void> {
  // Every message goes to stderr: stdout stays the one-line machine-readable result.
  const log = (line: string) => console.error(line);
  const floor = diskFloor(root, parseMinFreeBytes(process.argv.includes('--min-free-gib') ? arg('min-free-gib') : undefined));
  const manifests = await Promise.all(['baseline', 'candidate'].map(async name => (await readManifest<ArmManifest>(name)).value));
  // The command's own tests run on machines smaller than the floor. Only the committed offline control, which stores nothing, may say so.
  const testDisk = process.env.EVAL_TEST_FREE_GIB_FILE;
  if (testDisk && mayUseTestDisk(root, manifests, process.argv)) floor.freeBytes = async () => Number(await readFile(testDisk, 'utf8')) * 2 ** 30;
  // Ctrl-C cancels the current step; the cleanup below is the same one every other ending uses.
  const stop = new AbortController();
  const { signal } = stop;
  for (const [name, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    process.on(name, () => {
      if (signal.aborted) return;
      log('Stopping. Closing the models and removing the files this run fetched...');
      process.exitCode = code;
      stop.abort(new Error('EVALUATION_STOPPED'));
    });
  }
  const owned: OwnedFile[] = [];
  let server: LocalServer | null = null, needsBrowser = false, unwatch = () => {};
  try {
    await requireFreeSpace(floor);
    unwatch = watchFreeSpace(floor, error => { log('Stopping: free disk space fell below the floor.'); stop.abort(error); });
    await ensureRuntimes(root, { allowInstall: process.argv.includes('--install'), floor, signal, log });
    for (const value of manifests) {
      needsBrowser ||= typeof (value.candidateId ?? value.adapterOptions?.candidateId) === 'string';
      const model = value.adapterOptions as Partial<LocalModel> | undefined;
      if (!model?.assetDirectory || !model.files) continue; // The browser adapter verifies its own files after consent.
      await ensureModelFiles(root, model as LocalModel, { download: process.argv.includes('--download'), floor, signal, owned, log });
    }
    // Browser models run in this exact checkout's own page. --base-url uses a server you already started.
    if (needsBrowser && !process.argv.includes('--base-url')) {
      log('Starting the local app server for the browser models...');
      server = await startLocalServer(root, readSourceBinding(root).head, { signal });
    }
    await main({ serverUrl: server?.baseUrl ?? (process.argv.includes('--base-url') ? arg('base-url') : undefined), floor, signal });
  } finally {
    unwatch();
    // One failed cleanup never skips the next.
    for (const [label, clean] of [
      ['server', async () => { await server?.stop(); }],
      ['model files', async () => { if (!process.argv.includes('--keep-models') || signal.aborted) await removeOwnedFiles(root, owned); }],
    ] as const) {
      try { await withLimit(`cleanup_${label}`, CLOSE_LIMIT_MS, clean); }
      catch (error) { log(`Cleanup failed (${label}): ${(error as Error).message}`); if (!signal.aborted) process.exitCode = 1; }
    }
  }
}

async function entry() {
  // Naming two models means "compare them"; the guarded product journey takes a campaign instead.
  const mode = process.argv.includes('--mode') ? arg('mode') : process.argv.includes('--candidate') ? 'raw-decode' : 'product-lifecycle';
  if (mode === 'raw-decode') {
    // Exit even if a step that timed out is still holding a browser open.
    try { await compareModels(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode ||= 1; }
    process.exit(process.exitCode ?? 0);
  }
  if (mode !== 'product-lifecycle') throw Error('unsupported_evaluator_mode');
  if (!process.env.EVAL_EXECUTION_APPROVAL_FILE) {
    throw new Error('The product-lifecycle mode needs EVAL_EXECUTION_APPROVAL_FILE. To compare two models, pass --baseline, --candidate, --corpus, --device and --out.');
  }
  if (process.argv.includes('--campaign')) process.env.EVAL_CAMPAIGN_FILE = arg('campaign');
  // Import the existing guarded runner. It enforces admission, exact source, consent,
  // account, transport and cleanup before starting the shipping product journey.
  await import('../../tests/model-dropin/run-bounded-comparison.mjs');
}
entry().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
