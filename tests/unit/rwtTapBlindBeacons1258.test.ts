// @vitest-environment node
/**
 * #1258 (RWT run 37514078995, F2) — the sent-side tap reported `feedback_submit` and `session_pdf_downloaded` as never
 * sent, while PostHog received both. posthog-js flushes its queue on page-hide with `sendBeacon(url, new Blob([body]))`,
 * and Chromium exposes no body for a Blob beacon, so the tap silently dropped those requests and the receipt FAILED
 * "sent" rows for events that did leave the page. A blind request is now counted, and an event missing while requests
 * were blind is missing evidence (HOLD — settled only by a qualifying received stage), never an observed failure.
 */
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AnalyticsTap, RwtReceipt, exactCountVerdict, sentDetail, sentVerdict, telemetryClassRows } from '../live/helpers/rwtJourney';
import { STATED_BODY_MAX_BYTES, STATED_PAGE_MAX_BYTES, documentTrackerOf, trackDocuments } from '../live/helpers/rwtDocumentIdentity';

type Handler = (request: unknown) => void;
const fakePage = () => {
    const handlers: Handler[] = [];
    return {
        page: { on: (event: string, handler: Handler) => { if (event === 'request') handlers.push(handler); } },
        fire: (request: unknown) => handlers.forEach((h) => h(request)),
    };
};
const request = (url: string, method: string, body: string | null) => ({
    url: () => url,
    method: () => method,
    postDataBuffer: () => (body === null ? null : Buffer.from(body, 'utf8')),
});
const batch = (...events: string[]) => JSON.stringify(events.map((event) => ({ event, properties: { traffic_type: 'canary' } })));

describe('AnalyticsTap — a PostHog body the browser hides is counted, never silently dropped', () => {
    it('CASUALTY: a Blob beacon (POST, no exposed body) is blind unless the browser states that one request\'s exact bytes; readable batches still decode', async () => {
        const { page, fire } = fakePage();
        const tap = new AnalyticsTap();
        tap.attach(page as never);
        fire(request('https://us.i.posthog.com/e/?ip=0', 'POST', batch('session_saved')));
        fire(request('https://us.i.posthog.com/e/?ip=0&beacon=1', 'POST', null));
        fire(request('https://us.i.posthog.com/e/?ip=0&beacon=1', 'POST', ''));
        expect({ events: tap.events.map((e) => e.event), blind: tap.blindBeacons, undecodable: tap.undecodable })
            .toEqual({ events: ['session_saved'], blind: 2, undecodable: 0 });
        // Nightly 50440189383: every body was a Blob, so the tap decoded nothing while the page's own CDP session held the bytes.
        // A hidden body is read only by the browser's own id for that one request; without that exact join it stays unknown.
        const url = 'https://us.i.posthog.com/e/?ip=0&_=1';
        const gz = gzipSync(Buffer.from(batch('session_saved', 'feedback_submit')));
        type Act = { calls: string[]; tap: AnalyticsTap; pw: (id?: string | null, status?: number, alsoKnownAs?: string) => object; net: (id?: string, u?: string) => void;
            paused: (id?: string, u?: string, entries?: { bytes?: string }[]) => void; cdp: EventEmitter; page: EventEmitter; commit: (loaderId: string) => void };
        const run = async (act: (a: Act) => void) => {
            // Playwright's own side of the join: it holds a request under the browser's id only until that request ends.
            const known = new Map<string, { request: unknown }>();
            const server = { browserContext: new EventEmitter(), delegate: { _networkManager: { _requestIdToRequest: known } } };
            const _connection = { toImpl: (x: unknown): unknown => (x === page ? server : x) };
            const page = Object.assign(new EventEmitter(), { isClosed: () => false, mainFrame: () => null, _connection });
            const calls: string[] = [];
            const cdp = Object.assign(new EventEmitter(), { send: async (method: string) => {
                calls.push(method);
                return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main', loaderId: 'L1' } } } : {};
            } });
            await trackDocuments(page as never, cdp as never);
            const tap = new AnalyticsTap();
            tap.attach(page as never);
            const commit = (loaderId: string) => {
                cdp.emit('Page.lifecycleEvent', { frameId: 'main', loaderId, name: 'init', timestamp: 1 });
                cdp.emit('Page.frameNavigated', { frame: { id: 'main', loaderId } });
            };
            act({
                page, cdp, commit, calls, tap,
                pw: (id = 'n1', status = 200, alsoKnownAs) => {
                    const sent = { ...request(url, 'POST', null), isNavigationRequest: () => false, response: () => Promise.resolve({ status: () => status }) };
                    if (id !== null) known.set(id, { request: sent });
                    if (alsoKnownAs) known.set(alsoKnownAs, { request: sent });
                    server.browserContext.emit('request', sent);
                    known.clear();
                    page.emit('request', sent);
                    page.emit('requestfinished', sent);
                    return sent;
                },
                net: (id = 'n1', u = url) => { cdp.emit('Network.requestWillBeSent', { requestId: id, loaderId: 'L1', timestamp: 1, wallTime: 2, request: { url: u, method: 'POST', hasPostData: true } }); },
                paused: (id = 'n1', u = url, entries = [{ bytes: gz.toString('base64') }]) => {
                    cdp.emit('Fetch.requestPaused', { requestId: `f-${id}`, networkId: id, request: { url: u, method: 'POST', postDataEntries: entries } });
                },
            });
            await new Promise((r) => setTimeout(r, 0));
            const result = { events: tap.events.map((e) => e.event), blind: tap.blindBeacons, stamps: [tap.blindAt.length, tap.blindSent.length],
                undecodable: tap.undecodable, opaque: tap.transports.filter((t) => t.blind).length };
            page.emit('close');
            cdp.emit('Fetch.requestPaused', { requestId: 'f-late', networkId: 'late', request: { url, method: 'POST', postDataEntries: [{ bytes: gz.toString('base64') }] } });
            expect((documentTrackerOf(page as never) as unknown as { held: Map<string, unknown> }).held.size, 'no body outlives its page').toBe(0);
            expect(server.browserContext.listenerCount('request'), 'nothing watches the context after its page').toBe(0);
            return result;
        };
        const read = { events: ['session_saved', 'feedback_submit'], blind: 0, stamps: [0, 0], undecodable: 0, opaque: 0 };
        const blind = (n = 1, events: string[] = []) => ({ events, blind: n, stamps: [n, n], undecodable: 0, opaque: n });
        // The browser may state the request before or after Playwright reports it.
        expect(await run((a) => { a.pw(); a.net(); a.paused(); })).toEqual(read);
        expect(await run((a) => { a.net(); a.paused(); a.pw(); })).toEqual(read);
        expect(await run((a) => { a.paused(); a.pw(); a.net(); })).toEqual(read);
        // Missing, partial, empty or oversized bytes.
        expect(await run((a) => { a.pw(); a.net(); })).toEqual(blind());
        expect(await run((a) => { a.pw(); a.net(); a.paused('n1', url, []); })).toEqual(blind());
        expect(await run((a) => { a.pw(); a.net(); a.paused('n1', url, [{ bytes: gz.toString('base64') }, {}]); })).toEqual(blind());
        expect(await run((a) => { a.pw(); a.net(); a.paused('n1', url, [{ bytes: Buffer.alloc(STATED_BODY_MAX_BYTES + 1, 32).toString('base64') }]); })).toEqual(blind());
        // Another request's bytes: same URL, another id. And a request whose browser id cannot be read, or is not unique.
        expect(await run((a) => { a.pw('n1'); a.net('n2'); a.paused('n2'); })).toEqual(blind());
        expect(await run((a) => { a.pw('n1'); a.net('n1'); a.paused('n2'); })).toEqual(blind());
        expect(await run((a) => { a.pw(null); a.net(); a.paused(); })).toEqual(blind());
        expect(await run((a) => { a.net(); a.paused(); a.pw(null); })).toEqual(blind());
        expect(await run((a) => { a.pw(); a.paused(); })).toEqual(blind()); // never recorded by the browser's Network events
        expect(await run((a) => { a.pw(); a.pw(); a.net(); a.paused(); })).toEqual(blind(2));
        expect(await run((a) => { a.net(); a.paused(); a.pw('n2', 200, 'n1'); })).toEqual(blind()); // two ids for one request
        // #2242 review: the browser's session sees only A and Playwright reports only B, at one URL. B stays unknown for good, and
        // A is never read in its place. When both streams carry both, each keeps its own bytes and its own outcome.
        const tapOf = async (act: (a: Act) => void) => { let tap!: AnalyticsTap; const result = await run((a) => { tap = a.tap; act(a); }); return { result, states: tap.transports.map((t) => [t.names.join(), t.outcome]) }; };
        expect(await tapOf((a) => { a.net('A'); a.paused('A'); a.pw('B', 200); })).toEqual({ result: blind(), states: [['', '2xx']] });
        const one = (event: string) => [{ bytes: gzipSync(Buffer.from(batch(event))).toString('base64') }];
        expect(await tapOf((a) => {
            a.net('A'); a.paused('A', url, one('session_saved')); a.pw('B', 200); a.pw('A', 503); a.net('B'); a.paused('B', url, one('feedback_submit'));
        })).toEqual({ result: { ...read, events: ['session_saved', 'feedback_submit'] }, states: [['feedback_submit', '2xx'], ['session_saved', '5xx']] });
        // The paused request continues before any of its bytes are read, and waiting bytes are bounded per page.
        const before: number[] = [];
        await run((a) => {
            a.pw(); a.net();
            const events = a.tap.events;
            const push = events.push.bind(events);
            events.push = (...e) => { before.push(a.calls.filter((c) => c === 'Fetch.continueRequest').length); return push(...e); };
            a.paused();
        });
        expect(before).toEqual([1, 1]);
        const full = [{ bytes: Buffer.alloc(STATED_BODY_MAX_BYTES, 32).toString('base64') }];
        const room = STATED_PAGE_MAX_BYTES / STATED_BODY_MAX_BYTES;
        const crowd = (n: number) => (a: Act) => {
            for (let i = 0; i < n; i += 1) { a.net(`w${i}`, `${url}w${i}`); a.paused(`w${i}`, `${url}w${i}`, full); }
            a.net(); a.paused(); a.pw();
        };
        expect(await run(crowd(room - 1))).toEqual(read);
        expect(await run(crowd(room))).toEqual(blind());
        // A small body that expands past the decoding bound does not decode.
        expect(await run((a) => { a.pw(); a.net(); a.paused('n1', url, [{ bytes: gzipSync(Buffer.from(`[${' '.repeat(9 * 1024 * 1024)}]`)).toString('base64') }]); }))
            .toEqual({ events: [], blind: 0, stamps: [0, 0], undecodable: 1, opaque: 0 });
        // A document change or a later same-URL request does not move the awaited bytes; a redirect is never read.
        expect(await run((a) => { a.pw(); a.net(); a.commit('L2'); a.paused(); })).toEqual(read);
        expect(await run((a) => { a.pw(); a.net('n1'); a.commit('L2'); a.net('n2'); a.paused('n2'); a.paused('n1'); })).toEqual(read);
        expect(await run((a) => { a.pw(); a.net('n1'); a.net('n1', `${url}redirected`); a.paused('n1', `${url}redirected`); })).toEqual(blind());
        // A closed page or a lost source proves nothing, and whatever was held is released.
        expect(await run((a) => { a.net(); a.paused(); a.page.emit('close'); a.pw(); })).toEqual(blind());
        expect(await run((a) => { a.pw(); a.net(); a.cdp.emit('Inspector.detached', {}); a.paused(); })).toEqual(blind());
        expect(await run((a) => { a.page.emit('crash'); a.pw(); a.net(); a.paused(); })).toEqual(blind());
        // Exact bytes that do not decode count as undecodable, exactly like any exposed body.
        expect(await run((a) => { a.pw(); a.net(); a.paused('n1', url, [{ bytes: Buffer.from('opaque').toString('base64') }]); }))
            .toEqual({ events: [], blind: 0, stamps: [0, 0], undecodable: 1, opaque: 0 });
    });
    it('does not confuse SDK flag POSTs or lookalike domains with event payloads', () => {
        const { page, fire } = fakePage();
        const tap = new AnalyticsTap();
        tap.attach(page as never);
        fire(request('https://us.i.posthog.com/flags/?v=2', 'POST', null));
        fire(request('https://us.i.posthog.com/flags/?v=2&config=true', 'POST', 'opaque non-event control body'));
        fire(request('https://notposthog.com/e/', 'POST', null));
        fire(request('https://posthog.com.example.com/e/', 'POST', batch('untrusted')));
        expect(tap.blindBeacons).toBe(0);
        expect(tap.undecodable).toBe(0);
        expect(tap.events).toHaveLength(0);
        expect(tap.lastPosthogRequestAt).toBe(0);

        fire(request('https://us.i.posthog.com/e/', 'POST', 'malformed event body'));
        fire(request('https://us.i.posthog.com/e/', 'POST', null));
        fire(request('https://us.i.posthog.com/e/', 'POST', batch('session_saved')));
        expect(tap.undecodable).toBe(1);
        expect(tap.blindBeacons).toBe(1);
        expect(tap.events.map((e) => e.event)).toEqual(['session_saved']);
    });
    it('a GET to PostHog (flags/config) is not a blind beacon, and non-PostHog hosts are ignored', () => {
        const { page, fire } = fakePage();
        const tap = new AnalyticsTap();
        tap.attach(page as never);
        fire(request('https://us.i.posthog.com/flags/?v=2', 'GET', null));
        fire(request('https://example.com/e/', 'POST', null));
        expect({ blind: tap.blindBeacons, events: tap.events.length }).toEqual({ blind: 0, events: 0 });
    });
});

describe('telemetry decodable — never claims bodies the browser did not expose (Codex r4199883459)', () => {
    const decodable = (fires: Array<ReturnType<typeof request>>) => {
        const { page, fire } = fakePage();
        const t = new AnalyticsTap();
        t.attach(page as never);
        fires.forEach(fire);
        const receipt = new RwtReceipt('unit');
        telemetryClassRows(receipt, t, false);
        return receipt.rows.find((r) => r.step === 'telemetry decodable')!;
    };
    it('CASUALTY: one readable event + one blind beacon cannot yield the absolute "every analytics body decoded"', () => {
        const row = decodable([request('https://us.i.posthog.com/e/?ip=0', 'POST', batch('session_saved')), request('https://us.i.posthog.com/e/?beacon=1', 'POST', null)]);
        expect(row.detail).not.toBe('every analytics body decoded');
        expect(row.detail).toMatch(/^every exposed analytics body decoded; 1 beacon body\(ies\) not exposed/);
        expect(row.evidence).toMatchObject({ events: 1, undecodable: 0, blindBeacons: 1 });
    });
    it('with every body exposed, the absolute claim stands', () => {
        const row = decodable([request('https://us.i.posthog.com/e/?ip=0', 'POST', batch('session_saved'))]);
        expect([row.verdict, row.detail]).toEqual(['PASS', 'every analytics body decoded']);
    });
});

describe('sentVerdict — a "sent" row FAILS only when every body that could carry the event was readable', () => {
    const tap = (...blindAt: number[]) => ({ blindAt });
    it('all expected events seen → PASS, blind or not', () => {
        expect([sentVerdict(true, tap(), 100), sentVerdict(true, tap(150, 200), 100)]).toEqual(['PASS', 'PASS']);
    });
    it('CASUALTY: an event missing while a beacon sent AFTER its step was blind → HOLD (missing evidence), not FAIL', () => {
        expect(sentVerdict(false, tap(150), 100)).toBe('HOLD');
        expect(sentVerdict(false, tap(100), 100)).toBe('HOLD');
    });
    it('CASUALTY r4199883470: a blind beacon from BEFORE the step (an earlier reload) cannot mask a later absence → FAIL', () => {
        expect(sentVerdict(false, tap(10, 50), 100)).toBe('FAIL');
    });
    it('an event missing with every body readable → FAIL (an observed absence)', () => {
        expect(sentVerdict(false, tap(), 100)).toBe('FAIL');
    });
    it('the HOLD detail counts only beacons after the step; other details are unchanged', () => {
        // #1570 Codex r4201644107: the HOLD text names what can settle it — the receiving stages, or none.
        expect(sentDetail('x left the page', false, tap(10, 150, 200), 100)).toMatch(/not seen, but 2 PostHog beacon\(s\) sent after this step.*no readback stage receives these events, so this row stays HOLD$/);
        expect(sentDetail('x left the page', false, tap(10, 150, 200), 100, ['share_feedback'])).toMatch(/settled at finalization only if every bound journey declaring share_feedback qualifies in the PostHog readback$/);
        expect(sentDetail('x left the page', true, tap(150), 100)).toBe('x left the page');
        expect(sentDetail('x left the page', false, tap(10), 100)).toBe('x left the page');
    });
});

/**
 * Codex r4200925124: "revisit is not a generation" is an EXACT-count claim. Window = Stop (100) → count snapshot (500).
 */
describe('exactCountVerdict — an exact count is proven only with every in-window body exposed (r4200925124)', () => {
    const tap = (...blindAt: number[]) => ({ blindAt });
    it('CASUALTY: the expected count with a blind beacon INSIDE the window → HOLD (a second request could be hidden)', () => {
        expect(exactCountVerdict(1, 1, tap(250), 100, 500)).toBe('HOLD');
        expect(exactCountVerdict(1, 1, tap(100), 100, 500)).toBe('HOLD');
        expect(exactCountVerdict(1, 1, tap(500), 100, 500)).toBe('HOLD');
    });
    it('a blind beacon only BEFORE Stop, or only AFTER the snapshot, cannot hide a request in the window → PASS', () => {
        expect(exactCountVerdict(1, 1, tap(50), 100, 500)).toBe('PASS');
        expect(exactCountVerdict(1, 1, tap(900), 100, 500)).toBe('PASS');
        expect(exactCountVerdict(1, 1, tap(), 100, 500)).toBe('PASS');
    });
    it('an observed EXTRA request is definitive → FAIL, even with blind beacons', () => {
        expect(exactCountVerdict(2, 1, tap(), 100, 500)).toBe('FAIL');
        expect(exactCountVerdict(2, 1, tap(250), 100, 500)).toBe('FAIL');
    });
    it('fewer than expected: HOLD when a body in the window was hidden, FAIL when every body was exposed', () => {
        expect(exactCountVerdict(0, 1, tap(250), 100, 500)).toBe('HOLD');
        expect(exactCountVerdict(0, 1, tap(), 100, 500)).toBe('FAIL');
    });
    it('SOURCE CONTRACT: both products grade "revisit is not a generation" with exactCountVerdict over Stop → count snapshot', () => {
        const om = readFileSync(resolve(__dirname, '../live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
        const focus = readFileSync(resolve(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        // Nightly audit Dec 23 (#1): one more on the first take's Try again path only (firstCoachingRetries is 0 otherwise).
        expect(om).toContain("exactCountVerdict(generationsForFirstTake, 1 + firstCoachingRetries, tap, stoppedAt, generationsForTake === null ? Date.now() : generationsAt)");
        expect(om).toContain('let firstCoachingRetries = 0;');
        expect(focus).toContain("exactCountVerdict(generationsForFirstTake, 1, tap, rowsStoppedAt, generationsForTake === null ? Date.now() : rowsGenerationsAt)");
        for (const src of [om, focus]) expect(src).toMatch(/receipt\.row\('revisit is not a generation', generationVerdict,/);
    });
});

describe('AnalyticsTap records WHEN each blind beacon was sent', () => {
    it('blindAt has one timestamp per blind request, in order', () => {
        const { page, fire } = fakePage();
        const t = new AnalyticsTap();
        t.attach(page as never);
        fire(request('https://us.i.posthog.com/e/?beacon=1', 'POST', null));
        fire(request('https://us.i.posthog.com/e/?ip=0', 'POST', batch('session_saved')));
        fire(request('https://us.i.posthog.com/e/?beacon=1', 'POST', null));
        expect({ blind: t.blindBeacons, stamps: t.blindAt.length, ordered: t.blindAt[0] <= t.blindAt[1] }).toEqual({ blind: 2, stamps: 2, ordered: true });
    });
});

describe('SOURCE CONTRACT: no live journey grades a "… sent" row FAIL without sentVerdict', () => {
    it('every `receipt.row(\'… sent\', …)` verdict goes through sentVerdict, never a bare PASS/FAIL ternary', () => {
        const live = resolve(__dirname, '../live');
        const files = [...readdirSync(live).map((f) => join(live, f)), ...readdirSync(join(live, 'helpers')).map((f) => join(live, 'helpers', f))]
            .filter((f) => f.endsWith('.ts'));
        const offenders = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/receipt\.row\('([^']* sent)',\s*([^\n]*)/g)]
            .filter((m) => /\? 'PASS' : 'FAIL'/.test(m[2]) && !m[2].includes('sentVerdict('))
            .map((m) => `${f.split('/tests/')[1]}: ${m[1]}`));
        expect(offenders).toEqual([]);
    });
    it('every live sentVerdict/sentDetail call is scoped by a since-marker (three or four arguments)', () => {
        const live = resolve(__dirname, '../live');
        const files = [...readdirSync(live).map((f) => join(live, f)), ...readdirSync(join(live, 'helpers')).map((f) => join(live, 'helpers', f))]
            .filter((f) => f.endsWith('.ts') && !f.endsWith('rwtJourney.ts'));
        const unscoped = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/sentVerdict\(([^()]*)\)/g)]
            .filter((m) => m[1].split(',').length < 3).map((m) => `${f.split('/tests/')[1]}: sentVerdict(${m[1]})`));
        expect(unscoped).toEqual([]);
    });

    // Sam, 15 Dec (#9): request-level counts for opaque batches. A body that decodes but holds no named event is counted
    // once per request, never as an event and never as undecodable.
    it('counts a decoded body with no event record once per request, apart from undecodable and blind requests', () => {
        const { page, fire } = fakePage();
        const tap = new AnalyticsTap();
        tap.attach(page as never);
        fire(request('https://us.i.posthog.com/e/', 'POST', JSON.stringify({ batch: [{ event: 'session_saved' }] })));
        fire(request('https://us.i.posthog.com/e/', 'POST', JSON.stringify([{ properties: { traffic_type: 'canary' } }])));
        expect([tap.eventlessBodies, tap.undecodable, tap.blindBeacons, tap.events.length]).toEqual([2, 0, 0, 0]);
        fire(request('https://us.i.posthog.com/e/', 'POST', 'malformed event body'));
        fire(request('https://us.i.posthog.com/e/', 'POST', null));
        fire(request('https://us.i.posthog.com/e/', 'POST', batch('session_saved', 'session_saved')));
        fire(request('https://us.i.posthog.com/flags/?v=2', 'POST', JSON.stringify({ config: true })));
        expect([tap.eventlessBodies, tap.undecodable, tap.blindBeacons, tap.events.length]).toEqual([2, 1, 1, 2]);
    });
});
