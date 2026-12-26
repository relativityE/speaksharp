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

// The cache probe waits out real settle and read bounds (5 s each) when a repeat never comes, which is what these
// controls prove. Drive those waits on a fake clock so the file stays inside the evidence run's 60 s bound; the
// same bounds, events and verdicts apply, only the wall clock is not spent.
async function onFakeClock<T>(body: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
        let done = false;
        const ran = body();
        ran.then(() => { done = true; }, () => { done = true; });
        for (let spent = 0; !done; spent += 50) {
            if (spent > 600_000) throw new Error('fake clock: body still waiting after 10 minutes of fake time');
            await vi.advanceTimersByTimeAsync(50);
        }
        return await ran;
    } finally { vi.useRealTimers(); }
}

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
        expect(judgeModelReuse(FIRST, SWITCHES)).toEqual({ verdict: 'PASS', codes: [], notes: [], switches: 2, evidence: { speech: { first, reuse: NONE }, meaning: { first, reuse: NONE }, runtime: { first: NONE, reuse: NONE } } });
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
function browser({ probes = ['page', 'worker'] as readonly string[],
    /**
     * Nightly 51690450753: what the cacheable repeat (two default-mode asks of one file, from the page and from a worker) shows,
     * as Chromium reports it (measured, review 25 Dec): `served`, the second a true 304 in responseReceivedExtraInfo while
     * responseReceived says 200 and only its headers' bytes arrive; `refetched`, the second whole again (true 200 with bytes), as
     * a routed page answers it; `no-extra`, the second with no true status reported; `none`, no repeat on record; `auto` (the
     * default), what a real browser does: `refetched` once this watch asked for its cache off, `served` otherwise.
     */
    cacheRepeat = 'auto' as 'auto' | 'served' | 'refetched' | 'no-extra' | 'none', worker = 'answers' as 'answers' | 'refuses' | 'silent', attach = true, pages = 1,
    commandLine = undefined as string[] | 'refuses' | 'hangs' | undefined, cacheOff = 'answers' as 'answers' | 'refuses',
    /** How the worker answers its own Network.setCacheDisabled: its reply, a refusal, or none. */
    workerCacheOff = 'answers' as 'answers' | 'refuses' | 'silent',
    /**
     * Playwright's own listener: `sees` reports every request the page and its workers make, as Playwright does (0034: the CDP
     * record is checked against it); `broken` reports none.
     */
    listener = 'sees' as 'sees' | 'broken',
    /** Review, 25 Dec: where a request's true status (responseReceivedExtraInfo) arrives, before or after responseReceived. */
    extraOrder = 'before' as 'before' | 'after',
    /** Review, 25 Dec: a hand-written cacheable repeat in place of `cacheRepeat` (raw event orders, redirects, other ids). */
    cacheScript = undefined as undefined | ((mark: string, f: { say: (from: string, method: string, params: object) => void; nextId: () => string;
        load: (from: string, url: string, o?: { bytes?: number; extra?: number; playwright?: boolean }) => void; attach: (session: string) => void; ackLate: () => void;
        tick: () => Promise<void> }) => void | Promise<void>),
    /** Worker sessions whose own cache-off ACK waits until the test releases it (cacheScript's ackLate). */
    lateAck = [] as readonly string[],
    /** Whether the browser gives the watch a session of its own. */
    browserSession = true } = {}) {
    const cdp = new EventEmitter() as EventEmitter & { send: (m: string, p?: Record<string, unknown>) => Promise<unknown>; detach: () => Promise<void> };
    const detach = vi.fn(async () => undefined);
    const sent: string[] = [];
    let id = 0;
    const wrappedIn = (sessionId: string, message: object) => cdp.emit('Target.receivedMessageFromTarget', { sessionId, message: JSON.stringify(message) });
    const pendingAcks: Array<() => void> = [];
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
            const session = String(params!.sessionId ?? 'w');
            const reply = () => wrappedIn(session, workerCacheOff === 'answers' ? { id: asked.id, result: {} } : { id: asked.id, error: {} });
            if (lateAck.includes(session)) pendingAcks.push(reply);
            else if (workerCacheOff !== 'silent') queueMicrotask(reply);
            return undefined;
        }
        const session = String(params!.sessionId ?? 'w');
        if (worker !== 'silent') queueMicrotask(() => wrappedIn(session, worker === 'answers' ? { id: asked.id, result: {} } : { id: asked.id, error: {} }));
        return undefined;
    };
    const say = (from: string, method: string, params: object) => { if (from === 'page') cdp.emit(method, params); else wrappedIn(from === 'worker' ? 'w' : from, { method, params }); };
    /** `playwright: false`: a request Playwright's listener does not report (the tests that drive its record by hand). */
    const load = (from: string, url: string, { bytes = MB, status = 200, end = true, serviceWorker = false, extra = undefined as number | undefined, playwright = true } = {}) => {
        const requestId = `r${id += 1}`;
        if (playwright && listener === 'sees') page.emit('request', { url: () => url });
        say(from, 'Network.requestWillBeSent', { requestId, request: { url, method: 'GET', headers: {} } });
        // Seen in Chromium: a worker's true status is announced by the PAGE's session, under the worker's own request id.
        if (extra && extraOrder === 'before') cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode: extra });
        say(from, 'Network.responseReceived', { requestId, response: { status, fromServiceWorker: serviceWorker } });
        if (extra && extraOrder === 'after') cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode: extra });
        if (bytes) say(from, 'Network.dataReceived', { requestId, encodedDataLength: Math.floor(bytes / 2) });
        say(from, end ? 'Network.loadingFinished' : 'Network.loadingFailed', { requestId, encodedDataLength: bytes });
    };
    /** The browser's own session: it alone says a target is gone. */
    const whole = Object.assign(new EventEmitter(), { send: async () => ({}), detach: async () => undefined });
    let targets = 0;
    const context = Object.assign(new EventEmitter(), { browser: () => (browserSession ? { newBrowserCDPSession: async () => whole } : null), newCDPSession: async () => { if (!attach) throw new Error('gone'); return cdp; }, pages: () => Array.from({ length: pages }) });
    const page = Object.assign(new EventEmitter(), { context: () => context, evaluate: async (_: unknown, mark: string) => {
        for (const from of probes) load(from, at(`/favicon.ico?v=${mark}-${from}`), { bytes: 500 });
        if (cacheScript) {
            await cacheScript(mark, { say, nextId: () => `r${id += 1}`, load, attach: (session) => cdp.emit('Target.attachedToTarget', { sessionId: session, targetInfo: { type: 'worker' } }),
                ackLate: () => { for (const ack of pendingAcks.splice(0)) ack(); }, tick: () => new Promise<void>((r) => { setTimeout(r, 0); }) });
            await new Promise((r) => { setTimeout(r, 0); });
            return;
        }
        if (cacheRepeat === 'none') return;
        const mode = cacheRepeat === 'auto' ? (sent.includes('Network.setCacheDisabled {"cacheDisabled":true}') ? 'refetched' : 'served') : cacheRepeat;
        for (const from of probes) {
            const url = at(`/favicon.ico?v=${mark}-cache-${from}`);
            load(from, url, { bytes: 15_647, extra: 200, playwright: false });
            load(from, url, mode === 'served' ? { bytes: 228, extra: 304, playwright: false } : mode === 'refetched' ? { bytes: 15_647, extra: 200, playwright: false }
                : { bytes: 228, playwright: false });
        }
    } });
    /** Playwright's own word that the browser made this request, whether or not the watch heard of it. */
    const playwrightSees = (url: string) => page.emit('request', { url: () => url });
    /** The browser stops telling this watch about the worker, which may still be running. */
    const detachWorker = () => cdp.emit('Target.detachedFromTarget', { sessionId: 'w' });
    /** The worker is gone: detached, then the browser's own word for it. */
    const closeWorker = () => { detachWorker(); whole.emit('Target.targetDestroyed', { targetId: `t${targets}` }); };
    return { page: page as unknown as Page, playwrightSees, closeWorker, detachWorker, goneElsewhere: () => whole.emit('Target.targetDestroyed', { targetId: 'another' }), context, cdp, load, sent, detach, openWorker: () => cdp.emit('Target.attachedToTarget', { sessionId: 'w', targetInfo: { type: 'worker', targetId: `t${targets += 1}` } }) };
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
        // Review, 25 Dec: the launch line is never proof (measured: neither flag stops a kept copy); in normal mode the cacheable
        // repeat decides, whatever the line says or whether it can be read.
        for (const [line, mode] of [[['--no-first-run', '--disable-cache'], { disabled: false, by: 'probe' }], [['--disk-cache-size=0'], { disabled: false, by: 'probe' }],
            [['--no-first-run', '--disk-cache-size=1048576'], { disabled: false, by: 'probe' }], ['refuses', { disabled: false, by: 'probe' }], [undefined, { disabled: false, by: 'probe' }]] as const) {
            const b = browser({ commandLine: line as never });
            const tracker = await trackModelReuse(b.page, SITE);
            b.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
            expect(b.sent).not.toContain('Network.setCacheDisabled {"cacheDisabled":true}');
            expect(await tracker.httpCache()).toEqual(mode);
        }
        // Nothing to ask: a watch that never started knows nothing of the cache.
        expect(await (await trackModelReuse(browser({ attach: false }).page, SITE)).httpCache()).toEqual({ disabled: null, by: 'unread' });
    });
    it('F9 cache (Dec 24): the page ACK covers the page alone; "witness" needs every watched worker\'s own ACK; the launch line proves nothing', async () => {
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
        // Review, 25 Dec: the launch line no longer wins over the page-only ACK; it is diagnostic metadata only.
        const launch = browser({ commandLine: ['--disable-cache'], workerCacheOff: 'silent' });
        const l = await trackModelReuse(launch.page, SITE, { httpCache: 'disabled' });
        launch.openWorker(); await tick();
        expect(await l.httpCache()).toEqual({ disabled: null, by: 'page-only' });
        expect(await l.launchCacheFlags()).toBe(true);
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
        // The probe runs in its own worker here, since the app worker it would otherwise ask through has ended by then.
        const b = browser({ commandLine: [], probes: ['page'], cacheScript: async (mark, f) => {
            f.attach('p'); await f.tick();
            f.load('p', at(`/favicon.ico?v=${mark}-worker`), { bytes: 500, playwright: false });
            for (const from of ['p', 'page']) for (let n = 0; n < 2; n += 1) f.load(from, at(`/favicon.ico?v=${mark}-cache-${from === 'p' ? 'worker' : 'page'}`), { bytes: 15_647, extra: 200, playwright: false });
        } });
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
        await onFakeClock(async () => {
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
        b.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
        const hung = new Promise((done) => { setTimeout(() => { done('hung'); }, 2_000); });
        // Nightly 51690450753: in normal mode the line not read is no answer either way; the cacheable repeat decides, in bound.
        expect(await Promise.race([tracker.httpCache(), hung])).toEqual({ disabled: false, by: 'probe' });
        const asked = browser({ commandLine: 'hangs' });
        const off = await trackModelReuse(asked.page, SITE, { cdpReadMs: 50, httpCache: 'disabled' });
        asked.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
        expect(await Promise.race([off.httpCache(), hung])).toEqual({ disabled: true, by: 'witness' });
        // The diagnostic read of the line itself is bounded too.
        expect(await Promise.race([off.launchCacheFlags(), hung])).toBeNull();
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
        // The verdict reads the cache from this watch's own probe; the launch line is never read for it (review, 25 Dec).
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
        // Review, 25 Dec: neither is excused, and 210 bytes under an id held twice prove no download either, so it is unread: HOLD,
        // never PASS (it was FAIL while the status from responseReceived was trusted). With proven weights it still FAILs.
        const result = await tracker.result();
        expect(result.verdict).toBe('HOLD');
        expect(result.codes).toEqual(['speech-status-ambiguous']);
        expect(result.evidence.speech.reuse.answeredFromCache).toBe(0);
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
    it('negative control: a first load still running at the switch holds, although both weights had arrived', () => onFakeClock(async () => {
        const b = await loadedOnce();
        const t = straddling(b, SMALL, 'late');
        t.bytes(10);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['speech-still-loading-at-switch'] });
    }), 10_000);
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
    const RUNTIME = at('/assets/transformers-v2-ort/ort-wasm-simd-threaded.wasm');
    /** PO 2026-12-26: both models arrived once and were reused; one unfinished record of the shared runtime file says nothing against that. */
    const NOTED = { verdict: 'PASS', codes: [], notes: ['runtime-still-loading-at-switch'] };
    it('negative control: that note never covers bytes: the runtime file fetched again after the switch is not a clean reuse', async () => {
        for (const already of [true, false]) {
            const b = await loadedOnce();
            if (already) b.load('worker', RUNTIME);
            straddling(b, RUNTIME, 'late').bytes(10);
            b.reopen();
            b.load('worker', RUNTIME, { bytes: MB });
            expect((await b.tracker.result()).verdict).not.toBe('PASS');
        }
    });
    it('negative control: that note never covers bytes of its own: a first runtime load still arriving after the switch holds, with no second request', async () => {
        const b = await loadedOnce();
        const t = straddling(b, RUNTIME, 'late');
        t.bytes(10);
        b.reopen();
        t.bytes(8 * MB); t.finish(8 * MB + 10);
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['runtime-still-loading-at-switch'], notes: [], evidence: { runtime: { reuse: { requests: 0, networkBytes: 8 * MB } } } });
        // Pure: any byte after the switch, and headers of a 304 that only confirm the kept copy.
        const late = (bytes: number, status: number) => judgeModelReuse([...FIRST, loaded('runtime', { status, bytes, finished: false, acrossSwitch: { bytes, again: false } })], SWITCHES).verdict;
        expect([late(1, 200), late(0, 200), late(210, 304)]).toEqual(['HOLD', 'PASS', 'PASS']);
    });
    it('negative control: that note never covers a model: a speech or meaning file still loading beside it holds', async () => {
        const b = await loadedOnce();
        b.load('worker', RUNTIME);
        straddling(b, RUNTIME, 'late').bytes(10);
        straddling(b, MEANING, 'meaning-late').bytes(0);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['meaning-still-loading-at-switch'] });
    });
    /** The page starts its next worker, as the app does after a reload. */
    const openAgain = async (b: { openWorker: () => void }) => { b.openWorker(); await new Promise((r) => { setTimeout(r, 0); }); };
    it('a worker only detached, never said to be gone: its unfinished runtime record alone is noted, not a HOLD (PO, 26 Dec)', async () => {
        const b = await loadedOnce();
        b.load('worker', RUNTIME);
        straddling(b, RUNTIME, 'unwatched').bytes(10);
        b.detachWorker();
        await openAgain(b);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject(NOTED);
    });
    it('with no word from the browser that a closed worker is gone, its unfinished runtime record is noted', async () => {
        const b = await loadedOnce({ browserSession: false });
        b.load('worker', RUNTIME);
        straddling(b, RUNTIME, 'unwatched').bytes(10);
        b.closeWorker();
        await openAgain(b);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject(NOTED);
    });
    it('another worker being gone ends nothing for this one, so it is still noted', async () => {
        const b = await loadedOnce();
        b.load('worker', RUNTIME);
        straddling(b, RUNTIME, 'mine').bytes(10);
        b.goneElsewhere();
        b.reopen();
        expect(await b.tracker.result()).toMatchObject(NOTED);
    });
    it('nightly 51944661397: a load cut off because its worker is gone before the switch is over, so it does not hold', async () => {
        const b = await loadedOnce();
        b.load('worker', RUNTIME);
        const t = straddling(b, RUNTIME, 'cut-off');
        t.bytes(10);
        b.closeWorker();
        await openAgain(b);
        b.reopen();
        expect(await b.tracker.result()).toMatchObject({ verdict: 'PASS', codes: [] });
    });
    it('a worker that ends only after the switch leaves its load straddling it, and is noted', async () => {
        const b = await loadedOnce();
        b.load('worker', RUNTIME);
        const t = straddling(b, RUNTIME, 'late');
        t.bytes(10);
        b.reopen();
        b.closeWorker();
        await openAgain(b);
        expect(await b.tracker.result()).toMatchObject(NOTED);
    });
    it('negative control: a worker that ended part-way through the only copy of the speech weights is not a first load', async () => {
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker();
        await new Promise((r) => { setTimeout(r, 0); });
        b.load('worker', MEANING);
        straddling({ ...b, tracker, reopen: () => undefined }, SPEECH, 'cut-off').bytes(MB);
        b.closeWorker();
        await openAgain(b);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        expect(await tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['speech-first-load-not-witnessed'] });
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
        // Nightly 51690450753: a watch that never started, or half a live record, also leaves the normal-mode cache unproven.
        ['the watch cannot start', { attach: false }, () => undefined, ['speech-first-load-not-witnessed', 'meaning-first-load-not-witnessed', 'http-cache-not-proven', 'not-started', 'model-request-not-recorded']],
        ['the worker half of the record is not live', { probes: ['page'] }, () => undefined, ['http-cache-not-proven', 'record-not-live']],
        ['the page half of the record is not live', { probes: ['worker'] }, () => undefined, ['http-cache-not-proven', 'record-not-live']],
        ['the record is lost', {}, (b: { cdp: EventEmitter }) => b.cdp.emit('close'), ['record-lost']],
        ['a service worker opens', {}, (b: { context: EventEmitter }) => b.context.emit('serviceworker'), ['service-worker-opened']],
        ['a second page is open', { pages: 2 }, () => undefined, ['another-page-open']],
        ['another page opens after the switch', {}, (b: { context: EventEmitter }) => b.context.emit('page'), ['another-page-open']],
    ])('holds when %s', (_name, options, happen, codes) => onFakeClock(async () => {
        const b = await loadedOnce(options as Parameters<typeof browser>[0]);
        b.reopen();
        happen(b);
        expect(await b.tracker.result()).toMatchObject({ verdict: 'HOLD', codes });
    }), 10_000);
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

describe('nightly 51690450753: the HTTP cache in normal mode is proven by a cacheable repeat, never assumed', () => {
    const WASM = at('/assets/transformers-v2-ort/ort-wasm-simd.wasm');
    async function switched(options: Parameters<typeof browser>[0], repeat: 'runtime' | 'speech' | 'none', httpCache?: 'disabled') {
        const b = browser(options);
        const tracker = await trackModelReuse(b.page, SITE, httpCache ? { httpCache } : {});
        b.openWorker();
        await new Promise((r) => { setTimeout(r, 0); });
        b.load('worker', SPEECH); b.load('worker', MEANING); b.load('worker', WASM);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        if (repeat === 'runtime') b.load('worker', WASM);
        if (repeat === 'speech') b.load('worker', SPEECH);
        return { tracker, ...b };
    }
    it('control: the repeat answered by the kept copy shows the cache on; a runtime file downloaded again is then a real FAIL', async () => {
        const { tracker } = await switched({}, 'runtime');
        expect(await tracker.httpCache()).toEqual({ disabled: false, by: 'probe' });
        expect(tracker.cacheRepeats()).toEqual({ page: 'served', worker: 'served' });
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
        expect(await (await switched({}, 'none')).tracker.result()).toMatchObject({ verdict: 'PASS', codes: [] });
    });
    it('route control: a repeat that comes back whole (a routed page) is no cache on; it never passes, and the runtime repeat holds', async () => {
        for (const repeat of ['none', 'runtime'] as const) {
            const { tracker } = await switched({ cacheRepeat: 'refetched', commandLine: ['--no-first-run'] }, repeat);
            expect(await tracker.httpCache()).toEqual({ disabled: null, by: 'probe-refetched' });
            expect(tracker.cacheRepeats()).toEqual({ page: 'refetched', worker: 'refetched' });
            const result = await tracker.result();
            expect(result.verdict).toBe('HOLD');
            expect(result.codes).toEqual(repeat === 'runtime' ? ['runtime-again-cache-mode-unread', 'http-cache-not-proven'] : ['http-cache-not-proven']);
        }
    });
    it('negative control: a repeated speech model FAILs whatever the cache: refetched, unproven or explicitly off', () => onFakeClock(async () => {
        for (const [options, mode] of [[{ cacheRepeat: 'refetched' }, undefined], [{ cacheRepeat: 'none' }, undefined], [{}, 'disabled']] as const) {
            const { tracker } = await switched(options, 'speech', mode);
            const result = await tracker.result();
            expect(result.verdict).toBe('FAIL');
            expect(result.codes[0]).toBe('speech-model-downloaded-again');
        }
    }), 30_000);
    it('no repeat on record is unproven, and holds; one requester served and the other whole again is not on', () => onFakeClock(async () => {
        const none = await switched({ cacheRepeat: 'none' }, 'none');
        expect(await none.tracker.httpCache()).toEqual({ disabled: null, by: 'unproven' });
        expect(await none.tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['http-cache-not-proven'] });
        const half = await switched({ probes: ['page'] }, 'none');
        expect(await half.tracker.httpCache()).toEqual({ disabled: null, by: 'unproven' });
    }), 30_000);
    it('control (review, 25 Dec): a normal-mode caller with the cache-off launch flags never qualifies on the flags alone', () => onFakeClock(async () => {
        const flags = ['--no-first-run', '--disable-cache', '--disk-cache-size=0'];
        for (const [cacheRepeat, by] of [['refetched', 'probe-refetched'], ['none', 'unproven'], ['no-extra', 'unproven']] as const) {
            const { tracker } = await switched({ commandLine: flags, cacheRepeat }, 'runtime');
            expect(await tracker.launchCacheFlags()).toBe(true);
            expect(await tracker.httpCache()).toEqual({ disabled: null, by });
            const result = await tracker.result();
            expect(result.verdict).toBe('HOLD');
            expect(result.codes).toEqual(['runtime-again-cache-mode-unread', 'http-cache-not-proven']);
        }
        // With the flags and a kept copy proven, the cache is on (as measured), so the runtime repeat is a real FAIL.
        const kept = await switched({ commandLine: flags }, 'runtime');
        expect(await kept.tracker.httpCache()).toEqual({ disabled: false, by: 'probe' });
        expect(await kept.tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
    }), 30_000);
    it('a repeat with no true status reported (no responseReceivedExtraInfo) is unproven, never a kept copy', () => onFakeClock(async () => {
        const { tracker } = await switched({ cacheRepeat: 'no-extra' }, 'none');
        expect(tracker.cacheRepeats()).toEqual({ page: 'unread', worker: 'unread' });
        expect(await tracker.httpCache()).toEqual({ disabled: null, by: 'unproven' });
        expect(await tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['http-cache-not-proven'] });
    }), 30_000);
    it('explicit-off: every ACK, yet a kept copy answered the repeat, is contradictory and holds; a whole refetch alone is never off', async () => {
        const { tracker } = await switched({ cacheRepeat: 'served' }, 'runtime', 'disabled');
        expect(await tracker.httpCache()).toEqual({ disabled: null, by: 'probe-contradicts-off' });
        expect(await tracker.result()).toMatchObject({ verdict: 'HOLD', codes: ['runtime-again-cache-mode-unread', 'http-cache-not-proven'] });
        // Normal mode, whole refetches only: not on, and not a deliberate off either (runtime repeat holds, never evidence).
        const whole = await switched({ cacheRepeat: 'refetched' }, 'runtime');
        expect((await whole.tracker.httpCache()).disabled).toBeNull();
        expect((await whole.tracker.result()).codes).toContain('runtime-again-cache-mode-unread');
    }, 30_000);
    it('an explicitly witnessed cache-off (its own setting, every worker confirming) makes a runtime repeat evidence, never a FAIL', async () => {
        const { tracker } = await switched({}, 'runtime', 'disabled');
        expect(await tracker.httpCache()).toEqual({ disabled: true, by: 'witness' });
        const result = await tracker.result();
        expect(result.codes).not.toContain('runtime-downloaded-again');
        expect(result.codes).not.toContain('http-cache-not-proven');
        expect(result.evidence.runtime.reuse.requests).toBe(1);
    });
    it('the judge alone: absent cache is judged as before; a cache shown on FAILs a runtime repeat; null holds', () => {
        const repeat = [...FIRST, { family: 'runtime' as const, phase: 'first' as const, weights: false, status: 200, bytes: MB, finished: true },
            { family: 'runtime' as const, phase: 'reuse' as const, weights: false, status: 200, bytes: MB, finished: true, again: true }];
        expect(judgeModelReuse(repeat, SWITCHES).codes).toEqual(['runtime-downloaded-again']);
        expect(judgeModelReuse(repeat, SWITCHES, [], { disabled: false, by: 'probe' }).codes).toEqual(['runtime-downloaded-again']);
        expect(judgeModelReuse(repeat, SWITCHES, [], { disabled: true, by: 'witness' }).verdict).toBe('PASS');
        expect(judgeModelReuse(repeat, SWITCHES, [], { disabled: null, by: 'probe-contradicts-off' }).codes).toEqual(['runtime-again-cache-mode-unread', 'http-cache-not-proven']);
        expect(judgeModelReuse(repeat, SWITCHES, [], null).codes).toEqual(['runtime-again-cache-mode-unread', 'http-cache-not-proven']);
        expect(judgeModelReuse(FIRST, SWITCHES, [], { disabled: null, by: 'probe-refetched' }).codes).toEqual(['http-cache-not-proven']);
    });
});

describe('review, 25 Dec: the cacheable repeat cannot be faked by event order, redirects, other ids or a worker before its ACK', () => {
    const tick = () => new Promise((r) => { setTimeout(r, 0); });
    const cacheUrl = (mark: string, from: string) => at(`/favicon.ico?v=${mark}-cache-${from}`);
    async function cacheOf(options: Parameters<typeof browser>[0], httpCache?: 'disabled') {
        const b = browser(options);
        const tracker = await trackModelReuse(b.page, SITE, httpCache ? { httpCache } : {});
        b.openWorker(); await tick();
        return { tracker, mode: await tracker.httpCache(), repeats: tracker.cacheRepeats() };
    }
    it('the true status arriving after responseReceived counts the same as before it: a true 304 is the kept copy', async () => {
        for (const extraOrder of ['before', 'after'] as const) {
            expect((await cacheOf({ extraOrder, cacheRepeat: 'served' })).mode).toEqual({ disabled: false, by: 'probe' });
            expect((await cacheOf({ extraOrder, cacheRepeat: 'refetched' })).mode).toEqual({ disabled: null, by: 'probe-refetched' });
        }
    }, 30_000);
    it('a redirect in front of the probe file, or into it, never counts: the hop and its id are ambiguous', () => onFakeClock(async () => {
        for (const into of [false, true]) {
            const { mode, repeats } = await cacheOf({ cacheScript: (mark, f) => {
                for (const from of ['page', 'worker']) for (const status of [200, 304]) {
                    const requestId = f.nextId();
                    const first = into ? at(`/elsewhere?v=${mark}`) : cacheUrl(mark, from);
                    const second = into ? cacheUrl(mark, from) : at(`/elsewhere?v=${mark}`);
                    f.say(from, 'Network.requestWillBeSent', { requestId, request: { url: first, method: 'GET', headers: {} } });
                    f.say(from, 'Network.requestWillBeSent', { requestId, request: { url: second, method: 'GET', headers: {} }, redirectResponse: { status: 301 } });
                    f.say('page', 'Network.responseReceivedExtraInfo', { requestId, statusCode: status });
                    f.say(from, 'Network.responseReceived', { requestId, response: { status: 200 } });
                    f.say(from, 'Network.loadingFinished', { requestId, encodedDataLength: status === 304 ? 228 : 15_647 });
                }
            } });
            expect(repeats).toEqual({ page: 'unread', worker: 'unread' });
            expect(mode).toEqual({ disabled: null, by: 'unproven' });
        }
    }), 30_000);
    it('an unrelated 304 between the two asks, for another URL or under the same id elsewhere, never turns a repeat into cache proof', () => onFakeClock(async () => {
        for (const sameId of [false, true]) {
            const { mode } = await cacheOf({ cacheScript: (mark, f) => {
                for (const from of ['page', 'worker']) {
                    f.load(from, cacheUrl(mark, from), { bytes: 15_647, extra: 200, playwright: false });
                    const requestId = f.nextId();
                    // The second ask: its own true status is never reported.
                    f.say(from, 'Network.requestWillBeSent', { requestId, request: { url: cacheUrl(mark, from), method: 'GET', headers: {} } });
                    // An unrelated request answered 304: another URL with its own id, or another session reusing this very id.
                    const other = sameId ? requestId : f.nextId();
                    f.say(from === 'page' ? 'worker' : 'page', 'Network.requestWillBeSent', { requestId: other, request: { url: at('/unrelated.js'), method: 'GET', headers: {} } });
                    f.say('page', 'Network.responseReceivedExtraInfo', { requestId: other, statusCode: 304 });
                    f.say(from, 'Network.responseReceived', { requestId, response: { status: 200 } });
                    f.say(from, 'Network.loadingFinished', { requestId, encodedDataLength: 228 });
                }
            } });
            expect(mode).toEqual({ disabled: null, by: 'unproven' });
        }
    }), 30_000);
    it('explicit-off: a worker\'s cacheable repeat before that worker\'s own ACK leaves off unshown; after its ACK it qualifies', async () => {
        for (const early of [true, false]) {
            const { mode, tracker } = await cacheOf({ lateAck: ['p'], cacheScript: async (mark, f) => {
                // The probe's own worker: attached, asked to turn its cache off, and answering only when released.
                f.attach('p');
                await f.tick();
                if (!early) { f.ackLate(); await f.tick(); }
                f.load('p', cacheUrl(mark, 'worker'), { bytes: 15_647, extra: 200, playwright: false });
                f.load('p', cacheUrl(mark, 'worker'), { bytes: 15_647, extra: 200, playwright: false });
                f.load('page', cacheUrl(mark, 'page'), { bytes: 15_647, extra: 200, playwright: false });
                f.load('page', cacheUrl(mark, 'page'), { bytes: 15_647, extra: 200, playwright: false });
                if (early) { f.ackLate(); await f.tick(); }
            } }, 'disabled');
            expect(mode).toEqual(early ? { disabled: null, by: 'page-only' } : { disabled: true, by: 'witness' });
            expect(tracker.workerCacheCounts().beforeAnswer).toBe(early ? 2 : 0);
        }
    }, 30_000);
});

describe('review, 25 Dec (rulings A and B): explicit-off needs the app\'s own workers\' ACKs and both repeats whole again', () => {
    const tick = () => new Promise((r) => { setTimeout(r, 0); });
    const cacheUrl = (mark: string, from: string) => at(`/favicon.ico?v=${mark}-cache-${from}`);
    /** The probe's own worker ('p'), which attaches during the probe and confirms its own cache off at once. */
    const probeWorker = (repeat: 'refetched' | 'served') => async (mark: string, f: Parameters<NonNullable<Parameters<typeof browser>[0]>['cacheScript'] & object>[1]) => {
        f.attach('p'); await f.tick();
        f.load('p', at(`/favicon.ico?v=${mark}-worker`), { bytes: 500, playwright: false });
        for (const from of ['p', 'page']) {
            const url = cacheUrl(mark, from === 'p' ? 'worker' : 'page');
            f.load(from, url, { bytes: 15_647, extra: 200, playwright: false });
            f.load(from, url, repeat === 'refetched' ? { bytes: 15_647, extra: 200, playwright: false } : { bytes: 228, extra: 304, playwright: false });
        }
    };
    it('ruling A control: no app worker, only the probe\'s own worker ACKs: observed() then httpCache() is page-only, and two reads agree', async () => {
        const b = browser({ probes: ['page'], cacheScript: probeWorker('refetched') });
        const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
        await tracker.observed();
        const first = await tracker.httpCache();
        expect(first).toEqual({ disabled: null, by: 'page-only' });
        expect(await tracker.httpCache()).toEqual(first);
        expect(tracker.workerCacheCounts().acked).toBe(1); // the probe worker's ACK, which does not count for the app
        // The same with httpCache() first.
        const c = browser({ probes: ['page'], cacheScript: probeWorker('refetched') });
        expect(await (await trackModelReuse(c.page, SITE, { httpCache: 'disabled' })).httpCache()).toEqual({ disabled: null, by: 'page-only' });
    }, 30_000);
    it('with an app worker that confirmed off before the probe, both repeats whole again is witness; a kept copy contradicts it', async () => {
        for (const [repeat, mode] of [['refetched', { disabled: true, by: 'witness' }], ['served', { disabled: null, by: 'probe-contradicts-off' }]] as const) {
            const b = browser({ probes: ['page'], cacheScript: probeWorker(repeat) });
            const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
            b.openWorker(); await tick();
            await tracker.observed();
            expect(await tracker.httpCache()).toEqual(mode);
            expect(await tracker.httpCache()).toEqual(mode);
        }
    }, 30_000);
    it('ruling B control: explicit-off with a redirect in front of the probe file, or no true status, is unproven, never witness', () => onFakeClock(async () => {
        const redirected = browser({ cacheScript: (mark, f) => {
            for (const from of ['page', 'worker']) for (let n = 0; n < 2; n += 1) {
                const requestId = f.nextId();
                f.say(from, 'Network.requestWillBeSent', { requestId, request: { url: cacheUrl(mark, from), method: 'GET', headers: {} } });
                f.say(from, 'Network.requestWillBeSent', { requestId, request: { url: at(`/elsewhere?v=${mark}`), method: 'GET', headers: {} }, redirectResponse: { status: 301 } });
                f.say('page', 'Network.responseReceivedExtraInfo', { requestId, statusCode: 200 });
                f.say(from, 'Network.responseReceived', { requestId, response: { status: 200 } });
                f.say(from, 'Network.loadingFinished', { requestId, encodedDataLength: 15_647 });
            }
        } });
        const r = await trackModelReuse(redirected.page, SITE, { httpCache: 'disabled' });
        redirected.openWorker(); await tick();
        expect(r.cacheRepeats()).toEqual({ page: 'unread', worker: 'unread' });
        expect(await r.httpCache()).toEqual({ disabled: null, by: 'unproven' });
        const silent = browser({ cacheRepeat: 'no-extra' });
        const s = await trackModelReuse(silent.page, SITE, { httpCache: 'disabled' });
        silent.openWorker(); await tick();
        expect(await s.httpCache()).toEqual({ disabled: null, by: 'unproven' });
        expect(await s.result()).toMatchObject({ verdict: 'HOLD' });
        expect((await s.result()).codes).toContain('http-cache-not-proven');
    }), 30_000);
});

describe('review, 25 Dec: an id that turns ambiguous later can neither hide a proven model download nor qualify a repeat as reuse', () => {
    const tick = () => new Promise((r) => { setTimeout(r, 0); });
    const WASM = at('/assets/transformers-v2-ort/ort-wasm-simd.wasm');
    /** A model request whose true status arrives while its id is unique; afterwards another target sends a request under that id. */
    const laterAmbiguous = (b: ReturnType<typeof browser>, url: string, bytes: number, statusCode: number) => {
        const requestId = `amb-${url.length}-${bytes}-${statusCode}`;
        b.cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method: 'Network.requestWillBeSent', params: { requestId, request: { url, method: 'GET', headers: {} } } }) });
        b.cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode });
        for (const [method, params] of [['Network.responseReceived', { requestId, response: { status: 200 } }], ['Network.dataReceived', { requestId, encodedDataLength: bytes }],
            ['Network.loadingFinished', { requestId, encodedDataLength: bytes }]] as const) {
            b.cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method, params }) });
        }
        // Another target's request under the same id, after the status was assigned (the page's own session here).
        b.cdp.emit('Network.requestWillBeSent', { requestId, request: { url: at('/unrelated.js'), method: 'GET', headers: {} } });
    };
    async function switchedWith(after: (b: ReturnType<typeof browser>) => void) {
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker(); await tick();
        b.load('worker', SPEECH); b.load('worker', MEANING);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        after(b);
        return tracker.result();
    }
    it('a speech repeat whose 304 was assigned before its id turned ambiguous is unread (HOLD), never reuse', async () => {
        const result = await switchedWith((b) => laterAmbiguous(b, SPEECH, 228, 304));
        expect(result.verdict).toBe('HOLD');
        expect(result.codes).toContain('speech-status-ambiguous');
        expect(result.evidence.speech.reuse.answeredFromCache).toBe(0);
    }, 30_000);
    it('proven weights still FAIL under an ambiguous id: a 304 assigned earlier cannot hide them', async () => {
        for (const family of [SPEECH, MEANING]) {
            const result = await switchedWith((b) => laterAmbiguous(b, family, MB, 304));
            expect(result.verdict).toBe('FAIL');
            expect(result.codes[0]).toBe(family === SPEECH ? 'speech-model-downloaded-again' : 'meaning-model-downloaded-again');
        }
    }, 30_000);
    it('a runtime file\'s earlier arrival under an id that turned ambiguous: a proven one makes the repeat a FAIL; an unread one HOLDs', async () => {
        // The first arrival: whole bytes (proven), then its id turns ambiguous; the repeat after the switch is a real download.
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE);
        b.openWorker(); await tick();
        b.load('worker', SPEECH); b.load('worker', MEANING);
        laterAmbiguous(b, WASM, MB, 200);
        tracker.startReuse(); tracker.switched('open-mic', true); tracker.switched('focus-points', true);
        b.load('worker', WASM);
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
        // The first arrival had only headers' bytes under an ambiguous id: whether the file had arrived is unread.
        const c = browser();
        const t2 = await trackModelReuse(c.page, SITE);
        c.openWorker(); await tick();
        c.load('worker', SPEECH); c.load('worker', MEANING);
        laterAmbiguous(c, WASM, 228, 304);
        t2.startReuse(); t2.switched('open-mic', true); t2.switched('focus-points', true);
        c.load('worker', WASM);
        const held = await t2.result();
        expect(held.verdict).toBe('HOLD');
        expect(held.codes).toContain('runtime-status-ambiguous');
    }, 30_000);
    it('the judge alone: proven weights FAIL, unread bytes HOLD, and an ambiguous first arrival of proven weights still counts as witnessed', () => {
        const amb = (o: Partial<ModelTransfer>): ModelTransfer => ({ family: 'speech', phase: 'reuse', weights: true, status: null, bytes: MB, finished: true, statusAmbiguous: true, ...o });
        expect(judgeModelReuse([...FIRST, amb({})], SWITCHES).codes).toEqual(['speech-model-downloaded-again']);
        expect(judgeModelReuse([...FIRST, amb({ bytes: 228 })], SWITCHES).codes).toEqual(['speech-status-ambiguous']);
        expect(judgeModelReuse([amb({ phase: 'first' }), loaded('meaning')], SWITCHES).verdict).toBe('PASS');
    });
});

describe('review, 25 Dec (diagnostic): explicit-off with missing request coverage reads page-only, not witness', () => {
    it('a model request Playwright saw that is not on record, or none from any worker, leaves the workers\' cache mode not shown', async () => {
        const b = browser();
        const tracker = await trackModelReuse(b.page, SITE, { httpCache: 'disabled' });
        b.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
        b.playwrightSees(SPEECH); // seen by Playwright, never on the CDP record
        const seen = await tracker.observed();
        expect(seen.faults).toContain('model-request-not-recorded');
        expect(await tracker.httpCache()).toEqual({ disabled: null, by: 'page-only' });
        // Control: the same watch with the request on record reads witness.
        const c = browser();
        const ok = await trackModelReuse(c.page, SITE, { httpCache: 'disabled' });
        c.openWorker(); await new Promise((r) => { setTimeout(r, 0); });
        c.load('worker', SPEECH);
        await ok.observed();
        expect(await ok.httpCache()).toEqual({ disabled: true, by: 'witness' });
    }, 30_000);
});

/**
 * Nightly 51804393186 (J3.a, J3.b `model-request-not-recorded`): Playwright attaches to every new worker as well, and lets it run
 * before this watch has heard from it, so a worker's first request can be missing here while Playwright holds it. Its byte count
 * can show a second download; only a true 304 or the browser's own timing of that answer can show a kept copy.
 */
describe('a request only Playwright saw: bytes fail, and only the browser\'s own word makes it reuse', () => {
    const RUNTIME = at('/assets/transformers-v2-ort/ort-wasm-simd-threaded.wasm');
    const HEADERS = 300;
    type Seen = { body?: number; status?: number; fails?: boolean; sizes?: 'lost' | 'never' | 'missing'; worker?: boolean;
        /** What the asking worker's Resource Timing holds for it: [transferSize, encodedBodySize]; none when absent. */
        timing?: [number, number]; /** How long after the request that timing starts. */ apart?: number };
    /** Playwright's request as its API gives it: `body` network bytes, headers apart. It reports 200 for a kept copy and for a 304 alike. */
    const request = (url: string, { body = MB, status = 200, fails = false, sizes, worker = false }: Seen = {}, start = Date.now()) => ({ url: () => url, timing: () => ({ startTime: start }), failure: () => (fails ? { errorText: 'net::ERR_ABORTED' } : null),
        sizes: () => (sizes === 'never' ? new Promise(() => undefined) : sizes === 'lost' ? Promise.reject(new Error('closed'))
            : Promise.resolve(sizes === 'missing' ? {} : { requestBodySize: 0, requestHeadersSize: 200, responseBodySize: body, responseHeadersSize: HEADERS })),
        response: async () => ({ status: () => status, headers: () => ({}), fromServiceWorker: () => worker }) });
    const LOADED: Seen = { timing: [MB + 300, MB] };
    const FROM_CACHE: Seen = { body: -HEADERS, timing: [0, MB] };
    const CONFIRMED: Seen = { body: 0, timing: [300, MB] };
    async function watched() {
        const b = await loadedOnce();
        const timings: Array<{ url: string; at: number; transfer: number; encoded: number; began?: number }> = [];
        const startedAt = Date.now();
        const page = b.page as unknown as EventEmitter & { workers: () => unknown[]; evaluate: (fn: unknown, arg: string) => Promise<unknown> };
        const asWas = page.evaluate.bind(page);
        page.evaluate = async (fn, arg) => (arg.startsWith('http') ? [] : asWas(fn, arg));
        /** The same worker is the same object each time it is asked for, as Playwright gives it. */
        const workers: unknown[] = [{ evaluate: async (_: unknown, url: string) => timings.filter((t) => t.url === url) }, { evaluate: async () => { throw new Error('ended'); } }];
        page.workers = () => workers;
        /** What the page itself, or one more worker, holds of its own. */
        const alsoHeldBy = (who: 'page' | 'worker', held: typeof timings) => {
            if (who === 'worker') { workers.push({ evaluate: async () => held }); return; }
            page.evaluate = async (fn, arg) => (arg.startsWith('http') ? held : asWas(fn, arg));
        };
        /** Requests start 500 ms apart, so each has a start of its own; `at` puts one elsewhere. */
        let next = Date.now();
        const only = (url: string, seen: Seen = LOADED, finishes = true, start = next += 500) => {
            const r = request(url, seen, start);
            page.emit('request', r);
            const over = () => { page.emit('requestfinished', r); if (seen.timing) timings.push({ url, at: start + (seen.apart ?? 1), transfer: seen.timing[0], encoded: seen.timing[1] }); };
            if (finishes) over();
            return over;
        };
        /** On both records, as almost every request is. */
        const both = (url: string, seen: Seen = LOADED) => { b.load('worker', url, { bytes: Math.max(0, (seen.body ?? MB) + HEADERS), playwright: false }); only(url, seen); };
        const switchNow = async () => { await new Promise((r) => { setTimeout(r, 3); }); b.reopen(); };
        return { ...b, only, both, switchNow, timings, alsoHeldBy, startedAt };
    }
    /** The runtime was downloaded once, on both records; after the switch it is asked for as `seen`, on Playwright's record alone. */
    const after = async (seen: Seen, finishes = true) => { const w = await watched(); w.both(RUNTIME); await w.switchNow(); w.only(RUNTIME, seen, finishes); return w.tracker.result(); };
    const REUSE = { verdict: 'PASS', codes: [], evidence: { runtime: { first: { requests: 1 }, reuse: { requests: 1, networkBytes: 0, answeredFromCache: 1 } } } };

    it.each<[string, Seen]>([
        ['a 200 the browser timed as a copy from its cache', FROM_CACHE], ['a 200 the browser timed as a copy the server confirmed', CONFIRMED],
        ['the same with its header bytes counted as body, as over HTTP/2', { body: 180, timing: [300, MB] }],
        ['a true 304 with no body, with no timing at all', { status: 304, body: 0 }],
    ])('RED: %s is reuse and passes', async (_what, seen) => { expect(await after(seen)).toMatchObject(REUSE); });

    it.each<[string, Seen]>([
        ['a 200 with no body', { body: 0 }], ['a 200 with a negative body size', { body: -HEADERS }], ['a 200 whose sizes are missing', { sizes: 'missing' }],
        ['a 200 whose sizes are lost', { sizes: 'lost' }], ['a 200 too small to tell from headers', { body: 900 }], ['a 304 with a body', { status: 304, body: 900 }],
        ['a 304 with a negative body size', { status: 304, body: -HEADERS }],
        ['a 200 with no body and an unclear timing', { body: 0, timing: [5_000, MB] }], ['a 200 with no body and a timing with no body either', { body: 0, timing: [0, 0] }],
    ])('RED: %s, and no word from the browser that a copy was used, holds and is never reuse', async (_what, seen) => {
        const result = await after(seen);
        expect(result.verdict).toBe('HOLD');
        expect(result.codes).toContain('model-request-not-recorded');
        expect(result.evidence.runtime.reuse.answeredFromCache).toBe(0);
    });
    it.each<[string, Seen]>([
        ['whole', {}], ['in part', { body: MB / 4 }], ['in part, with the browser\'s timing saying a kept copy', { body: MB / 4, timing: [0, MB] }],
        ['as a 304 that carries one', { status: 304, body: MB }],
        ['by the browser\'s timing alone', { body: 0, timing: [MB + 300, MB] }], ['by the timing alone, a small file', { body: 900, timing: [1_200, 900] }],
    ])('RED: a second body that crossed the network, %s, FAILs by name', async (_what, seen) => {
        const result = await after(seen);
        expect(result.verdict).toBe('FAIL');
        expect(result.codes).toContain('runtime-downloaded-again');
    });
    it.each([['speech', SPEECH, 'speech-model-downloaded-again'], ['meaning', MEANING, 'meaning-model-downloaded-again']])('RED: a second download of the %s model that is missing here FAILs by name', async (_family, url, code) => {
        const { tracker, only, switchNow } = await watched();
        await switchNow();
        only(url);
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: [code] });
    });
    it('RED: a file whose first arrival is the missing one, then downloaded again on record, FAILs', async () => {
        const { tracker, both, only, switchNow } = await watched();
        only(RUNTIME);
        await switchNow();
        both(RUNTIME);
        expect(await tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
    });
    describe('several requests for one file, one missing here: they are counted, never guessed apart', () => {
        const two = async (recorded: Seen, missed: Seen) => { const w = await watched(); w.both(RUNTIME); await w.switchNow(); w.both(RUNTIME, recorded); w.only(RUNTIME, missed); return w; };
        it('RED: whichever the record missed, one of them brought bytes: FAIL', async () => {
            for (const [recorded, missed] of [[FROM_CACHE, LOADED], [LOADED, FROM_CACHE]]) {
                expect(await (await two(recorded, missed)).tracker.result()).toMatchObject({ verdict: 'FAIL', codes: ['runtime-downloaded-again'] });
            }
        });
        it('RED: both kept, each with its own timing: reuse. One timing for the two, or one too many: hold', async () => {
            expect(await (await two(FROM_CACHE, FROM_CACHE)).tracker.result()).toMatchObject({ verdict: 'PASS', evidence: { runtime: { reuse: { requests: 2, answeredFromCache: 2 } } } });
            expect((await (await two(FROM_CACHE, { body: 0 })).tracker.result()).codes).toContain('model-request-not-recorded');
            const w = await two(FROM_CACHE, FROM_CACHE);
            w.timings.push({ url: RUNTIME, at: Date.now() + 60_000, transfer: 0, encoded: MB }); // no request started then
            expect((await w.tracker.result()).codes).toContain('model-request-not-recorded');
        });
        it('a row here that the other records contradict holds', async () => {
            const w = await watched();
            await w.switchNow();
            w.load('worker', RUNTIME, { playwright: false }); // a whole download on this record
            w.only(RUNTIME, FROM_CACHE); w.only(RUNTIME, FROM_CACHE); // and two kept copies on the others
            expect((await w.tracker.result()).codes).toContain('model-request-not-recorded');
        });
    });
    describe('a timing proves only the request that started when it did', () => {
        it.each<[string, number]>([['from before this watch began', -60_000], ['from before the switch', -400], ['of an answer a second later', 1_000], ['just outside the same moment', 101]])(
            'RED: a kept copy %s, same file and phase, is no proof for the missed request: it holds', async (_what, apart) => {
                const result = await after({ body: 0, timing: [0, MB], apart });
                expect(result.verdict).toBe('HOLD');
                expect(result.codes).toContain('model-request-not-recorded');
                expect(result.evidence.runtime.reuse.answeredFromCache).toBe(0);
            });
        it('control: an old timing beside the request\'s own does no harm', async () => {
            const w = await watched();
            w.timings.push({ url: RUNTIME, at: Date.now() - 60_000, transfer: MB + 300, encoded: MB });
            w.both(RUNTIME); await w.switchNow(); w.only(RUNTIME, FROM_CACHE);
            expect(await w.tracker.result()).toMatchObject(REUSE);
        });
        it('RED: two timings at the request\'s start, or two requests at one timing\'s, are not told apart: they hold', async () => {
            const w = await watched();
            w.both(RUNTIME); await w.switchNow();
            const start = Date.now() + 5_000;
            w.only(RUNTIME, FROM_CACHE, true, start);
            w.timings.push({ url: RUNTIME, at: start + 20, transfer: 0, encoded: MB });
            expect((await w.tracker.result()).codes).toContain('model-request-not-recorded');
            const two = await watched();
            two.both(RUNTIME); await two.switchNow();
            two.only(RUNTIME, FROM_CACHE, true, start); two.only(RUNTIME, { body: 0 }, true, start + 40);
            expect((await two.tracker.result()).codes).toContain('model-request-not-recorded');
        });
        /** The watch began at or before `startedAt`; the clock is held there so a few milliseconds are exact. */
        it.each<[string, number, number]>([['a timing from just before the watch, within the same moment', 30, -20], ['a request from just before the watch, its timing just after it', -20, 30], ['both from just before it', -20, -20]])(
            'RED: %s proves nothing: it holds', async (_what, request, timing) => {
                vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
                try {
                    const w = await watched();
                    w.reopen();
                    w.only(RUNTIME, { ...FROM_CACHE, apart: timing - request }, true, w.startedAt + request);
                    const result = await w.tracker.result();
                    expect(result.codes).toContain('model-request-not-recorded');
                    expect(result.evidence.runtime.reuse.answeredFromCache).toBe(0);
                } finally { vi.useRealTimers(); }
            });
        it('control: the same request and timing just inside the watch are reuse', async () => {
            vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
            try {
                const w = await watched();
                w.reopen();
                w.only(RUNTIME, { ...FROM_CACHE, apart: 10 }, true, w.startedAt + 20);
                expect(await w.tracker.result()).toMatchObject({ verdict: 'PASS', codes: [] });
            } finally { vi.useRealTimers(); }
        });
        it.each(['page', 'worker'] as const)('RED: an equal timing held by the %s as well is another answer: it holds', async (who) => {
            const w = await watched();
            w.both(RUNTIME); await w.switchNow();
            w.only(RUNTIME, FROM_CACHE);
            w.alsoHeldBy(who, [{ ...w.timings[w.timings.length - 1] }]);
            const result = await w.tracker.result();
            expect(result.codes).toContain('model-request-not-recorded');
            expect(result.evidence.runtime.reuse.answeredFromCache).toBe(0);
        });
        it('RED: two equal timings in one worker, or in two documents of the page, are two answers: they hold', async () => {
            const w = await watched();
            w.both(RUNTIME); await w.switchNow(); w.only(RUNTIME, FROM_CACHE);
            w.timings.push({ ...w.timings[w.timings.length - 1] });
            expect((await w.tracker.result()).codes).toContain('model-request-not-recorded');
            const page = await watched();
            page.both(RUNTIME); await page.switchNow(); page.only(RUNTIME, FROM_CACHE);
            const last = page.timings.length - 1;
            page.timings[last] = { ...page.timings[last], began: 1 };
            await new Promise((r) => { setTimeout(r, 0); });
            page.timings.push({ ...page.timings[last], began: 2 });
            expect((await page.tracker.result()).codes).toContain('model-request-not-recorded');
        });
        it('control: one timing read three times over is still one answer', async () => {
            const w = await watched();
            w.both(RUNTIME); await w.switchNow(); w.only(RUNTIME, FROM_CACHE);
            await new Promise((r) => { setTimeout(r, 600); }); // past the watch's own second look
            expect(await w.tracker.result()).toMatchObject(REUSE);
        });
        it.each([['no start time', NaN], ['a start that was never read', -1], ['a start from before this watch', Date.now() - 60_000]])('RED: a request with %s holds', async (_what, start) => {
            const w = await watched();
            w.both(RUNTIME); await w.switchNow(); w.only(RUNTIME, FROM_CACHE, true, start);
            expect((await w.tracker.result()).codes).toContain('model-request-not-recorded');
        });
    });
    it.each<[string, Seen, boolean]>([['is still running', LOADED, false], ['failed', { fails: true }, true], ['has another status', { status: 206 }, true], ['came from a service worker', { worker: true }, true]])(
        'one that %s still holds', async (_what, seen, finishes) => {
            const result = await after(seen, finishes);
            expect(result.verdict).toBe('HOLD');
            expect(result.codes).toContain('model-request-not-recorded');
        });
    it('a count that never comes still holds, and does not wait for ever', () => onFakeClock(async () => {
        const { tracker, only, reopen } = await watched();
        reopen();
        only(RUNTIME, { sizes: 'never' });
        expect((await tracker.result()).codes).toContain('model-request-not-recorded');
    }));
    it('one asked before the switch and over only after it still holds: when its bytes came is not known', async () => {
        const { tracker, only, switchNow } = await watched();
        const finish = only(RUNTIME, LOADED, false);
        await switchNow();
        finish();
        expect((await tracker.result()).codes).toContain('model-request-not-recorded');
    });
});
