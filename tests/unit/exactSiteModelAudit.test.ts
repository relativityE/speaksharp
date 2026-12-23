// @vitest-environment node
// Exact-site model audit: the positive case on the real shipped files, and the negative controls it must catch.
// No browser, no network: the audit is a pure function over requests and Cache Storage keys.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  OFF_SITE_CONTROL_HOST, OFF_SITE_CONTROL_PATHS, auditExactSiteModelLoad, sha256Hex, shippedModelInventory, trackExactSiteModelLoad,
} from '../live/helpers/exactSiteModelAudit.mjs';
import { CANDIDATES } from '../../frontend/src/services/transcription/candidateRegistry';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const config = JSON.parse(readFileSync(new URL('../../frontend/src/config/private-stt.config.json', import.meta.url), 'utf8')) as { candidate: keyof typeof CANDIDATES };
const candidate = CANDIDATES[config.candidate];
const servedFrom = candidate.assets.servedFrom!;
const REQUIRED = (candidate.execution as { cacheFiles: readonly string[] }).cacheFiles.map((f) => `${servedFrom}/${f}`);
const SHIPPED = shippedModelInventory(ROOT);
const ORIGIN = 'https://app.example';
const RUNTIME = '/assets/transformers-v2-ort/ort-wasm-simd.wasm';
const url = (p: string) => `${ORIGIN}${p}`;
const coldRequests = () => [
  { url: url('/session'), status: 200 },
  { url: url(RUNTIME), status: 200, sha256: SHIPPED.get(RUNTIME) },
  ...REQUIRED.map((p) => ({ url: url(p), status: 200, sha256: SHIPPED.get(p) })),
];
const warmCache = (): { url: string; sha256?: string }[] => REQUIRED.map((p) => ({ url: url(p), sha256: SHIPPED.get(p) }));
const cold = (requests: { url: string; status?: number; sha256?: string }[], cachedUrls: string[] = []) =>
  auditExactSiteModelLoad({ origin: ORIGIN, shipped: SHIPPED, required: REQUIRED, requests, cachedUrls, mode: 'cold' });
const warm = (requests: { url: string; status?: number; sha256?: string }[], cachedUrls: (string | { url: string; sha256?: string })[] = warmCache()) =>
  auditExactSiteModelLoad({ origin: ORIGIN, shipped: SHIPPED, required: REQUIRED, requests, cachedUrls, mode: 'warm' });
const codes = (r: { violations: { code: string }[] }) => r.violations.map((v) => v.code);

describe('exact-site inventory is the bytes we ship', () => {
  it('covers every pinned self-hosted file with its pinned sha256, and the configured candidate is self-hosted', () => {
    expect(candidate.assets.provenance).toBe('self_hosted');
    const pins = candidate.assets.files as { path: string; sha256: string }[];
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.map((pin) => [pin.path, SHIPPED.get(`${servedFrom}/${pin.path}`)])).toEqual(pins.map((pin) => [pin.path, pin.sha256]));
    expect(REQUIRED.filter((p) => !SHIPPED.has(p))).toEqual([]);
    expect([...SHIPPED.keys()].filter((p) => p.startsWith('/assets/transformers-v2-ort/'))).toHaveLength(4);
  });
});

describe('PASS cases', () => {
  it('cold take: every required file fetched from our origin with the shipped bytes', () => {
    const r = cold(coldRequests());
    expect(r).toMatchObject({ ok: true, violations: [], bytes: 'network-response', required: REQUIRED.length, cachedVerified: [] });
    expect(r.fetchedVerified).toEqual([...REQUIRED].sort().map((path) => ({ path, sha256: SHIPPED.get(path) })));
  });
  it('warm take: every required file in Cache Storage with the shipped bytes, the ORT runtime allowed, no /models/ request', () => {
    const r = warm([{ url: url(RUNTIME), status: 200 }]);
    expect(r).toMatchObject({ ok: true, violations: [], bytes: 'cache-storage', fetchedVerified: [] });
    expect(r.cachedVerified).toEqual([...REQUIRED].sort().map((path) => ({ path, sha256: SHIPPED.get(path) })));
  });
  it('non-model requests (app, API, telemetry) are left to the egress proof', () => {
    const r = cold([...coldRequests(), { url: 'https://project.supabase.example/rest/v1/sessions', status: 201 }, { url: 'data:,x' }]);
    expect(r.ok).toBe(true);
  });
});

describe('negative controls', () => {
  it('1: the same model file from an off-site CDN fails, though the Hugging Face pattern does not match it', () => {
    const offSite = `https://models.other-cdn.example${REQUIRED[0]}`;
    expect(/huggingface\.co|cdn-lfs|hf\.co/i.test(offSite)).toBe(false);
    expect(codes(cold([...coldRequests(), { url: offSite, status: 200 }]))).toEqual(['off-site-model-asset']);
  });
  it('2: an ORT runtime from a package CDN fails', () => {
    expect(codes(cold([...coldRequests(), { url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/ort-wasm-simd.wasm', status: 200 }])))
      .toEqual(['off-site-model-asset']);
  });
  it('3: any Hugging Face request fails, even one that is not a file', () => {
    expect(codes(cold([...coldRequests(), { url: 'https://huggingface.co/api/models/Xenova/whisper-base.en', status: 200 }])))
      .toEqual(['model-host-request']);
  });
  it('4: a model file on our own site that we do not ship fails', () => {
    expect(codes(cold([...coldRequests(), { url: url('/models/whisper-small.en/onnx/encoder_model.onnx'), status: 200 }])))
      .toEqual(['unshipped-same-site-model-asset']);
  });
  it('5: a required file whose bytes differ fails, and is not counted as loaded', () => {
    const req = coldRequests();
    req.find((r) => r.url.endsWith('encoder_model_quantized.onnx'))!.sha256 = '0'.repeat(64);
    expect(codes(cold(req))).toEqual(['shipped-file-bytes-differ', 'required-file-not-fetched']);
  });
  it('6: a cold take missing one required file fails: a partial load is not proof', () => {
    expect(codes(cold(coldRequests().filter((r) => !r.url.endsWith('/tokenizer.json'))))).toEqual(['required-file-not-fetched']);
  });
  it('7: a required request that was aborted or never answered is not proof of a load', () => {
    const req = coldRequests().map((r) => (r.url.endsWith('/config.json') ? { url: r.url } : r));
    expect(codes(cold(req))).toEqual(['required-file-not-fetched']);
  });
  it('8: a warm take that requests a model file fails, even when the request was blocked', () => {
    expect(codes(warm([{ url: url(REQUIRED[2]) }]))).toEqual(['warm-take-refetched-model']);
  });
  it('9: a warm take whose cache lacks a required file fails', () => {
    expect(codes(warm([], warmCache().slice(1)))).toEqual(['required-file-not-cached']);
  });
  it('10: an off-site model left in Cache Storage fails', () => {
    expect(codes(warm([], [...warmCache(), 'https://huggingface.co/Xenova/whisper-base.en/resolve/main/config.json'])))
      .toEqual(['off-site-model-in-cache']);
  });
  it('10b: warm cache KEYS without read bytes are not proof: key presence alone fails', () => {
    expect(codes(warm([], REQUIRED.map(url)))).toEqual(['required-file-not-cached']);
  });
  it('10c: a cached required file whose bytes differ from what we ship fails', () => {
    const cache = warmCache();
    cache[0].sha256 = '0'.repeat(64);
    expect(codes(warm([], cache))).toEqual(['cached-file-bytes-differ', 'required-file-not-cached']);
  });
  it('10d: a cached required file whose body could not be read fails', () => {
    const cache = warmCache();
    cache[3].sha256 = 'unreadable';
    expect(codes(warm([], cache))).toEqual(['cached-file-unreadable', 'required-file-not-cached']);
  });
  it('11: a model file fetched with a query string fails', () => {
    expect(codes(cold([...coldRequests(), { url: `${url(REQUIRED[1])}?download=1`, status: 200 }]))).toEqual(['model-asset-with-query']);
  });
  it('12: a shipped file answered with an error status fails', () => {
    expect(codes(cold([...coldRequests(), { url: url(REQUIRED[1]), status: 404 }]))).toEqual(['shipped-file-bad-status']);
  });
  it('13: a shipped file whose body could not be read fails with its own code', () => {
    const req = coldRequests();
    req[2].sha256 = 'unreadable';
    expect(codes(cold(req))).toEqual(['shipped-file-unreadable', 'required-file-not-fetched']);
  });
  it('the audit refuses an unknown mode and a required file we do not ship', () => {
    expect(() => auditExactSiteModelLoad({ origin: ORIGIN, shipped: SHIPPED, required: REQUIRED, requests: [], mode: 'hot' as never }))
      .toThrow('EXACT_SITE_MODE_INVALID');
    expect(() => auditExactSiteModelLoad({ origin: ORIGIN, shipped: SHIPPED, required: ['/models/missing.onnx'], requests: [], mode: 'cold' }))
      .toThrow('EXACT_SITE_REQUIRED_NOT_SHIPPED');
  });
});

describe('the Playwright adapter', () => {
  type Handler = (value: unknown) => void;
  const fakeContext = () => {
    const handlers: Record<string, Handler[]> = { request: [], response: [] };
    return {
      on: (event: string, fn: Handler) => { handlers[event].push(fn); },
      off: (event: string, fn: Handler) => { handlers[event] = handlers[event].filter((h) => h !== fn); },
      emit(href: string, status: number | null, body?: Buffer) {
        const request = { url: () => href };
        for (const fn of handlers.request) fn(request);
        if (status === null) return;
        const response = { request: () => request, url: () => href, status: () => status, body: async () => body ?? Buffer.from('') };
        for (const fn of handlers.response) fn(response);
      },
      count: () => handlers.request.length + handlers.response.length,
    };
  };
  const fakePage = (cachedUrls: { url: string; sha256?: string }[]) => ({ evaluate: async () => cachedUrls });

  it('listens on the context, hashes shipped 200 bodies, and stops listening', async () => {
    const context = fakeContext();
    const shipped = new Map(REQUIRED.map((p) => [p, sha256Hex(`bytes:${p}`)]));
    const tracker = trackExactSiteModelLoad(context as never, { origin: ORIGIN, shipped });
    expect(context.count()).toBe(2);
    for (const p of REQUIRED) context.emit(url(p), 200, Buffer.from(`bytes:${p}`));
    const pass = await tracker.audit(fakePage([]) as never, { mode: 'cold', required: REQUIRED });
    expect(pass).toMatchObject({ ok: true });
    expect(pass.fetchedVerified).toHaveLength(REQUIRED.length);
    context.emit(`https://${OFF_SITE_CONTROL_HOST}${OFF_SITE_CONTROL_PATHS[0]}`, 200);
    context.emit(`https://${OFF_SITE_CONTROL_HOST}${OFF_SITE_CONTROL_PATHS[1]}`, 200);
    const control = await tracker.audit(fakePage([]) as never, { mode: 'cold', required: REQUIRED });
    expect(control.violations.map((v) => v.path).sort()).toEqual([...OFF_SITE_CONTROL_PATHS].sort());
    expect(codes(control)).toEqual(['off-site-model-asset', 'off-site-model-asset']);
    tracker.stop();
    expect(context.count()).toBe(0);
  });

  it('the off-site control paths are model-shaped, so a working audit must report both', () => {
    const r = cold([...coldRequests(), ...OFF_SITE_CONTROL_PATHS.map((p) => ({ url: `https://${OFF_SITE_CONTROL_HOST}${p}`, status: 200 }))]);
    expect(codes(r)).toEqual(['off-site-model-asset', 'off-site-model-asset']);
  });

  it('a wrong body from our own origin is caught through the adapter', async () => {
    const context = fakeContext();
    const shipped = new Map(REQUIRED.map((p) => [p, sha256Hex(`bytes:${p}`)]));
    const tracker = trackExactSiteModelLoad(context as never, { origin: ORIGIN, shipped });
    for (const p of REQUIRED) context.emit(url(p), 200, Buffer.from(p === REQUIRED[0] ? 'tampered' : `bytes:${p}`));
    const r = await tracker.audit(fakePage([]) as never, { mode: 'cold', required: REQUIRED });
    expect(codes(r)).toEqual(['shipped-file-bytes-differ', 'required-file-not-fetched']);
  });
});
