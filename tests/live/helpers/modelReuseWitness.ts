import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { CANDIDATES } from '../../../frontend/src/services/transcription/candidateRegistry';
import { MODEL_FILE, MODEL_HOST } from './exactSiteModelAudit.mjs';
import { watchTargets, type Message, type Send, type WorkerCache } from './privateEgressProof';

/**
 * Finding #9: after both on-device models are loaded once, switching products in the same session must not download
 * either of them again. Speech and meaning are counted apart, so one reused model can never hide the other's download.
 *
 * Proof is the BYTES that crossed the network, as the browser itself reports them for the page and every worker (the same
 * worker-aware watch as the R8 proof). Asking again and being answered from the browser's cache costs zero bytes and is reuse;
 * the word "cache" alone is not proof, a finished transfer of zero bytes is. So:
 *   - model bytes after a switch, a runtime file already here arriving again, or any model file from another site: FAIL;
 *   - each model's weights must first have been seen arriving over the network, or the watch is blind: HOLD;
 *   - a first load not over at the switch (its later bytes could hide a second download), or a transfer that never finished,
 *     a worker not watched, a lost record, a second page at any time or a service worker: HOLD;
 *   - at the end a request of our own, from the page and from a worker, must appear in the record with its bytes: else HOLD;
 *   - every model request Playwright itself saw must be on the record in the same phase (before or after the switch), and with app
 *     workers attached and model files fetched (seen by Playwright or on the record), at least one model request must be on record
 *     from a worker; model requests on the record that Playwright never saw mean its listener is broken: else HOLD;
 *   - every switch must reach ready, and both products must have been opened after the first load: else HOLD.
 * Evidence is closed codes, family names, request counts and byte counts only.
 */
export type ModelSite = { origin: string; speechRoot: string; meaningRoot: string };
/** `runtime`: the files both models run on. One may be needed for the first time after a switch, so only a repeat counts. */
export type ModelFamily = 'speech' | 'meaning' | 'runtime' | 'other' | 'off-site';
/** `bytes`: what crossed the network so far, headers included; the total once `finished`. */
export type ModelTransfer = { family: ModelFamily; phase: 'first' | 'reuse'; weights: boolean; status: number | null; bytes: number; finished: boolean;
  /** This file had already arrived once when it was asked for. */
  again?: boolean;
  /** Started before the switch and not over by then: the bytes it brought afterwards, and whether that file had already arrived once. */
  acrossSwitch?: { bytes: number; again: boolean };
  /** Who asked: the page's own document (e.g. a fetch from the window) or one of its workers. Classification never depends on it. */
  from?: 'page' | 'worker' };
export type ProductSwitch = { product: 'open-mic' | 'focus-points'; ready: boolean };
export type WitnessFault = 'not-started' | 'worker-not-watched' | 'unwatched-target' | 'record-lost' | 'another-page-open' | 'service-worker-opened' | 'record-not-live'
  /** The watch was asked to disable the HTTP cache and the browser did not confirm it. */
  | 'cache-mode-not-set' | 'model-request-not-recorded'
  /** Sam, Dec 24 (4): app workers were attached and the browser fetched model files, yet the record holds no model request from any worker. */
  | 'worker-requests-not-covered'
  /** Sam, Dec 24 (0034, 5b): the CDP record holds model requests, yet Playwright's own listener saw none (that listener is broken). */
  | 'playwright-saw-no-model-request';
/**
 * Whether the browser's HTTP cache was off while it watched (Sam, Dec 24 ruling 1: ORT runtime bytes are diagnostic only when the
 * observer explicitly disables the HTTP cache). Sam, Dec 24 (F9 cache): a Network.setCacheDisabled ACK from the page target covers
 * the page alone, never its workers, so:
 *   - `launch`: the browser's own command line disables it browser-wide (--disable-cache / --disk-cache-size=0, read with
 *     Browser.getBrowserCommandLine); read first, whatever the watch itself set;
 *   - `witness`: this watch sent Network.setCacheDisabled to the page AND to every worker it watched (nested ones through their
 *     parent), and each of them confirmed it with its own reply;
 *   - `page-only`: the page confirmed it, but at least one watched worker did not (refused, no reply yet, or not reachable), so a
 *     worker's cache mode is not known (`disabled` null; only the page's own requests are covered);
 *   - `none`: the command line was read, nothing turned the cache off; `unread`: neither set nor readable (null: not known).
 */
export type HttpCacheMode = { disabled: boolean | null; by: 'witness' | 'launch' | 'page-only' | 'none' | 'unread' };
const CACHE_OFF_SWITCHES = /^--(?:disable-cache|disk-cache-size=0)$/;
export type ModelCount = { requests: number; networkBytes: number; answeredFromCache: number };
export type ModelReuseResult = {
  verdict: 'PASS' | 'FAIL' | 'HOLD'; codes: string[]; switches: number;
  evidence: Record<'speech' | 'meaning' | 'runtime', { first: ModelCount; reuse: ModelCount }>;
};

export const MODEL_REUSE_DETAIL = Object.freeze({
  PASS: 'both models arrived once and no model bytes crossed the network after the switches',
  FAIL: 'a model was downloaded again after a product switch, or came from another site',
  HOLD: 'the model downloads around the product switches were not fully witnessed',
});
const FAMILIES = ['speech', 'meaning'] as const;
const PRODUCTS = ['open-mic', 'focus-points'] as const;
const RUNTIME_ROOT = '/assets/transformers-v2-ort/';
const WEIGHTS = /\.(?:onnx|ort)(?:_data)?$/i;
const MODEL_WEIGHTS_ANYWHERE = /\.(?:onnx|ort|onnx_data|ort_data|safetensors)$/i;
/** Both models' weights are tens of megabytes; an error page or a set of headers is not a model arriving. */
const WEIGHTS_MIN_BYTES = 1_000_000;
const EVENTS = ['Network.requestWillBeSent', 'Network.responseReceived', 'Network.responseReceivedExtraInfo', 'Network.dataReceived', 'Network.loadingFinished', 'Network.loadingFailed',
  'Target.attachedToTarget', 'Target.detachedFromTarget', 'Target.receivedMessageFromTarget'] as const;
const SETTLE_MS = 5_000;
/** How long one read of the browser itself (its command line) may take before it counts as not read. */
const CDP_READ_MS = 5_000;
/** The command's answer, or null once `ms` pass or it fails: a browser that never answers is a line not read, never a wait without end. */
async function answerWithin(asked: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => { done(null); }, ms); });
  try { return await Promise.race([asked.catch(() => null), late]); } finally { clearTimeout(timer); }
}
/** Model requests counted before the switch (`first`) and after it (`reuse`). */
export type PhaseCount = { first: number; reuse: number };
/**
 * Sam, Dec 24 (4): the watch's request coverage, evidence for the row. `playwright`: model requests Playwright itself saw;
 * `recorded`: model requests on this record, split into the page's own (`recordedFromPage`) and its workers' (`recordedFromWorkers`);
 * `playwrightWorkerFiles`: of the files workers fetched, how many requests Playwright saw; `workersAttached`: app workers the watch
 * attached to (its own live probe not counted).
 */
export type ModelRequestCoverage = { playwright: PhaseCount; recorded: PhaseCount; recordedFromPage: PhaseCount; recordedFromWorkers: PhaseCount;
  playwrightWorkerFiles: PhaseCount; workersAttached: number };

export function modelFamilyOf(href: string, { origin, speechRoot, meaningRoot }: ModelSite): ModelFamily | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.origin !== new URL(origin).origin) return MODEL_HOST.test(url.hostname) || MODEL_FILE.test(url.pathname) ? 'off-site' : null;
  if (url.pathname.startsWith(RUNTIME_ROOT)) return 'runtime';
  if (!url.pathname.startsWith('/models/')) return MODEL_WEIGHTS_ANYWHERE.test(url.pathname) ? 'other' : null;
  if (url.pathname.startsWith(`${speechRoot}/`)) return 'speech';
  if (url.pathname.startsWith(`${meaningRoot}/`)) return 'meaning';
  return 'other';
}

/** A 304 says "use the copy you have": headers crossed the network, the model did not. */
const downloaded = (t: Pick<ModelTransfer, 'bytes' | 'status'>) => t.bytes > 0 && t.status !== 304;

export function judgeModelReuse(transfers: readonly ModelTransfer[], switches: readonly ProductSwitch[], faults: readonly WitnessFault[] = []): ModelReuseResult {
  const count = (family: ModelFamily, phase: ModelTransfer['phase']): ModelCount => {
    const rows = transfers.filter((t) => t.family === family && t.phase === phase);
    const late = transfers.reduce((sum, t) => sum + (t.family === family ? t.acrossSwitch?.bytes ?? 0 : 0), 0);
    return { requests: rows.length, networkBytes: rows.reduce((sum, t) => sum + t.bytes, 0) + (phase === 'reuse' ? late : -late), answeredFromCache: rows.filter((t) => t.finished && !downloaded(t)).length };
  };
  const fail: string[] = [];
  const hold: string[] = [];
  for (const family of FAMILIES) {
    const again = transfers.filter((t) => t.family === family && t.phase === 'reuse');
    const across = transfers.filter((t) => t.family === family && t.acrossSwitch);
    if (again.some(downloaded) || across.some((t) => t.acrossSwitch!.again && t.acrossSwitch!.bytes > 0 && downloaded(t))) fail.push(`${family}-model-downloaded-again`);
    else if (again.some((t) => !t.finished)) hold.push(`${family}-transfer-not-finished`);
    if (across.length) hold.push(`${family}-still-loading-at-switch`);
    if (!transfers.some((t) => t.family === family && t.phase === 'first' && t.weights && t.finished && t.status === 200 && t.bytes >= WEIGHTS_MIN_BYTES)) hold.push(`${family}-first-load-not-witnessed`);
  }
  const runtimeAgain = transfers.filter((t) => t.family === 'runtime' && t.phase === 'reuse' && t.again);
  const runtimeAcross = transfers.filter((t) => t.family === 'runtime' && t.acrossSwitch);
  if (runtimeAgain.some(downloaded) || runtimeAcross.some((t) => t.acrossSwitch!.again && t.acrossSwitch!.bytes > 0 && downloaded(t))) fail.push('runtime-downloaded-again');
  else if (runtimeAgain.some((t) => !t.finished)) hold.push('runtime-transfer-not-finished');
  if (runtimeAcross.length) hold.push('runtime-still-loading-at-switch');
  if (transfers.some((t) => t.family === 'other' && t.phase === 'reuse')) fail.push('unknown-model-requested');
  if (transfers.some((t) => t.family === 'other' && t.acrossSwitch)) hold.push('unknown-model-still-loading-at-switch');
  if (transfers.some((t) => t.family === 'off-site')) fail.push('off-site-model-requested');
  for (const product of PRODUCTS) if (!switches.some((s) => s.product === product)) hold.push(`${product}-not-reopened`);
  if (switches.some((s) => s.ready !== true)) hold.push('switched-product-not-ready');
  hold.push(...new Set(faults));
  const verdict = fail.length ? 'FAIL' : hold.length ? 'HOLD' : 'PASS';
  return {
    verdict, codes: [...fail, ...hold], switches: switches.length,
    evidence: { speech: { first: count('speech', 'first'), reuse: count('speech', 'reuse') }, meaning: { first: count('meaning', 'first'), reuse: count('meaning', 'reuse') },
      runtime: { first: count('runtime', 'first'), reuse: count('runtime', 'reuse') } },
  };
}

/** Whether a request came from a worker that had not confirmed its cache off by then. A worker nobody asked is unknown, never exempt; 1 is the page. */
export const askedBeforeCacheOff = (by: number, workerCache: ReadonlyMap<number, WorkerCache>): boolean => by !== 1 && workerCache.get(by) !== 'acked';

/** Watches the page and its workers from now on. Never throws: a watch that could not start is held, not a failed journey. */
export async function trackModelReuse(page: Page, site: ModelSite, options: {
  /** `disabled`: this watch turns the HTTP cache off itself (Network.setCacheDisabled) and records that it did. Default `normal`. */
  httpCache?: 'normal' | 'disabled';
  /** Bound on the read of the browser's command line (CDP_READ_MS); a test seam. */
  cdpReadMs?: number;
} = {}) {
  type Row = Omit<ModelTransfer, 'family'> & { family: ModelFamily | null; by: number; url: string; statusReceived?: boolean; ended?: boolean; again: boolean; atSwitch?: number };
  const rows: Row[] = [];
  const live = new Map<string, Row>();
  const switches: ProductSwitch[] = [];
  const faults = new Set<WitnessFault>();
  const context = page.context();
  let phase: ModelTransfer['phase'] = 'first';
  let stopping = false;
  let probe = '';
  let cacheSetByWitness = false;
  let send: Send | null = null;
  /**
   * Per-worker cache-disable (Sam, Dec 24): each watched worker and whether it confirmed Network.setCacheDisabled with its own
   * reply, by the number its requests carry in `by`. Playwright lets every worker run on its own, so a worker can ask for a file
   * before it has answered: `beforeAnswer` holds each model request made while its worker's cache was not yet confirmed off.
   */
  const workerCache = new Map<number, WorkerCache>();
  let beforeAnswer = 0;
  /** Every model request Playwright saw, by address: it turns a worker's network events on before it lets the worker run. */
  const playwrightSaw: Array<{ url: string; phase: Row['phase'] }> = [];
  const onRequest = (request: { url(): string }) => {
    const url = request.url();
    if (modelFamilyOf(url, site)) playwrightSaw.push({ url, phase });
  };
  const cacheIn = (...states: WorkerCache[]) => [...workerCache.values()].filter((v) => states.includes(v)).length;
  /** Workers attached to, in either cache mode; `appWorkers` is that count when the live probe started (the probe's own worker is not the app's). */
  let workersSeen = 0;
  let appWorkers: number | null = null;

  const onMessage = (by: number, { method, params = {} }: Message) => {
    if (method === 'Target.attachedToTarget' && (params.targetInfo as { type?: unknown } | undefined)?.type === 'worker') workersSeen += 1;
    const key = `${by} ${String(params.requestId)}`;
    if (method === 'Network.responseReceivedExtraInfo') {
      // The status really received: a 304 is reported as 200 elsewhere. The page's session announces it for its workers too, so
      // it is matched on the request id alone, and only when exactly one request holds that id.
      const holders = [...live].filter(([held]) => held.endsWith(` ${String(params.requestId)}`));
      if (holders.length === 1) { holders[0][1].status = Number(params.statusCode); holders[0][1].statusReceived = true; }
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      // A redirect keeps its id: the hop before it is over, and its answer carried no model.
      const before = live.get(key);
      if (before) { before.finished = true; before.ended = true; before.status = (params.redirectResponse as { status?: number } | undefined)?.status ?? before.status; live.delete(key); }
      const url = (params.request as { url: string }).url;
      const family = modelFamilyOf(url, site);
      if (!family && !(probe && url.includes(probe))) return;
      const row: Row = { family, by, url, phase, weights: family !== null && WEIGHTS.test(new URL(url).pathname), status: null, bytes: 0, finished: false,
        again: rows.some((r) => r.url === url && r.finished && downloaded(r)) };
      if (family && options.httpCache === 'disabled' && askedBeforeCacheOff(by, workerCache)) beforeAnswer += 1;
      rows.push(row);
      live.set(key, row);
      return;
    }
    const row = live.get(key);
    if (!row) return;
    if (method === 'Network.responseReceived') {
      const answer = params.response as { status?: number; fromServiceWorker?: boolean };
      if (!row.statusReceived) row.status = answer.status ?? null;
      if (answer.fromServiceWorker) faults.add('service-worker-opened');
    } else if (method === 'Network.dataReceived') row.bytes += Math.max(0, Number(params.encodedDataLength) || 0);
    else if (method === 'Network.loadingFinished') { row.bytes = Math.max(row.bytes, Number(params.encodedDataLength) || 0); row.finished = true; row.ended = true; }
    else if (method === 'Network.loadingFailed') row.ended = true; // the bytes seen so far stand; it never counts as finished
  };
  const onPage = () => { faults.add('another-page-open'); };
  const onServiceWorker = () => { faults.add('service-worker-opened'); };
  if (context.pages().length > 1) onPage();
  context.on('page', onPage);
  context.on('serviceworker', onServiceWorker);
  page.on('request', onRequest);

  const cdp = await context.newCDPSession(page).catch(() => null);
  if (!cdp) faults.add('not-started');
  else {
    try {
      const raw = cdp as unknown as { send: Send; on(event: string, handler: (params: Record<string, unknown>) => void): void };
      const lost = () => { if (!stopping) faults.add('record-lost'); };
      raw.on('Inspector.detached', lost);
      raw.on('close', lost);
      send = raw.send.bind(cdp) as Send;
      const watch = watchTargets(send, onMessage, (fault) => {
        if (stopping) return;
        faults.add(fault === 'worker_not_watched' ? 'worker-not-watched' : 'unwatched-target');
        // The take matters more than this proof: letting go releases a worker still waiting to be watched.
        if (fault === 'worker_not_watched') void cdp.detach().catch(() => undefined);
      }, { toleratesEnded: true, onWorkerCache: options.httpCache === 'disabled' ? (by, state) => { workerCache.set(by, state); } : undefined });
      for (const method of EVENTS) raw.on(method, (params) => { watch({ method, params }); });
      await send('Network.enable');
      if (options.httpCache === 'disabled') {
        cacheSetByWitness = await send('Network.setCacheDisabled', { cacheDisabled: true }).then(() => true, () => false);
        if (!cacheSetByWitness) faults.add('cache-mode-not-set');
      }
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
    } catch { faults.add('not-started'); }
  }

  /** A request of our own from the page and from a worker, read back from the record with its bytes. */
  const proveLive = async () => {
    appWorkers ??= workersSeen;
    probe = `reuse-${Date.now().toString(36)}`;
    await page.evaluate(async (mark) => {
      const url = `${location.origin}/favicon.ico?v=${mark}`;
      await fetch(`${url}-page`, { cache: 'no-store' }).catch(() => undefined);
      // Asked again until one is on record: Playwright lets a worker run at once, so its first request can come before the watch.
      const source = `const ask = () => fetch(${JSON.stringify(`${url}-worker`)}, { cache: 'no-store' }).then((r) => r.arrayBuffer()).catch(() => 0); (async () => { for (let i = 0; i < 4; i += 1) { await ask(); await new Promise((r) => setTimeout(r, 150)); } postMessage(1); })();`;
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      await new Promise<void>((done) => { worker.onmessage = () => done(); worker.onerror = () => done(); setTimeout(done, 5_000); });
      // Left running until the page goes: ending it at once could drop the last events of its own request.
    }, probe).catch(() => undefined);
    const seen = () => (['page', 'worker'] as const).every((from) => rows.some((r) => r.url.endsWith(`${probe}-${from}`) && r.finished && r.bytes > 0 && (from === 'page') === (r.by === 1)));
    const settled = () => seen() && rows.every((r) => r.ended);
    for (const end = Date.now() + SETTLE_MS; !settled() && Date.now() < end;) await new Promise((r) => { setTimeout(r, 50); });
    if (!seen()) faults.add('record-not-live');
  };

  const transfersNow = () => rows.flatMap(({ family, phase: started, weights, status, bytes, finished, again, atSwitch, by }): ModelTransfer[] => family === null ? []
    : [{ family, phase: started, weights, status, bytes, finished, again, from: by === 1 ? 'page' : 'worker', ...(atSwitch === undefined ? {} : { acrossSwitch: { bytes: bytes - atSwitch, again } }) }]);
  let proven = false;
  /** The record so far, after the live probe has been read back once (its fault, if any, is in `faults`). */
  const observed = async () => {
    if (!proven && !faults.has('not-started')) { proven = true; await proveLive(); }
    // A model request the browser made that this record never announced: its bytes are unknown, so nothing here is proof.
    // Sam, Dec 24 (4): judged within each phase, before the switch and after it, so a row in one phase never stands in for the other.
    const count = (list: ReadonlyArray<{ url: string; phase: Row['phase'] }>, url: string, phase: Row['phase']) =>
      list.filter((r) => r.url === url && r.phase === phase).length;
    if (playwrightSaw.some(({ url, phase: when }) => count(rows, url, when) < count(playwrightSaw, url, when))) faults.add('model-request-not-recorded');
    // Workers were there and model files were fetched, yet no model request is on record from any worker: the worker watch is not shown.
    // Sam, Dec 24 (0034, 5b): model traffic is known from EITHER record (Playwright's listener, or the CDP record's page rows), so a
    // broken Playwright listener cannot hide a page-only record while app workers are attached.
    const modelRows = rows.filter((r) => r.family !== null);
    const fromWorkers = modelRows.filter((r) => r.by !== 1).length;
    if ((appWorkers ?? workersSeen) > 0 && playwrightSaw.length + modelRows.length > 0 && fromWorkers === 0) faults.add('worker-requests-not-covered');
    // The CDP record saw model requests and Playwright saw none: the listener every request is checked against is not working.
    if (modelRows.length > 0 && playwrightSaw.length === 0) faults.add('playwright-saw-no-model-request');
    return { transfers: transfersNow(), switches: [...switches], faults: [...faults] };
  };

  return {
    /** The model transfers seen so far, as they stand now (no probe): for a wait that can stop once a verdict is decided. */
    snapshot: transfersNow,
    /** Whether the HTTP cache was off while it watched, and who turned it off (read once, on demand; never throws). */
    async httpCache(): Promise<HttpCacheMode> {
      // Browser-wide proof first: the launch line covers the page and every worker alike.
      // Bounded: a browser that never answers is a line not read.
      const line = send ? await answerWithin(send('Browser.getBrowserCommandLine'), options.cdpReadMs ?? CDP_READ_MS) as { arguments?: unknown } | null : null;
      const args = Array.isArray(line?.arguments) ? (line!.arguments as unknown[]).filter((a): a is string => typeof a === 'string') : null;
      if (args?.some((a) => CACHE_OFF_SWITCHES.test(a))) return { disabled: true, by: 'launch' };
      // The page's ACK covers the page alone: at least one worker must have confirmed its own, and none may be in doubt.
      if (cacheSetByWitness) return cacheIn('acked') > 0 && cacheIn('asked', 'refused') + beforeAnswer === 0 ? { disabled: true, by: 'witness' } : { disabled: null, by: 'page-only' };
      if (!args) return { disabled: null, by: 'unread' };
      return { disabled: false, by: 'none' };
    },
    /** Per watched worker, whether it confirmed Network.setCacheDisabled (evidence only; `httpCache` is the verdict's input). */
    workerCacheCounts: () => ({ watched: workerCache.size, acked: cacheIn('acked'), refused: cacheIn('refused'), ended: cacheIn('ended'), beforeAnswer }),
    /** Model requests by phase, evidence only: what Playwright saw, what is on record, and of the files workers fetched, how many Playwright saw. */
    requestCounts: (): ModelRequestCoverage => {
      const by = (list: ReadonlyArray<{ phase: Row['phase'] }>) => ({ first: list.filter((r) => r.phase === 'first').length, reuse: list.filter((r) => r.phase === 'reuse').length });
      const model = rows.filter((r) => r.family !== null), workers = model.filter((r) => r.by !== 1), files = new Set(workers.map((r) => r.url));
      return { playwright: by(playwrightSaw), recorded: by(model), recordedFromPage: by(model.filter((r) => r.by === 1)), recordedFromWorkers: by(workers),
        playwrightWorkerFiles: by(playwrightSaw.filter((r) => files.has(r.url))), workersAttached: appWorkers ?? workersSeen };
    },
    /** The watch's faults so far (no probe): for a judge that reads the bytes without the end-of-record check. */
    faultsNow: (): WitnessFault[] => [...faults],
    observed,
    /** Both models have loaded: model bytes from here on are a second download. */
    startReuse() {
      phase = 'reuse';
      for (const row of rows) if (!row.ended) row.atSwitch = row.bytes;
    },
    switched(product: ProductSwitch['product'], ready: boolean) { if (phase === 'reuse') switches.push({ product, ready }); },
    async result(): Promise<ModelReuseResult> {
      const seen = await observed();
      return judgeModelReuse(seen.transfers, seen.switches, seen.faults);
    },
    async stop() { stopping = true; context.off('page', onPage); context.off('serviceworker', onServiceWorker); page.off('request', onRequest); await cdp?.detach().catch(() => undefined); },
  };
}

const json = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../frontend/src/${path}`, import.meta.url)), 'utf8')) as Record<string, unknown>;

/** Where the two on-device models this build ships are served from, read from the same pins the app loads (Node only). */
export function shippedModelSite(origin: string): ModelSite {
    const candidate = CANDIDATES[json('config/private-stt.config.json').candidate as keyof typeof CANDIDATES];
    const speechRoot = candidate?.assets.servedFrom;
    const meaningRoot = json('services/objective/meaning/meaningAssetPins.json').servedFrom;
    if (!speechRoot?.startsWith('/models/') || typeof meaningRoot !== 'string' || !meaningRoot.startsWith('/models/')) throw new Error('MODEL_SITE_NOT_SELF_HOSTED');
    return { origin, speechRoot, meaningRoot };
}
