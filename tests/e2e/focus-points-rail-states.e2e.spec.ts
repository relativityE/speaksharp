import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import {
  navigateToRoute,
  programmaticLoginWithRoutes,
  simulateTranscription,
  startRecording,
  stopRecording,
  storedPointVerdicts,
} from './helpers';

/**
 * RWT item 2 (#1258) — the Focus Points rail as the person SEES it, through the runbook action: set three points,
 * speak two of them, stop. PO 2026-12-23 (items 2 and 7): only the on-device meaning model may call a point detected or
 * missed. This build has no meaning model, so this proves the honest side: keyword matches are never shown as findings.
 *
 *   DURING and AFTER: every point reads "Meaning unverified" with its number, never a tick, a red mark or a time.
 *   AFTER: exactly ONE note below the list says so, and Retry is there. The stored result still scored this set.
 *
 * Meaning-lit points are covered by FocusPointsRail / useLiveFocusMeaning component tests and the deployed J3 legs.
 */
const POINTS = ['Name the price', 'State the guarantee', 'Explain the timeline'] as const;
const SPEAKS_TWO = 'First I will name the price clearly for everyone. Then I state the guarantee we offer on every order.';

async function enterPoints(page: Page) {
  await expect(page.getByTestId('objective-setup-dialog')).toBeVisible();
  await page.getByTestId('objective-goal-select').selectOption('Sales or product pitch');
  for (let i = 0; i < POINTS.length; i++) {
    await page.getByTestId(`objective-point-label-${i}`).fill(POINTS[i]);
  }
  await page.getByTestId('objective-setup-submit').click();
}

/** No point is ticked, red, timed or worded as a finding. */
async function assertUnverified(page: Page, when: string) {
  for (let i = 0; i < POINTS.length; i++) {
    await expect(page.getByTestId(`focus-point-${i}`), `point ${i} ${when}`).toHaveAttribute('data-status', 'unverified', { timeout: 15_000 });
    await expect(page.getByTestId(`focus-point-${i}`), `point ${i} label ${when}`).toContainText(POINTS[i]);
    await expect(page.getByTestId(`focus-point-${i}-status`), `point ${i} wording ${when}`).toHaveText('Meaning unverified');
    await expect(page.getByTestId(`focus-point-${i}-marker`), `point ${i} mark ${when}`).toHaveAttribute('data-marker', 'pending');
  }
  await expect(page.getByTestId('focus-points-rail-list').getByText(/detected/i), `no finding ${when}`).toHaveCount(0);
}

test.describe('RWT item 2 — the Focus Points rail during and after a take', () => {
  test('two of three points spoken, no meaning model: every point stays "Meaning unverified", with one note after Stop', async ({ page }) => {
    test.setTimeout(120_000);
    await programmaticLoginWithRoutes(page, { userType: 'pro' });
    await navigateToRoute(page, '/practice');
    await page.getByTestId('practice-card-objective').click();
    await enterPoints(page);
    await page.waitForURL('**/session');
    await expect(page.getByTestId('focus-points-rail')).toBeVisible();

    // ── DURING ──
    await startRecording(page);
    await simulateTranscription(page, SPEAKS_TWO, true);
    await expect(page.locator('[data-testid="session-shell"][data-session-state="during"]')).toBeVisible({ timeout: 15_000 });
    await assertUnverified(page, 'while speaking');
    await expect(page.getByTestId('focus-points-detection-note'), 'no verdict note mid-take').toHaveCount(0);

    // ── STOP → SAVED REVIEW ──
    await page.waitForTimeout(5_200); // clear the sub-5s no-persist guard
    await stopRecording(page);
    await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 20_000 });
    await expect(page.locator('[data-testid="session-shell"][data-session-state="after"]')).toBeVisible({ timeout: 15_000 });

    // The take's stored result shows the check ran on this set; the page does not present it as a finding.
    await expect.poll(() => storedPointVerdicts(page), { message: 'the stored keyword result', timeout: 15_000 })
      .toEqual(POINTS.map((label, i) => ({ label, verdict: i === 2 ? 'not_detected' : 'detected' })));
    await assertUnverified(page, 'after Stop');
    await expect(page.getByTestId('focus-points-legend'), 'no key for verdict colours that are not shown').not.toContainText(/etected/);
    // G20: the limitation is stated ONCE, below the list — never repeated inside a row.
    await expect(page.getByTestId('focus-points-detection-note'), 'exactly one detection note').toHaveCount(1);
    await expect(page.getByTestId('focus-points-rail-list').getByText(/different words|covered it differently/i), 'no row repeats the caveat').toHaveCount(0);
    expect(await page.evaluate(() => {
      const list = document.querySelector('[data-testid="focus-points-rail-list"]');
      const note = document.querySelector('[data-testid="focus-points-detection-note"]');
      return Boolean(list && note && (list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING) && !list.contains(note));
    }), 'the note sits below the list').toBe(true);
    await expect(page.getByTestId('focus-points-retry'), 'the next action').toBeEnabled();
  });
});
