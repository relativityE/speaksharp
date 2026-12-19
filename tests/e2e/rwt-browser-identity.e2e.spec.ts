/**
 * RWT browser identity × PostHog's OWN bot predicate, in a real browser (#1258 PM 5932744381, Option A).
 *
 * Every RWT journey's telemetry rows failed because posthog-js 1.298.1 classified the run's headless, automated browser
 * as a bot and dropped every event before it was sent. This drives the real `rwtProductionTest` fixture with the RWT
 * launch arguments, reads the three signals the predicate uses from the page, and asks posthog-js's exported
 * `isLikelyBot` — the same predicate its `capture` path applies — for a verdict. A plain Playwright browser is the
 * control: it must still be a bot, so the correction is confined to the RWT fixture.
 */
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { test as plainTest, type Page, type Request } from '@playwright/test';
import { isLikelyBot } from 'posthog-js/lib/src/utils/blocked-uas.js';
import { test, expect } from '../live/helpers/rwtProductionTest';
import { RWT_BROWSER_IDENTITY_ARGS, botSignals } from '../live/helpers/rwtBrowserIdentity';
import { documentTrackerOf } from '../live/helpers/rwtDocumentIdentity';
import { AnalyticsTap } from '../live/helpers/rwtJourney';
import { goToApp } from './helpers';

const POSTHOG_SDK = createRequire(import.meta.url).resolve('posthog-js/dist/array.full.js');

/** posthog-js's event endpoints. */
const isBatch = (to: string) => /posthog\.com\/(i\/v0\/)?e\//.test(to);

let server: Server;
let url = '';

const serve = async () => {
    if (server?.listening) return;
    server = createServer((req, reply) => {
        // The stand-in for PostHog's own host (see the Blob-body case): readable cross-origin, and gzip stays on as in Production.
        if (/posthog\.com/.test(req.headers.host ?? '')) {
            if (req.method === 'POST' && req.url === '/e/?redirect') {
                reply.writeHead(307, { location: '/e/?landed', 'access-control-allow-origin': '*' });
                reply.end();
                return;
            }
            reply.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' });
            reply.end(JSON.stringify({ supportedCompression: ['gzip-js'], featureFlags: {} }));
            return;
        }
        reply.writeHead(200, { 'content-type': 'text/html' });
        reply.end('<!doctype html><html data-app-ready="true" data-app-visible-ready="true"><title>SpeakSharp</title><main>x</main></html>');
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const address = server.address();
    // 127.0.0.1 is a secure context, so client hints (`navigator.userAgentData`) are exposed as on Production.
    url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`;
};
const stop = () => new Promise<void>((res) => server.close(() => res()));

/** posthog-js's verdict on what the page reports (no custom blocked UAs: the product configures none). */
const postHogThinksBot = async (page: Page): Promise<{ bot: boolean; signals: Awaited<ReturnType<typeof botSignals>> }> => {
    const signals = await botSignals(page);
    const navigatorLike = {
        userAgent: signals.userAgent,
        userAgentData: { brands: signals.brands.map((brand) => ({ brand, version: '' })) },
        webdriver: signals.webdriver,
    } as unknown as Navigator;
    return { bot: isLikelyBot(navigatorLike, []), signals };
};

// Worker-scoped, so file-level: the identity arguments every RWT spec's launch options carry. Every PostHog address also
// resolves to this file's own server, so nothing leaves the machine; a page.route would expose the Blob bodies instead.
test.use({
    launchOptions: async ({ browserName }, use) => {
        expect(browserName, 'CDP, and so this whole file, is Chromium only').toBe('chromium');
        await serve();
        await use({ args: [...RWT_BROWSER_IDENTITY_ARGS, `--host-resolver-rules=MAP *.posthog.com ${new URL(url).host}`] });
        await stop();
    },
});

test.describe('RWT fixture — PostHog does not discard the run as a bot', () => {
    test('RED before #1258 fix: all three signals clear, and posthog-js isLikelyBot says not a bot', async ({ page }) => {
        await goToApp(page, url);
        const { bot, signals } = await postHogThinksBot(page);
        expect(signals.userAgent, 'signal 1: the UA carries no headless token').not.toMatch(/headless/i);
        expect(signals.brands.some((b) => /headless/i.test(b)), 'signal 2: no headless client-hint brand').toBe(false);
        expect(signals.webdriver, 'signal 3: navigator.webdriver is off').toBe(false);
        expect(bot, "posthog-js's own predicate").toBe(false);
    });

    test('only the headless signals change: the real version, platform and other brands pass through', async ({ page, browser }) => {
        await goToApp(page, url);
        const { signals } = await postHogThinksBot(page);
        const version = browser.version();
        expect(signals.userAgent).toContain(`Chrome/${version}`);
        expect(signals.brands).toContain('Chromium');
        expect(signals.brands.length).toBeGreaterThanOrEqual(2); // Chromium + the browser's own GREASE brand
    });

    test('the identity survives navigation and reaches a dedicated worker; the tap reads the Blob bodies posthog-js really sends', async ({ page, context }) => {
        await goToApp(page, url);
        await goToApp(page, `${url}again`);
        expect((await postHogThinksBot(page)).bot).toBe(false);
        const worker = await page.evaluate(async () => {
            const w = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent)'], { type: 'text/javascript' })));
            return await new Promise<string>((resolve) => { w.onmessage = (e) => resolve(String(e.data)); });
        });
        expect(worker).not.toMatch(/headless/i);

        // Nightly 50440189383: posthog-js gzips every batch into a Blob, whose body Playwright hides. This is the hosted run's own
        // fixture and connection. `seen` is a second, independent record of Chromium's request ids.
        const seen = async (p: Page) => {
            const ids: string[] = [], reported: { request: Request; id: string | null; hidden: boolean }[] = [];
            const cdp = await context.newCDPSession(p);
            cdp.on('Network.requestWillBeSent', (e) => { if (e.request.method === 'POST' && isBatch(e.request.url)) ids.push(e.requestId); });
            await cdp.send('Network.enable');
            p.on('request', (r) => {
                if (r.method() === 'POST' && isBatch(r.url())) reported.push({ request: r, id: documentTrackerOf(p).browserIds.idOf(r), hidden: !r.postDataBuffer()?.length });
            });
            return { ids, reported };
        };
        const tap = new AnalyticsTap();
        tap.attach(page);
        const main = await seen(page);
        await page.addScriptTag({ path: POSTHOG_SDK });
        const capture = (name: string) => page.evaluate((event) => {
            const { posthog } = window as unknown as { posthog: { __loaded?: boolean; init(key: string, o: object): void; capture(e: string, p: object): void } };
            if (!posthog.__loaded) posthog.init('phc_rwt_local', { api_host: 'http://us.i.posthog.com', autocapture: false, capture_pageview: false, capture_pageleave: false, disable_session_recording: true });
            posthog.capture(event, { traffic_type: 'canary' });
        }, name);
        await capture('session_started');
        await expect.poll(() => tap.sent('session_started').length, { timeout: 15_000 }).toBe(1);
        await expect.poll(() => tap.transports.map((t) => [t.body, t.outcome]), 'with the outcome of that same request').toEqual([['events', '2xx']]);
        // Still queued when the page is left: the SDK flushes it from `pagehide` with a Blob beacon.
        await capture('feedback_submit');
        await goToApp(page, `${url}next`);
        await expect.poll(() => tap.sent('feedback_submit').length, { timeout: 15_000 }).toBe(1);
        expect(main.reported.map((r) => r.hidden), 'Playwright hid both bodies').toEqual([true, true]);
        expect({ blind: tap.blindBeacons, undecodable: tap.undecodable, classes: tap.trafficTypes() }).toEqual({ blind: 0, undecodable: 0, classes: ['canary'] });
        expect(tap.events.map((e) => typeof e.sourceDocument), 'each event is joined to the document that sent it').toEqual(['number', 'number']);

        // The join is Chromium's own request id, one per request, and not Playwright's channel guid.
        await expect.poll(() => main.ids).toEqual(main.reported.map((r) => r.id));
        expect(new Set(main.ids).size).toBe(2);
        expect(main.reported.map((r) => (r.request as unknown as { _guid: string })._guid).filter((guid) => main.ids.includes(guid))).toEqual([]);

        const post = ([to, event]: string[]) => { void fetch(to!, { method: 'POST', body: new Blob([JSON.stringify([{ event, properties: {} }])]) }).catch(() => undefined); };
        // Another tab: its own ids, which the first page's tracker does not know, and nothing of it reaches the first page's tap.
        const [popup] = await Promise.all([context.waitForEvent('page'), page.evaluate((to) => { window.open(to); }, `${url}popup`)]);
        await popup.waitForLoadState();
        const other = await seen(popup);
        await popup.evaluate(post, ['http://us.i.posthog.com/e/?same', 'from_popup']);
        await expect.poll(() => [other.ids.length, other.reported.length]).toEqual([1, 1]);
        expect(other.reported[0]!.id).toBe(other.ids[0]);
        expect(main.ids).not.toContain(other.ids[0]);
        expect(documentTrackerOf(page).browserIds.idOf(other.reported[0]!.request)).toBeNull();
        // A worker's POST is reported on the page, but the page's own session never records it: it stays unknown.
        await page.evaluate(([to, source]) => { new Worker(URL.createObjectURL(new Blob([`(${source})(['${to}','from_worker'])`]))); }, ['http://us.i.posthog.com/e/?same', post.toString()]);
        await expect.poll(() => tap.blindBeacons).toBe(1);
        // A redirect reuses Chromium's id for a second request: the second is never read with the first one's bytes.
        await page.evaluate(post, ['http://us.i.posthog.com/e/?redirect', 'redirected']);
        await expect.poll(() => [main.ids.length, main.reported.length], 'two from the SDK, two redirect legs; the worker only on Playwright\'s side').toEqual([4, 5]);
        expect(main.ids.at(-1)).toBe(main.ids.at(-2));
        await expect.poll(() => tap.transports.slice(-2).map((t) => t.body)).toEqual(['events', 'opaque']);
        expect({ blind: tap.blindBeacons, events: tap.events.map((e) => e.event) }).toEqual({ blind: 2, events: ['session_started', 'feedback_submit', 'redirected'] });
    });
});

plainTest.describe('control: a non-RWT Playwright browser is unchanged (still a bot to PostHog)', () => {
    plainTest.beforeAll(serve);
    plainTest.afterAll(stop);

    // Launched here with Playwright's defaults: the e2e project's own launch args are not the control.
    plainTest('a default Playwright Chromium keeps its headless signals, so the correction is confined to the RWT fixture', async ({ playwright }) => {
        const browser = await playwright.chromium.launch({ args: [] }); // explicit: not the file's identity args
        try {
            const page = await (await browser.newContext()).newPage();
            await goToApp(page, url);
            const { bot, signals } = await postHogThinksBot(page);
            expect(signals.webdriver).toBe(true);
            expect(bot).toBe(true);
        } finally {
            await browser.close();
        }
    });
});
