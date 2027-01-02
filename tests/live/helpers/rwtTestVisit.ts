import type { Page } from '@playwright/test';

/** The pages anyone can open without an account: where the product counts a landing. */
const PUBLIC_PAGES = new Set(['/', '/help', '/pricing', '/auth/signup', '/auth/signin']);
const ANY_ORIGIN = 'http://site.invalid';

/** `url` with the product's own test label (`utm_source=ss_test`, acquisition.ts) when it opens a public page; else unchanged. */
export function labelledTestUrl(url: string): string {
    let parsed: URL;
    try { parsed = new URL(url, ANY_ORIGIN); } catch { return url; }
    if (!/^https?:$/.test(parsed.protocol) || !PUBLIC_PAGES.has(parsed.pathname) || parsed.searchParams.has('utm_source')) return url;
    parsed.searchParams.set('utm_source', 'ss_test');
    return parsed.origin === ANY_ORIGIN ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.href;
}

const labelled = new WeakSet<Page>();

/**
 * Every public page this tab opens by address carries the test label, so a run is never counted as a real visitor before it has an
 * account. The product keeps the label for the tab. Only the address changes: nothing is injected, and no product code can tell.
 * After sign-up the account's own server-owned test class takes over.
 */
export function labelTestVisits(page: Page): void {
    if (labelled.has(page)) return;
    labelled.add(page);
    const goto = page.goto.bind(page);
    page.goto = (url, options) => goto(labelledTestUrl(url), options);
}
