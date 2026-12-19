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
import { test as plainTest, type Page } from '@playwright/test';
import { isLikelyBot } from 'posthog-js/lib/src/utils/blocked-uas.js';
import { test, expect } from '../live/helpers/rwtProductionTest';
import { RWT_BROWSER_IDENTITY_ARGS, applyRwtIdentity, botSignals, rwtIdentityFor } from '../live/helpers/rwtBrowserIdentity';
import { AnalyticsTap } from '../live/helpers/rwtJourney';
import { goToApp } from './helpers';

const POSTHOG_SDK = createRequire(import.meta.url).resolve('posthog-js/dist/array.full.js');

let server: Server;
let url = '';

const serve = async () => {
    server = createServer((req, reply) => {
        // The stand-in for PostHog's own host (see the Blob-body case): readable cross-origin, and gzip stays on as in Production.
        if (/posthog\.com/.test(req.headers.host ?? '')) {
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

// Worker-scoped, so file-level: exactly the identity arguments every RWT spec's launch options carry.
test.use({ launchOptions: { args: [...RWT_BROWSER_IDENTITY_ARGS] } });

test.describe('RWT fixture — PostHog does not discard the run as a bot', () => {
    test.beforeAll(serve);
    test.afterAll(stop);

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

    test('the identity survives navigation and reaches a dedicated worker; the tap reads the Blob bodies posthog-js really sends', async ({ page, playwright }) => {
        await goToApp(page, url);
        await goToApp(page, `${url}again`);
        expect((await postHogThinksBot(page)).bot).toBe(false);
        const worker = await page.evaluate(async () => {
            const w = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent)'], { type: 'text/javascript' })));
            return await new Promise<string>((resolve) => { w.onmessage = (e) => resolve(String(e.data)); });
        });
        expect(worker).not.toMatch(/headless/i);

        // Nightly 50440189383: posthog-js gzips every batch into a Blob, whose body Playwright hides. Every PostHog address
        // resolves to this file's own server, so nothing leaves the machine; a page.route would expose the bodies instead.
        const browser = await playwright.chromium.launch({ args: [...RWT_BROWSER_IDENTITY_ARGS, `--host-resolver-rules=MAP *.posthog.com ${new URL(url).host}`] });
        try {
            const context = await browser.newContext();
            const sender = await context.newPage();
            await applyRwtIdentity(context, sender, await rwtIdentityFor(browser));
            const tap = new AnalyticsTap();
            tap.attach(sender);
            const hidden: boolean[] = [];
            sender.on('request', (r) => { if (r.method() === 'POST' && /posthog\.com\/(i\/v0\/)?e\//.test(r.url())) hidden.push(!r.postDataBuffer()?.length); });
            await goToApp(sender, url);
            await sender.addScriptTag({ path: POSTHOG_SDK });
            const capture = (name: string) => sender.evaluate((event) => {
                const { posthog } = window as unknown as { posthog: { __loaded?: boolean; init(key: string, o: object): void; capture(e: string, p: object): void } };
                if (!posthog.__loaded) posthog.init('phc_rwt_local', { api_host: 'http://us.i.posthog.com', autocapture: false, capture_pageview: false, capture_pageleave: false, disable_session_recording: true });
                posthog.capture(event, { traffic_type: 'canary' });
            }, name);
            await capture('session_started');
            await expect.poll(() => tap.sent('session_started').length, { timeout: 15_000 }).toBe(1);
            await expect.poll(() => tap.transports.map((t) => [t.body, t.outcome]), 'its outcome is the one the browser recorded').toEqual([['events', '2xx']]);
            // Still queued when the page is left: the SDK flushes it from `pagehide` with a Blob beacon.
            await capture('feedback_submit');
            await goToApp(sender, `${url}next`);
            await expect.poll(() => tap.sent('feedback_submit').length, { timeout: 15_000 }).toBe(1);
            expect(hidden, 'Playwright hid both bodies').toEqual([true, true]);
            expect({ blind: tap.blindBeacons, undecodable: tap.undecodable, classes: tap.trafficTypes() }).toEqual({ blind: 0, undecodable: 0, classes: ['canary'] });
            expect(tap.events.map((e) => typeof e.sourceDocument), 'each event is joined to the document that sent it').toEqual(['number', 'number']);
        } finally {
            await browser.close();
        }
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
