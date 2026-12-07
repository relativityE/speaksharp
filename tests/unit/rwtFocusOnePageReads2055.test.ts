// @vitest-environment jsdom
/**
 * #2055 ONE APP INSTANCE PER USER — the Focus Points journey reads every saved review in its ONE page.
 *
 * J3.b (12-04 PASS → 12-07 HOLD, six rows): the journey read A's review, B's review, B's card and the Progress panel in
 * `page.context().newPage()` tabs. Since #2055 that second tab is refused by the product's own tab lock ("SpeakSharp is
 * already open in another tab"), so no card ever loaded. The product is right; the harness opened a second instance.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { readBoundReviewPairOnPage } from '../live/helpers/rwtOnePageReview';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const card = (id: string, phrase: string) =>
    `<section data-testid="saved-review" data-session-id="${id}" data-review-state="review" data-product="focus_points">
        <div data-testid="saved-review-pair"><p data-testid="review-what-went-well">${phrase}</p>
        <p data-testid="review-try-next">Next: ${phrase}</p></div></section>`;

function show(path: string, html: string): void {
    window.location.pathname = path;
    document.body.innerHTML = html;
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
        el.style.visibility = 'visible';
        Object.defineProperty(el, 'innerText', { configurable: true, get: () => el.textContent });
        vi.spyOn(el, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
    }
}

/** One page driven in jsdom: `goto` renders what the app serves on that route; a second page is never allowed. */
function onePage(serve: (path: string) => string, start: { path: string; html: string }) {
    show(start.path, start.html);
    const gotos: string[] = [];
    let opened = 0;
    let t = 0;
    const page = {
        url: () => `https://app.test${window.location.pathname}`,
        goto: async (route: string) => { gotos.push(route); show(route, serve(route)); return null; },
        evaluate: async <A, R>(fn: (arg: A) => R, arg: A) => fn(arg),
        getByTestId: (id: string) => ({ first: () => ({
            getAttribute: async (name: string) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute(name) ?? null,
        }) }),
        waitForTimeout: async (ms: number) => { t += ms; },
        context: () => ({ newPage: async () => { opened += 1; throw new Error('a second page was opened'); } }),
    };
    return { page: page as unknown as Page, gotos, opened: () => opened, now: () => t };
}

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); window.location.pathname = '/'; });

describe('#2055: the journey never opens a second page (accidental second-page control)', () => {
    const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    it('has no second tab, context or browser of its own', () => {
        expect(journey).not.toMatch(/\.newPage\(|newContext\(|\bbrowser\.|chromium\./);
    });
    it('reads A, B, the repeat card and the Progress panel on the journey page', () => {
        expect(journey).toContain('await coachingCapture.sample(persistedId, await readBoundReviewPairOnPage(page, persistedId));');
        expect(journey).toContain('const rendered = await reopenBoundFocusReviewPair(page, repeatSessionId);');
        expect(journey.match(/const tab = page; \/\/ #2055: the journey's one page/g)?.length).toBe(2);
        expect(journey).toContain('const panelPage = page;');
        // Nothing may close the journey's own page in place of a tab.
        expect(journey).not.toMatch(/(tab|page|panelPage)\.close\(/);
    });
});

describe('#2055: a saved review is read only from its own card, in this page (wrong-card controls)', () => {
    const fast = (h: ReturnType<typeof onePage>) => ({ loadMs: 2_000, pairMs: 1_000, now: h.now });

    it('reads A in place when this page already shows A\'s card on its route: no navigation', async () => {
        const h = onePage(() => '', { path: `/progress/${A}`, html: card(A, 'A') });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toMatchObject({ what_worked: 'A' });
        expect(h.gotos).toEqual([]);
        expect(h.opened()).toBe(0);
    });

    it('opens A\'s route from elsewhere, proves the loaded card is A, then reads it', async () => {
        const h = onePage((p) => (p === `/progress/${A}` ? card(A, 'A') : ''), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toMatchObject({ what_worked: 'A', what_to_try_next: 'Next: A' });
        expect(h.gotos).toEqual([`/progress/${A}`]);
        expect(h.opened()).toBe(0);
    });

    it('control: the route loads another take\'s card → null, and B\'s phrases are never returned for A', async () => {
        const h = onePage(() => card(B, 'B'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
        expect(h.opened()).toBe(0);
    });

    it('control: a stale B card on A\'s route is not read in place; the reload proves A', async () => {
        const h = onePage(() => card(A, 'A'), { path: `/progress/${A}`, html: card(B, 'B') });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toMatchObject({ what_worked: 'A' });
        expect(h.gotos).toEqual([`/progress/${A}`]);
    });

    it('control: no card ever loads → null after the bounded wait (the caller HOLDs)', async () => {
        const h = onePage(() => '<p>SpeakSharp is already open in another tab.</p>', { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, A, fast(h))).resolves.toBeNull();
    });

    it('refuses a non-UUID id without navigating', async () => {
        const h = onePage(() => card(A, 'A'), { path: '/session', html: '' });
        await expect(readBoundReviewPairOnPage(h.page, '"] , *', fast(h))).resolves.toBeNull();
        expect(h.gotos).toEqual([]);
    });
});
