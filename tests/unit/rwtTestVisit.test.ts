import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import { labelledTestUrl, labelTestVisits } from '../live/helpers/rwtTestVisit';
import { __resetAcquisitionForTests, captureAcquisition, isTestVisit } from '../../frontend/src/services/acquisition';

const fakePage = () => {
    const opened: unknown[][] = [];
    const page = { goto: async (...call: unknown[]) => { opened.push(call); return null; } } as unknown as Page;
    return { opened, page };
};

describe('a live run says it is a test before it has an account', () => {
    afterEach(() => { __resetAcquisitionForTests(); window.location.search = ''; });

    it.each([
        ['/auth/signup', '/auth/signup?utm_source=ss_test'], ['/', '/?utm_source=ss_test'], ['/help', '/help?utm_source=ss_test'],
        ['https://site.test/auth/signin?next=1', 'https://site.test/auth/signin?next=1&utm_source=ss_test'],
    ])('%s is opened as %s', (url, expected) => expect(labelledTestUrl(url)).toBe(expected));

    it.each(['/practice', '/progress/abc?g04=1#history', 'about:blank', 'data:text/html,x', '/auth/signup?utm_source=newsletter', 'https://checkout.stripe.com/c/pay'])(
        'NEGATIVE CONTROL: %s is left exactly as written', (url) => expect(labelledTestUrl(url)).toBe(url));

    it('the label is the one the product reads, and the product reads nothing else', () => {
        window.location.search = new URL(labelledTestUrl('https://site.test/auth/signup')).search;
        expect(isTestVisit()).toBe(false);
        captureAcquisition();
        expect(isTestVisit()).toBe(true);
    });

    it('labels every public page a tab opens, keeps the options, and wraps a tab once', async () => {
        const { opened, page } = fakePage();
        labelTestVisits(page);
        labelTestVisits(page);
        await page.goto('/auth/signup', { timeout: 5 });
        await page.goto('/session');
        expect(opened).toEqual([['/auth/signup?utm_source=ss_test', { timeout: 5 }], ['/session', undefined]]);
    });

    it('both live fixtures label their pages, and so does every second device that signs in', () => {
        const read = (file: string) => readFileSync(`tests/live/${file}`, 'utf8');
        for (const fixture of ['helpers/rwtProductionTest.ts', 'helpers/deployedLiveTest.ts']) expect(read(fixture)).toContain("context.on('page', labelTestVisits);");
        for (const [spec, pages] of [['rwt-abandon-and-two-tabs.live.spec.ts', 2], ['rwt-trial-expiry-crossing.live.spec.ts', 1]] as const) {
            expect(read(spec).match(/= await (?:otherDevice|fresh)\.newPage\(\);\s*labelTestVisits\(/g)).toHaveLength(pages);
        }
    });
});
