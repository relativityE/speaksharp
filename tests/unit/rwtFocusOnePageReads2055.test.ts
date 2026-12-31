// @vitest-environment jsdom
/**
 * #2055 ONE APP INSTANCE PER USER — the Focus Points journey reads every saved review in its ONE page and ONE document.
 *
 * J3.b (12-04 PASS → 12-07 HOLD, six rows): the journey read A's review, B's review, B's card and the Progress panel in
 * `page.context().newPage()` tabs. Since #2055 that second tab is refused by the product's own tab lock ("SpeakSharp is
 * already open in another tab"), so no card ever loaded. The product is right; the harness opened a second instance.
 * Review (Sam, #2106 eb3fe6e9): a `page.goto()` is a new document too — it mints a new instance that races this document's
 * keepalive close for the one slot, and resets document-owned evidence. Every witness move is a router move, and proven.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { JourneyDocumentChanged, journeyDocument, journeyDocumentFence, openFreshSessionInJourneyDocument, readBoundReviewPairOnPage, routeInJourneyDocument, stillInJourneyDocumentOn, unchangedDocument } from '../live/helpers/rwtOnePageReview';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const DOC_KEY = '__rwtJourneyDocument';
const card = (id: string, phrase: string) =>
    `<section data-testid="saved-review" data-session-id="${id}" data-review-state="review" data-product="focus_points">
        <div data-testid="saved-review-pair"><p data-testid="review-what-went-well">${phrase}</p>
        <div data-testid="review-next-action" data-next-action-session="${id}" data-next-action-kind="focus_coverage" data-next-action-source="app">
        <h4>What to improve</h4><p data-testid="review-next-action-title">Cover point 2 next run.</p><p data-testid="review-next-action-measure">This take: 1 of 2 points made.</p></div></div></section>`;

function render(html: string): void {
    document.body.innerHTML = html;
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
        el.style.visibility = 'visible';
        Object.defineProperty(el, 'innerText', { configurable: true, get: () => el.textContent });
        vi.spyOn(el, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
    }
}

/**
 * One admitted page driven in jsdom. A stand-in router renders what the app serves on a popstate (as BrowserRouter does);
 * `newDocumentOn` makes the "app" replace the document on that route (the window-scoped identity is lost, as on a reload).
 * `goto`, `reload` and a second page are never allowed: each is counted and refused.
 */
function onePage(serve: (path: string) => string, start: { path: string; html: string }, newDocumentOn?: string) {
    // This suite's jsdom `location` is a writable stand-in that the History API does not move, so the stand-in browser
    // moves it on a push, as a real browser does for a same-document history entry.
    vi.spyOn(window.history, 'pushState').mockImplementation((_s, _t, url) => { window.location.pathname = String(url); });
    window.location.pathname = start.path;
    render(start.html);
    const refused: string[] = [];
    let t = 0;
    const onPop = () => {
        if (newDocumentOn === location.pathname) delete (window as unknown as Record<string, unknown>)[DOC_KEY];
        render(serve(location.pathname));
    };
    window.addEventListener('popstate', onPop);
    const page = {
        url: () => `https://app.test${window.location.pathname}`,
        goto: async (route: string) => { refused.push(`goto:${route}`); throw new Error('a new document was requested'); },
        reload: async () => { refused.push('reload'); throw new Error('a new document was requested'); },
        evaluate: async <Arg, R>(fn: (arg: Arg) => R, arg: Arg) => fn(arg),
        getByTestId: (id: string) => ({ first: () => ({
            getAttribute: async (name: string) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute(name) ?? null,
        }) }),
        waitForTimeout: async (ms: number) => { t += ms; },
        context: () => ({ newPage: async () => { refused.push('newPage'); throw new Error('a second page was opened'); } }),
    };
    return { page: page as unknown as Page, refused, now: () => t, dispose: () => window.removeEventListener('popstate', onPop) };
}

let live: ReturnType<typeof onePage> | null = null;
const harness = (...a: Parameters<typeof onePage>) => (live = onePage(...a));
afterEach(() => {
    live?.dispose(); live = null;
    vi.restoreAllMocks(); document.body.replaceChildren();
    delete (window as unknown as Record<string, unknown>)[DOC_KEY];
    window.location.pathname = '/';
});

describe('#2055: the journey never opens a second page or a new document (structural control)', () => {
    const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    const helper = readFileSync('tests/live/helpers/rwtOnePageReview.ts', 'utf8');
    const fromA = journey.slice(journey.indexOf('journeyDoc = await journeyDocument(page);'));

    it('has no second tab, context or browser of its own', () => {
        expect(journey).not.toMatch(/\.newPage\(|newContext\(|\bbrowser\.|chromium\./);
    });
    it('from the first witness read on, nothing loads a new document: no goto, reload or back/forward in the journey or the reader', () => {
        expect(fromA.length).toBeGreaterThan(1000);
        expect(fromA).not.toMatch(/\.goto\(|\.reload\(|\.goBack\(|\.goForward\(|reopenBoundFocusReviewPair\(|readSavedReviewPair\(/);
        expect(helper).not.toMatch(/\.goto\(|\.reload\(|\.newPage\(/);
    });
    it('reads A, B, the repeat card and the Progress panel by router moves on the journey page', () => {
        expect(journey).toContain('await coachingCapture.sample(persistedId, await readBoundReviewPairOnPage(page, persistedId, journeyDoc));');
        expect(journey).toContain('readBoundReviewPairOnPage(page, repeatSessionId, journeyDoc, { loadMs: 15_000, pairMs: 15_000 })');
        expect(journey).toContain('const routed = await routeInJourneyDocument(tab, `/progress/${repeatSessionId}`, journeyDoc);');
        expect(journey).toContain('repeatCardId = routed ? await loadedReviewSessionId(tab) : null;');
        expect(journey).toContain('if (!noComparisonPrerequisite(input)) panelRead = await readTakePanel(persistedId!);');
        expect(journey).toContain('if (!(await routeInJourneyDocument(page, route, journeyDoc))) return null;');
        expect(journey.match(/const tab = page; \/\/ #2055: the journey's one page/g)?.length).toBe(1);
        expect(journey).not.toMatch(/(tab|page|panelPage)\.close\(/);
    });
    it('A → Repeat: the Practice-again detail opens in the same document (no goto before the Repeat press)', () => {
        expect(journey).toContain('openDetail: (route) => routeInJourneyDocument(page, route, journeyDoc)');
    });
    it('#2106 (Sam e4c715a8): ONE token — minted once, then passed to every read, route and press; no helper mints', () => {
        expect(journey.match(/journeyDocument\(page\)/g)?.length).toBe(1);
        expect(journey.match(/routeInJourneyDocument\([^)]*\)/g)?.every((c) => /, journeyDoc\)$/.test(c))).toBe(true);
        expect(journey.match(/readBoundReviewPairOnPage\(page, \w+, journeyDoc/g)?.length).toBe(2);
        // The helper module mints only inside journeyDocument itself.
        expect(helper.match(/crypto\.randomUUID\(\)/g)?.length).toBe(1);
        expect(helper.slice(helper.indexOf('export async function unchangedDocument'))).not.toMatch(/journeyDocument\(/);
    });
    it('#2106: the Repeat and the next Start are fenced last inside their press readbacks; /session is a router move', () => {
        expect(journey).toMatch(/await captureGate\(\)\.confirm\(\);\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*await pressFence\('a Practice-again press'\);\s*\}/);
        expect(journey).toMatch(/await captureGate\(\)\.confirm\(\);\s*await pressFence\('the next Start'\);\s*\}, \{ openSession: \(\) => openFreshSessionInJourneyDocument\(page, journeyDoc\) \}\);/);
        expect(journey).toMatch(/const pressFence = \(press: string\): Promise<void> => journeyDocumentFence\(page, journeyDoc,[\s\S]{0,400}receipt\.row\(JOURNEY_STOPPED_ROW, 'HOLD'[\s\S]{0,300}throw new RwtJourneyStopped\(where\);/);
    });
    it('B/Progress → next product step: a changed document stops the journey (HOLD) before the next product step', () => {
        const guard = journey.indexOf('if (journeyDoc && !page.isClosed() && !(await unchangedDocument(page, journeyDoc))) {');
        const next = journey.indexOf('// ── #1258 Focus-only: the product-switch take');
        const panel = journey.indexOf("await test.step('no repeat comparison is shown or stored without a target'");
        expect(panel).toBeGreaterThan(-1);
        expect(guard).toBeGreaterThan(panel);
        expect(next).toBeGreaterThan(guard);
        expect(journey.slice(guard, next)).toMatch(/receipt\.row\(JOURNEY_STOPPED_ROW, 'HOLD'[\s\S]*throw new RwtJourneyStopped\(/);
        // A panel read from another document is never settled, so the row holds.
        expect(journey).toContain('return readSettledPanel({ takeId, reading,');
        expect(journey).toContain('stillHere: () => stillInJourneyDocumentOn(page, journeyDoc, route), wait: (ms) => page.waitForTimeout(ms) });');
    });
});

describe('#2055: router moves stay in the admitted document (document-change controls)', () => {
    it('a router move reaches the route in the same document, without goto', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        const doc = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, `/progress/${A}`, doc)).resolves.toBe(true);
        expect(window.location.pathname).toBe(`/progress/${A}`);
        await expect(unchangedDocument(h.page, doc)).resolves.toBe(true);
        expect(h.refused).toEqual([]);
    });

    it('control: the move lands in a NEW document → false, and the old identity no longer matches', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' }, `/progress/${A}`);
        const doc = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, `/progress/${A}`, doc)).resolves.toBe(false);
        await expect(unchangedDocument(h.page, doc)).resolves.toBe(false);
    });

    it('control: a document that has no identity never matches (a new document is never minted into a pass)', async () => {
        harness(() => '', { path: '/session', html: '' });
        await expect(unchangedDocument(live!.page, null)).resolves.toBe(false);
        await expect(unchangedDocument(live!.page, 'some-earlier-document')).resolves.toBe(false);
    });

    it('refuses an unsafe route without moving', async () => {
        const h = harness(() => '', { path: '/session', html: '' });
        const doc = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, 'https://elsewhere.test/x', doc)).resolves.toBe(false);
        await expect(routeInJourneyDocument(h.page, '/progress/?x=1', doc)).resolves.toBe(false);
        expect(window.location.pathname).toBe('/session');
    });
});

describe('#2055: a saved review is read only from its own card, in this document (wrong-card + missing-evidence controls)', () => {
    const fast = (h: ReturnType<typeof onePage>) => ({ loadMs: 2_000, pairMs: 1_000, now: h.now });

    it('reads A in place when this page already shows A\'s card on its route: no move', async () => {
        const h = harness(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toMatchObject({ what_worked: 'A' });
        expect(h.refused).toEqual([]);
    });

    it('routes to A from elsewhere in this document, proves the loaded card is A, then reads it', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toMatchObject({ what_worked: 'A', next_step: { kind: 'saved_action', sessionId: A, title: 'Cover point 2 next run.' } });
        expect(window.location.pathname).toBe(`/progress/${A}`);
        expect(h.refused).toEqual([]);
    });

    it('control: the route loads another take\'s card → null, and B\'s phrases are never returned for A', async () => {
        const h = harness(() => card(B, 'B'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });

    it('control: a stale B card on A\'s route is never read for A (null, no reload)', async () => {
        const h = harness(() => card(A, 'A'), { path: `/progress/${A}`, html: card(B, 'B') });
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });

    it('control: A\'s card arrives only in a NEW document → null (document-owned evidence was reset)', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' }, `/progress/${A}`);
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });

    it('control: the document changes while the card loads → null, never a read of the fresh load', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? '' : ''), { path: '/session', html: '' });
        let polls = 0;
        const waitForTimeout = h.page.waitForTimeout.bind(h.page);
        (h.page as unknown as { waitForTimeout: (ms: number) => Promise<void> }).waitForTimeout = async (ms: number) => {
            polls += 1;
            if (polls === 2) { delete (window as unknown as Record<string, unknown>)[DOC_KEY]; render(card(A, 'A')); }
            await waitForTimeout(ms);
        };
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toBeNull();
    });

    it('control: no card ever loads → null after the bounded wait (the caller HOLDs)', async () => {
        const h = harness(() => '<p>SpeakSharp is already open in another tab.</p>', { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, await journeyDocument(h.page), fast(h))).resolves.toBeNull();
    });

    it('refuses a non-UUID id without moving', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, '"] , *', await journeyDocument(h.page), fast(h))).resolves.toBeNull();
        expect(window.location.pathname).toBe('/session');
    });
});

describe('#2106 (Sam e4c715a8): one original token and fenced presses (replacement controls)', () => {
    const fast = (h: ReturnType<typeof onePage>) => ({ loadMs: 2_000, pairMs: 1_000, now: h.now });
    /** A replacement: the page now shows a NEW document that has minted its own identity (what a re-minting helper accepted). */
    const replaceDocument = async (page: Page) => {
        delete (window as unknown as Record<string, unknown>)[DOC_KEY];
        return journeyDocument(page);
    };

    it('the fence lets a press through while the page still shows the journey document', async () => {
        const h = harness(() => '', { path: '/session', html: '' });
        const token = await journeyDocument(h.page);
        const stops: string[] = [];
        const fence = journeyDocumentFence(h.page, token, (p) => stops.push(p));
        await expect(fence('the next Start')).resolves.toBeUndefined();
        expect(stops).toEqual([]);
    });

    it('control: replacement between A and Repeat → the detail route and the Repeat press are refused, the stop recorded once', async () => {
        const h = harness((p) => (p === `/analytics/${A}` ? card(A, 'A') : ''), { path: `/progress/${A}`, html: card(A, 'A') });
        const token = await journeyDocument(h.page);
        await expect(readBoundReviewPairOnPage(h.page, A, token, fast(h))).resolves.toMatchObject({ what_worked: 'A' }); // A, read
        const fresh = await replaceDocument(h.page);
        expect(fresh).not.toBe(token);
        await expect(routeInJourneyDocument(h.page, `/analytics/${A}`, token)).resolves.toBe(false);
        expect(window.location.pathname).toBe(`/progress/${A}`); // nothing was pushed
        const stops: string[] = [];
        let clicked = 0;
        const fence = journeyDocumentFence(h.page, token, (p) => stops.push(p));
        const press = async () => { await fence('a Practice-again press'); clicked += 1; };
        await expect(press()).rejects.toBeInstanceOf(JourneyDocumentChanged);
        await expect(press()).rejects.toBeInstanceOf(JourneyDocumentChanged);
        expect(clicked).toBe(0);
        expect(stops).toEqual(['a Practice-again press']);
    });

    it('control: replacement before the next Start → /session is not opened and the Start is never pressed', async () => {
        const h = harness(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        const token = await journeyDocument(h.page);
        await replaceDocument(h.page);
        await expect(routeInJourneyDocument(h.page, '/session', token)).resolves.toBe(false);
        let clicked = false;
        const stop = new Error('journey stopped');
        const fence = journeyDocumentFence(h.page, token, () => { throw stop; });
        await expect((async () => { await fence('the next Start'); clicked = true; })()).rejects.toBe(stop);
        expect(clicked).toBe(false);
    });

    it('control: a replaced document with its OWN fresh identity is never accepted by any helper', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        const token = await journeyDocument(h.page);
        await replaceDocument(h.page);
        await expect(unchangedDocument(h.page, token)).resolves.toBe(false);
        await expect(readBoundReviewPairOnPage(h.page, A, token, fast(h))).resolves.toBeNull();
        expect(window.location.pathname).toBe('/session');
        await expect(routeInJourneyDocument(h.page, `/progress/${A}`, null)).resolves.toBe(false);
        await expect(readBoundReviewPairOnPage(h.page, A, null, fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });
});

describe('#2106 (Sam 0e933a05): every direct reader re-proves document AND route after its reads, before its verdict', () => {
    const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    const spec = readFileSync('tests/live/rwt-open-mic-first-session.live.spec.ts', 'utf8');

    it('one in-page evaluation reads identity and path together (a same-URL reload between two checks cannot pass)', async () => {
        const h = harness(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        const token = await journeyDocument(h.page);
        let evaluations = 0;
        const evaluate = h.page.evaluate.bind(h.page);
        (h.page as unknown as { evaluate: typeof evaluate }).evaluate = (async (fn: never, arg: never) => { evaluations += 1; return evaluate(fn, arg); }) as never;
        await expect(stillInJourneyDocumentOn(h.page, token, `/progress/${A}`)).resolves.toBe(true);
        expect(evaluations).toBe(1);
    });

    it('control: wrong document DURING the read — same URL, fresh document with its own identity → false', async () => {
        const h = harness(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        const token = await journeyDocument(h.page);
        // The reader's awaited read, during which the page reloads on the SAME route and mints a fresh identity.
        const read = async () => { const r = document.body.textContent; delete (window as unknown as Record<string, unknown>)[DOC_KEY]; await journeyDocument(h.page); render(card(A, 'A')); return r; };
        await read();
        expect(window.location.pathname).toBe(`/progress/${A}`);
        await expect(stillInJourneyDocumentOn(h.page, token, `/progress/${A}`)).resolves.toBe(false);
    });

    it('control: the same document on another route, a null token, an unreadable page → false', async () => {
        const h = harness(() => '', { path: '/session', html: '' });
        const token = await journeyDocument(h.page);
        await expect(stillInJourneyDocumentOn(h.page, token, `/progress/${A}`)).resolves.toBe(false);
        await expect(stillInJourneyDocumentOn(h.page, null, '/session')).resolves.toBe(false);
        (h.page as unknown as { evaluate: () => Promise<never> }).evaluate = async () => { throw new Error('page closed'); };
        await expect(stillInJourneyDocumentOn(h.page, token, '/session')).resolves.toBe(false);
    });

    it.each(['//elsewhere.test/x', '/progress//x', '//', '/progress/../x', '/progress/a?b=1'])('rejects the unsafe route %s at the helper, without moving', async (route) => {
        const h = harness(() => '', { path: '/session', html: '' });
        const token = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, route, token)).resolves.toBe(false);
        await expect(stillInJourneyDocumentOn(h.page, token, route)).resolves.toBe(false);
        expect(window.location.pathname).toBe('/session');
    });

    const before = (src: string, check: string, verdict: string) => {
        const v = src.indexOf(verdict);
        const c = src.lastIndexOf(check, v);
        expect({ verdict, found: v > -1 && c > -1 }).toEqual({ verdict, found: true });
        return src.slice(c, v);
    };
    it('J3 repeat card: the check follows every card read and its failure HOLDs before j3bRepeatReopenVerdict', () => {
        const gap = before(journey, 'repeatReadHeld = await stillInJourneyDocumentOn(tab, journeyDoc, `/progress/${repeatSessionId}`);', 'const v = j3bRepeatReopenVerdict(');
        expect(gap).toMatch(/if \(!repeatReadHeld\) \{\s*receipt\.row\(J3B_REPEAT_ROW, 'HOLD'[\s\S]*?return;\s*\}/);
        expect(gap).not.toMatch(/await (tab|page)\.|innerText|evaluate\(/); // no read between the check and the verdict
        const readEnd = journey.indexOf("} finally { /* the journey's one page stays open */ }");
        expect(journey.indexOf('repeatReadHeld = await stillInJourneyDocumentOn(')).toBeGreaterThan(readEnd);
    });
    it.each([['J1', spec, 'page']])('%s Progress metric: checked after the last read, HOLD before repeatMetricWordingVerdict', (_n, src, pg) => {
        const gap = before(src, `if (!(await stillInJourneyDocumentOn(${pg}, journeyDoc, route))) {`, 'const verdict = repeatMetricWordingVerdict(');
        expect(gap).toMatch(/receipt\.row\(REPEAT_METRIC_ROW, 'HOLD'[\s\S]*?return;/);
        expect(gap).not.toMatch(/innerText|isVisible|count\(\)/);
        expect(src.indexOf(`if (!(await stillInJourneyDocumentOn(${pg}, journeyDoc, route))) {`)).toBeGreaterThan(src.indexOf('const readsStable = state'));
    });
    it.each([['J1', spec, 'page']])('%s numeric: checked before AND after observeActive, NOT RUN otherwise, before the row', (_n, src, pg) => {
        const step = src.slice(src.indexOf("await test.step('saved and displayed comparison numbers match'"));
        const observe = step.indexOf('result = await observeActive({');
        const check = `if (!(await stillInJourneyDocumentOn(${pg}, journeyDoc, panelRoute))) throw notRun();`;
        expect(step.indexOf(check)).toBeGreaterThan(-1);
        expect(step.indexOf(check)).toBeLessThan(observe);
        const after = step.indexOf(check, observe);
        expect(after).toBeGreaterThan(observe);
        // The post-read NOT RUN is thrown before the row: the catch replaces the result with NOT RUN.
        expect(step.slice(after, step.indexOf('numericComparisonRow(receipt, result, repeatEligibility, saveTakeMs);'))).toMatch(/\} catch \(e\) \{\s*result = \(e as \{ code\?: string \}\)\?\.code === 'NOT_RUN' \? \{ result: 'NOT RUN'/);
        expect(step.slice(observe, after)).not.toMatch(/numericComparisonRow\(/);
        expect(step).toContain("const panelRoute = `/progress/${persistedId}`;");
    });
});

/**
 * #2106 Codex P2: the next Start needs a FRESH session page. App.tsx keys each route by `location.pathname`, so a router
 * move from `/session` to `/session` keeps the mounted SessionPage — still in its after state (lifecycle `useState`), with
 * no `mic-status` — and the next Start would wait out its rest check without pressing. This stand-in router models that
 * keying: a push to the path already shown keeps the mounted page; a different path mounts that route's page fresh.
 */
describe('#2106 (Codex P2): the next Start opens a FRESH session page in the same document', () => {
    const fresh = '<main data-testid="session-page" data-state="before"><p data-testid="mic-status">Mic ready on this device</p></main>';
    const after = '<main data-testid="session-page" data-state="after"></main>';
    const progress = '<main data-testid="progress-page"></main>';
    const keyed = (start: string, routes: Record<string, string>) => {
        let shown = start;
        return (path: string) => {
            const same = path === shown;
            shown = path;
            return same ? document.body.innerHTML : (routes[path] ?? '');
        };
    };
    const state = () => document.querySelector('[data-testid="session-page"]')?.getAttribute('data-state') ?? null;
    const quick = (h: ReturnType<typeof onePage>) => ({ leaveMs: 1_000, now: h.now });

    it('reproduction: a /session → /session router move keeps the after state (the finding)', async () => {
        const h = harness(keyed('/session', { '/session': fresh, '/progress': progress }), { path: '/session', html: after });
        const token = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, '/session', token)).resolves.toBe(true);
        expect(state()).toBe('after'); // the same mounted page: no rest state, no mic-status
        expect(document.querySelector('[data-testid="mic-status"]')).toBeNull();
    });

    it('from the after state on /session: leaves through /progress, proves the unmount, returns to a fresh page', async () => {
        const h = harness(keyed('/session', { '/session': fresh, '/progress': progress }), { path: '/session', html: after });
        const token = await journeyDocument(h.page);
        await expect(openFreshSessionInJourneyDocument(h.page, token, quick(h))).resolves.toBe(true);
        expect(window.location.pathname).toBe('/session');
        expect(state()).toBe('before');
        expect(document.querySelector('[data-testid="mic-status"]')?.textContent).toBe('Mic ready on this device');
        await expect(unchangedDocument(h.page, token)).resolves.toBe(true);
        expect(h.refused).toEqual([]); // no goto, no reload, no second page
    });

    it('from another route (the saved review): one move to /session, a fresh page', async () => {
        const h = harness(keyed(`/progress/${A}`, { '/session': fresh }), { path: `/progress/${A}`, html: card(A, 'A') });
        const token = await journeyDocument(h.page);
        const pushes = vi.mocked(window.history.pushState);
        await expect(openFreshSessionInJourneyDocument(h.page, token, quick(h))).resolves.toBe(true);
        expect(pushes.mock.calls.map((c) => c[2])).toEqual(['/session']);
        expect(state()).toBe('before');
    });

    it('control: the session page never unmounts → false, and /session is never re-entered', async () => {
        const h = harness(keyed('/session', { '/session': fresh, '/progress': after }), { path: '/session', html: after });
        const token = await journeyDocument(h.page);
        await expect(openFreshSessionInJourneyDocument(h.page, token, quick(h))).resolves.toBe(false);
        expect(window.location.pathname).toBe('/progress');
    });

    it('control: the document is replaced on the way out → false, /session is never re-entered', async () => {
        const h = harness(keyed('/session', { '/session': fresh, '/progress': progress }), { path: '/session', html: after }, '/progress');
        const token = await journeyDocument(h.page);
        await expect(openFreshSessionInJourneyDocument(h.page, token, quick(h))).resolves.toBe(false);
        expect(window.location.pathname).toBe('/progress');
    });

    it('control: no token or an already-replaced document → false, nothing is pushed', async () => {
        const h = harness(keyed('/session', { '/session': fresh, '/progress': progress }), { path: '/session', html: after });
        const pushes = vi.mocked(window.history.pushState);
        await expect(openFreshSessionInJourneyDocument(h.page, null, quick(h))).resolves.toBe(false);
        await expect(openFreshSessionInJourneyDocument(h.page, 'not-this-document', quick(h))).resolves.toBe(false);
        expect(pushes).not.toHaveBeenCalled();
        expect(state()).toBe('after');
    });
});
