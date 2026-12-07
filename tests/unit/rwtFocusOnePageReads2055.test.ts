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
import { journeyDocument, readBoundReviewPairOnPage, routeInJourneyDocument, unchangedDocument } from '../live/helpers/rwtOnePageReview';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const DOC_KEY = '__rwtJourneyDocument';
const card = (id: string, phrase: string) =>
    `<section data-testid="saved-review" data-session-id="${id}" data-review-state="review" data-product="focus_points">
        <div data-testid="saved-review-pair"><p data-testid="review-what-went-well">${phrase}</p>
        <p data-testid="review-try-next">Next: ${phrase}</p></div></section>`;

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
        expect(journey).toContain('await coachingCapture.sample(persistedId, await readBoundReviewPairOnPage(page, persistedId));');
        expect(journey).toContain('readBoundReviewPairOnPage(page, repeatSessionId, { loadMs: 15_000, pairMs: 15_000 })');
        expect(journey).toContain('const routed = await routeInJourneyDocument(tab, `/progress/${repeatSessionId}`);');
        expect(journey).toContain('repeatCardId = routed ? await loadedReviewSessionId(tab) : null;');
        expect(journey).toContain('if (!(await routeInJourneyDocument(tab, route))) {');
        expect(journey.match(/const tab = page; \/\/ #2055: the journey's one page/g)?.length).toBe(2);
        expect(journey).toContain('const panelPage = page;');
        expect(journey).not.toMatch(/(tab|page|panelPage)\.close\(/);
    });
    it('A → Repeat: the Practice-again detail opens in the same document (no goto before the Repeat press)', () => {
        expect(journey).toContain('openDetail: (route) => routeInJourneyDocument(page, route)');
    });
    it('B/Progress → next product step: a changed document stops the journey (HOLD) before the next product step', () => {
        const guard = journey.indexOf('if (journeyDoc && !page.isClosed() && !(await unchangedDocument(page, journeyDoc))) {');
        const next = journey.indexOf('// ── #1258 Focus-only: the product-switch take');
        const numeric = journey.indexOf("await test.step('saved and displayed comparison numbers match'");
        expect(guard).toBeGreaterThan(numeric);
        expect(next).toBeGreaterThan(guard);
        expect(journey.slice(guard, next)).toMatch(/receipt\.row\(JOURNEY_STOPPED_ROW, 'HOLD'[\s\S]*throw new RwtJourneyStopped\(/);
        // The numeric read is NOT RUN on a new document, never a read of a fresh load.
        expect(journey).toContain("if (journeyDoc && !(await unchangedDocument(panelPage, journeyDoc))) throw Object.assign(new Error('journey document changed'), { code: 'NOT_RUN' });");
    });
});

describe('#2055: router moves stay in the admitted document (document-change controls)', () => {
    it('a router move reaches the route in the same document, without goto', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        const doc = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, `/progress/${A}`)).resolves.toBe(true);
        expect(window.location.pathname).toBe(`/progress/${A}`);
        await expect(unchangedDocument(h.page, doc)).resolves.toBe(true);
        expect(h.refused).toEqual([]);
    });

    it('control: the move lands in a NEW document → false, and the old identity no longer matches', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' }, `/progress/${A}`);
        const doc = await journeyDocument(h.page);
        await expect(routeInJourneyDocument(h.page, `/progress/${A}`)).resolves.toBe(false);
        await expect(unchangedDocument(h.page, doc)).resolves.toBe(false);
    });

    it('control: a document that has no identity never matches (a new document is never minted into a pass)', async () => {
        harness(() => '', { path: '/session', html: '' });
        await expect(unchangedDocument(live!.page, null)).resolves.toBe(false);
        await expect(unchangedDocument(live!.page, 'some-earlier-document')).resolves.toBe(false);
    });

    it('refuses an unsafe route without moving', async () => {
        const h = harness(() => '', { path: '/session', html: '' });
        await expect(routeInJourneyDocument(h.page, 'https://elsewhere.test/x')).resolves.toBe(false);
        await expect(routeInJourneyDocument(h.page, '/progress/?x=1')).resolves.toBe(false);
        expect(window.location.pathname).toBe('/session');
    });
});

describe('#2055: a saved review is read only from its own card, in this document (wrong-card + missing-evidence controls)', () => {
    const fast = (h: ReturnType<typeof onePage>) => ({ loadMs: 2_000, pairMs: 1_000, now: h.now });

    it('reads A in place when this page already shows A\'s card on its route: no move', async () => {
        const h = harness(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toMatchObject({ what_worked: 'A' });
        expect(h.refused).toEqual([]);
    });

    it('routes to A from elsewhere in this document, proves the loaded card is A, then reads it', async () => {
        const h = harness((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toMatchObject({ what_worked: 'A', what_to_try_next: 'Next: A' });
        expect(window.location.pathname).toBe(`/progress/${A}`);
        expect(h.refused).toEqual([]);
    });

    it('control: the route loads another take\'s card → null, and B\'s phrases are never returned for A', async () => {
        const h = harness(() => card(B, 'B'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });

    it('control: a stale B card on A\'s route is never read for A (null, no reload)', async () => {
        const h = harness(() => card(A, 'A'), { path: `/progress/${A}`, html: card(B, 'B') });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
        expect(h.refused).toEqual([]);
    });

    it('control: A\'s card arrives only in a NEW document → null (document-owned evidence was reset)', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' }, `/progress/${A}`);
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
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
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
    });

    it('control: no card ever loads → null after the bounded wait (the caller HOLDs)', async () => {
        const h = harness(() => '<p>SpeakSharp is already open in another tab.</p>', { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
    });

    it('refuses a non-UUID id without moving', async () => {
        const h = harness(() => card(A, 'A'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, '"] , *', fast(h))).resolves.toBeNull();
        expect(window.location.pathname).toBe('/session');
    });
});
