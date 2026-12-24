import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { CANDIDATES } from '../../../frontend/src/services/transcription/candidateRegistry';
import { MODEL_FILE, MODEL_HOST } from './exactSiteModelAudit.mjs';
import { watchTargets, type Message, type Send } from './privateEgressProof';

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
  acrossSwitch?: { bytes: number; again: boolean } };
export type ProductSwitch = { product: 'open-mic' | 'focus-points'; ready: boolean };
export type WitnessFault = 'not-started' | 'worker-not-watched' | 'unwatched-target' | 'record-lost' | 'another-page-open' | 'service-worker-opened' | 'record-not-live';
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
  'Target.attachedToTarget', 'Target.receivedMessageFromTarget'] as const;
const SETTLE_MS = 5_000;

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

/** Watches the page and its workers from now on. Never throws: a watch that could not start is held, not a failed journey. */
export async function trackModelReuse(page: Page, site: ModelSite) {
  type Row = Omit<ModelTransfer, 'family'> & { family: ModelFamily | null; by: number; url: string; statusReceived?: boolean; ended?: boolean; again: boolean; atSwitch?: number };
  const rows: Row[] = [];
  const live = new Map<string, Row>();
  const switches: ProductSwitch[] = [];
  const faults = new Set<WitnessFault>();
  const context = page.context();
  let phase: ModelTransfer['phase'] = 'first';
  let stopping = false;
  let probe = '';

  const onMessage = (by: number, { method, params = {} }: Message) => {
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

  const cdp = await context.newCDPSession(page).catch(() => null);
  if (!cdp) faults.add('not-started');
  else {
    try {
      const raw = cdp as unknown as { send: Send; on(event: string, handler: (params: Record<string, unknown>) => void): void };
      const lost = () => { if (!stopping) faults.add('record-lost'); };
      raw.on('Inspector.detached', lost);
      raw.on('close', lost);
      const send = raw.send.bind(cdp) as Send;
      const watch = watchTargets(send, onMessage, (fault) => {
        if (stopping) return;
        faults.add(fault === 'worker_not_watched' ? 'worker-not-watched' : 'unwatched-target');
        // The take matters more than this proof: letting go releases a worker still waiting to be watched.
        if (fault === 'worker_not_watched') void cdp.detach().catch(() => undefined);
      });
      for (const method of EVENTS) raw.on(method, (params) => { watch({ method, params }); });
      await send('Network.enable');
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
    } catch { faults.add('not-started'); }
  }

  /** A request of our own from the page and from a worker, read back from the record with its bytes. */
  const proveLive = async () => {
    probe = `reuse-${Date.now().toString(36)}`;
    await page.evaluate(async (mark) => {
      const url = `${location.origin}/favicon.ico?v=${mark}`;
      await fetch(`${url}-page`, { cache: 'no-store' }).catch(() => undefined);
      const source = `fetch(${JSON.stringify(`${url}-worker`)}, { cache: 'no-store' }).then((r) => r.arrayBuffer()).finally(() => postMessage(1));`;
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      await new Promise<void>((done) => { worker.onmessage = () => done(); worker.onerror = () => done(); setTimeout(done, 5_000); });
      // Left running until the page goes: ending it at once could drop the last events of its own request.
    }, probe).catch(() => undefined);
    const seen = () => (['page', 'worker'] as const).every((from) => rows.some((r) => r.url.endsWith(`${probe}-${from}`) && r.finished && r.bytes > 0 && (from === 'page') === (r.by === 1)));
    const settled = () => seen() && rows.every((r) => r.ended);
    for (const end = Date.now() + SETTLE_MS; !settled() && Date.now() < end;) await new Promise((r) => { setTimeout(r, 50); });
    if (!seen()) faults.add('record-not-live');
  };

  return {
    /** Both models have loaded: model bytes from here on are a second download. */
    startReuse() {
      phase = 'reuse';
      for (const row of rows) if (!row.ended) row.atSwitch = row.bytes;
    },
    switched(product: ProductSwitch['product'], ready: boolean) { if (phase === 'reuse') switches.push({ product, ready }); },
    async result(): Promise<ModelReuseResult> {
      if (!faults.has('not-started')) await proveLive();
      const seen = rows.flatMap(({ family, phase: started, weights, status, bytes, finished, again, atSwitch }): ModelTransfer[] => family === null ? []
        : [{ family, phase: started, weights, status, bytes, finished, again, ...(atSwitch === undefined ? {} : { acrossSwitch: { bytes: bytes - atSwitch, again } }) }]);
      return judgeModelReuse(seen, switches, [...faults]);
    },
    async stop() { stopping = true; context.off('page', onPage); context.off('serviceworker', onServiceWorker); await cdp?.detach().catch(() => undefined); },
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
