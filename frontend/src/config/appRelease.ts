/**
 * The commit this page was released from. The build writes it into the page's HTML as a `text/plain` block, which the
 * browser never runs, so the enforced Content-Security-Policy can refuse every inline script. Import this module before
 * anything that reads `window.__APP_RELEASE__`. Release checks and the old-tab guard read the same marker from the HTML.
 */
export const APP_RELEASE_ELEMENT_ID = 'app-release';

export function readAppRelease(doc: Document): string | undefined {
    const text = doc.getElementById(APP_RELEASE_ELEMENT_ID)?.textContent ?? '';
    return /^\s*window\.__APP_RELEASE__=("[^"\\]*");\s*$/.exec(text)?.[1].slice(1, -1) || undefined;
}

if (typeof window !== 'undefined' && window.__APP_RELEASE__ === undefined) {
    window.__APP_RELEASE__ = readAppRelease(document);
}
