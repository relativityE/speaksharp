// @vitest-environment node
// Finding #9: switching products must not download either on-device model again. The judge and the listener, with every
// way the proof could be blind held rather than passed.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { judgeModelReuse, modelFamilyOf, trackModelReuse, type ModelTransfer, shippedModelSite } from '../live/helpers/modelReuseWitness';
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
        for (const fault of ['not-started', 'worker-not-watched', 'unwatched-target', 'record-lost', 'another-page-open', 'service-worker-opened', 'record-not-live'] as const) {
            expect(judgeModelReuse(FIRST, SWITCHES, [fault])).toMatchObject({ verdict: 'HOLD', codes: [fault] });
            expect(judgeModelReuse([...FIRST, loaded('speech', { phase: 'reuse' })], SWITCHES, [fault]).verdict).toBe('FAIL');
        }
    });
});

/** A browser that announces what the page and one worker fetch, the way DevTools does: a worker's messages arrive wrapped. */
function browser({ probes = ['page', 'worker'] as readonly string[], worker = 'answers' as 'answers' | 'refuses', attach = true, pages = 1 } = {}) {
    const cdp = new EventEmitter() as EventEmitter & { send: (m: string, p?: Record<string, unknown>) => Promise<unknown>; detach: () => Promise<void> };
    const detach = vi.fn(async () => undefined);
    const sent: string[] = [];
    let id = 0;
    const wrapped = (message: object) => cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify(message) });
    cdp.detach = detach;
    cdp.send = async (method, params) => {
        if (method !== 'Target.sendMessageToTarget') { sent.push(method); return undefined; }
        const asked = JSON.parse(String(params!.message)) as { id: number; method: string };
        sent.push(`worker ${asked.method}`);
        queueMicrotask(() => wrapped(worker === 'answers' ? { id: asked.id, result: {} } : { id: asked.id, error: {} }));
        return undefined;
    };
    const say = (from: string, method: string, params: object) => { if (from === 'worker') wrapped({ method, params }); else cdp.emit(method, params); };
    const load = (from: string, url: string, { bytes = MB, status = 200, end = true, serviceWorker = false, extra = undefined as number | undefined } = {}) => {
        const requestId = `r${id += 1}`;
        say(from, 'Network.requestWillBeSent', { requestId, request: { url, method: 'GET', headers: {} } });
        // Seen in Chromium: a worker's true status is announced by the PAGE's session, under the worker's own request id.
        if (extra) cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode: extra });
        say(from, 'Network.responseReceived', { requestId, response: { status, fromServiceWorker: serviceWorker } });
        if (bytes) say(from, 'Network.dataReceived', { requestId, encodedDataLength: Math.floor(bytes / 2) });
        say(from, end ? 'Network.loadingFinished' : 'Network.loadingFailed', { requestId, encodedDataLength: bytes });
    };
    const context = Object.assign(new EventEmitter(), { newCDPSession: async () => { if (!attach) throw new Error('gone'); return cdp; }, pages: () => Array.from({ length: pages }) });
    const page = { context: () => context, evaluate: async (_: unknown, mark: string) => { for (const from of probes) load(from, at(`/favicon.ico?v=${mark}-${from}`), { bytes: 500 }); } };
    return { page: page as unknown as Page, context, cdp, load, sent, detach, openWorker: () => cdp.emit('Target.attachedToTarget', { sessionId: 'w', targetInfo: { type: 'worker' } }) };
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
    it('sees a worker fetch, counts each model apart, ignores ordinary app traffic, and watches the worker before it runs', async () => {
        const { tracker, load, reopen, sent } = await loadedOnce();
        reopen();
        load('page', at('/session'));
        expect(await tracker.result()).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { first: { requests: 1, networkBytes: MB } }, meaning: { first: { requests: 1, networkBytes: MB } } } });
        expect(sent).toEqual(['Network.enable', 'Target.setAutoAttach', 'worker Network.enable', 'worker Target.setAutoAttach', 'worker Runtime.runIfWaitingForDebugger']);
    });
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
        ['the watch cannot start', { attach: false }, () => undefined, ['speech-first-load-not-witnessed', 'meaning-first-load-not-witnessed', 'not-started']],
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
            "modelReuse?.switched('focus-points', meaningReadyAfterSwitch && switchStop.pressed);", `receipt.row('${ROW}', reuse?.verdict ?? 'HOLD'`].map((text) => journey.indexOf(text));
        expect(order.every((i) => i > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(requiredAutomatedRows('focus-points-session')?.product).toContain(ROW);
    });
});
