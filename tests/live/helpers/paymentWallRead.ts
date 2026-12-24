/**
 * The payment wall as a WallRead for tools/cloud-test/nightly/oracles/payment-wall.cjs `paymentWallVerdict` (every field an
 * explicit boolean; an unmapped field is HOLD there). Moved unchanged from rwt-trial-expiry-crossing.live.spec.ts so J1.e and
 * J2's on-screen wall checks (journey.billing.spec.ts, nightly audit Dec 23) read the same page the same way.
 */
import type { Page } from '@playwright/test';

const visible = async (page: Page, id: string) => page.getByTestId(id).first().isVisible();

export async function readWall(page: Page) {
    const wall = page.getByTestId('trial-payment-wall');
    const wallShown = await wall.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
    const deletePromoted = await wall.evaluate(node => {
        const pay = node.querySelector('a[href="/pricing"]');
        const deletion = node.querySelector('a[href="/account/delete"]');
        return !pay || !deletion || deletion.classList.contains('bg-primary') ||
            !(pay.compareDocumentPosition(deletion) & Node.DOCUMENT_POSITION_FOLLOWING);
    }).catch(() => true);
    return {
        wallShown,
        payActionVisible: await wall.getByRole('link', { name: 'View payment options' }).isVisible(),
        deleteOffered: await wall.getByRole('link', { name: /delete account/i }).isVisible(),
        deletePromoted,
        historyVisible: await visible(page, 'history-root'),
        progressVisible: await visible(page, 'progress-root'),
        pdfVisible: await visible(page, 'download-pdf-button'),
        exportVisible: await visible(page, 'export-button'),
        recordStartEnabled: await page.getByTestId('mic-start').isVisible().then(on => on && page.getByTestId('mic-start').isEnabled()),
    };
}
