/**
 * Nightly 51690450753, J1.a: a truthful bar on a fast link. The browser reports received bytes in messages, and on a one-second
 * download a message that arrives 60 ms late is worth more than the bar's whole allowance. The bar must be judged against what
 * the browser had when the page showed it. The real witness and the real recorder run here over a scripted browser: 80 MB in one
 * second, with a set delay between an event and its message.
 *
 * Nightly 51804393186 (J1.a, J3.a, J3.b): and in what the bar counts, each file's delivered body against its reviewed size. The
 * browser reports the network bytes of the same data apart from it (in a real browser most events carried none while the data was
 * arriving, and the whole count came at the end), and compressed files weigh less on the network.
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
const MEANING = [`${ORIGIN}${SITE.meaningRoot}/onnx/model.onnx`];
/** One file: its reviewed size, what it weighs on the network, and when it is downloaded (ms from the start). */
type File = { url: string; size: number; wire: number; from: number; to: number; status?: number; kept?: boolean; twice?: boolean; unfinished?: boolean; unrecorded?: boolean;
    /** The data length an event reports for `length` bytes handed over at `share` percent of the file. */
    delivers?: (length: number, share: number) => unknown };
const DOWNLOAD_MS = 1_000;
const file = (url: string, more: Partial<File> = {}): File => ({ url, size: 40_000_000, wire: 40_000_000, from: 0, to: DOWNLOAD_MS, ...more });
const familyOf = (url: string) => (url.includes(SITE.meaningRoot) ? 'meaning' as const : 'speech' as const);
const pinsOf = (files: File[]) => () => {
    const of = (family: 'speech' | 'meaning') => { const own = files.filter((f) => familyOf(f.url) === family);
        return own.length ? { family, cacheName: family, files: own.map((f) => ({ url: f.url, bytes: f.size, sha256: null })) } : null; };
    return { speech: of('speech'), meaning: of('meaning') } as never;
};
const START = Date.UTC(2026, 11, 25);
const STEP_MS = 10;
/** The browser's event clock has its own zero (seconds since some boot); only a request carries both clocks. */
const eventClock = (wall: number, offMs = 0) => ({ timestamp: (wall - START + offMs) / 1000 + 4_321.5 });
const shows = (pct: number, meaning: number | null = null, startEnabled = false): BarReading => ({ indicator: { pct, fill: pct, word: pct >= 100 ? 'complete' : 'downloading' }, micPct: pct, status: null,
    meaning: meaning === null ? null : { pct: meaning, fill: meaning, word: meaning >= 100 ? 'starting' : 'downloading' },
    meaningShown: meaning !== null, sizeText: false, startEnabled, meaningReady: startEnabled });

type Times = { wallTime?: unknown; timestamp?: unknown };
/**
 * `barAt`: what the page shows once `share` percent of the bytes are here. Delays: the event's message, and the page's own.
 * `clock`: each file's own event clock, minus the common one, in ms. `ask`, `data`: a request's or a byte event's times, spoiled.
 * `shownAs`: the time the page sends with a reading. `other`: another request's own times.
 * `networkBehind`: how long the network count (encodedDataLength) trails the data handed over (dataLength). What is still pending
 * goes out on an event of its own just before the finish. `counts`: whether the event at that share of a file carries a network count.
 */
async function download({ bytesLate = 0, readingLate = 0, barAt = (share: number) => share, meaningBarAt = (share: number) => share, clock = [0, 0], ask = (t: Times): Times => t, data = (t: Times): Times => t,
    shownAs = (at: number): unknown => at, other = null as null | Times, networkBehind = 0, counts = (share: number) => share > 0, files = FILES.map((url) => file(url)) } = {}) {
    vi.setSystemTime(START); // each scripted download starts on time
    if (Date.now() !== START) throw new Error('the scripted clock is not in use');
    const cdp = Object.assign(new EventEmitter(), { send: async () => ({}), detach: async () => undefined });
    let binding: (source: unknown, message: unknown, atMs?: unknown) => void = () => {};
    const context = Object.assign(new EventEmitter(), { newCDPSession: async () => cdp, pages: () => [1] });
    const page = Object.assign(new EventEmitter(), { context: () => context, url: () => `${ORIGIN}/session`,
        exposeBinding: async (_name: string, fn: typeof binding) => { binding = fn; },
        evaluate: async () => true }) as unknown as Page;
    const pinned = files.filter((f, i) => files.findIndex((g) => g.url === f.url) === i);
    const both = files.some((f) => familyOf(f.url) === 'meaning');
    const witness = await trackModelReuse(page, SITE);
    const bars = await startBarRecorder(page, { snapshot: witness.snapshot, snapshotAt: witness.snapshotAt }, { mode: both ? 'focus' : 'open-mic', pins: pinsOf(pinned) });
    const mail: Array<{ at: number; deliver: () => void }> = [];
    const event = (wall: number, method: string, params: object) => mail.push({ at: wall + bytesLate, deliver: () => { cdp.emit(method, params); } });
    const t0 = START + 1_000;
    const end = Math.max(...files.map((f) => f.to));
    const shareOf = (f: File, ms: number) => Math.min(100, Math.max(0, ((ms - f.from) / (f.to - f.from)) * 100));
    files.forEach((f, i) => {
        const at = t0 + f.from;
        if (f.unrecorded) return; // asked for before the watch was on this requester
        event(at, 'Network.requestWillBeSent', { requestId: `r${i}`, request: { url: f.url }, ...ask({ wallTime: at / 1000, ...eventClock(at, clock[i]) }) });
        // Another request of the browser's under the same id: nothing the record holds for it is known to be its own.
        if (f.twice) event(at, 'Network.requestWillBeSent', { requestId: `r${i}`, request: { url: `${ORIGIN}/elsewhere` } });
        if (f.twice) event(at, 'Network.requestWillBeSent', { requestId: `r${i}`, request: { url: f.url }, ...ask({ wallTime: at / 1000, ...eventClock(at, clock[i]) }) });
        event(at, 'Network.responseReceived', { requestId: `r${i}`, response: { status: f.status ?? 200, fromDiskCache: f.kept === true } });
    });
    // Another request, asked after both files, with a clock pair of its own.
    if (other) event(t0 + 1, 'Network.requestWillBeSent', { requestId: 'other', request: { url: `${ORIGIN}${SITE.speechRoot}/config.json` }, ...other });
    if (other) event(t0 + 1, 'Network.loadingFinished', { requestId: 'other', encodedDataLength: 500 });
    /** The share of one model's reviewed size that is really here: what a truthful bar shows. */
    const here = (family: 'speech' | 'meaning', ms: number) => { const own = pinned.filter((f) => familyOf(f.url) === family);
        const now = (f: File) => shareOf(files.filter((g) => g.url === f.url && (g === f || ms > g.from)).at(-1)!, ms); // the newest try
        return (own.reduce((n, f) => n + f.size * now(f), 0) / own.reduce((n, f) => n + f.size, 0)); };
    const bar = (at: (share: number) => number, share: number) => Math.min(100, Math.floor(at(share) + 1e-9));
    for (let ms = STEP_MS; ms <= end; ms += STEP_MS) {
        files.forEach((f, i) => {
            if (ms <= f.from || ms > f.to) return;
            const step = STEP_MS / (f.to - f.from);
            const wire = f.kept ? 0 : f.wire;
            const times = data(eventClock(t0 + ms, clock[i]));
            const dataLength = (f.delivers ?? ((n: number) => n))(f.size * step, shareOf(f, ms));
            event(t0 + ms, 'Network.dataReceived', { requestId: `r${i}`, encodedDataLength: ms - f.from > networkBehind && counts(shareOf(f, ms)) ? wire * step : 0, ...(dataLength === undefined ? {} : { dataLength }), ...times });
            if (ms === f.to && f.unfinished) event(t0 + ms, 'Network.loadingFailed', { requestId: `r${i}`, errorText: 'net::ERR_ABORTED', canceled: true, ...times });
            if (ms !== f.to || f.unfinished) return;
            if (networkBehind) event(t0 + ms, 'Network.dataReceived', { requestId: `r${i}`, encodedDataLength: wire * Math.min(1, networkBehind / (f.to - f.from)), dataLength: 0, ...times });
            event(t0 + ms, 'Network.loadingFinished', { requestId: `r${i}`, encodedDataLength: wire, ...data(eventClock(t0 + ms, clock[i])) });
        });
        const shownAt = t0 + ms + 2;
        const reading = shows(bar(barAt, here('speech', ms)), both ? bar(meaningBarAt, here('meaning', ms)) : null, both && ms === end);
        mail.push({ at: shownAt + readingLate, deliver: () => { binding(null, { kind: 'reading', reading }, shownAs(shownAt)); } });
    }
    const stored = (family: string, reason: string) => mail.push({ at: t0 + end + 5 + readingLate, deliver: () => { binding(null, { kind: 'stored', family, reason, present: 2, pinned: 2 }, shownAs(t0 + end + 5)); } });
    stored('speech', 'complete');
    if (both) { stored('meaning', 'complete'); stored('speech', 'start'); stored('meaning', 'start'); }
    for (const { at, deliver } of mail.map((m, i) => ({ ...m, i })).sort((x, y) => x.at - y.at || x.i - y.i)) {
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

    describe('the bar is judged on what each file delivered, in the bar\'s own unit', () => {
        const [ENCODER, DECODER] = FILES;
        const early = (share: number) => (share >= 75 ? 100 : share);
        it('RED: the network count 160 ms behind the data: a truthful bar passes (it failed with the live runs\' one code)', async () => {
            expect(await download({ networkBehind: 160 })).toMatchObject({ verdict: 'PASS', codes: [] });
        });
        it.each([[500, 90], [1_000, 600], [1_000, 1_000], [4_000, 900], [20_000, 4_000]])('RED: %i ms for 80 MB, the count %i ms behind: a truthful bar passes, messages late or not', async (to, networkBehind) => {
            for (const bytesLate of [0, 150]) {
                const r = await download({ files: FILES.map((url) => file(url, { to })), networkBehind, bytesLate });
                expect(r).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { cold: true, totalBytes: 80_000_000 } } });
                expect(r.evidence.speech!.maxAheadPoints).toBeLessThanOrEqual(1);
            }
        });
        it.each([0, 160, 1_000])('a bar 20 points ahead, and one complete with a quarter to come, still fail, the count %i ms behind', async (networkBehind) => {
            for (const bytesLate of [0, 150]) {
                expect((await download({ networkBehind, bytesLate, barAt: (share) => share + 20 })).codes).toContain('speech-ahead-of-bytes');
                expect((await download({ networkBehind, bytesLate, barAt: early })).codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'speech-ahead-of-bytes']));
            }
        });

        describe('most byte events carry no network count, as measured in a real browser: the whole count comes with the finish', () => {
            const counts = (share: number) => share <= 9;
            it('RED: a truthful bar passes (by the network count it failed, up to 90 points ahead)', async () => {
                for (const bytesLate of [0, 150]) {
                    const r = await download({ counts, bytesLate });
                    expect(r).toMatchObject({ verdict: 'PASS', codes: [] });
                    expect(r.evidence.speech!.maxAheadPoints).toBeLessThanOrEqual(1);
                }
            });
            it('a bar that really is early still fails, and the codes say by how much, on which readings, and that the network count trailed', async () => {
                const r = await download({ counts, barAt: (share) => (share >= 40 && share < 60 ? 60 : share) });
                expect(r).toMatchObject({ verdict: 'FAIL', codes: ['speech-ahead-of-bytes', 'speech-ahead-15-25', 'speech-ahead-by-indicator',
                    'speech-ahead-by-indicator-fill', 'speech-ahead-by-mic', 'speech-network-count-late'] });
                expect((await download({ counts, barAt: early })).codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'speech-ahead-of-bytes']));
            });
        });
        it.each([[20, '15-25'], [40, '25-50'], [60, 'over-50']] as const)('a bar %i points ahead is published in its band alone, with no late count named', async (by, band) => {
            const { codes } = await download({ barAt: (share) => (share >= 20 && share < 30 ? share + by : share) });
            expect(codes).toEqual(expect.arrayContaining(['speech-ahead-of-bytes', `speech-ahead-${band}`]));
            expect(codes.filter((c) => /-ahead-(?:over-)?\d/.test(c))).toEqual([`speech-ahead-${band}`]);
            expect(codes).not.toContain('speech-network-count-late');
        });
        it('byte events with no time of their own are named beside the bar they put ahead', async () => {
            const { codes } = await download({ data: () => ({}), bytesLate: 250 });
            expect(codes).toEqual(expect.arrayContaining(['speech-ahead-of-bytes', 'speech-bytes-timed-on-arrival']));
        });

        describe('a file asked for twice, never on record, or never finished', () => {
            // The first try brings 80% of the file and stops; the second starts from nothing.
            const stopped = (url: string) => file(url, { to: 500, unfinished: true, delivers: (n, share) => (share > 80 ? 0 : n) });
            const retried = [file(ENCODER, { to: 500 }), stopped(DECODER), file(DECODER, { from: 500, to: 1_000 })];
            it('RED: what a stopped try brought is not credited to the next one: a bar that keeps it holds as unproven, and never passes', async () => {
                // The bar stays at 90% when the second try starts from nothing (500 ms in): 50% of the model is surely here.
                let readings = 0;
                const r = await download({ files: retried, clock: [0, 0, 0], barAt: (share) => ((readings += 1) <= 50 ? Math.min(share, 90) : Math.max(share, 90)) });
                expect(r.verdict).toBe('HOLD');
                expect(r.codes).toEqual(expect.arrayContaining(['speech-delivery-unproven', 'speech-ahead-25-50']));
            });
            it('two whole answers for one file at the same time fail as a second download, and its delivery is unproven', async () => {
                expect(await download({ files: [file(ENCODER), file(DECODER), file(DECODER)], clock: [0, 0, 0] })).toMatchObject({ verdict: 'FAIL', codes: ['speech-weights-downloaded-again', 'speech-delivery-unproven'] });
            });
            it('a bar past anything either try can have brought still fails', async () => {
                const r = await download({ files: retried, clock: [0, 0, 0], barAt: (share) => (share >= 20 ? 100 : share) });
                expect(r.codes).toEqual(expect.arrayContaining(['speech-ahead-of-bytes', 'speech-complete-before-bytes']));
            });
            it.each([0, 1])('RED: a pinned weights file with no request of its own on record holds, whatever else was asked twice (file %i)', async (missing) => {
                // A tenth of the model, so no reading is far enough ahead to show it. The other file's second, stopped try is not this one's.
                const files = FILES.map((url, i) => (i === missing ? file(url, { unrecorded: true, size: 4_000_000 }) : file(url)));
                expect(await download({ files })).toMatchObject({ verdict: 'HOLD', codes: ['speech-delivery-unproven'] });
                const again = await download({ files: [file(FILES[1 - missing], { to: 10, unfinished: true }), ...files], clock: [0, 0, 0] });
                expect(again).toMatchObject({ verdict: 'HOLD', codes: ['speech-delivery-unproven', 'speech-transfer-unfinished'] });
            });
            it('RED: a bar complete before its second file was even asked for fails, though the first was asked for twice', async () => {
                const files = [file(ENCODER, { to: 300 }), file(ENCODER, { to: 300 }), file(DECODER, { from: 700, to: 1_000, size: 4_000_000, wire: 4_000_000 })];
                expect((await download({ files, clock: [0, 0, 0], barAt: (share) => (share >= 90 ? 100 : share) })).codes).toContain('speech-complete-before-bytes');
            });
            it('a stopped download holds even when every byte was handed over', async () => {
                const r = await download({ files: [file(ENCODER), file(DECODER, { unfinished: true })] });
                expect(r).toMatchObject({ verdict: 'HOLD', codes: ['speech-transfer-unfinished'] });
            });
        });

        describe('files that compress differently', () => {
            // Equal reviewed sizes; one weighs 40 MB on the network, the other 10 MB. The heavy one is here first: half of the model,
            // 80% of the network bytes.
            const mixed = [file(ENCODER, { wire: 40_000_000, to: 500 }), file(DECODER, { wire: 10_000_000, from: 500 })];
            const light = [file(ENCODER, { wire: 10_000_000, to: 500 }), file(DECODER, { wire: 40_000_000, from: 500 })];
            it.each([0, 160])('RED: a bar at 75% with half of the model here fails (the count %i ms behind)', async (networkBehind) => {
                const r = await download({ files: mixed, networkBehind, barAt: (share) => (share >= 49 && share < 75 ? 75 : share) });
                expect(r.verdict).toBe('FAIL');
                expect(r.codes).toContain('speech-ahead-of-bytes');
                expect(r.evidence.speech!.maxAheadPoints).toBeGreaterThan(24);
            });
            it.each([0, 160])('RED: a truthful bar passes, whichever comes first (the count %i ms behind)', async (networkBehind) => {
                for (const files of [mixed, light]) expect(await download({ files, networkBehind })).toMatchObject({ verdict: 'PASS', codes: [] });
            });
        });

        describe('a record that does not account for a whole file never passes, and is never made whole', () => {
            const last = (n: number, share: number) => (share > 75 ? 0 : n);
            const one = (more: Partial<File>) => [file(ENCODER), file(DECODER, more)];
            it.each<[string, Partial<File>]>([
                ['the last quarter\'s data lengths missing', { delivers: last }], ['a middle span missing', { delivers: (n, share) => (share > 40 && share <= 60 ? 0 : n) }],
                ['one event missing', { delivers: (n, share) => (share === 50 ? undefined : n) }], ['no data lengths at all', { delivers: () => undefined }],
                ['unreadable data lengths', { delivers: () => Number.NaN }], ['data lengths as text', { delivers: (n) => String(n) }],
                ['more than its size', { delivers: (n) => n * 1.2 }], ['an id the browser sent twice', { twice: true }],
                ['another status', { status: 206 }], ['weights from a kept copy', { kept: true }],
            ])('%s: a truthful bar holds', async (_what, more) => {
                for (const networkBehind of [0, 160]) {
                    const r = await download({ files: one(more), networkBehind });
                    expect(r.verdict).not.toBe('PASS');
                    expect(r.codes).toContain('speech-delivery-unproven');
                }
            });
            it('a missing last quarter is not credited: a bar past the most that can be here fails', async () => {
                const files = FILES.map((url) => file(url, { delivers: last }));
                // The record cannot tell which quarter it missed, so 25 points are allowed for, and no more.
                expect((await download({ files, barAt: (share) => share + 45 })).codes).toEqual(expect.arrayContaining(['speech-ahead-of-bytes', 'speech-delivery-unproven']));
                for (const barAt of [(share: number) => share + 20, early]) {
                    const r = await download({ files, barAt });
                    expect(r.verdict).not.toBe('PASS');
                    expect(r.codes).toContain('speech-delivery-unproven');
                }
            });
            it('a file whose answer was refused is not here: a bar that counts it fails', async () => {
                expect((await download({ files: one({ status: 404 }) })).codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'speech-ahead-of-bytes', 'speech-delivery-unproven']));
            });
            it('a download still running counts what it delivered, and holds as unfinished', async () => {
                expect((await download({ files: one({ unfinished: true }) })).codes).toEqual(['speech-transfer-unfinished']);
                expect((await download({ files: one({ unfinished: true }), barAt: early })).codes).toContain('speech-complete-before-bytes');
            });
        });

        describe('Focus Points: both models at once', () => {
            const speech = FILES.map((url) => file(url, { wire: 38_000_000 }));
            const meaning = (more: Partial<File> = {}) => [file(MEANING[0], { size: 90_000_000, wire: 60_000_000, ...more })];
            it.each([0, 160, 600])('RED: two truthful bars pass, together or one after the other, the count %i ms behind', async (networkBehind) => {
                for (const files of [[...speech, ...meaning()], [...speech, ...meaning({ from: 200, to: 2_000 })], [...meaning({ to: 600 }), ...speech.map((f) => ({ ...f, from: 600, to: 1_400 }))]]) {
                    const r = await download({ files, networkBehind, clock: [0, 0, 0] });
                    expect(r).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { totalBytes: 80_000_000 }, meaning: { totalBytes: 90_000_000 } } });
                }
            });
            it.each([0, 160])('one model\'s bar ahead fails for that model alone, the count %i ms behind', async (networkBehind) => {
                const run = (bars: object) => download({ files: [...speech, ...meaning()], networkBehind, clock: [0, 0, 0], ...bars });
                for (const [bars, own, other] of [[{ meaningBarAt: early }, 'meaning', 'speech'], [{ barAt: early }, 'speech', 'meaning']] as const) {
                    const { codes } = await run(bars);
                    expect(codes.slice(0, 3)).toEqual([`${own}-complete-before-bytes`, `${own}-ahead-of-bytes`, `${own}-ahead-15-25`]);
                    expect(codes.filter((c) => c.startsWith(other))).toEqual([]);
                }
            });
            it('one model\'s missing span holds that model alone', async () => {
                const r = await download({ files: [...speech, ...meaning({ delivers: (n, share) => (share > 75 ? 0 : n) })], clock: [0, 0, 0] });
                expect(r.verdict).toBe('HOLD');
                expect(r.codes[0]).toBe('meaning-delivery-unproven');
                expect(r.codes.filter((c) => c.startsWith('speech'))).toEqual([]);
            });
        });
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
