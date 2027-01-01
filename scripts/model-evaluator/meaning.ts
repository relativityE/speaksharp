/** Focus Points meaning models, measured through the app's own worker and rules, with the reason for every point it got wrong. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { MeaningJudgement, MeaningModelFiles } from '../../frontend/src/benchmark/meaning-evaluator-local';
import { closeBrowser, launchOwned } from './browser-close';
import { serveFiles } from './file-server';
import type { ModelFile } from './preflight';
import { verifyServedSource } from './served-source';
import type { SourceBinding } from './source-binding';
import { withLimit } from './step-limit';

export const MEANING_VERSION = 'meaning-measure-2';
export interface MeaningManifest {
  version: 1; kind: 'meaning';
  /** The model the app ships, from its own pins. Anything else names its files. */
  shipped?: true; modelId?: string; revision?: string;
  adapterOptions?: { assetDirectory: string; files: ModelFile[] };
}
export interface MeaningItem {
  id: string; point: string; text: string;
  /** `not_covered`: the subject came up but the point was not made, so only a full mark is wrong. `missing`: any mark is wrong. */
  want: 'covered' | 'partial' | 'not_covered' | 'missing';
  kind: string;
  /** A recording in which `text` was spoken. With a speech report, its transcript is judged too. */
  clip?: string;
}
export interface MeaningCorpus { version: 1; kind: 'meaning'; trials: number; items: MeaningItem[]; frozenSha256?: string }
export type MeaningCause = 'transcript' | 'no_speech_result' | 'splitting' | 'rules' | 'model';
export interface MeaningRow extends MeaningJudgement {
  itemId: string; kind: string; read: 'script' | 'transcript'; trial: number; want: MeaningItem['want']; right: boolean; cause: MeaningCause | null;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export const meaningFingerprint = (items: readonly MeaningItem[]): string =>
  sha(JSON.stringify([...items].sort((a, b) => (a.id < b.id ? -1 : 1)).map((i) => [i.id, i.point, i.text, i.want, i.kind, i.clip ?? null])));

export function validateMeaningCorpus(corpus: MeaningCorpus): void {
  if (!Array.isArray(corpus.items) || !corpus.items.length || new Set(corpus.items.map((i) => i.id)).size !== corpus.items.length) throw new Error('meaning_corpus_empty_or_duplicate');
  if (!Number.isSafeInteger(corpus.trials) || corpus.trials < 2) throw new Error('declare_at_least_two_trials_in_corpus');
  for (const item of corpus.items) {
    if (!item.id?.trim() || !item.point?.trim() || !item.text?.trim() || !item.kind?.trim() || !['covered', 'partial', 'not_covered', 'missing'].includes(item.want)) throw new Error(`meaning_item_invalid:${item.id}`);
  }
  if (corpus.frozenSha256 && corpus.frozenSha256 !== meaningFingerprint(corpus.items)) throw new Error('frozen_corpus_changed');
}

export const isRight = (want: MeaningItem['want'], status: MeaningJudgement['status']): boolean =>
  want === 'not_covered' ? status !== 'covered' : want === status;

/** Which part got a point wrong. `script` is the same point judged on the exact words that were spoken. */
export function causeOf(want: MeaningItem['want'], judged: MeaningJudgement, script: MeaningJudgement | null): MeaningCause | null {
  if (isRight(want, judged.status)) return null;
  if (script && isRight(want, script.status)) return 'transcript';
  if (want === 'covered' || want === 'partial') {
    if (judged.modelOnClauses.accepted) return 'rules';
    return judged.whole >= 0.7 && want === 'covered' ? 'splitting' : 'model';
  }
  // A wrong mark the model itself does not support came from how the text or the point was split and judged.
  return judged.modelOnClauses.accepted ? (judged.whole >= 0.7 ? 'model' : 'splitting') : 'rules';
}

const medianOf = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null; };
export function summarizeMeaning(rows: readonly MeaningRow[]) {
  const first = rows.filter((row) => row.trial === 0);
  const groups: Record<string, { items: number; right: number; covered: number; partial: number; missing: number; modelAlone: number; causes: Partial<Record<MeaningCause, number>> }> = {};
  for (const row of first) {
    const group = groups[`${row.kind}:${row.read}`] ??= { items: 0, right: 0, covered: 0, partial: 0, missing: 0, modelAlone: 0, causes: {} };
    group.items += 1; group.right += Number(row.right); group[row.status] += 1; group.modelAlone += Number(row.modelOnClauses.accepted);
    if (row.cause) group.causes[row.cause] = (group.causes[row.cause] ?? 0) + 1;
  }
  const answers = new Map<string, Set<string>>();
  for (const row of rows) { const key = `${row.itemId}:${row.read}`; answers.set(key, (answers.get(key) ?? new Set()).add(row.status)); }
  return { groups, changedBetweenTrials: [...answers.values()].filter((set) => set.size > 1).length,
    medianMsPerQuestion: medianOf(rows.filter((row) => row.questions > 0).map((row) => row.ms / row.questions)),
    slowestCheckMs: rows.length ? Math.max(...rows.map((row) => row.ms)) : null };
}

async function modelFor(root: string, manifest: MeaningManifest): Promise<MeaningModelFiles & { revision: string; digest: string; folder: string | null }> {
  if (manifest.shipped) {
    const pins = JSON.parse(await readFile(join(root, 'frontend/src/services/objective/meaning/meaningAssetPins.json'), 'utf8')) as MeaningModelFiles & { revision: string; pinDigest: string };
    return { modelId: pins.modelId, servedFrom: pins.servedFrom, files: pins.files, revision: pins.revision, digest: pins.pinDigest, folder: null };
  }
  const { modelId, revision, adapterOptions: options } = manifest;
  if (!modelId || !/^[\w.-]+$/.test(modelId) || !revision || !options?.files?.length) throw new Error('meaning_manifest_incomplete');
  return { modelId, servedFrom: `/models/${modelId}`, files: options.files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })), revision,
    digest: sha([...options.files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}:${f.sha256}\n`).join('')), folder: resolve(root, options.assetDirectory) };
}

export interface MeaningRunOptions {
  root: string; baseUrl: string; headless: boolean; source: SourceBinding; signal: AbortSignal; log: (line: string) => void;
  transcripts: Heard;
}
/** What the speech model wrote for each recording it was given. An empty text is a result; `null` means it gave none. */
export type Heard = ReadonlyMap<string, string | null>;
export const heardIn = (speech: { corpus: { clips: ReadonlyArray<{ id: string }> }; baseline: { results: ReadonlyArray<{ clipId: string; trial: number; transcript: string | null }> } } | null): Heard =>
  new Map((speech?.corpus.clips ?? []).map(({ id }) => [id, speech!.baseline.results.find((row) => row.clipId === id && row.trial === 0)?.transcript ?? null]));

/**
 * One point, judged on the written words and, when its recording is in the speech report, on what was heard. An empty transcript is judged like
 * any other. A recording with no speech result is always wrong: a failure to hear it can never raise the score by dropping out of it.
 */
export async function judgeItem(item: MeaningItem, trial: number, transcripts: Heard, judge: (point: string, text: string) => Promise<MeaningJudgement>): Promise<MeaningRow[]> {
  const row = (read: MeaningRow['read'], judged: MeaningJudgement, more: Pick<MeaningRow, 'right' | 'cause'>): MeaningRow => ({ itemId: item.id, kind: item.kind, read, trial, want: item.want, ...judged, ...more });
  const script = await judge(item.point, item.text);
  const rows = [row('script', script, { right: isRight(item.want, script.status), cause: causeOf(item.want, script, null) })];
  const heard = item.clip ? transcripts.get(item.clip) : undefined;
  if (heard === null) rows.push(row('transcript', { status: 'missing', modelOnClauses: { accepted: false, score: 0 }, whole: 0, questions: 0, ms: 0 }, { right: false, cause: 'no_speech_result' }));
  else if (heard !== undefined) {
    const judged = await judge(item.point, heard);
    rows.push(row('transcript', judged, { right: isRight(item.want, judged.status), cause: causeOf(item.want, judged, script) }));
  }
  return rows;
}

/** Fetches one arm's model files just before it loads, and removes them once it is closed. */
export interface ArmFiles { fetch(armIndex: number): Promise<void>; remove(armIndex: number): Promise<void> }
/** One model at a time: its files are fetched, it is measured and closed, and its files go before the next one starts. */
export async function runMeaningArms<T>(files: ArmFiles | null, run: (armIndex: number) => Promise<T>): Promise<[T, T]> {
  const one = async (armIndex: number) => {
    try { await files?.fetch(armIndex); return await run(armIndex); } finally { await files?.remove(armIndex); }
  };
  return [await one(0), await one(1)];
}
export async function runMeaningArm(manifest: MeaningManifest, corpus: MeaningCorpus, options: MeaningRunOptions) {
  const { root, baseUrl, headless, source, signal, log, transcripts } = options;
  const model = await modelFor(root, manifest);
  const folder = model.folder;
  const files = folder ? await serveFiles(new Map(model.files.map((f) => [`${model.servedFrom}/${f.path}`, { file: join(folder, f.path), bytes: f.bytes }]))) : null;
  const launching: Promise<Browser> = launchOwned(chromium, { channel: 'chrome', headless, chromiumSandbox: true });
  let page: Page | null = null;
  const rows: MeaningRow[] = [];
  try {
    const browser = await launching;
    const context = await browser.newContext();
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.protocol.startsWith('http') && url.origin !== new URL(baseUrl).origin) return route.abort('blockedbyclient');
      if (files && url.pathname.startsWith(`${model.servedFrom}/`)) return route.continue({ url: `${files.origin}${url.pathname}` });
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(180_000);
    await page.goto(new URL('/model-evaluator.local.html', baseUrl).toString());
    const served = await verifyServedSource(page, baseUrl, source);
    await page.waitForFunction(() => Boolean(window.__MEANING_EVALUATOR__));
    log(`Loading ${model.modelId}...`);
    const open = page;
    const { loadMs } = await withLimit('meaning_load', 180_000, () => open.evaluate((m) => window.__MEANING_EVALUATOR__!.load(m),
      { modelId: model.modelId, servedFrom: model.servedFrom, files: model.files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })) }), signal);
    const judge = (point: string, text: string) => withLimit('meaning_judge', 60_000, () => open.evaluate(({ p, t }) => window.__MEANING_EVALUATOR__!.judge(p, t), { p: point, t: text }), signal);
    for (let trial = 0; trial < corpus.trials; trial += 1) {
      log(`  pass ${trial + 1} of ${corpus.trials}: ${corpus.items.length} points`);
      for (const item of corpus.items) rows.push(...await judgeItem(item, trial, transcripts, judge));
    }
    return { identity: { modelId: model.modelId, revision: model.revision, assetDigest: model.digest, runtime: 'the app\'s own meaning worker', backend: 'wasm' },
      browser: { channel: 'chrome', version: browser.version() }, servedSource: served, downloadBytes: model.files.reduce((sum, f) => sum + f.bytes, 0),
      loadMs, summary: summarizeMeaning(rows), rows };
  } finally {
    const open = page;
    try { await closeBrowser(launching, open && (() => open.evaluate(() => window.__MEANING_EVALUATOR__?.dispose()))); } finally { await files?.close(); }
  }
}
