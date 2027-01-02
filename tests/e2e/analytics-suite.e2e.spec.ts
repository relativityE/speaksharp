import { test, expect } from './fixtures';
import { navigateToRoute, attachLiveTranscript, openSessionDetailFromHistoryItem, waitForFeature } from './helpers';

/**
 * CONSOLIDATED ANALYTICS SUITE (v1.6)
 * Sharded suite for Dashboard, Metrics, Detail Views, and Empty States.
 */

test.describe('Analytics Suite & Data Matrix', () => {

  test.beforeEach(async ({ userPage: page }) => {
    attachLiveTranscript(page);
  });

  // SCENARIO 1: Dashboard with Data (Metrics Matrix)
  test('Analytics Matrix: Dashboard and Stat-Card Verification', async ({ userPage: page }, testInfo) => {
    await navigateToRoute(page, '/progress');
    
    // 🛡️ Architectural Readiness
    await waitForFeature(page, 'analytics');
    await expect(page.locator('.animate-spin')).not.toBeVisible({ timeout: 15000 });

    // #1258 D5 (Rev 2 §5.1–5.2): the ink header owns the h1, greets without a name, and names the focus.
    const mainHeading = page.getByTestId('dashboard-heading');
    await expect(mainHeading).toBeVisible();
    await expect(mainHeading).toHaveText('Your progress');
    await expect(page.getByText('Your Analytics')).toHaveCount(0);
    await expect(page.getByTestId('progress-header-latest')).toContainText('Working on Speak Clearly');
    // "since {date}" comes from the oldest-session read (not the newest page row); a short date, never ISO.
    await expect(page.getByTestId('progress-header-line')).toHaveText(/^You've done \d+ sessions since \d{1,2} [A-Z][a-z]{2,3}( \d{4})?\.$/);
    // CASUALTY: the mock history spans several days, so "since" must be the OLDEST session's day, not the newest row's.
    const newestDay = ((await page.getByTestId(/session-detail-link-/).first().innerText()).split(',')[0] ?? '').trim();
    await expect(page.getByTestId('progress-header-line')).not.toContainText(`since ${newestDay}.`);
    await expect(page.getByTestId('analytics-focus-trigger')).toBeVisible();
    // The white WORKING ON card and the "What that's based on" heading are retired.
    await expect(page.getByText('Working on', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/that.s based on/i)).toHaveCount(0);
    await expect(page.getByTestId('stat-card-speaking_pace')).toBeVisible();
    await expect(page.getByTestId('stat-card-filler_words_per_min')).toBeVisible();
    // PO 2026-12-23: the default focus (Speak Clearly) shows measured delivery and session improvement; Clear delivery is
    // offered only under Custom.
    await expect(page.getByTestId('stat-card-pause_rhythm')).toBeVisible();
    await expect(page.getByTestId('stat-card-session_improvement')).toBeVisible();
    await expect(page.getByTestId('stat-card-clarity_score')).toHaveCount(0);
    // #1258 D5 (Rev 2 §5.5–5.6, PO window): no status chips; the filler card is a rate per minute over the newest sessions (PO 2026-12-23).
    await expect(page.getByText(/FIX THIS|ON TRACK|NEED 2 MORE|Do this next/)).toHaveCount(0);
    await expect(page.getByTestId('stat-card-filler_words_per_min')).toContainText(/Fillers per minute · last \d+ sessions?/i);
    await page.screenshot({ path: testInfo.outputPath('progress-top-1280.png'), fullPage: false });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: testInfo.outputPath('progress-top-375.png'), fullPage: false });
  });

  // SCENARIO 1b (#1258 D6/D7, Rev 2 §5.7–5.8): Trends rows start collapsed; Filler words opens to COUNTS, never rates.
  test('Analytics Matrix: Trends rows start collapsed and Filler words shows counts', async ({ userPage: page }, testInfo) => {
    await navigateToRoute(page, '/progress');
    await waitForFeature(page, 'analytics');

    const trends = page.getByTestId('trends-card');
    await expect(trends.getByRole('heading', { name: 'Trends' })).toBeVisible();
    // PO 2026-12-23: the default focus shows exactly three measured trends; Clear delivery is offered only under Custom.
    // The overall score comes first under every focus. These sessions have no Focus Points take, so there is no points row.
    await expect(trends.getByRole('button', { expanded: false })).toHaveCount(4);
    for (const id of ['score_trend', 'pace_trend', 'pause_trend', 'filler_words']) await expect(page.getByTestId(`trend-row-${id}`)).toBeVisible();
    await expect(page.getByTestId('trend-row-points_trend')).toHaveCount(0);
    await expect(trends.locator('.recharts-wrapper')).toHaveCount(0);

    await trends.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('trends-collapsed.png') });

    await page.getByTestId('trend-row-filler_words').click();
    await expect(page.getByTestId('trend-row-filler_words')).toHaveAttribute('aria-expanded', 'true');
    const body = page.locator('#trend-filler_words');
    await expect(body).toBeVisible();
    const text = (await body.innerText()).replace(/\s+/g, ' ');
    // Counts, not per-minute rates; human labels, never a snake_case key or an ISO timestamp.
    // (the old pooled rates read like "0.38"; a count is a whole number).
    expect(text).not.toMatch(/\/min|\d\.\d|_|\d{4}-\d{2}-\d{2}T/);
    await page.screenshot({ path: testInfo.outputPath('trends-fillers-open.png') });
  });

  // SCENARIO 1c (#1258 D9, Rev 2 §5.9): Recent sessions rows — date/time titles, units in labels, ink Open, yellow PDF,
  // and no horizontal scroll at 375px.
  test('Analytics Matrix: Recent sessions rows at desktop and phone width', async ({ userPage: page }, testInfo) => {
    await navigateToRoute(page, '/progress');
    await waitForFeature(page, 'analytics');

    const row = page.getByTestId(/session-history-item-/).first();
    await expect(row).toBeVisible();
    await expect(row.getByText('Pace (wpm)')).toBeVisible();
    await expect(row.getByText('Pauses (/min)')).toBeVisible();
    await expect(row.getByText('Fillers (/min)')).toBeVisible();
    await expect(row.getByTestId(/open-session-detail-/)).toHaveClass(/\bbg-ink\b/);
    await expect(row.getByTestId(/download-pdf-btn-/)).toHaveClass(/\bbg-signature\b/);
    const text = (await row.innerText()).replace(/\s+/g, ' ');
    expect(text).not.toMatch(/WPM|duration|\d{4}-\d{2}-\d{2}T|Practice Session/);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('recent-sessions-1280.png') });

    await page.setViewportSize({ width: 375, height: 812 });
    await row.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no horizontal page scroll at 375px').toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath('recent-sessions-375.png') });
  });

  // SCENARIO 2: Detail Flow (Click-through Analysis)
  test('Analytics Matrix: Session Detail View and Error Handling', async ({ userPage: page }) => {
    await navigateToRoute(page, '/progress');
    await waitForFeature(page, 'analytics');

    // The userPage fixture seeds saved sessions; missing history is a regression, not a passing detail test.
    const firstSession = page.getByTestId(/session-history-item-/).first();
    await expect(firstSession, 'the seeded saved session must be visible').toBeVisible({ timeout: 15000 });
    await openSessionDetailFromHistoryItem(page, firstSession);

    // Verify Detail View URL and Header
    await expect(page).toHaveURL(/\/progress\/[a-zA-Z0-9-]+/);
    await expect(page.getByText(/session analysis/i)).toBeVisible();

    // Verify Detail Metrics
    await expect(page.getByTestId('stat-card-speaking_pace')).toBeVisible();
    // 2026-12-24: the legacy Clear Delivery diagnostic is offered only under the Custom focus.
    await expect(page.getByText(/clear delivery/i)).toHaveCount(0);
  });

  // SCENARIO 3: Error States (Invalid IDs)
  test('Analytics Matrix: Resilience to Invalid Session IDs', async ({ userPage: page }) => {
    await navigateToRoute(page, '/progress/invalid-uuid-signal');
    await waitForFeature(page, 'analytics');

    // Verify "Session Not Found" handling
    await expect(page.getByTestId('session-not-found-heading')).toBeVisible({ timeout: 15000 });
    const dashboardLink = page.getByRole('link', { name: /view dashboard/i });
    await expect(dashboardLink).toBeVisible();

    await dashboardLink.click();
    await expect(page).toHaveURL('/progress');
  });

  // SCENARIO 4: Empty State Matrix
  test('Analytics Matrix: Zero-Data Empty State', async ({ emptyUserPage: page }) => {
    await navigateToRoute(page, '/progress');
    await waitForFeature(page, 'analytics');

    // Verify Empty State UI
    await expect(page.getByTestId('analytics-dashboard-empty-state')).toBeVisible();
    await expect(page.getByText(/Your trends start after one saved session/i)).toBeVisible();
  });

  // SCENARIO 5 (#1548): /progress is canonical; saved and bookmarked /analytics links still resolve to the same page.
  test('#1548 legacy /analytics links replace-redirect to /progress, keeping the session segment, query and hash', async ({ userPage: page }) => {
    await navigateToRoute(page, '/practice');

    // Index: query and hash survive, and the dashboard renders on the canonical route.
    await navigateToRoute(page, '/analytics?from=bookmark#trends');
    await expect(page).toHaveURL(/\/progress\?from=bookmark#trends$/);
    await waitForFeature(page, 'analytics');
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible();
    // Replace-style: Back leaves Progress for the page before it, never the legacy URL (which would redirect again).
    await page.goBack();
    await expect(page).toHaveURL(/\/practice(\?|#|$)/);

    // Session detail: the same session segment is bound on the canonical route.
    await navigateToRoute(page, '/progress');
    const firstSession = page.getByTestId(/session-history-item-/).first();
    await expect(firstSession).toBeVisible({ timeout: 15000 });
    await openSessionDetailFromHistoryItem(page, firstSession);
    const detailPath = new URL(page.url()).pathname;
    expect(detailPath).toMatch(/^\/progress\/session-/);
    await navigateToRoute(page, `${detailPath.replace(/^\/progress\//, '/analytics/')}?ref=old#top`);
    await expect(page).toHaveURL(new RegExp(`${detailPath}\\?ref=old#top$`));
    await expect(page.getByText(/session analysis/i)).toBeVisible();

    // React Router matches the legacy route case-insensitively; the alias must still leave for /progress (no self-redirect).
    await navigateToRoute(page, '/Analytics?case=mixed');
    await expect(page).toHaveURL(/\/progress\?case=mixed$/);
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible();

    // An unknown legacy session id still lands on the honest not-found state, now under /progress.
    await navigateToRoute(page, '/analytics/invalid-uuid-signal?x=1');
    await expect(page).toHaveURL(/\/progress\/invalid-uuid-signal\?x=1$/);
    await expect(page.getByTestId('session-not-found-heading')).toBeVisible({ timeout: 15000 });
  });

});
