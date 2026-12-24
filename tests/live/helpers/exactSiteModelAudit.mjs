/**
 * Exact-site model-loading audit for Private STT.
 *
 * The question: did this Private take load its model ONLY from our own served origin, and only files we ship?
 * zeroHuggingFaceAudit.mjs answers a weaker one (no request matched a Hugging Face pattern, and at least one
 * /models/ URL was cached): a model fetched from any other CDN, or a partial file set, passes it.
 *
 * This is an ALLOWLIST, judged per request seen by the BrowserContext (pages and their dedicated workers):
 *   - any request to a Hugging Face host is a violation, whatever it fetched;
 *   - a model-shaped request to any other host (weights, ORT runtime, tokenizer or model configs) is a violation;
 *   - on our origin, a request under /models/ or /assets/transformers-v2-ort/ must name a file we ship, carry no
 *     query string, and (when its body was read) match the shipped bytes;
 *   - cold take: every file the configured candidate requires was fetched from our origin with status 200, and the
 *     NETWORK response bytes match what we ship (`fetchedVerified`);
 *   - warm take: no /models/ file was requested, and every required file is in Cache Storage with CACHED bytes that
 *     match what we ship (`cachedVerified`). Key presence alone is never accepted.
 * Requests that are not model material are left to the R8 egress proof (privateEgressProof.ts).
 * Evidence carries closed codes, paths and hosts only: never a query string, header or body.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const EXACT_SITE_VIOLATIONS = Object.freeze([
  'unparseable-url', 'model-host-request', 'off-site-model-asset', 'model-asset-with-query', 'unshipped-same-site-model-asset',
  'shipped-file-bad-status', 'shipped-file-unreadable', 'shipped-file-bytes-differ', 'required-file-not-fetched', 'required-file-not-cached',
  'warm-take-refetched-model', 'off-site-model-in-cache', 'unshipped-model-in-cache', 'cached-file-unreadable', 'cached-file-bytes-differ',
]);

/** Hosts that exist to serve models: any request to them during a Private take fails. */
export const MODEL_HOST = /(?:^|\.)(?:huggingface\.co|hf\.co)$/i;
/** Model material by file shape, on any host. */
export const MODEL_FILE = /\.(?:onnx|ort|onnx_data|ort_data|wasm|safetensors)$|\/(?:tokenizer|tokenizer_config|config|generation_config|preprocessor_config|special_tokens_map|added_tokens|normalizer|vocab)\.json$|\/merges\.txt$|\/resolve\//i;
/** On our origin, these prefixes are model material and must name a shipped file. */
const SAME_SITE_MODEL_PREFIXES = ['/models/', '/assets/transformers-v2-ort/'];
export const TRANSFORMERS_V2_ORT_FILES = Object.freeze(['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm']);

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

const isSameSiteModelPath = (pathname) => SAME_SITE_MODEL_PREFIXES.some((p) => pathname.startsWith(p))
  || /\.(?:onnx|ort|onnx_data|ort_data|safetensors)$/i.test(pathname);

/**
 * Every model file this checkout ships, keyed by the path it is served at: frontend/public/models/** at /models/**,
 * and the four Transformers v2 ORT runtime files the build copies to /assets/transformers-v2-ort/ unchanged.
 * @param {string} repoRoot
 * @returns {Map<string, string>} served pathname -> sha256
 */
export function shippedModelInventory(repoRoot) {
  const shipped = new Map();
  const modelsRoot = join(repoRoot, 'frontend', 'public', 'models');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) shipped.set('/models/' + relative(modelsRoot, full).split(sep).join('/'), sha256Hex(readFileSync(full)));
    }
  };
  walk(modelsRoot);
  const fromFrontend = createRequire(join(repoRoot, 'frontend', 'package.json'));
  for (const name of TRANSFORMERS_V2_ORT_FILES) {
    shipped.set(`/assets/transformers-v2-ort/${name}`, sha256Hex(readFileSync(fromFrontend.resolve(`@xenova/transformers/dist/${name}`))));
  }
  return shipped;
}

/**
 * @param {object} input
 * @param {string} input.origin   the served app origin
 * @param {Map<string,string>} input.shipped  shippedModelInventory()
 * @param {readonly string[]} input.required  served pathnames the configured candidate must load
 * @param {readonly {url:string, status?:number, sha256?:string}[]} input.requests
 * @param {readonly (string | {url:string, sha256?:string})[]} [input.cachedUrls]  Cache Storage keys after the take,
 *   with the sha256 of each cached body where it was read (a bare key is never byte proof)
 * @param {'cold'|'warm'} input.mode
 */
export function auditExactSiteModelLoad({ origin, shipped, required, requests, cachedUrls = [], mode }) {
  if (mode !== 'cold' && mode !== 'warm') throw new Error('EXACT_SITE_MODE_INVALID');
  const site = new URL(origin).origin;
  const missingShip = required.filter((p) => !shipped.has(p));
  if (missingShip.length) throw new Error(`EXACT_SITE_REQUIRED_NOT_SHIPPED: ${missingShip[0]}`);
  const violations = [];
  const proven = new Set();
  let modelRequests = 0;
  let warmModelRequests = 0;

  for (const r of requests) {
    let url;
    try { url = new URL(r.url); } catch { violations.push({ code: 'unparseable-url' }); continue; }
    if (url.protocol === 'data:' || url.protocol === 'blob:') continue;
    if (MODEL_HOST.test(url.hostname)) { violations.push({ code: 'model-host-request', host: url.hostname }); continue; }
    if (url.origin !== site) {
      if (MODEL_FILE.test(url.pathname)) violations.push({ code: 'off-site-model-asset', host: url.hostname, path: url.pathname });
      continue;
    }
    if (!isSameSiteModelPath(url.pathname)) continue;
    modelRequests += 1;
    if (url.search) { violations.push({ code: 'model-asset-with-query', path: url.pathname }); continue; }
    const want = shipped.get(url.pathname);
    if (want === undefined) { violations.push({ code: 'unshipped-same-site-model-asset', path: url.pathname }); continue; }
    if (mode === 'warm' && url.pathname.startsWith('/models/')) { warmModelRequests += 1; continue; }
    if (r.status === undefined) continue; // aborted or unanswered: never proof of a load
    if (r.status !== 200 && r.status !== 304) { violations.push({ code: 'shipped-file-bad-status', path: url.pathname, status: r.status }); continue; }
    if (r.sha256 === 'unreadable') { violations.push({ code: 'shipped-file-unreadable', path: url.pathname }); continue; }
    if (r.sha256 !== undefined && r.sha256 !== want) { violations.push({ code: 'shipped-file-bytes-differ', path: url.pathname }); continue; }
    if (r.status === 200 && r.sha256 === want) proven.add(url.pathname);
  }
  if (warmModelRequests) violations.push({ code: 'warm-take-refetched-model', count: warmModelRequests });

  const cachedBytes = new Map();
  for (const entry of cachedUrls) {
    const key = typeof entry === 'string' ? entry : entry?.url;
    const sha256 = typeof entry === 'string' ? undefined : entry?.sha256;
    let url;
    try { url = new URL(key); } catch { violations.push({ code: 'unparseable-url' }); continue; }
    if (url.origin !== site) {
      if (MODEL_HOST.test(url.hostname) || MODEL_FILE.test(url.pathname)) violations.push({ code: 'off-site-model-in-cache', host: url.hostname, path: url.pathname });
      continue;
    }
    if (!isSameSiteModelPath(url.pathname)) continue;
    if (url.search || !shipped.has(url.pathname)) { violations.push({ code: 'unshipped-model-in-cache', path: url.pathname }); continue; }
    if (sha256 === 'unreadable') { violations.push({ code: 'cached-file-unreadable', path: url.pathname }); continue; }
    if (sha256 !== undefined && sha256 !== shipped.get(url.pathname)) { violations.push({ code: 'cached-file-bytes-differ', path: url.pathname }); continue; }
    if (sha256 !== undefined) cachedBytes.set(url.pathname, sha256);
  }

  const missing = required.filter((p) => (mode === 'cold' ? !proven.has(p) : !cachedBytes.has(p)));
  if (missing.length) violations.push({ code: mode === 'cold' ? 'required-file-not-fetched' : 'required-file-not-cached', count: missing.length, first: missing[0] });

  const verified = (set) => required.filter((p) => set.has(p)).sort().map((path) => ({ path, sha256: shipped.get(path) }));
  return {
    ok: violations.length === 0,
    mode,
    bytes: mode === 'cold' ? 'network-response' : 'cache-storage',
    required: required.length,
    fetchedVerified: mode === 'cold' ? verified(proven) : [],
    cachedVerified: mode === 'warm' ? verified(cachedBytes) : [],
    modelRequests,
    violations,
  };
}

/**
 * Listens on the BrowserContext, so dedicated-worker fetches are seen, and hashes 200 bodies of shipped files.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{ origin: string, shipped: Map<string,string> }} inventory
 */
export function trackExactSiteModelLoad(context, { origin, shipped }) {
  const site = new URL(origin).origin;
  const entries = new Map();
  const pending = [];
  const onRequest = (request) => { entries.set(request, { url: request.url() }); };
  const onResponse = (response) => {
    const entry = entries.get(response.request());
    if (!entry) return;
    entry.status = response.status();
    const url = new URL(response.url());
    if (url.origin === site && !url.search && shipped.has(url.pathname) && entry.status === 200) {
      pending.push(response.body().then((body) => { entry.sha256 = sha256Hex(body); }, () => { entry.sha256 = 'unreadable'; }));
    }
  };
  context.on('request', onRequest);
  context.on('response', onResponse);
  return {
    stop() { context.off('request', onRequest); context.off('response', onResponse); },
    /** @param {import('@playwright/test').Page} page */
    async audit(page, { mode, required }) {
      await Promise.all(pending);
      // Cached model bodies are hashed in the page, so warm proof is about bytes, not only keys.
      const cachedUrls = await page.evaluate(async (prefixes) => {
        if (typeof caches === 'undefined') return [];
        const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
        const out = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys()) {
            const url = new URL(request.url);
            if (url.origin !== location.origin || !prefixes.some((p) => url.pathname.startsWith(p))) { out.push({ url: request.url }); continue; }
            try {
              const response = await cache.match(request);
              out.push({ url: request.url, sha256: response ? hex(await crypto.subtle.digest('SHA-256', await response.arrayBuffer())) : 'unreadable' });
            } catch { out.push({ url: request.url, sha256: 'unreadable' }); }
          }
        }
        return out;
      }, SAME_SITE_MODEL_PREFIXES);
      return auditExactSiteModelLoad({ origin: site, shipped, required, mode, cachedUrls, requests: [...entries.values()] });
    },
  };
}

export const OFF_SITE_CONTROL_HOST = 'models.off-site.invalid';
export const OFF_SITE_CONTROL_PATHS = Object.freeze(['/page/whisper-base.en/config.json', '/worker/whisper-base.en/onnx/encoder_model_quantized.onnx']);

/**
 * Live negative control: one model-shaped fetch to an off-site host from the page and one from a dedicated worker.
 * The host is routed and fulfilled locally, so nothing leaves the runner. A tracker that is listening must report
 * both as off-site-model-asset; if it does not, the audit cannot see what it claims to see.
 * @param {import('@playwright/test').Page} page
 */
export async function runOffSiteModelControl(page) {
  const context = page.context();
  const pattern = `https://${OFF_SITE_CONTROL_HOST}/**`;
  const fulfil = (route) => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
  await context.route(pattern, fulfil);
  try {
    const [pageUrl, workerUrl] = OFF_SITE_CONTROL_PATHS.map((p) => `https://${OFF_SITE_CONTROL_HOST}${p}`);
    const outcome = await page.evaluate(async ({ pageUrl, workerUrl }) => {
      const pageOk = await fetch(pageUrl).then((r) => r.ok, () => false);
      const source = `fetch(${JSON.stringify(workerUrl)}).then(r => postMessage(r.ok), () => postMessage(false));`;
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      const workerOk = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 10_000);
        worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data === true); };
        worker.onerror = () => { clearTimeout(timer); resolve(false); };
      });
      worker.terminate();
      return { pageOk, workerOk };
    }, { pageUrl, workerUrl });
    return outcome;
  } finally {
    await context.unroute(pattern, fulfil);
  }
}
