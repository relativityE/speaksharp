/**
 * Nightly 51690450753, J1.a: a truthful bar on a fast link. The browser reports received bytes in messages, and on a one-second
 * download a message that arrives 60 ms late is worth more than the bar's whole allowance. The bar must be judged against what
 * the browser had when the page showed it. The real witness and the real recorder run here over a scripted browser: 80 MB in one
 * second, with a set delay between an event and its message.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { trackModelReuse } from '../live/helpers/modelReuseWitness';
import { startBarRecorder, type BarReading } from '../live/helpers/rwtDownloadBar';

const ORIGIN = 'https://app.test';
const SITE = { origin: ORIGIN, speechRoot: '/models/speech', meaningRoot: '/models/meaning' };
const FILES = ['encoder', 'decoder'].map((name) => `${ORIGIN}${SITE.speechRoot}/onnx/${name}.onnx`);
const pins = () => ({ speech: { family: 'speech', cacheName: 'speech', files: FILES.map((url) => ({ url, bytes: 40_000_000, sha256: null })) }, meaning: null }) as never;
const START = Date.UTC(2026, 11, 25);
const DOWNLOAD_MS = 1_000;
const STEP_MS = 10;
/** The browser's event clock has its own zero (seconds since some boot); only a request carries both clocks. */
const eventClock = (wall: number, offMs = 0) => ({ timestamp: (wall - START + offMs) / 1000 + 4_321.5 });
const shows = (pct: number): BarReading => ({ indicator: { pct, fill: pct, word: pct >= 100 ? 'complete' : 'downloading' }, micPct: pct, status: null, meaning: null,
    meaningShown: false, sizeText: false, startEnabled: false, meaningReady: false });

type Times = { wallTime?: unknown; timestamp?: unknown };
/**
 * `barAt`: what the page shows once `share` percent of the bytes are here. Delays: the event's message, and the page's own.
 * `clock`: each file's own event clock, minus the common one, in ms. `ask`, `data`: a request's or a byte event's times, spoiled.
 * `shownAs`: the time the page sends with a reading. `other`: another request's own times.
 */
async function download({ bytesLate = 0, readingLate = 0, barAt = (share: number) => share, clock = [0, 0], ask = (t: Times): Times => t, data = (t: Times): Times => t,
    shownAs = (at: number): unknown => at, other = null as null | Times } = {}) {
    vi.setSystemTime(START); // each scripted download starts on time
    if (Date.now() !== START) throw new Error('the scripted clock is not in use');
    const cdp = Object.assign(new EventEmitter(), { send: async () => ({}), detach: async () => undefined });
    let binding: (source: unknown, message: unknown, atMs?: unknown) => void = () => {};
    const context = Object.assign(new EventEmitter(), { newCDPSession: async () => cdp, pages: () => [1] });
    const page = Object.assign(new EventEmitter(), { context: () => context, url: () => `${ORIGIN}/session`,
        exposeBinding: async (_name: string, fn: typeof binding) => { binding = fn; },
        evaluate: async () => true }) as unknown as Page;
    const witness = await trackModelReuse(page, SITE);
    const bars = await startBarRecorder(page, { snapshot: witness.snapshot, snapshotAt: witness.snapshotAt }, { mode: 'open-mic', pins });
    const mail: Array<{ at: number; deliver: () => void }> = [];
    const event = (wall: number, method: string, params: object) => mail.push({ at: wall + bytesLate, deliver: () => { cdp.emit(method, params); } });
    const t0 = START + 1_000;
    FILES.forEach((url, i) => {
        event(t0, 'Network.requestWillBeSent', { requestId: `r${i}`, request: { url }, ...ask({ wallTime: t0 / 1000, ...eventClock(t0, clock[i]) }) });
        event(t0, 'Network.responseReceived', { requestId: `r${i}`, response: { status: 200 } });
    });
    // Another request, asked after both files, with a clock pair of its own.
    if (other) event(t0 + 1, 'Network.requestWillBeSent', { requestId: 'other', request: { url: `${ORIGIN}${SITE.speechRoot}/config.json` }, ...other });
    if (other) event(t0 + 1, 'Network.loadingFinished', { requestId: 'other', encodedDataLength: 500 });
    for (let ms = STEP_MS; ms <= DOWNLOAD_MS; ms += STEP_MS) {
        const share = (ms / DOWNLOAD_MS) * 100;
        FILES.forEach((_url, i) => {
            event(t0 + ms, 'Network.dataReceived', { requestId: `r${i}`, encodedDataLength: 40_000_000 * (STEP_MS / DOWNLOAD_MS), ...data(eventClock(t0 + ms, clock[i])) });
            if (share === 100) event(t0 + ms, 'Network.loadingFinished', { requestId: `r${i}`, encodedDataLength: 40_000_000, ...data(eventClock(t0 + ms, clock[i])) });
        });
        const shownAt = t0 + ms + 2;
        mail.push({ at: shownAt + readingLate, deliver: () => { binding(null, { kind: 'reading', reading: shows(Math.min(100, Math.floor(barAt(share)))) }, shownAs(shownAt)); } });
    }
    mail.push({ at: t0 + DOWNLOAD_MS + 5 + readingLate, deliver: () => { binding(null, { kind: 'stored', family: 'speech', reason: 'complete', present: 2, pinned: 2 }, shownAs(t0 + DOWNLOAD_MS + 5)); } });
    for (const { at, deliver } of mail.map((m, i) => ({ ...m, i })).sort((a, b) => a.at - b.at || a.i - b.i)) {
        vi.advanceTimersByTime(Math.max(0, at - Date.now()));
        if (Date.now() !== at) throw new Error(`a message due at ${at} was delivered at ${Date.now()}`);
        deliver();
    }
    vi.advanceTimersByTime(500);
    return bars.finish();
}

describe('the download bar on a fast link: 80 MB in one second', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('control: a truthful bar whose bytes are reported at once passes', async () => {
        expect(await download()).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { cold: true, maxBarPct: 100, storedAtComplete: '2/2' } } });
    });
    it.each([60, 150, 250, 600])('RED: a truthful bar whose bytes are reported %i ms late passes', async (bytesLate) => {
        const r = await download({ bytesLate });
        expect(r).toMatchObject({ verdict: 'PASS', codes: [] });
        expect(r.evidence.speech!.maxAheadPoints).toBeLessThanOrEqual(1);
    });
    it.each([0, 150])('a bar 20 points ahead of its bytes still fails at full speed (bytes reported %i ms late)', async (bytesLate) => {
        expect((await download({ bytesLate, barAt: (share) => share + 20 })).codes).toContain('speech-ahead-of-bytes');
    });
    it.each([0, 150])('a bar that completes with a quarter still to come still fails (bytes reported %i ms late)', async (bytesLate) => {
        const r = await download({ bytesLate, barAt: (share) => (share >= 75 ? 100 : share) });
        expect(r.verdict).toBe('FAIL');
        expect(r.codes).toContain('speech-complete-before-bytes');
    });
    it('RED: an early bar is not excused because its own reading is delivered late', async () => {
        const r = await download({ readingLate: 300, barAt: (share) => (share >= 75 ? 100 : share) });
        expect(r.codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'speech-ahead-of-bytes']));
    });

    describe('every request keeps its own clock', () => {
        const early = (share: number) => (share >= 75 ? 100 : share);
        it('RED: two requesters whose event clocks are a minute apart: a truthful bar passes, late bytes or not', async () => {
            for (const clock of [[0, 60_000], [60_000, 0]]) for (const bytesLate of [0, 250]) {
                expect(await download({ clock, bytesLate })).toMatchObject({ verdict: 'PASS', codes: [] });
            }
        });
        it.each([[[0, 300]], [[300, 0]]])('RED: clocks 300 ms apart (%j) never lend an early bar the bytes still to come', async (clock) => {
            for (const bytesLate of [0, 400]) expect((await download({ clock, bytesLate, barAt: early })).codes).toContain('speech-complete-before-bytes');
        });
        it('RED: another request asked later, with a clock 300 ms behind, does not move the files\' bytes earlier', async () => {
            const other = { wallTime: (START + 1_001) / 1000, ...eventClock(START + 1_001, 300) };
            const r = await download({ other, bytesLate: 400, barAt: early });
            expect(r.codes).toContain('speech-complete-before-bytes');
            expect(await download({ other, bytesLate: 400 }), 'control: a truthful bar beside it passes').toMatchObject({ verdict: 'PASS', codes: [] });
        });
        it.each<[string, (t: Times) => Times]>([
            ['no wall time', ({ timestamp }) => ({ timestamp })], ['no event time', ({ wallTime }) => ({ wallTime })],
            ['a wall time that is not a number', (t) => ({ ...t, wallTime: Number.NaN })], ['an endless wall time', (t) => ({ ...t, wallTime: Number.POSITIVE_INFINITY })],
            ['a wall time after its arrival', (t) => ({ ...t, wallTime: (t.wallTime as number) + 5 })], ['a wall time a minute old', (t) => ({ ...t, wallTime: (t.wallTime as number) - 60 })],
        ])('a request with %s: its bytes count from their arrival, so late ones are never excused', async (_what, ask) => {
            expect((await download({ ask, bytesLate: 250 })).codes).toContain('speech-ahead-of-bytes');
            expect((await download({ ask, barAt: early })).codes).toContain('speech-complete-before-bytes');
            expect(await download({ ask }), 'control: bytes reported at once still pass').toMatchObject({ verdict: 'PASS', codes: [] });
        });
        it.each<[string, (t: Times) => Times]>([
            ['none', () => ({})], ['not a number', () => ({ timestamp: Number.NaN })], ['after the arrival', (t) => ({ timestamp: (t.timestamp as number) + 5 })],
            ['before the request was sent', () => ({ timestamp: 4_321.5 })], ['a minute early', (t) => ({ timestamp: (t.timestamp as number) - 60 })],
        ])('byte events whose own time is %s count from their arrival', async (_what, data) => {
            expect((await download({ data, bytesLate: 250 })).codes).toContain('speech-ahead-of-bytes');
            expect((await download({ data, barAt: early })).codes).toContain('speech-complete-before-bytes');
        });
    });

    describe('one request\'s bytes never go back in time', () => {
        const early = (share: number) => (share >= 75 ? 100 : share);
        const T0 = START + 1_000;
        const share = (t: Times) => ((t.timestamp as number) - eventClock(T0).timestamp) * 1000 / DOWNLOAD_MS;
        /** From 80% on: the first event's time as given, then believable times that claim an early moment (20%). */
        const backwards = (first: (t: Times) => Times) => { let n = 0; return (t: Times): Times => (share(t) < 0.795 ? t : (n += 1) <= FILES.length ? first(t) : eventClock(T0 + 200)); };
        it.each<[string, (t: Times) => Times]>([
            ['an event with no believable time', () => ({ timestamp: Number.NaN })], ['an event with a believable time', (t) => t],
        ])('RED: %s, then believable but earlier ones: an early bar is still failed', async (_what, first) => {
            for (const bytesLate of [0, 150]) {
                const r = await download({ data: backwards(first), bytesLate, barAt: early });
                expect(r.verdict).toBe('FAIL');
                expect(r.codes).toContain('speech-complete-before-bytes');
            }
        });
        it('control: one unreadable time in the middle, in true order after it: a truthful bar reported at once passes', async () => {
            let n = 0;
            expect(await download({ data: (t) => ((n += 1) === 100 ? { timestamp: Number.NaN } : t) })).toMatchObject({ verdict: 'PASS', codes: [] });
        });
    });

    it.each(['rwt-open-mic-first-session.live.spec.ts', 'helpers/rwtFocusPointsJourney.ts'])('%s hands the recorder the whole witness, its byte times included', (file) => {
        const source = readFileSync(`${process.cwd()}/tests/live/${file}`, 'utf8');
        expect(source).toMatch(/modelReuse = await trackModelReuse\(page, /);
        expect([...source.matchAll(/startBarRecorder\(([^)]*)\)/g)].map((m) => m[1].split(',')[1].trim())).toEqual(['modelReuse']);
    });

    describe('a reading with no believable time never proves a bar truthful', () => {
        const invalid: Array<[string, (at: number) => unknown]> = [['missing', () => undefined], ['not a number', () => Number.NaN], ['endless', () => Number.POSITIVE_INFINITY],
            ['text', (at) => String(at)], ['later than its arrival', (at) => at + 1_000], ['a minute old', (at) => at - 60_000]];
        it.each(invalid)('RED: %s: a truthful bar holds, and does not pass or fail', async (_what, shownAs) => {
            expect(await download({ shownAs })).toMatchObject({ verdict: 'HOLD', codes: ['bar-reading-time-unproven'] });
        });
        it.each(invalid)('%s: a bar ahead of all the browser had by its arrival still fails', async (_what, shownAs) => {
            const r = await download({ shownAs, barAt: (share) => (share >= 75 ? 100 : share) });
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'bar-reading-time-unproven']));
        });
        it.each(invalid)('RED: %s, and delivered 300 ms late: an early bar is credited with later bytes, so it holds and never passes', async (_what, shownAs) => {
            const r = await download({ shownAs, readingLate: 300, barAt: (share) => (share >= 75 ? 100 : share) });
            expect(r.verdict).not.toBe('PASS');
            expect(r.codes).toContain('bar-reading-time-unproven');
        });
        it('RED: one such reading among good ones is enough to hold', async () => {
            let n = 0;
            expect(await download({ shownAs: (at) => ((n += 1) === 40 ? Number.NaN : at) })).toMatchObject({ verdict: 'HOLD', codes: ['bar-reading-time-unproven'] });
        });
    });
});
