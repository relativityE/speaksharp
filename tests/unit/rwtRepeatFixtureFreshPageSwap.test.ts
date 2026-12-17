// @vitest-environment node
// Hosted J3.b run 46964120028 (on 46fcd6b8): the Practice-again take threw "Fixture swap needs a captured, idle fixture" and
// the repeat take never started. practiceAgainEvidence opens Analytics as a NEW document, so the page's fixture script starts
// again with no AudioContext and no capture, and the journey's beforeCapture (reset, then swap) runs before the Start that
// acquires the mic. This drives the REAL page script (the function injectAlignedFixtureAudio installs) through that order on
// a simulated document, and proves: the swap works on the fresh page; the first capture there plays the repeat recording
// from position 0 at the cue, never the default fixture; the rapid Retry's second readback swaps again cleanly; and the
// safeguards still refuse a swap while a take plays, after disposal, or when the take changes during the swap's decode.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    injectAlignedFixtureAudio, playFixtureAudioOnce, readFixturePlaybackState, resetFixtureAudioToStart, swapFixtureAudio,
    disposeFixtureAudio,
} from '../live/helpers/fixtureAudioStream';

const firstPath = path.resolve('tests/fixtures/rwt/focus_points_partial_tts.wav');
const repeatPath = path.resolve('tests/fixtures/rwt/focus_points_partial_repeat_tts.wav');
const firstBytes = readFileSync(firstPath);
const repeatBytes = readFileSync(repeatPath);

interface FakeBuffer { duration: number; label: string; getChannelData(): Float32Array }
interface Played { buffer: FakeBuffer | null; loop: boolean; offset: number | undefined }

/** One browser document: its own globals, AudioContext instances and played sources. */
function makeDocument(routes: Map<string, (route: { fulfill: (o: { body: Buffer }) => void }) => unknown>) {
    const played: Played[] = [];
    const contexts: FakeContext[] = [];
    class FakeContext {
        state: 'suspended' | 'running' | 'closed' = 'suspended';
        sampleRate = 16_000;
        currentTime = 0;
        constructor() { contexts.push(this); }
        async resume() { if (this.state !== 'closed') this.state = 'running'; }
        async close() { this.state = 'closed'; }
        createBuffer(_c: number, length: number) {
            const data = new Float32Array(length);
            return { duration: length / this.sampleRate, label: 'warm', getChannelData: () => data };
        }
        createBufferSource() {
            const src = {
                buffer: null as FakeBuffer | null, loop: false, onended: null as null | (() => void),
                connect() {}, disconnect() {}, stop() {},
                start(_when?: number, offset?: number) { played.push({ buffer: src.buffer, loop: src.loop, offset }); },
            };
            return src;
        }
        createConstantSource() {
            return { offset: { value: 0 }, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
        }
        createMediaStreamDestination() {
            const track = { readyState: 'live', stop() { track.readyState = 'ended'; } };
            return { stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
        }
        async decodeAudioData(bytes: ArrayBuffer) {
            const view = Buffer.from(bytes);
            const label = view.equals(firstBytes) ? 'first' : view.equals(repeatBytes) ? 'repeat' : 'unknown';
            return { duration: view.length / 32_000, label, getChannelData: () => new Float32Array(1) };
        }
    }
    const fetchFn = async (url: string) => {
        const handler = [...routes.entries()].find(([glob]) => url.endsWith(glob.replace('**', '')))?.[1];
        if (!handler) throw new Error(`no route for ${url}`);
        let body: Buffer | undefined;
        await handler({ fulfill: ({ body: b }) => { body = b; } });
        return { arrayBuffer: async () => body!.buffer.slice(body!.byteOffset, body!.byteOffset + body!.byteLength) };
    };
    const win: Record<string, unknown> = { AudioContext: FakeContext };
    const navigatorObj = { mediaDevices: { getUserMedia: async () => { throw new Error('real mic'); } } };
    return { win, navigatorObj, fetchFn, played, contexts };
}

/** A Playwright-shaped page whose goto starts a new document and re-runs every init script, as Chromium does. */
function makePage() {
    const routes = new Map<string, (route: { fulfill: (o: { body: Buffer }) => void }) => unknown>();
    const scripts: { fn: (arg: unknown) => void; arg: unknown }[] = [];
    let doc = makeDocument(routes);
    const enter = () => {
        vi.stubGlobal('window', doc.win);
        vi.stubGlobal('navigator', doc.navigatorObj);
        vi.stubGlobal('fetch', doc.fetchFn);
    };
    const page = {
        route: async (glob: string, handler: (route: { fulfill: (o: { body: Buffer }) => void }) => unknown) => { routes.set(glob, handler); },
        addInitScript: async (fn: (arg: unknown) => void, arg: unknown) => { scripts.push({ fn, arg }); },
        goto: async () => {
            doc = makeDocument(routes);
            enter();
            for (const s of scripts) s.fn(s.arg);
        },
        evaluate: async <A, R>(fn: (arg: A) => R | Promise<R>, arg?: A) => { enter(); return fn(arg as A); },
        /** The product's Start: it acquires the mic through the page's getUserMedia. */
        start: async () => { enter(); return (doc.navigatorObj.mediaDevices.getUserMedia as (c: unknown) => Promise<unknown>)({ audio: true }); },
        get doc() { return doc; },
    };
    return page;
}

afterEach(() => { vi.unstubAllGlobals(); });

const consent: string[] = [];
/** The journey's beforeCapture for the Practice-again take, in its order: reset, swap, then the consent readback. */
async function beforeCapture(page: ReturnType<typeof makePage>, label: string) {
    await resetFixtureAudioToStart(page as never);
    await swapFixtureAudio(page as never, repeatPath);
    consent.push(label);
}

describe('J3.b Practice-again repeat recording on a fresh document (hosted run 46964120028)', () => {
    it('swaps before the Start on a new document; that take and the rapid Retry play the repeat recording from position 0', async () => {
        const page = makePage();
        await injectAlignedFixtureAudio(page as never, firstPath, { playback: 'cue-loop' });

        // First take on its own document: the default fixture is what plays.
        await page.goto();
        await page.start();
        await playFixtureAudioOnce(page as never);
        expect(page.doc.played.filter((p) => p.buffer?.label !== 'warm').map((p) => p.buffer?.label)).toEqual(['first']);

        // practiceAgainEvidence: page.goto(`/analytics/${id}`) — a new document with no AudioContext and no capture.
        await page.goto();
        expect(page.doc.contexts).toHaveLength(0);
        consent.length = 0;
        await beforeCapture(page, 'saved Practice-again Start');
        const armed = await readFixturePlaybackState(page as never);
        expect(armed.phase).toBe('waiting-for-capture');
        expect(armed.durationSeconds).toBeCloseTo(repeatBytes.length / 32_000, 6);

        // The Start acquires the mic; the take plays the swapped recording at the cue, from position 0.
        await page.start();
        expect(page.doc.contexts).toHaveLength(1); // the swap's context is the capture's context
        expect((await readFixturePlaybackState(page as never)).phase).toBe('ready');
        await playFixtureAudioOnce(page as never);
        const saveTake = page.doc.played.filter((p) => p.buffer?.label !== 'warm');
        expect(saveTake.map((p) => [p.buffer?.label, p.offset])).toEqual([['repeat', 0]]);

        // The completed review's rapid Retry: the second readback resets and swaps again while the capture is live.
        await beforeCapture(page, 'rapid Retry');
        expect((await readFixturePlaybackState(page as never)).phase).toBe('ready');
        await playFixtureAudioOnce(page as never);
        expect(page.doc.played.filter((p) => p.buffer?.label !== 'warm').map((p) => [p.buffer?.label, p.offset]))
            .toEqual([['repeat', 0], ['repeat', 0]]);
        expect(consent).toEqual(['saved Practice-again Start', 'rapid Retry']);
    });

    it('a new document has no AudioContext yet, and the swap still succeeds (the hosted run threw here)', async () => {
        const page = makePage();
        await injectAlignedFixtureAudio(page as never, firstPath, { playback: 'cue-loop' });
        await page.goto();
        expect(page.doc.contexts).toHaveLength(0);
        await expect(swapFixtureAudio(page as never, repeatPath)).resolves.toBeGreaterThan(0);
    });

    it('keeps the safeguards: no swap while a take plays, after disposal, or when the take changes during the decode', async () => {
        const page = makePage();
        await injectAlignedFixtureAudio(page as never, firstPath, { playback: 'cue-loop' });
        await page.goto();
        await page.start();
        await playFixtureAudioOnce(page as never);
        await expect(swapFixtureAudio(page as never, repeatPath)).rejects.toThrow('Fixture swap needs an idle fixture');

        // A reset that lands while the swap decodes makes the swap obsolete.
        await resetFixtureAudioToStart(page as never);
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        let decoding!: () => void;
        const inDecode = new Promise<void>((r) => { decoding = r; });
        const decode = page.doc.contexts[0].decodeAudioData.bind(page.doc.contexts[0]);
        page.doc.contexts[0].decodeAudioData = async (b: ArrayBuffer) => { decoding(); await gate; return decode(b); };
        const pending = swapFixtureAudio(page as never, repeatPath);
        await inDecode; // the swap is now awaiting its decode
        await resetFixtureAudioToStart(page as never);
        release();
        await expect(pending).rejects.toThrow('Fixture capture changed during the swap');

        await disposeFixtureAudio(page as never);
        await expect(swapFixtureAudio(page as never, repeatPath)).rejects.toThrow('Fixture swap needs an idle fixture');
    });
});
