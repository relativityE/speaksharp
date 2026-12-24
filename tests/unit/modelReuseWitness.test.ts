// @vitest-environment node
// Finding #9: switching products must not download either on-device model again. The judge and the listener, with every
// way the proof could be blind held rather than passed.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { judgeModelReuse, modelFamilyOf, askedBeforeCacheOff, trackModelReuse, type ModelTransfer, shippedModelSite } from '../live/helpers/modelReuseWitness';
import { watchTargets } from '../live/helpers/privateEgressProof';
import { auditExactSiteModelLoad } from '../live/helpers/exactSiteModelAudit.mjs';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import pins from '../../frontend/src/services/objective/meaning/meaningAssetPins.json';
import { CANDIDATES } from '../../frontend/src/services/transcription/candidateRegistry';
import sttConfig from '../../frontend/src/config/private-stt.config.json';

const SITE = {
    origin: 'https://app.example',
    speechRoot: CANDIDATES[sttConfig.candidate as keyof typeof CANDIDATES].assets.servedFrom!,
    meaningRoot: pins.servedFrom,
};
const at = (path: string) => SITE.origin + path;
const MB = 40_000_000;
const loaded = (family: ModelTransfer['family'], extra: Partial<ModelTransfer> = {}): ModelTransfer =>
    ({ family, phase: 'first', weights: true, status: 200, bytes: MB, finished: true, ...extra });
const FIRST = [loaded('speech'), loaded('meaning')];
const SWITCHES = [{ product: 'open-mic' as const, ready: true }, { product: 'focus-points' as const, ready: true }];
const NONE = { requests: 0, networkBytes: 0, answeredFromCache: 0 };

describe('which model a request belongs to', () => {
    it('uses the shipped locations of the configured speech model and the meaning model, and calls the same files anywhere else off-site', () => {
        expect(SITE.speechRoot).not.toBe(SITE.meaningRoot);
        expect(modelFamilyOf(at(`${SITE.speechRoot}/config.json`), SITE)).toBe('speech');
        expect(modelFamilyOf(at(`${SITE.meaningRoot}/onnx/model_quantized.onnx`), SITE)).toBe('meaning');
        expect(modelFamilyOf(at('/models/something-else/config.json'), SITE)).toBe('other');
        expect(modelFamilyOf(at(`${SITE.speechRoot}-large/config.json`), SITE)).toBe('other');
        expect(modelFamilyOf(at('/session'), SITE)).toBeNull();
        expect(modelFamilyOf(at('/assets/transformers-v2-ort/ort-wasm-simd.wasm'), SITE)).toBe('runtime');
        expect(modelFamilyOf(at('/elsewhere/on-this-site.onnx'), SITE)).toBe('other');
        expect(modelFamilyOf(at('/assets/index-abc.js'), SITE)).toBeNull();
        for (const other of [`https://elsewhere.example${SITE.speechRoot}/onnx/encoder_model.onnx`, 'https://huggingface.co/anything', 'https://cdn.example/x/tokenizer.json']) expect(modelFamilyOf(other, SITE)).toBe('off-site');
        expect(modelFamilyOf('https://elsewhere.example/page.js', SITE)).toBeNull();
        expect(modelFamilyOf('blob:https://app.example/1', SITE)).toBeNull();
        expect(modelFamilyOf('not a url', SITE)).toBeNull();
    });
});

describe('the same files the release audit counts as model requests', () => {
    it.each([`${SITE.speechRoot}/onnx/encoder_model_quantized.onnx`, `${SITE.meaningRoot}/onnx/model_quantized.onnx`, '/assets/transformers-v2-ort/ort-wasm-simd.wasm',
        '/models/tokenizer.json', '/assets/index-abc.js', '/favicon.ico', '/progress'])('%s', (path) => {
        const { modelRequests } = auditExactSiteModelLoad({ origin: SITE.origin, shipped: new Map(), required: [], requests: [{ url: at(path) }], mode: 'cold' } as never) as { modelRequests: number };
        expect(modelFamilyOf(at(path), SITE) !== null).toBe(modelRequests === 1);
    });
});

describe('the runtime both models run on', () => {
    const runtime = (extra: Partial<ModelTransfer> = {}) => loaded('runtime', { weights: false, bytes: 9_000_000, ...extra });
    it.each([200, 206])('negative control: a runtime file already here that downloads again after a switch fails (status %i)', (status) => {
        const r = judgeModelReuse([...FIRST, runtime(), runtime({ phase: 'reuse', again: true, status })], SWITCHES);
        expect(r).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
        expect(r.evidence.runtime.reuse).toEqual({ requests: 1, networkBytes: 9_000_000, answeredFromCache: 0 });
    });
    it('a cache answer, a 304 and a runtime file first needed after the switch are not a second download', () => {
        for (const later of [{ again: true, bytes: 0 }, { again: true, status: 304, bytes: 200 }, { again: false }]) {
            expect(judgeModelReuse([...FIRST, runtime(), runtime({ phase: 'reuse', ...later })], SWITCHES)).toMatchObject({ verdict: 'PASS', codes: [] });
        }
    });
    it('holds when the end of a repeated runtime request was never seen', () => {
        expect(judgeModelReuse([...FIRST, runtime(), runtime({ phase: 'reuse', again: true, bytes: 0, finished: false })], SWITCHES)).toMatchObject({ verdict: 'HOLD', codes: ['runtime-transfer-not-finished'] });
    });
});

describe('judging reuse', () => {
    it('passes only when both models were seen arriving once and no model bytes followed a switch', () => {
        const first = { requests: 1, networkBytes: MB, answeredFromCache: 0 };
        expect(judgeModelReuse(FIRST, SWITCHES)).toEqual({ verdict: 'PASS', codes: [], switches: 2, evidence: { speech: { first, reuse: NONE }, meaning: { first, reuse: NONE }, runtime: { first: NONE, reuse: NONE } } });
    });
    it('a request answered from the cache is reuse: it passes, with zero network bytes, and is counted', () => {
        const r = judgeModelReuse([...FIRST, loaded('speech', { phase: 'reuse', bytes: 0 }), loaded('meaning', { phase: 'reuse', bytes: 0 })], SWITCHES);
        expect(r.verdict).toBe('PASS');
        expect(r.evidence.speech.reuse).toEqual({ requests: 1, networkBytes: 0, answeredFromCache: 1 });
    });
    it('a 304 confirms the kept copy, so it is reuse although its headers crossed the network', () => {
        expect(judgeModelReuse([...FIRST, loaded('speech', { phase: 'reuse', status: 304, bytes: 210 })], SWITCHES).verdict).toBe('PASS');
    });
    it.each(['speech', 'meaning'] as const)('fails and names the %s model alone when only its bytes arrive again, finished or not', (family) => {
        const other = family === 'speech' ? 'meaning' : 'speech';
        for (const extra of [{ bytes: 5 }, { bytes: 900, finished: false }, { bytes: 300, weights: false }]) {
            const r = judgeModelReuse([...FIRST, loaded(family, { phase: 'reuse', ...extra })], SWITCHES);
            expect(r).toMatchObject({ verdict: 'FAIL', codes: [`${family}-model-downloaded-again`] });
            expect(r.evidence[other].reuse).toEqual(NONE);
        }
    });
    it('fails on a model file it does not know after a switch, and on any model file from another site at any time', () => {
        expect(judgeModelReuse([...FIRST, loaded('other', { phase: 'reuse', bytes: 0 })], SWITCHES)).toMatchObject({ verdict: 'FAIL', codes: ['unknown-model-requested'] });
        for (const phase of ['first', 'reuse'] as const) expect(judgeModelReuse([...FIRST, loaded('off-site', { phase, bytes: 0, finished: false })], SWITCHES)).toMatchObject({ verdict: 'FAIL', codes: ['off-site-model-requested'] });
    });
    it.each([
        ['the meaning model never seen arriving', [loaded('speech')], SWITCHES, ['meaning-first-load-not-witnessed']],
        ['only a small file seen, not the weights', [loaded('speech', { weights: false }), loaded('meaning')], SWITCHES, ['speech-first-load-not-witnessed']],
        ['a first load answered from the cache', [loaded('speech', { bytes: 0 }), loaded('meaning')], SWITCHES, ['speech-first-load-not-witnessed']],
        ['a first load of headers only', [loaded('speech', { bytes: 400 }), loaded('meaning')], SWITCHES, ['speech-first-load-not-witnessed']],
        ['a first load that did not succeed', [loaded('speech', { status: 503 }), loaded('meaning')], SWITCHES, ['speech-first-load-not-witnessed']],
        ['a first load that never finished', [loaded('speech', { finished: false }), loaded('meaning')], SWITCHES, ['speech-first-load-not-witnessed']],
        ['a second transfer whose end was never seen', [...FIRST, loaded('speech', { phase: 'reuse', bytes: 0, finished: false })], SWITCHES, ['speech-transfer-not-finished']],
        ['no return to Open Mic', FIRST, [SWITCHES[1]], ['open-mic-not-reopened']],
        ['a product that never became ready', FIRST, [SWITCHES[0], { product: 'focus-points' as const, ready: false }], ['switched-product-not-ready']],
    ])('holds, never passes, on %s', (_name, transfers, switches, codes) => {
        expect(judgeModelReuse(transfers, switches)).toMatchObject({ verdict: 'HOLD', codes });
    });
    it('holds on a model file it does not know that was still loading at the switch', () => {
        expect(judgeModelReuse([...FIRST, loaded('other', { acrossSwitch: { bytes: 0, again: false } })], SWITCHES)).toMatchObject({ verdict: 'HOLD', codes: ['unknown-model-still-loading-at-switch'] });
    });
    it('holds on every fault of the watch, and a fault never hides a failure', () => {
        for (const fault of ['not-started', 'worker-not-watched', 'unwatched-target', 'record-lost', 'another-page-open', 'service-worker-opened', 'record-not-live', 'model-request-not-recorded'] as const) {
            expect(judgeModelReuse(FIRST, SWITCHES, [fault])).toMatchObject({ verdict: 'HOLD', codes: [fault] });
            expect(judgeModelReuse([...FIRST, loaded('speech', { phase: 'reuse' })], SWITCHES, [fault]).verdict).toBe('FAIL');
        }
    });
});

/** A browser that announces what the page and one worker fetch, the way DevTools does: a worker's messages arrive wrapped. */
function browser({ probes = ['page', 'worker'] as readonly string[], worker = 'answers' as 'answers' | 'refuses' | 'silent', attach = true, pages = 1,
    commandLine = undefined as string[] | 'refuses' | 'hangs' | undefined, cacheOff = 'answers' as 'answers' | 'refuses',
    /** How the worker answers its own Network.setCacheDisabled: its reply, a refusal, or none. */
    workerCacheOff = 'answers' as 'answers' | 'refuses' | 'silent',
    /**
     * Playwright's own listener: `sees` reports every request the page and its workers make, as Playwright does (0034: the CDP
     * record is checked against it); `broken` reports none.
     */
    listener = 'sees' as 'sees' | 'broken' } = {}) {
    const cdp = new EventEmitter() as EventEmitter & { send: (m: string, p?: Record<string, unknown>) => Promise<unknown>; detach: () => Promise<void> };
    const detach = vi.fn(async () => undefined);
    const sent: string[] = [];
    let id = 0;
    const wrapped = (message: object) => cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify(message) });
    cdp.detach = detach;
    cdp.send = async (method, params) => {
        if (method === 'Browser.getBrowserCommandLine') {
            sent.push(method);
            if (commandLine === 'refuses') throw new Error('not allowed');
            if (commandLine === 'hangs') return new Promise(() => undefined);
            return commandLine ? { arguments: commandLine } : undefined;
        }
        if (method === 'Network.setCacheDisabled') {
            sent.push(`${method} ${JSON.stringify(params)}`);
            if (cacheOff === 'refuses') throw new Error('refused');
            return {};
        }
        if (method !== 'Target.sendMessageToTarget') { sent.push(method); return undefined; }
        const asked = JSON.parse(String(params!.message)) as { id: number; method: string };
        sent.push(`worker ${asked.method}`);
        if (asked.method === 'Network.setCacheDisabled') {
            if (workerCacheOff !== 'silent') queueMicrotask(() => wrapped(workerCacheOff === 'answers' ? { id: asked.id, result: {} } : { id: asked.id, error: {} }));
            return undefined;
        }
        if (worker !== 'silent') queueMicrotask(() => wrapped(worker === 'answers' ? { id: asked.id, result: {} } : { id: asked.id, error: {} }));
        return undefined;
    };
    const say = (from: string, method: string, params: object) => { if (from === 'worker') wrapped({ method, params }); else cdp.emit(method, params); };
    /** `playwright: false`: a request Playwright's listener does not report (the tests that drive its record by hand). */
    const load = (from: string, url: string, { bytes = MB, status = 200, end = true, serviceWorker = false, extra = undefined as number | undefined, playwright = true } = {}) => {
        const requestId = `r${id += 1}`;
        if (playwright && listener === 'sees') page.emit('request', { url: () => url });
        say(from, 'Network.requestWillBeSent', { requestId, request: { url, method: 'GET', headers: {} } });
        // Seen in Chromium: a worker's true status is announced by the PAGE's session, under the worker's own request id.
        if (extra) cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode: extra });
        say(from, 'Network.responseReceived', { requestId, response: { status, fromServiceWorker: serviceWorker } });
        if (bytes) say(from, 'Network.dataReceived', { requestId, encodedDataLength: Math.floor(bytes / 2) });
        say(from, end ? 'Network.loadingFinished' : 'Network.loadingFailed', { requestId, encodedDataLength: bytes });
    };
    const context = Object.assign(new EventEmitter(), { newCDPSession: async () => { if (!attach) throw new Error('gone'); return cdp; }, pages: () => Array.from({ length: pages }) });
    const page = Object.assign(new EventEmitter(), { context: () => context, evaluate: async (_: unknown, mark: string) => { for (const from of probes) load(from, at(`/favicon.ico?v=${mark}-${from}`), { bytes: 500 }); } });
    /** Playwright's own word that the browser made this request, whether or not the watch heard of it. */
    const playwrightSees = (url: string) => page.emit('request', { url: () => url });
    const closeWorker = () => cdp.emit('Target.detachedFromTarget', { sessionId: 'w' });
    return { page: page as unknown as Page, playwrightSees, closeWorker, context, cdp, load, sent, detach, openWorker: () => cdp.emit('Target.attachedToTarget', { sessionId: 'w', targetInfo: { type: 'worker' } }) };
}
const SPEECH = at(`${SITE.speechRoot}/onnx/encoder_model_quantized.onnx`);
const MEANING = at(`${SITE.meaningRoot}/onnx/model_quantized.onnx`);
async function loadedOnce(options: Parameters<typeof browser>[0] = {}) {
    const b = browser(options);
    const tracker = await trackModelReuse(b.page, SITE);
    b.openWorker();
    await new Promise((r) => { setTimeout(r, 0); });
    b.load('worker', SPEECH); b.load('worker', MEANING);
    const reopen = () => { tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true); };
    return { ...b, tracker, reopen };
}

describe('the watch over the page and its workers', () => {
    it('ruling 1: records the HTTP cache it watched under: off by its own Network.setCacheDisabled, off by the launch line, on, or not known', async () => {
        const off = browser();
        const offTracker = await trackModelReuse(off.page, SITE, { httpCache: 'disabled' });
        // The page's own ACK, with no worker watched yet, says nothing of any worker (Sam, Dec 24).
        expect(await offTracker.httpCache()).toEqual({ disabled: null, by: 'page-only' });
        off.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
        expect(off.sent.slice(0, 3)).toEqual(['Network.enable', 'Network.setCacheDisabled {"cacheDisabled":true}', 'Target.setAutoAttach']);
        expect(await offTracker.httpCache()).toEqual({ disabled: true, by: 'witness' });
        for (const [line, mode] of [[['--no-first-run', '--disable-cache'], { disabled: true, by: 'launch' }], [['--disk-cache-size=0'], { disabled: true, by: 'launch' }],
            [['--no-first-run', '--disk-cache-size=1048576'], { disabled: false, by: 'none' }], ['refuses', { disabled: null, by: 'unread' }], [undefined, { disabled: null, by: 'unread' }]] as const) {
            const b = browser({ commandLine: line as never });
            const tracker = await trackModelReuse(b.page, SITE);
            expect(b.sent).not.toContain('Network.setCacheDisabled {"cacheDisabled":true}');
            expect(await tracker.httpCache()).toEqual(mode);
        }
        // Nothing to ask: a watch that never started knows nothing of the cache.
        expect(await (await trackModelReuse(browser({ attach: false }).page, SITE)).httpCache()).toEqual({ disabled: null, by: 'unread' });
    });
    it('F9 cache (Sam, Dec 24): the page ACK covers the page alone; "witness" needs every watched worker\'s own ACK; the launch line is read first', async () => {
        const tick = () => new Promise((r) => { setTimeout(r, 0); });
        // A worker that confirms its own cache-disable: the whole watch is covered.
        const acked = browser({ commandLine: [] });
        const a = await trackModelReuse(acked.page, SITE, { httpCache: 'disabled' });
        acked.openWorker(); await tick();
        expect(acked.sent).toContain('worker Network.setCacheDisabled');
        expect(acked.sent.indexOf('worker Network.setCacheDisabled')).toBeLessThan(acked.sent.indexOf('worker Runtime.runIfWaitingForDebugger'));
        expect(await a.httpCache()).toEqual({ disabled: true, by: 'witness' });
        expect(a.workerCacheCounts()).toEqual({ watched: 1, acked: 1, refused: 0, ended: 0, beforeAnswer: 0 });
        // A worker of that worker is asked through its parent, and counts only once it answers itself (a parent's relay is no ACK).
        acked.cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method: 'Target.attachedToTarget', params: { sessionId: 'w2', targetInfo: { type: 'worker' } } }) });
        await tick();
        expect(acked.sent).toContain('worker Target.sendMessageToTarget');
        expect(a.workerCacheCounts()).toEqual({ watched: 2, acked: 1, refused: 0, ended: 0, beforeAnswer: 0 });
        expect(await a.httpCache()).toEqual({ disabled: null, by: 'page-only' });
        // A worker that refuses, or never answers: the page ACK alone is page-only (worker cache mode not known).
        for (const workerCacheOff of ['refuses', 'silent'] as const) {
            const b = browser({ commandLine: [], workerCacheOff });
            const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
            b.openWorker(); await tick();
            expect(await tracker.httpCache()).toEqual({ disabled: null, by: 'page-only' });
        }
        // The browser-wide launch line wins over the page-only ACK.
        const launch = browser({ commandLine: ['--disable-cache'], workerCacheOff: 'silent' });
        const l = await trackModelReuse(launch.page, SITE, { httpCache: 'disabled' });
        launch.openWorker(); await tick();
        expect(await l.httpCache()).toEqual({ disabled: true, by: 'launch' });
        // In normal mode no worker is asked to change its cache.
        const normal = browser({ commandLine: [] });
        await trackModelReuse(normal.page, SITE);
        normal.openWorker(); await tick();
        expect(normal.sent).not.toContain('worker Network.setCacheDisabled');
    });
    const tick = () => new Promise((r) => { setTimeout(r, 0); });
    const CLEAN = { disabled: true, by: 'witness' }, UNKNOWN = { disabled: null, by: 'page-only' };
    it('a worker the app cancels before it answers is no fault and no unknown cache, and the watch goes on', async () => {
        vi.useFakeTimers();
        try {
            const b = browser({ commandLine: [], worker: 'silent', workerCacheOff: 'silent' });
            const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
            b.openWorker(); b.closeWorker();
            await vi.advanceTimersByTimeAsync(30_000);
            expect(tracker.faultsNow()).toEqual([]); expect(b.detach).not.toHaveBeenCalled();
            expect(tracker.workerCacheCounts()).toEqual({ watched: 1, acked: 0, refused: 0, ended: 1, beforeAnswer: 0 });
            // Ended is not confirmed: with no worker that answered, the cache is not known.
            expect(await tracker.httpCache()).toEqual(UNKNOWN);
        } finally { vi.useRealTimers(); }
    });
    it('negative control: a worker that is still there and never answers is a fault, and its cache is not known', async () => {
        vi.useFakeTimers();
        try {
            const b = browser({ commandLine: [], worker: 'silent', workerCacheOff: 'silent' });
            const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
            b.openWorker();
            await vi.advanceTimersByTimeAsync(30_000);
            expect(tracker.faultsNow()).toEqual(['worker-not-watched']);
            expect(await tracker.httpCache()).toEqual(UNKNOWN);
        } finally { vi.useRealTimers(); }
    });
    it('a worker that ends takes the workers it started with it', async () => {
        const b = browser({ commandLine: [] });
        const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
        b.openWorker(); await tick();
        b.cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method: 'Target.attachedToTarget', params: { sessionId: 'w2', targetInfo: { type: 'worker' } } }) });
        await tick();
        expect(await tracker.httpCache()).toEqual(UNKNOWN);
        b.closeWorker();
        expect(tracker.workerCacheCounts()).toEqual({ watched: 2, acked: 1, refused: 0, ended: 1, beforeAnswer: 0 });
        expect(await tracker.httpCache()).toEqual(CLEAN);
    });
    it('the same in normal cache mode; the privacy proof, which passes no tolerance, still faults on any worker that does not answer', async () => {
        vi.useFakeTimers();
        try {
            const b = browser({ commandLine: [], worker: 'silent' });
            const tracker = await trackModelReuse(b.page, SITE);
            b.openWorker(); b.closeWorker();
            await vi.advanceTimersByTimeAsync(30_000);
            expect(tracker.faultsNow()).toEqual([]);
            for (const [options, faults] of [[undefined, ['worker_not_watched']], [{ toleratesEnded: true }, []]] as const) {
                const seen: string[] = [];
                const watch = watchTargets(async () => undefined, () => undefined, (fault) => { seen.push(fault); }, options);
                watch({ method: 'Target.attachedToTarget', params: { sessionId: 'w', targetInfo: { type: 'worker' } } });
                watch({ method: 'Target.detachedFromTarget', params: { sessionId: 'w' } });
                await vi.advanceTimersByTimeAsync(30_000);
                expect(seen).toEqual(faults);
            }
        } finally { vi.useRealTimers(); }
    });
    it('negative control: a worker nobody asked to turn its cache off is unknown, never exempt; only the page is', () => {
        const states = new Map([[2, 'acked'], [3, 'asked'], [4, 'refused'], [5, 'ended']] as const);
        expect([1, 2, 3, 4, 5, 6].map((by) => askedBeforeCacheOff(by, states))).toEqual([false, false, true, true, true, true]);
    });
    it('negative control: a repeat after the switch that is not on record holds, even when an extra earlier row makes the totals match', async () => {
        const { tracker, load, reopen, playwrightSees } = await loadedOnce();
        const url = at(`${SITE.speechRoot}/onnx/extra_model.onnx`);
        load('worker', url, { playwright: false }); load('worker', url, { playwright: false }); playwrightSees(url);
        reopen();
        playwrightSees(url);
        expect(tracker.requestCounts()).toMatchObject({ playwright: { first: 3, reuse: 1 }, recordedFromWorkers: { first: 4, reuse: 0 } });
        const result = await tracker.result();
        expect(result.verdict).toBe('HOLD'); expect(result.codes).toContain('model-request-not-recorded');
    });
    it('negative control: a model request made before its worker confirmed the cache off leaves the cache unknown, even once that worker ends', async () => {
        const b = browser({ commandLine: [], workerCacheOff: 'silent' });
        const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
        b.openWorker(); await tick();
        b.load('worker', SPEECH); b.closeWorker();
        expect(tracker.workerCacheCounts()).toMatchObject({ ended: 1, beforeAnswer: 1 });
        expect(await tracker.httpCache()).toEqual(UNKNOWN);
    });
    it.each([['never recorded', 0, 1], ['recorded once and made twice', 1, 2]] as const)('negative control: a model request Playwright saw that was %s holds the result', async (_name, recorded, made) => {
        const { tracker, load, reopen, playwrightSees } = await loadedOnce();
        const url = at(`${SITE.speechRoot}/onnx/extra_model.onnx`);
        for (let n = 0; n < recorded; n += 1) load('worker', url, { playwright: false });
        for (let n = 0; n < made; n += 1) playwrightSees(url);
        reopen();
        const result = await tracker.result();
        expect(result.verdict).toBe('HOLD'); expect(result.codes).toContain('model-request-not-recorded');
    });
    it('a request Playwright saw that is on record, and ordinary app traffic it saw, hold nothing', async () => {
        const { tracker, reopen, playwrightSees } = await loadedOnce();
        playwrightSees(at('/assets/index-abc.js'));
        reopen();
        expect((await tracker.result()).codes).not.toContain('model-request-not-recorded');
    });
    // Sam, Dec 24 (4): a missed repeat is judged within its phase, and the watch shows what it covered from the page and from workers.
    it('Sam 4: a file fetched in an earlier row and again after the switch FAILs; the earlier row neither hides the repeat nor stands in for it', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        load('worker', SPEECH);
        expect(tracker.requestCounts()).toMatchObject({ playwright: { first: 2, reuse: 1 }, recordedFromWorkers: { first: 2, reuse: 1 }, recordedFromPage: { first: 0, reuse: 0 }, workersAttached: 1 });
        const result = await tracker.result();
        expect(result).toMatchObject({ verdict: 'FAIL', codes: ['speech-model-downloaded-again'] });
    });
    it('Sam 4: a file fetched in an earlier row only is no repeat: nothing FAILs or HOLDs, and the worker counts are nonzero', async () => {
        const { tracker, reopen } = await loadedOnce();
        reopen();
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', codes: [] });
        expect(tracker.requestCounts()).toEqual({ playwright: { first: 2, reuse: 0 }, recorded: { first: 2, reuse: 0 }, recordedFromPage: { first: 0, reuse: 0 },
            recordedFromWorkers: { first: 2, reuse: 0 }, playwrightWorkerFiles: { first: 2, reuse: 0 }, workersAttached: 1 });
    });
    it('Sam 4, negative control: a request before the switch that is not on record holds, even when two after it make every total match', async () => {
        const { tracker, load, reopen, playwrightSees } = await loadedOnce();
        const url = at(`${SITE.speechRoot}/onnx/extra_model.onnx`);
        playwrightSees(url);
        reopen();
        load('worker', url, { bytes: 0, playwright: false }); load('worker', url, { bytes: 0, playwright: false }); playwrightSees(url);
        const result = await tracker.result();
        expect(result.verdict).toBe('HOLD'); expect(result.codes).toContain('model-request-not-recorded');
    });
    it('Sam 4, negative control: workers attached and model files fetched, with no model request on record from any worker, holds', async () => {
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker(); await tick();
        b.load('page', SPEECH); b.load('page', MEANING);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        const result = await tracker.result();
        expect(result).toMatchObject({ verdict: 'HOLD', codes: ['worker-requests-not-covered'] });
        // The live probe's own worker is not an app worker, and never counts as covering one.
        expect(tracker.requestCounts()).toMatchObject({ recordedFromWorkers: { first: 0, reuse: 0 }, recordedFromPage: { first: 2, reuse: 0 }, workersAttached: 1 });
        // With no worker attached, a page-only record is no coverage gap.
        const alone = browser({ probes: ['page'] });
        const quiet = await trackModelReuse(alone.page, SITE);
        alone.load('page', SPEECH);
        expect((await quiet.result()).codes).not.toContain('worker-requests-not-covered');
    });
    // Sam, Dec 24 (0034, 5b): coverage counts known model traffic from EITHER record, so a broken Playwright listener cannot hide it.
    it('0034 5b, negative control: Playwright saw nothing, the CDP record holds page-only model rows and app workers are attached: HOLD', async () => {
        const b = browser({ listener: 'broken' });
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker(); await tick();
        b.load('page', SPEECH); b.load('page', MEANING);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        const result = await tracker.result();
        expect(result.verdict).toBe('HOLD');
        expect(result.codes).toEqual(['worker-requests-not-covered', 'playwright-saw-no-model-request']);
        expect(tracker.requestCounts()).toMatchObject({ playwright: { first: 0, reuse: 0 }, recordedFromPage: { first: 2, reuse: 0 }, recordedFromWorkers: { first: 0, reuse: 0 }, workersAttached: 1 });
    });
    it('0034 5b, negative control: worker rows on the CDP record that Playwright never saw mean its listener is broken: HOLD, never PASS', async () => {
        const { tracker, reopen } = await loadedOnce({ listener: 'broken' });
        reopen();
        const result = await tracker.result();
        expect(result).toMatchObject({ verdict: 'HOLD', codes: ['playwright-saw-no-model-request'] });
        expect(tracker.requestCounts()).toMatchObject({ playwright: { first: 0, reuse: 0 }, recordedFromWorkers: { first: 2, reuse: 0 } });
    });
    it('0034 5b, control: the healthy switch (worker rows on record, Playwright counting them before and after it) holds nothing', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        // After the switch the worker asks again and is answered from the cache: both records count it in the reuse phase.
        load('worker', SPEECH, { bytes: 0 }); load('worker', MEANING, { status: 304, bytes: 210 });
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', codes: [] });
        const counts = tracker.requestCounts();
        expect(counts).toEqual({ playwright: { first: 2, reuse: 2 }, recorded: { first: 2, reuse: 2 }, recordedFromPage: { first: 0, reuse: 0 },
            recordedFromWorkers: { first: 2, reuse: 2 }, playwrightWorkerFiles: { first: 2, reuse: 2 }, workersAttached: 1 });
        expect(counts.playwright.first * counts.playwright.reuse * counts.recordedFromWorkers.first * counts.recordedFromWorkers.reuse).toBeGreaterThan(0);
    });
    it('F9 cache: a browser that never answers the command-line read is a line not read, within the bound (never a wait without end)', async () => {
        const b = browser({ commandLine: 'hangs' });
        const tracker = await trackModelReuse(b.page, SITE, { cdpReadMs: 50 });
        const hung = new Promise((done) => { setTimeout(() => { done('hung'); }, 2_000); });
        expect(await Promise.race([tracker.httpCache(), hung])).toEqual({ disabled: null, by: 'unread' });
    });
    it('ruling 1: asked to turn the cache off and refused, the watch holds (cache-mode-not-set) and does not claim it off', async () => {
        const b = browser({ cacheOff: 'refuses', commandLine: [] });
        const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
        expect(tracker.faultsNow()).toEqual(['cache-mode-not-set']);
        expect(await tracker.httpCache()).toEqual({ disabled: false, by: 'none' });
    });
    it('sees a worker fetch, counts each model apart, ignores ordinary app traffic, and watches the worker before it runs', async () => {
        const { tracker, load, reopen, sent } = await loadedOnce();
        reopen();
        load('page', at('/session'));
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { first: { requests: 1, networkBytes: MB } }, meaning: { first: { requests: 1, networkBytes: MB } } } });
        expect(sent).toEqual(['Network.enable', 'Target.setAutoAttach', 'worker Network.enable', 'worker Target.setAutoAttach', 'worker Runtime.runIfWaitingForDebugger']);
    });
    it('F9: a meaning fetch the page itself makes (the Open Mic fetch of the meaning files, no worker) is the meaning model, and says who asked', async () => {
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker();
        await new Promise((r) => { setTimeout(r, 0); });
        b.load('worker', SPEECH); b.load('page', MEANING);
        expect(tracker.snapshot().map((t) => [t.family, t.phase, t.from])).toEqual([['speech', 'first', 'worker'], ['meaning', 'first', 'page']]);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        const seen = await tracker.observed();
        expect(seen.transfers.filter((t) => t.family === 'meaning')).toEqual([{ family: 'meaning', phase: 'first', weights: true, status: 200, bytes: MB, finished: true, again: false, from: 'page' }]);
        expect(seen.faults).toEqual([]);
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', evidence: { meaning: { first: { requests: 1, networkBytes: MB } } } });
    }, 10_000);
    it('negative control: the page fetching meaning bytes after a switch is a second download, as a worker\'s would be', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        load('page', MEANING);
        const { transfers } = await tracker.observed();
        expect(transfers[transfers.length - 1]).toMatchObject({ family: 'meaning', phase: 'reuse', from: 'page' });
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['meaning-model-downloaded-again'] });
    }, 10_000);
    it('negative control: a second download inside a worker is a failure', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        load('worker', MEANING, { end: false });
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['meaning-model-downloaded-again'] });
    }, 10_000);
    it('negative control: a runtime file already here that a worker downloads again after a switch is a failure, and its first arrival is not', async () => {
        const wasm = at('/assets/transformers-v2-ort/ort-wasm-simd.wasm');
        for (const [before, codes] of [[true, ['runtime-downloaded-again']], [false, []]] as const) {
            const { tracker, load, reopen } = await loadedOnce();
            if (before) load('worker', wasm);
            reopen();
            load('worker', wasm);
            expect(await tracker.result()).toMatchObject({ verdict: before ? 'FAIL' : 'PASS', codes });
        }
    });
    it('a cache answer after a switch passes, and so does a 304 the browser reports as 200', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        load('worker', SPEECH, { bytes: 0 });
        load('worker', MEANING, { bytes: 210, status: 200, extra: 304 });
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', evidence: { speech: { reuse: { requests: 1, networkBytes: 0, answeredFromCache: 1 } }, meaning: { reuse: { answeredFromCache: 1 } } } });
    });
    it('negative control: a true status that could belong to two requests excuses neither', async () => {
        const { tracker, cdp, reopen } = await loadedOnce();
        reopen();
        const twice = (say: (method: string, params: object) => void) => { say('Network.requestWillBeSent', { requestId: 'same', request: { url: SPEECH, method: 'GET', headers: {} } }); };
        const finish = (say: (method: string, params: object) => void) => { say('Network.responseReceived', { requestId: 'same', response: { status: 200 } }); say('Network.loadingFinished', { requestId: 'same', encodedDataLength: 210 }); };
        const page = (method: string, params: object) => { cdp.emit(method, params); };
        const worker = (method: string, params: object) => { cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method, params }) }); };
        twice(page); twice(worker);
        cdp.emit('Network.responseReceivedExtraInfo', { requestId: 'same', statusCode: 304 });
        finish(page); finish(worker);
        expect((await tracker.result()).codes).toEqual(['speech-model-downloaded-again']);
    });
    it('negative control: a model file from another site is a failure', async () => {
        const { tracker, load, reopen } = await loadedOnce();
        reopen();
        load('worker', 'https://huggingface.co/x/resolve/main/model.onnx', { bytes: 0 });
        expect((await tracker.result()).codes).toEqual(['off-site-model-requested']);
    });
    /** A transfer the test moves along by hand, so it can straddle the switch. */
    const straddling = (b: Awaited<ReturnType<typeof loadedOnce>>, url: string, id: string) => {
        const say = (method: string, params: object) => { b.cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method, params: { requestId: id, ...params } }) }); };
        say('Network.requestWillBeSent', { request: { url, method: 'GET', headers: {} } });
        say('Network.responseReceived', { response: { status: 200 } });
        return { bytes: (n: number) => say('Network.dataReceived', { encodedDataLength: n }), finish: (n: number) => say('Network.loadingFinished', { encodedDataLength: n }), fail: () => say('Network.loadingFailed', {}) };
    };
    const SMALL = at(`${SITE.speechRoot}/tokenizer.json`);
    it('negative control: a first load still running at the switch holds, although both weights had arrived', async () => {
        const b = await loadedOnce();
        const t = straddling(b, SMALL, 'late');
        t.bytes(10);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['speech-still-loading-at-switch'] });
    }, 10_000);
    it('negative control: a first load that finishes only after the switch still holds, and its later bytes are shown', async () => {
        const b = await loadedOnce();
        const t = straddling(b, SMALL, 'late');
        t.bytes(10);
        b.reopen();
        t.bytes(90); t.finish(100);
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['speech-still-loading-at-switch'], evidence: { speech: { reuse: { networkBytes: 90 } } } });
    });
    it('negative control: a second copy of a file already here, started before the switch and arriving after it, is a failure', async () => {
        const b = await loadedOnce();
        const t = straddling(b, MEANING, 'again');
        b.reopen();
        t.bytes(MB); t.finish(MB);
        const r = await b.tracker.result();
        expect(r.verdict).toBe('FAIL');
        expect(r.codes).toEqual(['meaning-model-downloaded-again', 'meaning-still-loading-at-switch']);
    });
    it('a first load the browser reported as ended before the switch can send nothing after it, so it does not hold', async () => {
        const b = await loadedOnce();
        straddling(b, SMALL, 'aborted').fail();
        b.reopen();
        expect((await b.tracker.result()).verdict).toBe('PASS');
    });
    it('holds when another page was open earlier and closed before the switch', async () => {
        const b = await loadedOnce();
        b.context.emit('page');
        b.reopen();
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['another-page-open'] });
    });
    it.each([
        // Playwright still saw the two model requests no record holds (the fake's listener reports them, as Playwright does).
        ['the watch cannot start', { attach: false }, () => undefined, ['speech-first-load-not-witnessed', 'meaning-first-load-not-witnessed', 'not-started', 'model-request-not-recorded']],
        ['the worker half of the record is not live', { probes: ['page'] }, () => undefined, ['record-not-live']],
        ['the page half of the record is not live', { probes: ['worker'] }, () => undefined, ['record-not-live']],
        ['the record is lost', {}, (b: { cdp: EventEmitter }) => b.cdp.emit('close'), ['record-lost']],
        ['a service worker opens', {}, (b: { context: EventEmitter }) => b.context.emit('serviceworker'), ['service-worker-opened']],
        ['a second page is open', { pages: 2 }, () => undefined, ['another-page-open']],
        ['another page opens after the switch', {}, (b: { context: EventEmitter }) => b.context.emit('page'), ['another-page-open']],
    ])('holds when %s', async (_name, options, happen, codes) => {
        const b = await loadedOnce(options as Parameters<typeof browser>[0]);
        b.reopen();
        happen(b);
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes });
    }, 10_000);
    it('lets go of the browser when a worker cannot be watched, so the take is never left waiting', async () => {
        const b = await loadedOnce({ worker: 'refuses' });
        await vi.waitFor(() => expect(b.detach).toHaveBeenCalled());
        // Readable at once, without the end-of-record probe (the download-bar row reads it this way).
        expect(b.tracker.faultsNow()).toContain('worker-not-watched');
        b.reopen();
        expect((await b.tracker.result()).codes).toContain('worker-not-watched');
    }, 10_000);
    it('a product opened before both models had loaded does not count as a switch', async () => {
        const { tracker } = await loadedOnce();
        tracker.switched('open-mic', true); tracker.switched('focus-points', true); tracker.startReuse();
        expect((await tracker.result()).codes).toEqual(['open-mic-not-reopened', 'focus-points-not-reopened']);
    });
    it('stops watching when stopped', async () => {
        const { tracker, context, detach } = await loadedOnce();
        await tracker.stop();
        expect(detach).toHaveBeenCalledTimes(1);
        expect(['page', 'serviceworker'].map((e) => context.listenerCount(e))).toEqual([0, 0]);
    });
});

describe('the Focus Points live run uses it', () => {
    const journey = readFileSync(new URL('../live/helpers/rwtFocusPointsJourney.ts', import.meta.url), 'utf8');
    const ROW = 'switching products downloads no model again';
    it('reads both model locations from the shipped pins', () => {
        expect(shippedModelSite(SITE.origin)).toEqual(SITE);
    });
    it('listens before sign-up finishes, counts from just before the first switch, and records a required row', () => {
        const order = ['modelReuse = await trackModelReuse(', 'signUpDisposableAccount(page, owner.email)', 'modelReuse?.startReuse();', "await openProduct('open-mic');",
            "modelReuse?.switched('open-mic', true);", "await openProduct('focus-points');", "getByTestId('focus-meaning-ready')",
            // "Ready, then failed" (Dec 24): the switch is ready only if a fresh latch saw no meaning failure through its take.
            "const switchHoldArmed = meaningReadyAfterSwitch && await armMeaningHold(page, true);",
            "modelReuse?.switched('focus-points', meaningReadyAfterSwitch && switchStop.pressed && !!switchMeaning?.readySeen && !switchMeaning.failedAfterReady && !switchMeaning.failedNow);", `receipt.row('${ROW}', reuse?.verdict ?? 'HOLD'`].map((text) => journey.indexOf(text));
        expect(order.every((i) => i > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(requiredAutomatedRows('focus-points-session')?.product).toContain(ROW);
    });
});
