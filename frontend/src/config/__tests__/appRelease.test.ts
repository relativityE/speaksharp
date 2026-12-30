import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseReleaseFromHtml } from '@/services/staleClientGuard';
import { APP_RELEASE_ELEMENT_ID, readAppRelease } from '../appRelease';

const SHA = 'a'.repeat(40);
const page = (text: string, attrs = `type="text/plain" id="${APP_RELEASE_ELEMENT_ID}"`) =>
    new DOMParser().parseFromString(`<!doctype html><html><head><script ${attrs}>${text}</script></head><body></body></html>`, 'text/html');

afterEach(() => { delete window.__APP_RELEASE__; document.getElementById(APP_RELEASE_ELEMENT_ID)?.remove(); vi.resetModules(); });

describe('the release marker the build writes into the page', () => {
    it('is read from the block, and the old-tab guard reads the same one from the HTML', () => {
        const doc = page(`window.__APP_RELEASE__="${SHA}";`);
        expect(readAppRelease(doc)).toBe(SHA);
        expect(parseReleaseFromHtml(doc.documentElement.outerHTML)).toBe(SHA);
    });

    it.each(['', 'window.__APP_RELEASE__="";', `alert(1);window.__APP_RELEASE__="${SHA}";`, `window.__APP_RELEASE__="${SHA}";alert(1)`])(
        'reads no release from: %s', (text) => { expect(readAppRelease(page(text))).toBeUndefined(); });

    it('reads no release from a page without the block', () => {
        expect(readAppRelease(page(`window.__APP_RELEASE__="${SHA}";`, ''))).toBeUndefined();
    });

    it('is published on window when the module loads', async () => {
        const block = Object.assign(document.createElement('script'), { type: 'text/plain', id: APP_RELEASE_ELEMENT_ID, textContent: `window.__APP_RELEASE__="${SHA}";` });
        document.head.append(block);
        vi.resetModules();
        await import('../appRelease');
        expect(window.__APP_RELEASE__).toBe(SHA);
    });
});
