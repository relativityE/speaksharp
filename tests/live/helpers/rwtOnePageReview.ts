import type { Page } from '@playwright/test';
import type { RenderedCoaching } from './rwtCoachingEvidence';
import { boundFocusReviewPair, readBoundFocusReviewPairInPage } from './rwtCoachingCollector';
import { loadedReviewSessionId } from './rwtJ1dJourney';

/**
 * #2055 ONE APP INSTANCE PER USER — the journey reads every saved review in its ONE admitted page AND its one document.
 * A second tab of the same browser is refused by the product's tab lock ("already open in another tab") and a second
 * context would be a second instance, so neither may ever stand in for this page (J3.b 12-07 HOLDs: six rows read a
 * refused tab). A goto navigation is no better: it loads a NEW document, which mints a new app instance that races this
 * document's asynchronous keepalive close for the account's one slot, and it resets document-owned evidence such as the
 * persisted-id marker. So every witness move here uses the product's own router in the SAME document, and proves it.
 */

/** Window-scoped: survives router navigation, lost with any new document (reload, goto, new instance). */
const JOURNEY_DOCUMENT_KEY = '__rwtJourneyDocument';

/** This page's document identity, minted on first use. null: the page could not be read (the caller HOLDs). */
export async function journeyDocument(page: Page): Promise<string | null> {
    return page.evaluate((key) => {
        const w = window as unknown as Record<string, string | undefined>;
        if (!w[key]) w[key] = crypto.randomUUID();
        return w[key] ?? null;
    }, JOURNEY_DOCUMENT_KEY).catch(() => null);
}

/** True only when the page still shows the SAME document `token` named. Never mints: a new document has no token. */
export async function unchangedDocument(page: Page, token: string | null): Promise<boolean> {
    if (!token) return false;
    const current = await page.evaluate((key) => (window as unknown as Record<string, string | undefined>)[key] ?? null,
        JOURNEY_DOCUMENT_KEY).catch(() => null);
    return current === token;
}

/** An app path: `/`, then segments of [A-Za-z0-9_-] separated by single slashes (never `//`, a query, a host or `..`). */
const SAFE_ROUTE = /^\/(?:[A-Za-z0-9_-]+\/?)*$/;

/**
 * #2106 (Sam 0e933a05): the post-read fence before a verdict. ONE in-page evaluation reads the document identity AND the
 * path together, so a reload (same URL, new document) between two separate checks can never pass. True only when the page
 * still shows `token`'s document on exactly `route`; any unreadable page, null token or other route is false (the caller HOLDs).
 */
export async function stillInJourneyDocumentOn(page: Page, token: string | null, route: string): Promise<boolean> {
    if (!token || !SAFE_ROUTE.test(route)) return false;
    const seen = await page.evaluate((key) => ({
        token: (window as unknown as Record<string, string | undefined>)[key] ?? null, path: location.pathname,
    }), JOURNEY_DOCUMENT_KEY).catch(() => null);
    return seen !== null && seen.token === token && seen.path === route;
}

const pathOf = (page: Page): string => { try { return new URL(page.url()).pathname; } catch { return ''; } };

/**
 * Move the admitted page to `route` with the product's own router — a history entry plus the popstate a Back/Forward
 * press sends, which BrowserRouter handles in place — never a new document. `token` is the journey's ONE document identity,
 * minted once by the journey and passed to every helper: nothing here mints, so a page replaced at any earlier point can
 * never be accepted. True only when the page still showed that document before the push and still shows it after; false
 * (the caller HOLDs) for an unsafe route, an unreadable page or any document change. The caller still proves what loaded
 * (the exact card's id, the panel's own route) before reading anything.
 */
export async function routeInJourneyDocument(page: Page, route: string, token: string | null): Promise<boolean> {
    if (!SAFE_ROUTE.test(route)) return false;
    if (!(await unchangedDocument(page, token))) return false;
    const moved = await page.evaluate((to) => {
        const prev = history.state as { idx?: unknown } | null;
        const idx = typeof prev?.idx === 'number' ? prev.idx + 1 : 0;
        history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', to);
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        return location.pathname === to;
    }, route).catch(() => false);
    // The in-page pathname is read synchronously after the push; the app's own in-router redirect (/analytics/:id →
    // /progress/:id) may already have moved the URL by the time Playwright reports it, so that is not re-read here.
    return moved && await unchangedDocument(page, token);
}

const SESSION_PAGE = '[data-testid="session-page"]';
/** Where the journey steps out of `/session`: the app's own Progress page, a different route key. */
const SESSION_LEAVE_ROUTE = '/progress';

/**
 * #2106 (Codex P2): open a FRESH session page for the next Start, in the journey's one document. App.tsx keys each route by
 * `location.pathname`, so a router move from `/session` to `/session` keeps the mounted SessionPage in its after state (its
 * lifecycle state is component state) and never shows the rest state. When the session page is mounted, it first leaves
 * through `/progress` — as a person does through the app's own navigation — and proves the session page UNMOUNTED there in
 * the same document before it routes back to `/session`, which then mounts fresh. True only when every move stayed in
 * `token`'s document; false (the caller HOLDs, nothing is pressed) for a null/foreign token, an unreadable page, a session
 * page that never unmounted within `leaveMs`, or any document change.
 */
export async function openFreshSessionInJourneyDocument(page: Page, token: string | null,
    o: { leaveMs?: number; pollMs?: number; now?: () => number } = {}): Promise<boolean> {
    if (!(await unchangedDocument(page, token))) return false;
    const mounted = () => page.evaluate((sel) => document.querySelector(sel) !== null, SESSION_PAGE).catch(() => null);
    const before = await mounted();
    if (before === null) return false;
    if (before) {
        if (!(await routeInJourneyDocument(page, SESSION_LEAVE_ROUTE, token))) return false;
        const now = o.now ?? Date.now;
        const deadline = now() + (o.leaveMs ?? 15_000);
        for (;;) {
            const still = await mounted();
            if (still === false && await stillInJourneyDocumentOn(page, token, SESSION_LEAVE_ROUTE)) break;
            if (still === null || now() >= deadline || !(await unchangedDocument(page, token))) return false;
            await page.waitForTimeout(o.pollMs ?? 100);
        }
    }
    return routeInJourneyDocument(page, '/session', token);
}

/** The journey's document changed before a press: the press clicks nothing (thrown from the press's own readback hook). */
export class JourneyDocumentChanged extends Error {
    constructor(readonly press: string) {
        super(`the journey's page became a new document before ${press}`);
        this.name = 'JourneyDocumentChanged';
    }
}

/**
 * A press fence for the journey's ONE document: run as the last thing inside a press's readback hook (immediately before its
 * click), it resolves only while the page still shows `token`'s document. Otherwise `onChanged` records the stop once and
 * the fence throws, so the press clicks nothing and the journey stops with that row.
 */
export function journeyDocumentFence(page: Page, token: string | null, onChanged: (press: string) => void):
    (press: string) => Promise<void> {
    let stopped = false;
    return async (press: string) => {
        if (!stopped && await unchangedDocument(page, token)) return;
        const first = !stopped;
        stopped = true; // once changed, every later press refuses too, and the stop is recorded once
        if (first) onChanged(press); // may throw the journey's own stop instead
        throw new JourneyDocumentChanged(press);
    };
}

/**
 * The saved review pair, bound to the take's EXACT card: in place when this page already shows that card on its canonical
 * route, otherwise after routing there in this document and proving the loaded card carries that id. Another take's card is
 * never read. `token` is the journey's one document identity (never minted here): a page that no longer shows it, before
 * or at any point during the read, discards the read (null: the caller HOLDs).
 */
export async function readBoundReviewPairOnPage(page: Page, sessionId: string, token: string | null,
    o: { loadMs?: number; pairMs?: number; pollMs?: number; now?: () => number } = {}): Promise<RenderedCoaching | null> {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
    const route = `/progress/${sessionId}`;
    const now = o.now ?? Date.now;
    const pollMs = o.pollMs ?? 250;
    const doc = token;
    if (!(await unchangedDocument(page, doc))) return null;
    const read = async (): Promise<RenderedCoaching | null> => {
        const pair = boundFocusReviewPair(await page.evaluate(readBoundFocusReviewPairInPage, sessionId).catch(() => null), sessionId);
        return pair && await unchangedDocument(page, doc) ? pair : null;
    };
    if (pathOf(page) === route) {
        const inPlace = await read();
        if (inPlace) return inPlace;
    } else if (!(await routeInJourneyDocument(page, route, doc))) {
        return null;
    }
    if (await loadedReviewSessionId(page, o.loadMs ?? 45_000, now) !== sessionId) return null; // the wrong card is never read
    const deadline = now() + (o.pairMs ?? 30_000);
    for (;;) {
        if (!(await unchangedDocument(page, doc))) return null;
        const pair = await read();
        if (pair || now() >= deadline) return pair;
        await page.waitForTimeout(pollMs);
    }
}
