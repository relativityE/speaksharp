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
import type { AdapterFactory, DecodedClip, ModelAdapter } from './adapter';
import type { AssetTransfer } from './asset-transfer';
import { countFillerWords } from '../../frontend/src/utils/fillerWordUtils';
import { MEASUREMENT_VERSION, measureStages, speechFingerprint, validateLabels, type MeasuredClip } from './measure';
import { meaningFingerprint, MEANING_VERSION, runMeaningArm, validateMeaningCorpus, type MeaningCorpus, type MeaningManifest } from './meaning';
import { ranIn } from './screen';
import { printScreen, printTable } from './table';
import { isPlain, runStandard } from './standard';
import { scoreCorpusUtterance } from '../../tests/evidence/benchmarkScore';
import { cleanedText, hiddenPhrases, textForWordErrors, textToScore } from '../../tests/evidence/modelText';
import { silenceOutcome } from '../../tests/evidence/silenceOutcome';
import { readSourceBinding, assertSameSource, type SourceBinding } from './source-binding';
import { prepareControlInput, type AudioControl } from './controls';
import { readCandidateCatalog } from './product-campaign';
import { expectedModelIdentity } from '../../frontend/src/services/transcription/modelPackage';
import { ensureModelFiles, ensureRuntimes, removeOwnedFiles, type LocalModel, type OwnedFile } from './preflight';
import { diskFloor, mayUseTestDisk, parseMinFreeBytes, requireFreeSpace, watchFreeSpace, type DiskFloor } from './disk-space';
import { StepTimedOut, withLimit } from './step-limit';
import { startLocalServer, type LocalServer } from './local-server';
import { startMemoryMeter, type MemoryMeter, type MemoryReading } from './memory';

type ArmManifest = {
  version: 1; candidateId?: string; identity: ModelIdentity; adapterModule: string;
  adapterOptions?: Record<string, unknown>;
};
type CorpusManifest = { version: 1; trials: number; frozenSha256?: string; clips: Array<CorpusClip & MeasuredClip & { path: string; wavSha256: string; control?: AudioControl }> };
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
/** Focus Points: which points are marked, which are marked wrongly, and which part got each one wrong. */
async function compareMeaning({ baseUrl, signal, log }: { baseUrl: string; signal: AbortSignal; log: (line: string) => void }): Promise<void> {
  const source = readSourceBinding(root);
  const [baseline, candidate, corpus, device] = [await readManifest<MeaningManifest>('baseline'), await readManifest<MeaningManifest>('candidate'),
    await readManifest<MeaningCorpus>('corpus'), await readManifest<DeviceManifest>('device')];
  if (corpus.value.kind !== 'meaning') throw new Error('a meaning model needs a meaning corpus');
  validateMeaningCorpus(corpus.value);
  const out = resolve(arg('out'));
  const speechPath = process.argv.includes('--speech-report') ? resolve(arg('speech-report')) : null;
  const speech = speechPath ? JSON.parse(await readFile(speechPath, 'utf8')) as { speechSha256: string; baseline: ModelArm } : null;
  const transcripts = new Map((speech?.baseline.results ?? []).filter((row) => row.trial === 0 && row.transcript).map((row) => [row.clipId, row.transcript!]));
  const options = { root, baseUrl, headless: device.value.headless !== false, source, signal, log, transcripts };
  // One model in memory at a time.
  const arms = { baseline: await runMeaningArm(baseline.value, corpus.value, options), candidate: await runMeaningArm(candidate.value, corpus.value, options) };
  assertSameSource(source, readSourceBinding(root));
  const report = {
    mode: 'meaning', schemaVersion: 1, measurementVersion: MEANING_VERSION, corpusSha256: meaningFingerprint(corpus.value.items), createdAt: new Date().toISOString(),
    source, device: device.value, speechReport: speech ? { sha256: sha(await readFile(speechPath!)), speechSha256: speech.speechSha256 } : null,
    inputManifestSha256: { baseline: baseline.sha256, candidate: candidate.sha256, corpus: corpus.sha256, device: device.sha256 },
    corpus: corpus.value, ...arms, acceptance: { verdict: 'HOLD', reasons: ['measured_not_approved'] },
    unsupportedMetrics: ['live_marks_within_10_seconds', 'browser_worker_memory'],
  };
  signal.throwIfAborted();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ out, verdict: 'HOLD', baseline: arms.baseline.summary, candidate: arms.candidate.summary }));
  process.exitCode = 2;
}

/** Fetches one arm's model files just before it loads, and removes them once it is closed. */
interface ArmFiles { fetch(armIndex: number): Promise<void>; remove(armIndex: number): Promise<void> }
async function main({ serverUrl, floor, signal, files }: { serverUrl?: string; floor: DiskFloor; signal: AbortSignal; files: ArmFiles | null }): Promise<void> {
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
  clips.forEach(validateLabels);
  const speechSha256 = speechFingerprint(clips);
  // A frozen set names its own hash, so a changed recording, word or label is refused instead of compared.
  if (corpusManifest.value.frozenSha256 && corpusManifest.value.frozenSha256 !== speechSha256) throw new Error('frozen_corpus_changed');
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
  const downloadBytes = [baselineManifest.value, candidateManifest.value].map(({ adapterOptions }, index) =>
    browserBytes[index] ?? (adapterOptions as Partial<LocalModel> | undefined)?.files?.reduce((sum, file) => sum + file.bytes, 0) ?? null);
  /** Whether a model writes words while the person is still talking, from its own description. */
  const streams = [baselineManifest.value, candidateManifest.value].map(({ candidateId, adapterOptions }) => {
    const id = candidateId ?? adapterOptions?.candidateId;
    return typeof id === 'string' ? catalog[id].engine.endsWith('-streaming') : typeof adapterOptions?.streaming === 'boolean' ? adapterOptions.streaming : null;
  });
  const memory: [MemoryReading | null, MemoryReading | null] = [null, null];
  let meter: MemoryMeter | null = null;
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
        await files?.fetch(armIndex);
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
          let transcript: string | null = null, rawTranscript: string | null = null;
          let inputSha256 = '';
          let error: string | undefined;
          let finalLatencyMs: number | null = null;
          let steps: Pick<DecodedClip, 'stages' | 'timedFillers'> = {};
          if (blocked(armIndex)) error = stopped[armIndex]!;
          else if (arm.observed !== null) {
            try {
              const started = performance.now();
              // A long recording may take twice its own length, so a slow model is measured as slow instead of cut off.
              const limit = limitMs('DECODE', Math.max(DECODE_LIMIT_MS, clip.pcm.length / 16 * 2));
              await withLimit('decode', limit, () => adapters[armIndex].decode(clip.pcm.slice()), signal);
              const result = await withLimit('finalize', limit, () => adapters[armIndex].finalize(), signal);
              finalLatencyMs = performance.now() - started;
              transcript = result.transcript;
              rawTranscript = result.rawTranscript ?? result.transcript;
              inputSha256 = result.inputSha256;
              steps = { ...(result.stages ? { stages: result.stages } : {}), ...(result.timedFillers ? { timedFillers: result.timedFillers } : {}) };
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
          const detectedFillers = transcript === null ? null : countFillerWords(textToScore(transcript));
          const fillerDetection = detectedFillers === null ? null : {
            referenceCount: expectedFillers.total.count,
            detectedCount: detectedFillers.total.count,
            detectedByKey: Object.fromEntries(Object.entries(detectedFillers)
              .filter(([key, value]) => key !== 'total' && value.count > 0)
              .map(([key, value]) => [key, value.count])),
          };
          const audioDurationMs = clip.pcm.length / 16;
          arm.results.push({
            clipId: clip.id, trial, transcript, rawTranscript, inputSha256, finalLatencyMs,
            audioDurationMs,
            realTimeFactor: finalLatencyMs === null ? null : finalLatencyMs / audioDurationMs,
            fillerDetection, error,
            evidence, ...steps,
          });
          await meter?.sample();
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
        meter = await startMemoryMeter();
        await load(armIndex);
        for (let trial = 0; trial < trials; trial += 1) {
          console.error(`Pass ${trial + 1} of ${trials}: ${prepared.length} recordings`);
          for (const clip of prepared) await measure(clip, trial, armIndex);
        }
        const reading = await meter.stop(); meter = null;
        if (arms[armIndex].observed !== null) memory[armIndex] = reading;
        await collect(armIndex);
        await dispose([armIndex]);
        await files?.remove(armIndex);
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
    await meter?.stop();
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
  const configured = ({ identity, adapterModule, adapterOptions }: ArmManifest) => ({ identity, adapterModule, adapterOptions: adapterOptions ?? {} });
  const measured = (arm: ModelArm) => ({ stages: measureStages(clips, arm.results.map((row) => ({ clipId: row.clipId, transcript: row.transcript,
    latencyMs: row.finalLatencyMs, audioMs: row.audioDurationMs ?? 0, stages: row.stages, timedFillers: row.timedFillers }))) });
  const scoredArm = (arm: ModelArm) => ({ ...arm, measured: measured(arm), variant: (arm === baseline ? baselineManifest : candidateManifest).value.adapterOptions?.fillerSteps ?? null, results: arm.results.map((row) => {
    const clip = clips.find((item) => item.id === row.clipId)!;
    return {
      ...row,
      // Raw, cleaned and hidden side by side, so nothing a model wrote can disappear from the evidence.
      cleanedTranscript: row.transcript === null ? null : cleanedText(row.transcript),
      hiddenByTheApp: hiddenPhrases(row.transcript ?? ''),
      score: isSilentClip(clip)
        ? { path: 'silence', outcome: silenceOutcome(row.transcript), ok: silenceOutcome(row.transcript) === 'clean' }
        : scoreCorpusUtterance(`${row.clipId}:${row.trial}`, clip.reference, textForWordErrors(row.transcript)),
    };
  }) });
  const report = {
    mode: 'raw-decode',
    modelsInMemory: oneAtATime ? 'one_at_a_time' : 'both_alternating',
    timingSemantics: 'finalLatencyMs is whole-clip adapter decode+finalize wall time; NOT product Stop-to-final latency',
    schemaVersion: 2,
    measurementVersion: MEASUREMENT_VERSION, speechSha256,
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
    downloadBytes: { baseline: downloadBytes[0], candidate: downloadBytes[1] },
    streams: { baseline: streams[0], candidate: streams[1] },
    // Everything each model was run with: for a declared model its type, streaming mode, decoding, and every file with its size and hash.
    configuration: { baseline: configured(baselineManifest.value), candidate: configured(candidateManifest.value) },
    memory: { baseline: memory[0], candidate: memory[1] },
    modelAssetTransfer: { baseline: assetTransfers[0], candidate: assetTransfers[1] },
    workerAcquisition: { baseline: workerAcquisitions[0], candidate: workerAcquisitions[1] },
    deviceEvidence: { baseline: deviceEvidence[0], candidate: deviceEvidence[1] },
    adapterExecutionEvidence: { baseline: executionEvidence[0], candidate: executionEvidence[1] },
    /** False when one model ran in Chrome and the other outside it, or when that isn't known: their times must not be set against each other. */
    timingsComparable: ranIn(executionEvidence[0]) !== null && ranIn(executionEvidence[0]) === ranIn(executionEvidence[1]),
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
      silence: 'A muted clip passes only when the model answers and writes no words. A known no-speech marker is not words. One rule everywhere: silenceOutcome.ts. Never part of the WER',
      brackets: 'Words in brackets count as words the model wrote, unless they are a marker listed in modelText.ts. rawTranscript is what the model wrote, cleanedTranscript what the app would show, hiddenByTheApp what the app would hide',
      fillerDetection: 'Totals only, kept for older readers. Use `measured`',
      measured: 'Fillers by position and name against the reference; um, uh and ah left out of word errors; each step from the same decode; '
        + 'Open Mic and Focus Points, and real and computer voices, never pooled',
      fillerLabels: { timedByAListener: clips.filter((clip) => clip.labels).length, fromTheWrittenScript: clips.filter((clip) => !clip.labels).length },
    },
    unsupportedMetrics: [
      'first_useful_partial', 'cold_model_load_isolated', 'persistent_cache_size',
      'browser_worker_memory', 'product_start_stop_next_take', 'focus_keyword_coverage',
      ...(clips.every((clip) => clip.labels) ? [] : ['acoustic_filler_reference_validation']),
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
    const download = process.argv.includes('--download');
    const fetchFiles = async (value: ArmManifest, ownedBy: OwnedFile[]) => {
      const model = value.adapterOptions as Partial<LocalModel> | undefined;
      if (model?.assetDirectory && model.files) await ensureModelFiles(root, model as LocalModel, { download, floor, signal, owned: ownedBy, log });
    }; // The browser adapter verifies its own files after consent.
    // One model at a time also means one model's files on disk at a time. Without consent, what is missing is listed before anything runs.
    const oneByOne = download && process.argv.includes('--one-at-a-time');
    const files: ArmFiles | null = oneByOne ? {
      fetch: (armIndex) => fetchFiles(manifests[armIndex], owned),
      remove: async () => { if (!process.argv.includes('--keep-models')) { await removeOwnedFiles(root, owned); owned.length = 0; } },
    } : null;
    for (const value of manifests) {
      needsBrowser ||= (value as { kind?: string }).kind === 'meaning' || typeof (value.candidateId ?? value.adapterOptions?.candidateId) === 'string';
      if (!oneByOne) await fetchFiles(value, owned);
    }
    // Browser models run in this exact checkout's own page. --base-url uses a server you already started.
    if (needsBrowser && !process.argv.includes('--base-url')) {
      log('Starting the local app server for the browser models...');
      server = await startLocalServer(root, readSourceBinding(root).head, { signal });
    }
    const serverUrl = server?.baseUrl ?? (process.argv.includes('--base-url') ? arg('base-url') : undefined);
    const meaning = manifests.map((value) => (value as { kind?: string }).kind === 'meaning');
    if (meaning.some((is) => is !== meaning[0])) throw new Error('a speech model cannot be compared with a meaning model');
    if (meaning[0]) await compareMeaning({ baseUrl: serverUrl!, signal, log });
    else await main({ serverUrl, floor, signal, files });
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
  // Nothing typed, or only a candidate's name: the standard evaluation. The guarded product journey still needs its approval file.
  if (!process.env.EVAL_EXECUTION_APPROVAL_FILE && isPlain(process.argv.slice(2))) { await runStandard(root, process.argv.slice(2)); return; }
  const print = process.argv.includes('--table') ? { flag: '--table', run: printTable } : process.argv.includes('--screen') ? { flag: '--screen', run: printScreen } : null;
  if (print) {
    try { await print.run(process.argv.slice(process.argv.indexOf(print.flag) + 1)); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
    return;
  }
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
