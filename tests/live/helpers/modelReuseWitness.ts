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
 *   - every model request Playwright itself saw must be on the record in the same phase (before or after the switch), or be settled
 *     by Playwright's own record and the browser's own cache word for it (unrecorded(): bytes FAIL, no proof of a kept copy holds), and with app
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
  /** snapshotAt only: the body this request handed to whoever asked. For a judge that knows the file's reviewed size. */
  body?: TransferBody;
  /** This file had already arrived once when it was asked for. */
  again?: boolean;
  /** Started before the switch and not over by then: the bytes it brought afterwards, and whether that file had already arrived once. */
  acrossSwitch?: { bytes: number; again: boolean };
  /** Who asked: the page's own document (e.g. a fetch from the window) or one of its workers. Classification never depends on it. */
  from?: 'page' | 'worker';
  /**
   * Review, 25 Dec: the browser sent more than one request under this id (a redirect hop, or another target), so no status the
   * record holds for it is known to be its own (status null). Proven weights (WEIGHTS_MIN_BYTES or more) still arrived;
   * fewer bytes are genuinely unread, never reuse.
   */
  statusAmbiguous?: true;
  /** An earlier request for this file is ambiguous and below the weights bound, so whether the file had arrived is not known. */
  againUnknown?: true };
/**
 * `delivered`: decoded body bytes the browser had handed over by then (dataReceived.dataLength); `deliveredEnd`: by the end of the
 * record. `from`: what the whole record proves about the request. `network`: its own 200, bytes over the network, no kept copy;
 * `kept`: a kept copy answered (from the cache, a 304, or no network bytes at all); `refused`: another status; `unread`: not known
 * to be its own (an id the browser sent twice) or no status. `timed`: every byte event so far was placed by the browser's own time;
 * false: at least one only by when its message arrived here.
 */
export type TransferBody = { url: string; delivered: number; deliveredEnd: number; from: 'network' | 'kept' | 'refused' | 'unread'; timed: boolean };
export type ProductSwitch = { product: 'open-mic' | 'focus-points'; ready: boolean };
export type WitnessFault = 'not-started' | 'worker-not-watched' | 'unwatched-target' | 'record-lost' | 'another-page-open' | 'service-worker-opened' | 'record-not-live'
  /** The watch was asked to disable the HTTP cache and the browser did not confirm it. */
  | 'cache-mode-not-set' | 'model-request-not-recorded'
  /** Sam, Dec 24 (4): app workers were attached and the browser fetched model files, yet the record holds no model request from any worker. */
  | 'worker-requests-not-covered'
  /** Sam, Dec 24 (0034, 5b): the CDP record holds model requests, yet Playwright's own listener saw none (that listener is broken). */
  | 'playwright-saw-no-model-request';
/** Nightly 51690450753: in normal mode the probe did not show the HTTP cache on (see HttpCacheMode), so nothing here is normal-cache proof. */
export type CacheHold = 'http-cache-not-proven' | 'runtime-again-cache-mode-unread';
/**
 * Whether the browser's HTTP cache was off while it watched (Sam, Dec 24 ruling 1: ORT runtime bytes are diagnostic only when the
 * observer explicitly disables the HTTP cache). Sam, Dec 24 (F9 cache): a Network.setCacheDisabled ACK from the page target covers
 * the page alone, never its workers, so:
 *   - the browser's command line is diagnostic only (launchCacheFlags): measured in Chromium (review, 25 Dec), neither
 *     --disable-cache nor --disk-cache-size=0 stopped a kept copy from answering, so neither flag proves the cache off;
 *   - `witness`: this watch sent Network.setCacheDisabled to the page AND to every worker it watched (nested ones through their
 *     parent), and each of them confirmed it with its own reply;
 *   - `page-only`: the page confirmed it, but at least one watched worker did not (refused, no reply yet, or not reachable), so a
 *     worker's cache mode is not known (`disabled` null; only the page's own requests are covered);
 *   - `none`: asked to turn it off and refused (cache-mode-not-set holds); `unread`: the watch never started (null: not known);
 *   - `probe-contradicts-off` (`disabled: null`): every ACK came, yet the cacheable repeat was answered by the kept copy: HOLD;
 *   - explicit-off needs the ACKs of the app's own workers (fixed before the probe; the probe's worker never counts), nothing
 *     asked before its ACK, and both repeats whole again; an unread or ambiguous repeat is `unproven` (HOLD).
 */
export type HttpCacheMode = { disabled: boolean | null; by: 'witness' | 'page-only' | 'none' | 'unread' | 'probe' | 'probe-refetched' | 'unproven' | 'probe-contradicts-off' };
/**
 * Nightly 51690450753 (J3.a): a Playwright route turns the browser's HTTP cache off for the routed page and its workers, and
 * neither the launch line nor this watch's own setting shows it. So in normal mode the cache is never assumed: the live probe
 * also asks the page and a worker for one small file of the app's own origin twice (the default cache mode), and the cache is
 * on only when both repeats were answered by the kept copy: a true 304 as the browser reports it in responseReceivedExtraInfo
 * (measured in Chromium: responseReceived says 200 for it, and loadingFinished counts only its headers). A status the browser did
 * not report there, or reported for two requests at once, proves nothing:
 *   - `probe` (`disabled: false`): both repeats came from the kept copy; a runtime file downloaded again is a real repeat;
 *   - `probe-refetched` (`disabled: null`): a repeat came back whole; the cache is not shown on, and a whole refetch alone never
 *     shows a deliberate cache-off either;
 *   - `unproven` (`disabled: null`): the repeats were not both on record with their true statuses.
 * Only the watch's own witnessed cache-off (`witness`) makes a runtime repeat evidence; a cache not proven on holds.
 */
export type CacheRepeat = 'served' | 'refetched' | 'unread';
/** Launch-line switches read as diagnostic metadata only (launchCacheFlags): never proof of a cache on or off. */
const CACHE_OFF_SWITCHES = /^--(?:disable-cache|disk-cache-size=0)$/;
export type ModelCount = { requests: number; networkBytes: number; answeredFromCache: number };
export type ModelReuseResult = {
  verdict: 'PASS' | 'FAIL' | 'HOLD'; codes: string[]; switches: number;
  /** Seen, and no part of the verdict: kept on the row for whoever reads it. */
  notes: string[];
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
/** A time older than this when it arrives is not believed. */
const TIME_LATE_MAX_MS = 10_000;
/** Whether a time reported from the browser can be believed: a real number, not later than its arrival, and not long before it. */
export const believedAt = (at: unknown, arrived: number): at is number => typeof at === 'number' && Number.isFinite(at) && at <= arrived && arrived - at <= TIME_LATE_MAX_MS;
/** A browser clock's fraction of a millisecond, put on Date.now()'s whole ones: rounded late, and never past a prompt arrival's own. */
const wholeMs = (ms: number, arrived: number): number => (ms < arrived + 1 ? Math.min(Math.ceil(ms - 0.01), arrived) : NaN);
/** What Playwright's own watch of a finished request can say (Request.sizes). Structural: a fake may lack it. */
type SeenRequest = { url(): string; failure?(): unknown; timing?(): { startTime: number };
  sizes?(): Promise<{ responseBodySize: number; responseHeadersSize: number }>;
  response?(): Promise<{ status(): number; fromServiceWorker?(): boolean } | null> };
/** More than any answer's headers: this many network bytes are a body, whole or in part. */
const MORE_THAN_HEADERS = 16_384;
/**
 * One finished request by Playwright's own record, with the status it reports: `loaded` when a body crossed the network, whole or in
 * part; `kept` only for a true 304 with no body. A 200 with no body, too little to tell from headers, or a size that is missing or
 * negative is `unsaid`: never reuse by itself. Null: failed, another status, a service worker's, or not readable.
 */
type Answer = { said: 'loaded' | 'kept' | 'unsaid'; status: number; bytes: number };
async function answerOf(request: SeenRequest): Promise<Answer | null> {
  // A failed request's sizes are guessed from its headers, not counted.
  if (!request.sizes || !request.response || !request.failure || request.failure() !== null) return null;
  const [sizes, response] = await Promise.all([request.sizes().catch(() => null), request.response()]);
  const status = response?.status() ?? 0;
  if (!response || response.fromServiceWorker?.() || ![200, 304].includes(status)) return null;
  const body = Number(sizes?.responseBodySize ?? NaN), bytes = body + Number(sizes?.responseHeadersSize ?? NaN);
  if (bytes >= MORE_THAN_HEADERS) return { said: 'loaded', status, bytes };
  return { said: status === 304 && body === 0 ? 'kept' : 'unsaid', status, bytes: 0 };
}
/**
 * How far apart, at most, one request's start is on Playwright's record (timing().startTime) and in the browser's own timing of it
 * (fetchStart). Both are the browser's one start of that load, so a busy computer moves neither; only their wall clocks are set up apart.
 */
const SAME_START_MS = 100;
/**
 * One answer in the requester's own Resource Timing: when it was asked (wall-clock ms), the browser's transfer and body sizes, and
 * when the document or worker that holds it began, so a later document in the same page is another place.
 */
type Timing = { at: number; transfer: number; encoded: number; began: number };
/** IN THE PAGE OR A WORKER (serialised by evaluate, so self-contained). Reads what the browser recorded for one address; asks for nothing. */
const timingsOf = (url: string): Timing[] => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => e.name === url)
  .map((e) => ({ at: performance.timeOrigin + e.fetchStart, transfer: e.transferSize, encoded: e.encodedBodySize, began: performance.timeOrigin }));
/**
 * The browser's own cache word, by the Resource Timing standard: a transfer size of 0 with a body is a copy from its cache, exactly 300
 * is a copy the server confirmed (a 304), and an answer over the network is 300 plus its body. Null: none of these.
 */
function cacheWord({ transfer, encoded }: Timing): 'kept' | 'loaded' | null {
  if (!(encoded > 0)) return null;
  return transfer === 0 || transfer === 300 ? 'kept' : transfer === encoded + 300 ? 'loaded' : null;
}
/** One request's own clock pair (Network.requestWillBeSent carries both): when it was asked, and wall-clock ms minus event clock. */
type RequestClock = { askedAt: number; wallMinusEvent: number } | null;
function requestClock({ wallTime, timestamp }: Record<string, unknown>, arrived: number): RequestClock {
  if (typeof wallTime !== 'number' || typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  const askedAt = wholeMs(wallTime * 1000, arrived);
  return believedAt(askedAt, arrived) ? { askedAt, wallMinusEvent: (wallTime - timestamp) * 1000 } : null;
}
/**
 * When the browser saw an event of that request. Its message can reach this process late (a worker's comes through two sessions),
 * and a fast download can deliver several megabytes in that time. Read only from that request's own clock, never another's; a
 * time that is unreadable, after its arrival or before the request itself counts as its arrival instead.
 */
function eventAt(clock: RequestClock, { timestamp }: Record<string, unknown>, arrived: number): { at: number; own: boolean } {
  if (!clock || typeof timestamp !== 'number') return { at: arrived, own: false };
  const at = wholeMs(clock.wallMinusEvent + timestamp * 1000, arrived);
  return believedAt(at, arrived) && at >= clock.askedAt ? { at, own: true } : { at: arrived, own: false };
}
const EVENTS = ['Network.requestWillBeSent', 'Network.requestServedFromCache', 'Network.responseReceived', 'Network.responseReceivedExtraInfo', 'Network.dataReceived', 'Network.loadingFinished', 'Network.loadingFailed',
  'Target.attachedToTarget', 'Target.detachedFromTarget', 'Target.receivedMessageFromTarget'] as const;
const SETTLE_MS = 5_000;
/** How long one read of the browser itself (its command line) may take before it counts as not read. */
const CDP_READ_MS = 5_000;
/** When a file's timings are read a second time after its request finished: the browser writes the entry once the body is read. */
const TIMING_AGAIN_MS = 500;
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
/** Review, 25 Dec: an ambiguous status proves a download only by the weights bound; below it, bytes crossed but what they were is unread. */
export const provenDownload = (t: Pick<ModelTransfer, 'bytes' | 'status' | 'statusAmbiguous'>) => t.statusAmbiguous ? t.bytes >= WEIGHTS_MIN_BYTES : downloaded(t);
export const statusUnread = (t: Pick<ModelTransfer, 'bytes' | 'statusAmbiguous'>) => t.statusAmbiguous === true && t.bytes > 0 && t.bytes < WEIGHTS_MIN_BYTES;

/**
 * `cache`: the HTTP cache the watch recorded (httpCache()). Absent: judged as before (a pure caller). Given: a runtime repeat FAILs
 * only on a cache shown on (`disabled: false`); on an explicitly witnessed cache-off (`disabled: true`) it is evidence; otherwise
 * it HOLDs. A normal-mode cache the probe did not show on holds `http-cache-not-proven` whatever else happened, so an unseen
 * cache-off can never pass as normal. Speech and meaning repeats FAIL in every cache mode: both are kept outside the HTTP cache.
 */
export function judgeModelReuse(transfers: readonly ModelTransfer[], switches: readonly ProductSwitch[], faults: readonly WitnessFault[] = [], cache?: HttpCacheMode | null): ModelReuseResult {
  const count = (family: ModelFamily, phase: ModelTransfer['phase']): ModelCount => {
    const rows = transfers.filter((t) => t.family === family && t.phase === phase);
    const late = transfers.reduce((sum, t) => sum + (t.family === family ? t.acrossSwitch?.bytes ?? 0 : 0), 0);
    return { requests: rows.length, networkBytes: rows.reduce((sum, t) => sum + t.bytes, 0) + (phase === 'reuse' ? late : -late), answeredFromCache: rows.filter((t) => t.finished && !downloaded(t) && !t.statusAmbiguous).length };
  };
  const fail: string[] = [];
  const hold: string[] = [];
  const notes: string[] = [];
  for (const family of FAMILIES) {
    const again = transfers.filter((t) => t.family === family && t.phase === 'reuse');
    const across = transfers.filter((t) => t.family === family && t.acrossSwitch);
    if (again.some(provenDownload) || across.some((t) => t.acrossSwitch!.again && t.acrossSwitch!.bytes > 0 && provenDownload(t))) fail.push(`${family}-model-downloaded-again`);
    else if (again.some(statusUnread) || across.some(statusUnread)) hold.push(`${family}-status-ambiguous`);
    else if (again.some((t) => !t.finished)) hold.push(`${family}-transfer-not-finished`);
    if (across.length) hold.push(`${family}-still-loading-at-switch`);
    // Proven weights arrived whether or not the status is the row's own (an ambiguous id never hides an arrival).
    if (!transfers.some((t) => t.family === family && t.phase === 'first' && t.weights && t.finished && (t.status === 200 || t.statusAmbiguous) && t.bytes >= WEIGHTS_MIN_BYTES)) hold.push(`${family}-first-load-not-witnessed`);
  }
  const runtimeAgain = transfers.filter((t) => t.family === 'runtime' && t.phase === 'reuse' && t.again);
  const runtimeAcross = transfers.filter((t) => t.family === 'runtime' && t.acrossSwitch);
  const runtimeRepeated = runtimeAgain.some(provenDownload) || runtimeAcross.some((t) => t.acrossSwitch!.again && t.acrossSwitch!.bytes > 0 && provenDownload(t));
  // A runtime repeat whose own status, or whose earlier arrival, is unread: neither reuse nor a proven second download.
  const runtimeUnread = !runtimeRepeated && transfers.some((t) => t.family === 'runtime' && t.phase === 'reuse'
    && ((t.again && statusUnread(t)) || (t.againUnknown === true && (statusUnread(t) || provenDownload(t)))));
  if (runtimeRepeated && (cache === undefined || cache?.disabled === false)) fail.push('runtime-downloaded-again');
  else if (runtimeRepeated && cache?.disabled !== true) hold.push('runtime-again-cache-mode-unread');
  else if (runtimeUnread) hold.push('runtime-status-ambiguous');
  else if (!runtimeRepeated && runtimeAgain.some((t) => !t.finished)) hold.push('runtime-transfer-not-finished');
  if (cache !== undefined && (cache === null || ['probe-refetched', 'unproven', 'unread', 'probe-contradicts-off'].includes(cache.by))) hold.push('http-cache-not-proven');
  // PO 2026-12-26: what this row proves is that both models are ready and reused. A record of the shared runtime file that had not ended
  // at the switch says nothing against that, so alone it is a note. With runtime bytes after the switch (its own or another request's), or a status nobody could read, it still holds.
  const runtimeFetched = runtimeAcross.some((t) => statusUnread(t) || (t.acrossSwitch!.bytes > 0 && t.status !== 304)) || transfers.some((t) => t.family === 'runtime' && t.phase === 'reuse' && t.bytes > 0 && t.status !== 304);
  if (runtimeAcross.length && runtimeFetched) hold.push('runtime-still-loading-at-switch');
  else if (runtimeAcross.length) notes.push('runtime-still-loading-at-switch');
  if (transfers.some((t) => t.family === 'other' && t.phase === 'reuse')) fail.push('unknown-model-requested');
  if (transfers.some((t) => t.family === 'other' && t.acrossSwitch)) hold.push('unknown-model-still-loading-at-switch');
  if (transfers.some((t) => t.family === 'off-site')) fail.push('off-site-model-requested');
  for (const product of PRODUCTS) if (!switches.some((s) => s.product === product)) hold.push(`${product}-not-reopened`);
  if (switches.some((s) => s.ready !== true)) hold.push('switched-product-not-ready');
  hold.push(...new Set(faults));
  const verdict = fail.length ? 'FAIL' : hold.length ? 'HOLD' : 'PASS';
  return {
    verdict, codes: [...fail, ...hold], notes, switches: switches.length,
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
  type Row = Omit<ModelTransfer, 'family'> & { family: ModelFamily | null; by: number; url: string; statusReceived?: boolean; ended?: boolean; again: boolean; atSwitch?: number;
    /** Answered by the browser's own cache (Network.requestServedFromCache, or a response from the disk or memory cache). */
    fromCache?: boolean;
    /** The browser's request id (review, 25 Dec): a row whose id was sent more than once (a redirect hop, or another session) is ambiguous. */
    rid: string;
    clock: RequestClock;
    /** Decoded body bytes handed to whoever asked so far (dataReceived.dataLength). */
    delivered: number;
    /** False once a byte event had to be placed by its message's arrival. */
    timed: boolean;
    /** The ask, then the bytes in hand after each arrival, each at the browser's own time for it (`eventAt`). */
    history: Array<{ atMs: number; bytes: number; delivered: number }> };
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
  /** How many times the browser sent a request under each id, across every session and redirect hop (recorded or not). */
  const sentIds = new Map<string, number>();
  let beforeAnswer = 0;
  /** Every model request Playwright saw, by address: it turns a worker's network events on before it lets the worker run. */
  const playwrightSaw: Array<{ url: string; phase: Row['phase']; request: SeenRequest; /** The phase it finished in; absent while it runs, or when it failed. */ finishedIn?: Row['phase'] }> = [];
  /** The browser's own timings of the files a request is missing for here, each entry once however often it is read (`readTimings`). */
  const timed = new Map<string, Map<string, Timing>>();
  /** A number for the page and for each worker whose timings were read. */
  const askers = new Map<unknown, number>();
  const watchedFrom = Date.now();
  /** Requests only Playwright saw, as settled by `unrecorded`. */
  let settledByPlaywright: ModelTransfer[] = [];
  /** Files one of those brought before the switch: a later row of the same file is that file again. */
  let settledFirst: ReadonlySet<string> = new Set();
  const onRequest = (request: SeenRequest) => {
    const url = request.url();
    if (modelFamilyOf(url, site)) playwrightSaw.push({ url, phase, request });
  };
  const onRequestFinished = (request: SeenRequest) => {
    const entry = playwrightSaw.find((r) => r.request === request);
    if (!entry) return;
    entry.finishedIn = phase;
    // Not on this record: ask now, while the worker that asked is still there, and once more in case the browser's entry comes later.
    if (short(entry.url, phase) > 0) { void readTimings(entry.url); setTimeout(() => { void readTimings(entry.url); }, TIMING_AGAIN_MS).unref?.(); }
  };
  /** How many of Playwright's requests for that file and phase this record has no row for. */
  const short = (url: string, when: Row['phase']) => playwrightSaw.filter((r) => r.url === url && r.phase === when).length - rows.filter((r) => r.url === url && r.phase === when).length;
  /**
   * Reads the page's and every live worker's own timings of one file. One that cannot answer adds nothing. An entry is known by who
   * holds it, what it says and which of several equal ones there it is: read again it is the same one, but equal entries of the
   * page and a worker, of two workers, or twice in one place are different answers and stay apart.
   */
  const readTimings = async (url: string) => {
    const seen = timed.get(url) ?? new Map<string, Timing>();
    timed.set(url, seen);
    await answerWithin(Promise.all([page, ...(page.workers?.() ?? [])].map((asker) => {
      const who = askers.get(asker) ?? askers.size;
      askers.set(asker, who);
      return (asker.evaluate(timingsOf, url) as Promise<Timing[]>).then((list) => {
        const equal = new Map<string, number>();
        for (const t of list) {
          const entry = `${who} ${t.began} ${t.at} ${t.transfer} ${t.encoded}`;
          const nth = (equal.get(entry) ?? 0) + 1;
          equal.set(entry, nth);
          seen.set(`${entry} ${nth}`, t);
        }
      }).catch(() => undefined);
    })), CDP_READ_MS);
  };
  const cacheIn = (...states: WorkerCache[]) => [...workerCache.values()].filter((v) => states.includes(v)).length;
  /** Workers attached to, in either cache mode; `appWorkers` is that count when the live probe started (the probe's own worker is not the app's). */
  let workersSeen = 0;
  let appWorkers: number | null = null;
  /**
   * Review, 25 Dec (ruling A): the workers that attached while the live probe ran. The probe's own worker is one of them, so an
   * ACK from any of them never stands in for the app's; each still counts as doubt while it has not confirmed.
   */
  const probeWindowWorkers = new Set<number>();
  let probing = false;
  /**
   * Explicit-off: at least one worker attached outside the probe window (an app worker) confirmed its own cache off, no watched
   * worker is in doubt, and nothing was asked before its worker's ACK.
   */
  const appWorkersOff = () => [...workerCache].some(([id, state]) => state === 'acked' && !probeWindowWorkers.has(id))
    && cacheIn('asked', 'refused') === 0 && beforeAnswer === 0;

  /**
   * The bytes in hand after one more event. They hold every earlier event's bytes too, so they never count from before the event
   * that came last: one whose time was not believed (counted from its arrival) is not moved back by a later, earlier-dated one.
   */
  const received = (row: Row, params: Record<string, unknown>) => {
    const { at, own } = eventAt(row.clock, params, Date.now());
    row.timed &&= own;
    row.history.push({ atMs: Math.max(at, row.history[row.history.length - 1].atMs), bytes: row.bytes, delivered: row.delivered });
  };

  const onMessage = (by: number, { method, params = {} }: Message) => {
    if (method === 'Target.attachedToTarget' && (params.targetInfo as { type?: unknown } | undefined)?.type === 'worker') workersSeen += 1;
    const key = `${by} ${String(params.requestId)}`;
    if (method === 'Network.responseReceivedExtraInfo') {
      // The status really received: a 304 is reported as 200 elsewhere. The page's session announces it for its workers too, so
      // it is matched on the request id alone, and only when exactly one request holds that id. Review, 25 Dec: "one" counts
      // every request the browser sent under that id, recorded or not, in any session and across redirect hops, so an unrelated
      // request's status, or another hop's, never lands on a recorded row.
      const rid = String(params.requestId);
      if ((sentIds.get(rid) ?? 0) !== 1) return;
      const holders = [...live].filter(([held]) => held.endsWith(` ${rid}`));
      if (holders.length === 1) { holders[0][1].status = Number(params.statusCode); holders[0][1].statusReceived = true; }
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      sentIds.set(String(params.requestId), (sentIds.get(String(params.requestId)) ?? 0) + 1);
      // A redirect keeps its id: the hop before it is over, and its answer carried no model.
      const before = live.get(key);
      if (before) { before.finished = true; before.ended = true; before.status = (params.redirectResponse as { status?: number } | undefined)?.status ?? before.status; live.delete(key); }
      const url = (params.request as { url: string }).url;
      const family = modelFamilyOf(url, site);
      const isProbe = !!probe && url.includes(probe);
      if (!family && !isProbe) return;
      const arrivedAt = Date.now();
      const clock = requestClock(params, arrivedAt);
      const row: Row = { family, by, url, phase, weights: family !== null && WEIGHTS.test(new URL(url).pathname), status: null, bytes: 0, finished: false,
        again: rows.some((r) => r.url === url && r.finished && downloaded(r)), rid: String(params.requestId), clock, delivered: 0, timed: true, history: [{ atMs: clock?.askedAt ?? arrivedAt, bytes: 0, delivered: 0 }] };
      // Review, 25 Dec: a worker's model request, or its cacheable repeat, made before that worker confirmed its own cache off:
      // off is not shown for it (the probe's no-store liveness asks say nothing of the cache, so they are not counted).
      if ((family || (isProbe && url.includes(`${probe}-cache-`))) && options.httpCache === 'disabled' && askedBeforeCacheOff(by, workerCache)) beforeAnswer += 1;
      rows.push(row);
      live.set(key, row);
      return;
    }
    const row = live.get(key);
    if (!row) return;
    if (method === 'Network.requestServedFromCache') { row.fromCache = true; return; }
    if (method === 'Network.responseReceived') {
      const answer = params.response as { status?: number; fromServiceWorker?: boolean; fromDiskCache?: boolean; fromMemoryCache?: boolean };
      if (!row.statusReceived) row.status = answer.status ?? null;
      if (answer.fromDiskCache === true || answer.fromMemoryCache === true) row.fromCache = true;
      if (answer.fromServiceWorker) faults.add('service-worker-opened');
    } else if (method === 'Network.dataReceived') {
      row.bytes += Math.max(0, Number(params.encodedDataLength) || 0);
      if (typeof params.dataLength === 'number' && Number.isFinite(params.dataLength)) row.delivered += Math.max(0, params.dataLength);
      received(row, params);
    }
    else if (method === 'Network.loadingFinished') {
      row.bytes = Math.max(row.bytes, Number(params.encodedDataLength) || 0); row.finished = true; row.ended = true;
      received(row, params);
    }
    else if (method === 'Network.loadingFailed') row.ended = true; // the bytes seen so far stand; it never counts as finished
  };
  const onPage = () => { faults.add('another-page-open'); };
  const onServiceWorker = () => { faults.add('service-worker-opened'); };
  if (context.pages().length > 1) onPage();
  context.on('page', onPage);
  context.on('serviceworker', onServiceWorker);
  page.on('request', onRequest);
  page.on('requestfinished', onRequestFinished);

  /**
   * Nightly 51944661397 (J3.a): a page reload or the app ended a worker part-way through a download, and the browser reports no end
   * for that request, so it looked open for good. Only the browser's own word that this exact worker is GONE (Target.targetDestroyed on
   * a session of its own) ends its open requests; they never count as finished. A detach proves nothing: a worker nobody watches any
   * more can still be downloading (Sam, 26 Dec; measured in Chromium). Without that session no request is ended here, and the row holds.
   */
  const workerTargets = new Map<string, number>();
  const wholeBrowser = await Promise.resolve(context.browser?.()?.newBrowserCDPSession()).catch(() => null);
  if (wholeBrowser) {
    wholeBrowser.on('Target.targetDestroyed', ({ targetId }) => {
      const by = workerTargets.get(targetId);
      if (by !== undefined) for (const [key, row] of live) if (row.by === by) { row.ended = true; live.delete(key); }
    });
    await wholeBrowser.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);
  }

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
      }, { toleratesEnded: true, onWorkerWatched: (by, targetId) => { workerTargets.set(targetId, by); }, onWorkerCache: options.httpCache === 'disabled' ? (by, state) => {
        if (state === 'asked' && probing) probeWindowWorkers.add(by);
        workerCache.set(by, state);
      } : undefined });
      for (const method of EVENTS) raw.on(method, (params) => { watch({ method, params }); });
      await send('Network.enable');
      if (options.httpCache === 'disabled') {
        cacheSetByWitness = await send('Network.setCacheDisabled', { cacheDisabled: true }).then(() => true, () => false);
        if (!cacheSetByWitness) faults.add('cache-mode-not-set');
      }
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
    } catch { faults.add('not-started'); }
  }

  /**
   * Nightly 51690450753: the cacheable repeat of one requester, from its finished rows of the probe's cache file in order. The
   * first answer whole (200 with bytes, not from the cache) then a later one from the kept copy (a 304, or served from the cache):
   * `served`. The first whole, then the next whole again (200, bytes, not from the cache): `refetched`. Anything else: `unread`.
   */
  const cacheRepeatOf = (from: 'page' | 'worker'): CacheRepeat => {
    if (!probe) return 'unread';
    const asked = rows.filter((r) => r.url.endsWith(`${probe}-cache-${from}`) && (from === 'page') === (r.by === 1) && r.ended);
    // Review, 25 Dec: only the true status the browser reported (responseReceivedExtraInfo, one holder) counts either way.
    const single = (r: Row) => sentIds.get(r.rid) === 1;
    const whole = (r: Row) => single(r) && r.finished && r.statusReceived === true && r.status === 200 && r.bytes > 0 && r.fromCache !== true;
    const kept = (r: Row) => single(r) && r.finished && r.statusReceived === true && r.status === 304;
    const first = asked.findIndex(whole);
    if (first < 0) return 'unread';
    const next = asked[first + 1];
    if (!next) return 'unread';
    return kept(next) ? 'served' : whole(next) ? 'refetched' : 'unread';
  };

  /** A request of our own from the page and from a worker, read back from the record with its bytes. */
  const proveLive = async () => {
    appWorkers ??= workersSeen;
    probing = true;
    probe = `reuse-${Date.now().toString(36)}`;
    await page.evaluate(async (mark) => {
      const url = `${location.origin}/favicon.ico?v=${mark}`;
      await fetch(`${url}-page`, { cache: 'no-store' }).catch(() => undefined);
      // Nightly 51690450753: the cacheable repeat, asked in the browser's default cache mode. With the cache on, the second answer
      // is the kept copy (a 304 or the cache itself); with it off, the file comes back whole again.
      const twice = async (u: string) => { for (let i = 0; i < 2; i += 1) await fetch(u).then((r) => r.arrayBuffer()).catch(() => 0); };
      await twice(`${url}-cache-page`);
      // Asked again until one is on record: Playwright lets a worker run at once, so its first request can come before the watch.
      // The worker's cacheable repeat comes after its own probe is on record, three times, so at least two are watched in order.
      const source = `const ask = () => fetch(${JSON.stringify(`${url}-worker`)}, { cache: 'no-store' }).then((r) => r.arrayBuffer()).catch(() => 0); const keep = () => fetch(${JSON.stringify(`${url}-cache-worker`)}).then((r) => r.arrayBuffer()).catch(() => 0); (async () => { for (let i = 0; i < 4; i += 1) { await ask(); await new Promise((r) => setTimeout(r, 150)); } for (let i = 0; i < 3; i += 1) await keep(); postMessage(1); })();`;
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      await new Promise<void>((done) => { worker.onmessage = () => done(); worker.onerror = () => done(); setTimeout(done, 5_000); });
      // Left running until the page goes: ending it at once could drop the last events of its own request.
    }, probe).catch(() => undefined);
    const seen = () => (['page', 'worker'] as const).every((from) => rows.some((r) => r.url.endsWith(`${probe}-${from}`) && r.finished && r.bytes > 0 && (from === 'page') === (r.by === 1)));
    // In both modes: normal needs the kept-copy proof, explicit-off needs it absent (a kept copy contradicts the ACKs).
    const repeatsSeen = () => (['page', 'worker'] as const).every((from) => cacheRepeatOf(from) !== 'unread');
    const settled = () => seen() && rows.every((r) => r.ended);
    for (const end = Date.now() + SETTLE_MS; !(settled() && repeatsSeen()) && Date.now() < end;) await new Promise((r) => { setTimeout(r, 50); });
    probing = false;
    if (!seen()) faults.add('record-not-live');
  };

  /**
   * Review, 25 Dec: judged as the ids stand now. A status assigned while an id was unique is dropped once the browser sends that
   * id again, and whether a file had already arrived is read again from the earlier rows, so ambiguity can neither hide a proven
   * download nor qualify a repeat as reuse.
   */
  const ambiguousRow = (r: Row) => sentIds.get(r.rid) !== 1;
  const arrived = (r: Row) => r.finished && (ambiguousRow(r) ? r.bytes >= WEIGHTS_MIN_BYTES : downloaded(r));
  const bodyFrom = (row: Row): TransferBody['from'] => {
    if (ambiguousRow(row)) return 'unread';
    if (row.fromCache || row.status === 304) return 'kept';
    if (row.status === null) return 'unread';
    if (row.status !== 200) return 'refused';
    return row.finished && row.bytes <= 0 ? 'kept' : 'network';
  };
  const transfersNow = (atMs?: number) => rows.flatMap((row, i): ModelTransfer[] => {
    const { family, phase: started, weights, finished, atSwitch, by } = row;
    const had = atMs === undefined ? null : row.history.filter((h) => h.atMs <= atMs);
    if (family === null || had?.length === 0) return [];
    const bytes = had ? had.reduce((most, h) => Math.max(most, h.bytes), 0) : row.bytes;
    const earlier = rows.slice(0, i).filter((r) => r.url === row.url);
    const again = earlier.some(arrived) || (started === 'reuse' && settledFirst.has(row.url));
    const ambiguous = ambiguousRow(row);
    const againUnknown = !again && earlier.some((r) => r.finished && ambiguousRow(r) && r.bytes > 0 && r.bytes < WEIGHTS_MIN_BYTES);
    return [{ family, phase: started, weights, status: ambiguous ? null : row.status, bytes, finished, again, from: by === 1 ? 'page' : 'worker',
      ...(had ? { body: { url: row.url, delivered: had.reduce((most, h) => Math.max(most, h.delivered), 0), deliveredEnd: row.delivered, from: bodyFrom(row), timed: row.timed } } : {}),
      ...(ambiguous ? { statusAmbiguous: true as const } : {}), ...(againUnknown ? { againUnknown: true as const } : {}),
      ...(atSwitch === undefined ? {} : { acrossSwitch: { bytes: bytes - atSwitch, again } }) }];
  });
  /**
   * Nightly 51804393186 (J3.a, J3.b): a worker's first request can go out before this watch hears that worker, because Playwright
   * attaches to it too and lets it run. Playwright turned that worker's network events on first, so it holds the request. For each file
   * and phase with fewer rows than Playwright saw, how many of those requests brought a body is counted, never which one was missed:
   *   - more bodies than the rows account for: a download this record missed, added as one, whatever else is unknown;
   *   - the rest are kept copies only when each of the group's requests is told by itself: by its own true 304 with no body, or by
   *     the one browser timing that started when it did (`wordFor`), both within this watch. A timing of any other start, such as one
   *     from before this watch or of another request, proves nothing for it, and one within this watch that belongs to no request holds.
   * False when that is not so: the row then holds, as it did.
   */
  /** Of one file, each request's own browser timing: the only one that started when it did, and that started with no other request. */
  const wordFor = (url: string) => {
    const timings = [...(timed.get(url)?.values() ?? [])];
    const asked = playwrightSaw.filter((r) => r.url === url).map(({ request }) => ({ request, start: request.timing?.().startTime ?? NaN }));
    const together = (start: number, t: Timing) => Math.abs(t.at - start) <= SAME_START_MS;
    const own = new Map(asked.map(({ request, start }) => {
      if (!(start >= watchedFrom)) return [request, null]; // no start, or one before this watch
      const mine = timings.filter((t) => together(start, t)); // one from before this watch is never proof, and still makes two
      return [request, mine.length === 1 && mine[0].at >= watchedFrom && asked.filter((a) => together(a.start, mine[0])).length === 1 ? mine[0] : null];
    }));
    const stray = timings.some((t) => t.at >= watchedFrom && ![...own.values()].includes(t));
    return { own, stray };
  };
  const unrecorded = async (): Promise<boolean> => {
    const added: ModelTransfer[] = [];
    const arrivedFirst = new Set<string>();
    let settled = true;
    const groups = new Map(playwrightSaw.map(({ url, phase: when }) => [`${when} ${url}`, { url, when }]));
    for (const { url, when } of groups.values()) {
      const missing = short(url, when);
      if (missing <= 0) continue;
      const seen = playwrightSaw.filter((r) => r.url === url && r.phase === when);
      const mine = rows.filter((r) => r.url === url && r.phase === when);
      await readTimings(url);
      // One still running, failed, or over only after the switch: when its bytes came is not known.
      const answers = seen.some((r) => r.finishedIn !== when) ? null
        : (await answerWithin(Promise.all(seen.map(({ request }) => answerOf(request))), CDP_READ_MS)) as (Answer | null)[] | null;
      if (!answers || answers.some((a) => a === null) || mine.some((r) => !r.finished || ambiguousRow(r))) { settled = false; continue; }
      const { own, stray } = wordFor(url);
      const told = seen.map(({ request }, i): 'kept' | 'loaded' | null => {
        const timing = own.get(request);
        const word = timing ? cacheWord(timing) : null;
        if (answers[i]!.said === 'loaded' || word === 'loaded') return 'loaded';
        return answers[i]!.said === 'kept' ? 'kept' : word;
      });
      const loads = seen.flatMap(({ request }, i) => (told[i] === 'loaded' ? [answers[i]!.bytes || own.get(request)!.transfer] : [])).sort((a, b) => b - a);
      const more = loads.length - mine.filter(downloaded).length;
      const allTold = !stray && !told.includes(null);
      if (!allTold || more < 0 || more > missing) settled = false;
      const family = modelFamilyOf(url, site)!;
      const before = rows.some((r) => r.url === url && r.phase === 'first' && arrived(r)) || arrivedFirst.has(url);
      if (when === 'first' && loads.length > 0) arrivedFirst.add(url);
      const row = (status: number, bytes: number) => added.push({ family, phase: when, weights: WEIGHTS.test(new URL(url).pathname), status, bytes, finished: true,
        again: (when === 'reuse' && before) || loads.length > 1 });
      for (let n = 0; n < Math.min(more, missing); n += 1) row(200, loads[n]);
      if (allTold) for (let n = Math.max(0, more); n < missing; n += 1) row(answers.find((a) => a!.said !== 'loaded')?.status ?? 200, 0);
    }
    settledByPlaywright = added;
    settledFirst = arrivedFirst;
    return settled;
  };
  let proven = false;
  /** The record so far, after the live probe has been read back once (its fault, if any, is in `faults`). */
  const observed = async () => {
    if (!proven && !faults.has('not-started')) { proven = true; await proveLive(); }
    // A model request the browser made that this record never announced: its bytes are unknown, so nothing here is proof.
    // Sam, Dec 24 (4): judged within each phase, before the switch and after it, so a row in one phase never stands in for the other.
    const count = (list: ReadonlyArray<{ url: string; phase: Row['phase'] }>, url: string, phase: Row['phase']) =>
      list.filter((r) => r.url === url && r.phase === phase).length;
    if (playwrightSaw.some(({ url, phase: when }) => count(rows, url, when) < count(playwrightSaw, url, when)) && !await unrecorded()) faults.add('model-request-not-recorded');
    // Workers were there and model files were fetched, yet no model request is on record from any worker: the worker watch is not shown.
    // Sam, Dec 24 (0034, 5b): model traffic is known from EITHER record (Playwright's listener, or the CDP record's page rows), so a
    // broken Playwright listener cannot hide a page-only record while app workers are attached.
    const modelRows = rows.filter((r) => r.family !== null);
    const fromWorkers = modelRows.filter((r) => r.by !== 1).length;
    if ((appWorkers ?? workersSeen) > 0 && playwrightSaw.length + modelRows.length > 0 && fromWorkers === 0) faults.add('worker-requests-not-covered');
    // The CDP record saw model requests and Playwright saw none: the listener every request is checked against is not working.
    if (modelRows.length > 0 && playwrightSaw.length === 0) faults.add('playwright-saw-no-model-request');
    return { transfers: [...transfersNow(), ...settledByPlaywright], switches: [...switches], faults: [...faults] };
  };

  return {
    /** The model transfers seen so far, as they stand now (no probe): for a wait that can stop once a verdict is decided. */
    snapshot: transfersNow,
    /** The same transfers with the bytes the browser itself had at that moment (wall-clock ms); one not yet asked for is left out. */
    snapshotAt: (atMs: number): ModelTransfer[] => transfersNow(atMs),
    /** Whether the HTTP cache was off while it watched, and who turned it off (read once, on demand; never throws). */
    async httpCache(): Promise<HttpCacheMode> {
      // Review, 25 Dec: the launch line is never read as proof here (see launchCacheFlags); only this watch's own evidence counts.
      if (faults.has('not-started')) return { disabled: null, by: 'unread' };
      if (options.httpCache === 'disabled') {
        // Asked to turn it off and refused: nothing claims it off (cache-mode-not-set holds).
        if (!cacheSetByWitness) return { disabled: false, by: 'none' };
        // The page's ACK covers the page alone: an app worker must have confirmed its own, none may be in doubt (ruling A).
        if (!appWorkersOff()) return { disabled: null, by: 'page-only' };
      }
      if (!proven) { proven = true; await proveLive(); }
      const repeats = [cacheRepeatOf('page'), cacheRepeatOf('worker')];
      if (options.httpCache === 'disabled') {
        // Read again after the probe: an app worker's or the probe worker's repeat asked before its own ACK leaves off unshown.
        if (!appWorkersOff()) return { disabled: null, by: 'page-only' };
        // A model request not on record, or none from any worker, leaves the workers' cache mode not shown either.
        if (faults.has('model-request-not-recorded') || faults.has('worker-requests-not-covered')) return { disabled: null, by: 'page-only' };
        // Ruling B: off is shown only when both repeats came back whole. A kept copy contradicts the ACKs; anything else
        // (unread, ambiguous, a redirect) is not proof of off either.
        if (repeats.every((r) => r === 'refetched')) return { disabled: true, by: 'witness' };
        return repeats.includes('served') ? { disabled: null, by: 'probe-contradicts-off' } : { disabled: null, by: 'unproven' };
      }
      // Normal mode (nightly 51690450753): on only when the cacheable repeat showed it on, for the page and a worker alike.
      if (repeats.every((r) => r === 'served')) return { disabled: false, by: 'probe' };
      return repeats.includes('refetched') ? { disabled: null, by: 'probe-refetched' } : { disabled: null, by: 'unproven' };
    },
    /**
     * Diagnostic metadata only (review, 25 Dec): whether the browser's command line carries --disable-cache or
     * --disk-cache-size=0 (null: not read within the bound). Never an input to httpCache() or a verdict.
     */
    async launchCacheFlags(): Promise<boolean | null> {
      const line = send ? await answerWithin(send('Browser.getBrowserCommandLine'), options.cdpReadMs ?? CDP_READ_MS) as { arguments?: unknown } | null : null;
      const args = Array.isArray(line?.arguments) ? (line!.arguments as unknown[]).filter((a): a is string => typeof a === 'string') : null;
      return args ? args.some((a) => CACHE_OFF_SWITCHES.test(a)) : null;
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
    /** Per requester, what the cacheable repeat showed (evidence; httpCache() is the judge's input). */
    cacheRepeats: () => ({ page: cacheRepeatOf('page'), worker: cacheRepeatOf('worker') }),
    async result(): Promise<ModelReuseResult> {
      const seen = await observed();
      return judgeModelReuse(seen.transfers, seen.switches, seen.faults, await this.httpCache());
    },
    async stop() { stopping = true; await wholeBrowser?.detach().catch(() => undefined); context.off('page', onPage); context.off('serviceworker', onServiceWorker); page.off('request', onRequest); page.off('requestfinished', onRequestFinished); await cdp?.detach().catch(() => undefined); },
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
