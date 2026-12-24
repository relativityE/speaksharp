/**
 * #1047/#1231 — the filler evidence surface, proven end to end on the new session page.
 *
 * The legacy `filler-words-card` before/zero/counts `data-filler-state` STATE MACHINE (thirteen `0` chips,
 * two empty messages, the #894 disclosure) is RETIRED with the page overhaul. The after-state now carries a
 * lean, REVIEW-ONLY `FillerBreakdown` (#1231 R2): before a take there is no filler RESULT surface at all (so
 * it can never make a claim it has not earned), and once a session is recorded the breakdown either shows the
 * ranked per-word counts (`filler-breakdown-list` / `filler-breakdown-word` / `filler-breakdown-count`) or the
 * honest empty state (`filler-breakdown-empty`).
 *
 * The custom-word MANAGER (`add-custom-word-button`) is a BEFORE-state control (PO 2026-08-09): a word must be
 * tracked before a session to be counted in it, so you declare fillers before recording — never in the review.
 *
 * These specs pin the two states that carry a RESULT claim — a completed take with no fillers, and one with
 * real fillers — plus the invariant that no RESULT is claimed before a take.
 */
import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import {
  navigateToRoute,
  mockLiveTranscript,
  programmaticLoginWithRoutes,
  startRecording,
  stopRecording,
} from './helpers';
import { TEST_IDS } from '../constants';
import { MOCK_TRANSCRIPTS, MOCK_TRANSCRIPTS_WITH_FILLERS } from './fixtures/mockData';

async function recordAndStop(page: Page, lines: readonly string[]) {
  await startRecording(page);
  await mockLiveTranscript(page, lines as unknown as string[]);
  await expect(page.getByTestId(TEST_IDS.LIVE_TRANSCRIPT)).not.toContainText('Listening...');
  await page.waitForTimeout(5200); // clear the sub-5s no-persist guard
  await stopRecording(page);
  await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 15000 });
}

test.describe('#1047/#1231 filler breakdown states', () => {
  test('before recording: no filler RESULT surface, but the custom-word manager is available', async ({ page }) => {
    await programmaticLoginWithRoutes(page, { userType: 'pro' });
    await navigateToRoute(page, '/session');

    // The before-state is the mic card. No filler RESULT surface is claimed before a take has happened…
    await expect(page.getByTestId(TEST_IDS.MIC_CARD)).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('filler-breakdown')).toHaveCount(0);

    // …but the custom-word MANAGER is a before-state control: you declare fillers BEFORE recording so they
    // are tracked in the session's live count (PO 2026-08-09).
    await expect(page.getByTestId(TEST_IDS.SESSION_SETTINGS_BUTTON)).toBeVisible();

    // The retired zero-grid empty messages must not appear either.
    await expect(page.getByText(/No filler words detected yet/i)).toHaveCount(0);
    await expect(page.getByText(/cannot be verified yet/i)).toHaveCount(0);
  });

  test('completed with ZERO fillers: after-state says the zero could not be confirmed, never "no fillers"', async ({ page }) => {
    await programmaticLoginWithRoutes(page, { userType: 'pro' });
    await navigateToRoute(page, '/session');

    // MOCK_TRANSCRIPTS deliberately contains none of the tracked filler words.
    await recordAndStop(page, MOCK_TRANSCRIPTS);

    await expect(page.getByTestId('filler-breakdown')).toBeVisible({ timeout: 15000 });
    // #1472 (PM 5682359616): a transcript with words and no filler token cannot tell a fluent speaker from a recognizer
    // that dropped disfluencies, so the zero is UNOBSERVABLE. The empty breakdown says so and makes no clean claim.
    await expect(page.getByTestId('filler-breakdown-empty')).toContainText('couldn’t be confirmed for this take');
    await expect(page.getByTestId('filler-breakdown-empty')).not.toContainText('No filler words detected');
    await expect(page.getByTestId('filler-breakdown-empty')).toHaveAttribute('data-evidence', 'unobservable');

    // The ranked list stays absent: there is no evidence to show.
    await expect(page.getByTestId('filler-breakdown-list')).toHaveCount(0);
    await expect(page.getByTestId('filler-breakdown-word')).toHaveCount(0);
    // The after-state is review-only — the custom-word manager is a before-state control, not shown here.
    await expect(page.getByTestId(TEST_IDS.SESSION_SETTINGS_BUTTON)).toHaveCount(0);
  });

  test('completed WITH fillers: after-state ranks only the words that occurred', async ({ page }) => {
    await programmaticLoginWithRoutes(page, { userType: 'pro' });
    await navigateToRoute(page, '/session');

    // Deliver the whole scripted text as one final; separate partials alone do not prove ingestion.
    // An independent reading of this fixture gives two ums, one uh and one "you know" (a counted filler since PO 2026-12-23),
    // not the discourse markers (like, basically, actually).
    await recordAndStop(page, [MOCK_TRANSCRIPTS_WITH_FILLERS.join(' ')]);

    await expect(page.getByTestId('filler-breakdown')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('filler-breakdown-list')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('filler-breakdown-empty')).toHaveCount(0);

    const words = page.getByTestId('filler-breakdown-word');
    await expect(words).toHaveCount(3);
    await expect(words.nth(0)).toHaveAttribute('data-word', 'um');
    await expect(words.nth(0).getByTestId('filler-breakdown-count')).toHaveText('×2');
    for (const word of ['uh', 'you know']) {
      const chip = page.locator(`[data-testid="filler-breakdown-word"][data-word="${word}"]`);
      await expect(chip).toHaveCount(1);
      await expect(chip.getByTestId('filler-breakdown-count')).toHaveText('×1');
    }
    await expect(page.getByTestId('after-stats')).toHaveText(/^4 fillers · \d+ words$/);

    // The after-state is review-only — the custom-word manager is a before-state control, not shown here.
    await expect(page.getByTestId(TEST_IDS.SESSION_SETTINGS_BUTTON)).toHaveCount(0);
  });
});
