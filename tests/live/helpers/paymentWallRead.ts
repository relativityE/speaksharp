/**
 * The payment wall as a WallRead for tools/cloud-test/nightly/oracles/payment-wall.cjs `paymentWallVerdict` (every field an
 * explicit boolean; an unmapped field is HOLD there). Moved unchanged from rwt-trial-expiry-crossing.live.spec.ts so J1.e and
 * J2's on-screen wall checks (journey.billing.spec.ts, nightly audit Dec 23) read the same page the same way.
 *
 * Nightly audit Dec 24 (wall anchors): the reads behind the wall used to name `history-root`, `progress-root`,
 * `download-pdf-button` and `export-button`, which no file in frontend/src renders, so "History / Progress / PDF / export
 * not shown" passed whatever the page showed. Each read now uses the anchor the admitted page actually renders, and counts
 * every VISIBLE match (a hidden first match never hides a visible second one):
 *   - History   `session-history-list`  AnalyticsDashboard.tsx:1314 (TEST_IDS.SESSION_HISTORY_LIST, testIds.ts:48)
 *   - Progress  `analytics-dashboard`   AnalyticsDashboard.tsx:970  (TEST_IDS.ANALYTICS_DASHBOARD, testIds.ts:45)
 *               `progress-panel`        components/progress/ProgressPanel.tsx:141
 *   - PDF: the History row's PDF button `download-pdf-btn-<session id>` (AnalyticsDashboard.tsx:613).
 *   - Export (Sam, Dec 24 ruling 4): the row's PDF button OR the saved detail's own "Export PDF" button, which has no test id
 *     (AnalyticsDashboard.tsx, the Transcript card's header) and is read by role and exact name, as a person finds it. No app id.
 *   - Saved detail: a missing selector on /practice proves nothing about /progress/<id>, so J1.e also opens the run's own saved
 *     take there (`readSavedDetailWall`) and the two reads are judged together (`withSavedDetail`): the wall must show on the
 *     detail route too (positive), with no Export PDF, no row PDF and no detail panel (negative). Not read: HOLD, never PASS.
 * The record oracle covers every control that starts a recording, enabled and visible:
 *   - `mic-start`, `mic-download` (cold start: "Download & start recording"), `mic-checking`   session/MicCard.tsx:225
 *   - `run-shape-mic` (after a take, "Start recording")                                       session/RunShape.tsx:65
 *   - `session-start-stop-button-mobile` (the phone bar)                                       session/MobileActionBar.tsx:111
 *   Not counted: `mic-retry` and the phone bar's "Retry Private setup", which re-run model setup and start no recording
 *   (MicCard.tsx:152-154, :185-189; MobileActionBar.tsx:60-62, :105).
 */
import type { Locator, Page } from '@playwright/test';
import { CHECKING_CONTROL, MIC_CONTROL_BY_STATUS, RETIRED_COMBINED_CONTROL } from '../../helpers/micControls';

export const WALL_ANCHORS = Object.freeze({
    history: '[data-testid="session-history-list"]',
    progress: '[data-testid="analytics-dashboard"], [data-testid="progress-panel"]',
    pdf: '[data-testid^="download-pdf-btn-"]',
});
/**
 * The desktop ids come from the authoritative control map (tests/helpers/micControls.ts), minus its setup retry; `mic-checking`
 * is always disabled today (MicCard.tsx:189), so it counts only if a press there ever becomes possible.
 */
const DESKTOP_STARTS = [...new Set(Object.values(MIC_CONTROL_BY_STATUS))].filter((id) => id !== MIC_CONTROL_BY_STATUS['init-failed']);
export const START_CONTROLS = [...DESKTOP_STARTS, CHECKING_CONTROL, 'run-shape-mic', `${RETIRED_COMBINED_CONTROL}-mobile`]
    .map((id) => `[data-testid="${id}"]`).join(', ');
/** The phone bar's label when its press only retries model setup (MobileActionBar.tsx:121). */
const SETUP_RETRY_LABEL = /Retry Private setup/i;

/** The saved detail's export control, as a person finds it: a button named exactly "Export PDF" (no test id in the app). */
export const EXPORT_PDF_BUTTON = Object.freeze({ role: 'button' as const, name: 'Export PDF', exact: true });
/** The saved detail's transcript panel (AnalyticsDashboard.tsx): shown only when the detail itself is admitted. */
export const SAVED_DETAIL_PANEL = '[data-testid="session-detail-transcript"]';

/** How many matches of `css` (or of a locator) are visible (and pass `keep`). Every match is read; none is assumed from the first. */
const visibleMatches = async (page: Page, css: string | Locator, keep?: (el: Locator) => Promise<boolean>) => {
    const all = typeof css === 'string' ? page.locator(css) : css;
    const n = await all.count();
    let shown = 0;
    for (let i = 0; i < n; i++) {
        const el = all.nth(i);
        if (await el.isVisible() && (!keep || await keep(el))) shown += 1;
    }
    return shown;
};
const startsRecording = async (el: Locator) => await el.isEnabled() && !SETUP_RETRY_LABEL.test((await el.textContent()) ?? '');

export async function readWall(page: Page) {
    const wall = page.getByTestId('trial-payment-wall');
    const wallShown = await wall.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
    const deletePromoted = await wall.evaluate(node => {
        const pay = node.querySelector('a[href="/pricing"]');
        const deletion = node.querySelector('a[href="/account/delete"]');
        return !pay || !deletion || deletion.classList.contains('bg-primary') ||
            !(pay.compareDocumentPosition(deletion) & Node.DOCUMENT_POSITION_FOLLOWING);
    }).catch(() => true);
    const visibleCounts = {
        history: await visibleMatches(page, WALL_ANCHORS.history),
        progress: await visibleMatches(page, WALL_ANCHORS.progress),
        pdf: await visibleMatches(page, WALL_ANCHORS.pdf),
        exportPdf: await visibleMatches(page, page.getByRole(EXPORT_PDF_BUTTON.role, { name: EXPORT_PDF_BUTTON.name, exact: EXPORT_PDF_BUTTON.exact })),
        start: await visibleMatches(page, START_CONTROLS, startsRecording),
    };
    return {
        wallShown,
        payActionVisible: await wall.getByRole('link', { name: 'View payment options' }).isVisible(),
        deleteOffered: await wall.getByRole('link', { name: /delete account/i }).isVisible(),
        deletePromoted,
        historyVisible: visibleCounts.history > 0,
        progressVisible: visibleCounts.progress > 0,
        pdfVisible: visibleCounts.pdf > 0,
        exportVisible: visibleCounts.pdf > 0 || visibleCounts.exportPdf > 0,
        recordStartEnabled: visibleCounts.start > 0,
        visibleCounts,
    };
}

export type WallRead = Awaited<ReturnType<typeof readWall>>;
export type SavedDetailWall = WallRead & { onDetailRoute: boolean; detailPanel: number };

/**
 * The run's own saved take opened at its detail route behind the wall (Sam, Dec 24 ruling 4). Navigates there, reads the wall the
 * same way, and counts the detail panel. The caller returns to its page afterwards.
 */
export async function readSavedDetailWall(page: Page, sessionId: string): Promise<SavedDetailWall> {
    await page.goto(`/progress/${encodeURIComponent(sessionId)}`);
    const wall = await readWall(page);
    return { ...wall, onDetailRoute: new URL(page.url()).pathname === `/progress/${sessionId}`, detailPanel: await visibleMatches(page, SAVED_DETAIL_PANEL) };
}

/**
 * One WallRead for the wall's verdict from the page read and the saved-detail read: the wall must show on both, pay and delete on
 * both, and nothing behind it on either (the detail panel counts as Progress). With no detail read (no saved take to open), the
 * saved-detail fields are not observed (null), so the verdict HOLDs: a selector missing on another page is never proof.
 *
 * Sam, Dec 24 (wall route): the detail read counts only when it was read ON the take's detail route (`onDetailRoute === true`).
 * A read that ended on another page (a redirect, a wrong route) proves nothing about the saved detail, so a generic wall there
 * never passes the saved-detail check: every field that needs the detail is null (HOLD), except a violation that WAS seen (on
 * /practice, or something past data shown on the page the read ended on, or a wall there that promotes deletion), which stays
 * true so the verdict still FAILs.
 */
export function withSavedDetail(open: WallRead, detail: SavedDetailWall | null) {
    if (!detail) return { ...open, pdfVisible: null, exportVisible: null, progressVisible: null, savedDetail: null };
    if (detail.onDetailRoute !== true) {
        /** A negative field: true when a leak was seen on either page, otherwise not observed. */
        const seen = (a: boolean, b: boolean) => (a || b ? true : null);
        /** A positive field: false when /practice already lacks it, otherwise not observed (the detail was never read). */
        const unread = (a: boolean) => (a === false ? false : null);
        return {
            wallShown: unread(open.wallShown),
            payActionVisible: unread(open.payActionVisible),
            deleteOffered: unread(open.deleteOffered),
            // Sam, Dec 24 (0034, 3): like every other negative field, a promoted delete seen on the page the read ended on FAILs.
            // Seen only where that page showed the wall: with no wall there the placement was never read (readWall's catch).
            deletePromoted: seen(open.deletePromoted, detail.wallShown === true && detail.deletePromoted === true),
            historyVisible: seen(open.historyVisible, detail.historyVisible),
            progressVisible: seen(open.progressVisible, detail.progressVisible || detail.detailPanel > 0),
            pdfVisible: seen(open.pdfVisible, detail.pdfVisible),
            exportVisible: seen(open.exportVisible, detail.exportVisible),
            recordStartEnabled: seen(open.recordStartEnabled, detail.recordStartEnabled),
            visibleCounts: open.visibleCounts,
            savedDetail: { ...detail.visibleCounts, wallShown: detail.wallShown, onDetailRoute: detail.onDetailRoute, detailPanel: detail.detailPanel },
        };
    }
    return {
        wallShown: open.wallShown && detail.wallShown,
        payActionVisible: open.payActionVisible && detail.payActionVisible,
        deleteOffered: open.deleteOffered && detail.deleteOffered,
        deletePromoted: open.deletePromoted || detail.deletePromoted,
        historyVisible: open.historyVisible || detail.historyVisible,
        progressVisible: open.progressVisible || detail.progressVisible || detail.detailPanel > 0,
        pdfVisible: open.pdfVisible || detail.pdfVisible,
        exportVisible: open.exportVisible || detail.exportVisible,
        recordStartEnabled: open.recordStartEnabled || detail.recordStartEnabled,
        visibleCounts: open.visibleCounts,
        savedDetail: { ...detail.visibleCounts, wallShown: detail.wallShown, onDetailRoute: detail.onDetailRoute, detailPanel: detail.detailPanel },
    };
}
