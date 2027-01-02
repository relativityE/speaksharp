import AxeBuilder from '@axe-core/playwright';
import { extractPdfText } from '../helpers/pdfText';
import { test, expect, type Page } from '@playwright/test';
import { setupE2EMocks } from './mock-routes';
import { goToApp, navigateToRoute, programmaticLoginWithRoutes, waitForFeature } from './helpers';
// #1427 — shared with a unit test that runs the production completeness predicate over this fixture.
import { eligibleProgressTruth } from './helpers/progressFixtures';

const SHOTS = 'test-results/1047-u3-cross-page';
const SESSION_ID = 'session-4';
const REFERENCE_ID = 'session-3';
const VIEWPORTS = [
  { name: 'mobile-320', width: 320, height: 800 },
  { name: 'tablet-768', width: 768, height: 900 },
  { name: 'desktop-1280', width: 1280, height: 900 },
] as const;

async function assertNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const offenders = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          testid: element.dataset.testid ?? null,
          className: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: element.scrollWidth,
          text: element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? '',
        };
      })
      .filter(({ left, right, width }) => width > 0 && (right > viewport + 1 || left < -1))
      .slice(0, 12);
    const unclippedOffenders = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || (rect.right <= viewport + 1 && rect.left >= -1)) return false;
        let ancestor = element.parentElement;
        while (ancestor && ancestor !== document.body) {
          const overflowX = getComputedStyle(ancestor).overflowX;
          if (overflowX === 'hidden' || overflowX === 'clip' || overflowX === 'auto' || overflowX === 'scroll') {
            return false;
          }
          ancestor = ancestor.parentElement;
        }
        return true;
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          testid: element.dataset.testid ?? null,
          className: typeof element.className === 'string' ? element.className.slice(0, 220) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          text: element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 100) ?? '',
        };
      })
      .slice(0, 20);
    return {
      viewport,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      scrollX: window.scrollX,
      bodyChildren: Array.from(document.body.children).map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          id: element.id,
          className: typeof element.className === 'string' ? element.className.slice(0, 200) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: element.scrollWidth,
          overflowX: getComputedStyle(element).overflowX,
        };
      }),
      carousels: Array.from(document.querySelectorAll<HTMLElement>('[aria-roledescription="carousel"]')).map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          className: element.className,
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: element.scrollWidth,
          overflowX: getComputedStyle(element).overflowX,
        };
      }),
      unclippedOffenders,
      offenders,
    };
  });
  expect(overflow.document, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport);
  expect(overflow.body, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport);
}

async function assertAxe(page: Page): Promise<void> {
  // Axe must inspect the settled product state, not a transient Framer opacity frame that blends text
  // toward its background and reports a contrast ratio the user never rests on.
  await page.waitForTimeout(600);
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations, JSON.stringify(result.violations, null, 2)).toEqual([]);
}

async function screenshotMatrix(page: Page, surface: string): Promise<void> {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
    await page.screenshot({ path: `${SHOTS}/${surface}-${viewport.name}.png`, fullPage: true });
  }
}


test.describe('#1047 U3 canonical cross-page truth', () => {
  for (const target of [
    { metric: 'filler_rate', direction: 'decrease', value: 7, units: 'percent of words', label: 'Filler rate (saved target: decrease toward 7 percent of words)',
      outcome: 'Filler rate was lower on the repeat than in the original session.' },
    { metric: 'clear_delivery', direction: 'maintain', value: 98.78048780487805, units: 'points', label: 'Clear delivery (saved target: maintain at 99 points)',
      outcome: 'Clear delivery stayed the same or increased compared with the original session.' },
  ] as const) {
  test(`stored repeat identifies its measured ${target.metric} target separately from saved AI advice after reopening`, async ({ page }) => {
    const progress = eligibleProgressTruth(SESSION_ID, REFERENCE_ID);
    progress.recommendations[0] = {
      ...progress.recommendations[0], target_metric: target.metric, target_direction: target.direction,
      target_value: target.value, target_units: target.units, shown_text: 'Practise the persisted target',
    };
    progress.attempts = [{
      id: 'attempt-measured-repeat', recommendation_id: 'recommendation-u3',
      lifecycle: 'completed', outcome: 'moved', accepted_at: '2025-01-17T14:01:00.000Z',
    }];
    await programmaticLoginWithRoutes(page, {
      userType: 'free', progressFixtures: progress,
      sessions: [{
        id: SESSION_ID, user_id: 'test-user-123', created_at: '2025-01-17T14:00:00.000Z',
        duration: 420, total_words: 245, engine: 'private', clarity_score: 88, wpm: 142,
        status: 'completed', product: 'open_mic', transcript_state: 'available',
        transcript: 'The price includes onboarding and support.', filler_counts: { um: 4 },
        ai_suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Name the price first.' },
      }],
    });
    await navigateToRoute(page, `/analytics/${SESSION_ID}`);
    for (const reopening of [false, true]) {
      if (reopening) await page.reload();
      // PO 2027-01-02: this take saved no measured action, so the AI's own tip shows, labelled and called not measured.
      await expect(page.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', SESSION_ID);
      await expect(page.getByTestId('review-next-action-title')).toHaveText('Name the price first.');
      await expect(page.getByTestId('review-next-action-source')).toHaveText('AI coaching');
      await expect(page.getByTestId('review-next-action-measure')).toHaveText('AI suggestion, not measured.');
      await expect(page.getByTestId('review-no-measured-step')).toHaveCount(0);
      await expect(page.getByTestId('review-what-went-well')).toHaveText('Clear opening.');
      // #1548 A2: the saved review owns the action, so the stored metric reads as separate delivery evidence, never as a
      // verdict on the practised AI tip.
      await expect(page.getByTestId('progress-attempt-target')).toHaveText(`Separate delivery comparison: ${target.label}.`);
      await expect(page.getByTestId('progress-attempt-outcome')).toHaveText(target.outcome);
      await expect(page.getByTestId('progress-attempt-scope'))
        .toHaveText('This comparison measures delivery, not whether the coaching tip was followed.');
      await expect(page.getByTestId('saved-review-practice')).toHaveCount(1);
      await expect(page.getByTestId('progress-accept')).toHaveCount(0);
      await expect(page.getByTestId('progress-practice-next')).toHaveCount(0);
    }
  });
  }

  test('#1548: a resolved linked repeat shows its persisted same-target values after reopening, never the latest unrelated session', async ({ page }) => {
    // Source session-4: 4 fillers / 245 words. The recommendation stored that as source_metric_value (1.63…%).
    // The attempt's persisted next-comparable session is session-5 (2 / 250 = 0.8%). session-6 is NEWER and
    // unrelated (0 / 300 = 0%): a reader that picked "the latest session" would print 0.0 — it must not.
    const REPEAT_ID = 'session-5';
    const UNRELATED_LATEST_ID = 'session-6';
    const progress = eligibleProgressTruth(SESSION_ID, REFERENCE_ID);
    Object.assign(progress.recommendations[0], { source_metric_value: (4 / 245) * 100 });
    progress.evaluations.push(
      { ...progress.evaluations[0], session_id: REPEAT_ID, filler_count: 2, word_count: 250, baseline_session_id: REFERENCE_ID, previous_comparable_session_id: SESSION_ID },
      { ...progress.evaluations[0], session_id: UNRELATED_LATEST_ID, filler_count: 0, word_count: 300, baseline_session_id: REFERENCE_ID, previous_comparable_session_id: REPEAT_ID },
    );
    progress.attempts = [{
      id: 'attempt-1548-values', recommendation_id: 'recommendation-u3', lifecycle: 'completed', outcome: 'moved',
      accepted_at: '2025-01-17T14:01:00.000Z', next_comparable_session_id: REPEAT_ID,
    }];
    const savedSession = (id: string, createdAt: string, words: number, fillers: number) => ({
      id, user_id: 'test-user-123', created_at: createdAt,
      duration: 420, total_words: words, engine: 'private', clarity_score: 88, wpm: 142,
      status: 'completed', product: 'open_mic', transcript_state: 'available',
      transcript: 'The price includes onboarding and support.', filler_counts: fillers ? { um: fillers } : {},
      ai_suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Name the price first.' },
    });
    await programmaticLoginWithRoutes(page, {
      userType: 'free', progressFixtures: progress,
      sessions: [
        savedSession(SESSION_ID, '2025-01-17T14:00:00.000Z', 245, 4),
        savedSession(REPEAT_ID, '2025-01-17T15:00:00.000Z', 250, 2),
        savedSession(UNRELATED_LATEST_ID, '2025-01-17T16:00:00.000Z', 300, 0),
      ],
    });
    await navigateToRoute(page, `/analytics/${SESSION_ID}`);
    for (const reopening of [false, true]) {
      if (reopening) await page.reload();
      const values = page.getByTestId('progress-attempt-values');
      await expect(values).toHaveText('Fillers counted now (um, uh, ah, you know): 1.6 → 0.8 percent of words (original session → linked repeat).');
      await expect(values).toHaveCount(1);
      await expect(values).not.toContainText('0.0');
      await expect(values).not.toContainText(/reached|met the|improv/i);
      await expect(page.getByTestId('progress-attempt-outcome')).toHaveText('Filler rate was lower on the repeat than in the original session.');
      await expect(page.getByTestId('progress-attempt-scope'))
        .toHaveText('This comparison measures delivery, not whether the coaching tip was followed.');
      await expect(page.getByTestId('saved-review-practice')).toHaveCount(1);
      await expect(page.getByTestId('progress-accept')).toHaveCount(0);
    }
  });

  test('Marketing is testimonial-free, accessible, and has no viewport overflow', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupE2EMocks(page, { userType: 'free' });
    await goToApp(page, '/');
    await expect(page.getByTestId('practice-root')).toBeVisible();
    await expect(page.getByText(/testimonial|customers (?:love|say)|trusted by/i)).toHaveCount(0);
    await assertAxe(page);
    await screenshotMatrix(page, 'marketing');
  });

  test('same saved session stays truthful across Practice, Session, History, Progress, Analytics and PDF', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const forbiddenCloudRequests: string[] = [];
    page.on('request', (request) => {
      if (/assemblyai|cloud[-_/]?token|realtime.*websocket|transcription\/token/i.test(request.url())) {
        forbiddenCloudRequests.push(request.url());
      }
    });

    await programmaticLoginWithRoutes(page, {
      userType: 'free',
      progressFixtures: eligibleProgressTruth(SESSION_ID, REFERENCE_ID),
      sessions: [{
        id: SESSION_ID,
        user_id: 'test-user-123',
        created_at: '2025-01-17T14:00:00.000Z',
        duration: 420,
        title: 'U3 Cross-page Session',
        total_words: 245,
        engine: 'private',
        clarity_score: 88,
        wpm: 142,
        // #1306 metrics-only: flat filler_counts + one next_action_signal; NO transcript / transcript_state /
        // ai_suggestions cross any persistence or review surface.
        filler_counts: { um: 4 },
        status: 'completed',
        next_action_signal: {
          reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
          value: 4, comparator: 'above_target', templateVersion: 'rec_v1',
        },
      }],
    });

    await navigateToRoute(page, '/practice');
    await expect(page.getByTestId('practice-root')).toBeVisible();
    await assertAxe(page);
    await screenshotMatrix(page, 'practice');

    await navigateToRoute(page, '/session');
    await expect(page.getByTestId('mic-start')).toBeVisible();
    await assertAxe(page);
    await screenshotMatrix(page, 'session');

    await navigateToRoute(page, '/analytics');
    await waitForFeature(page, 'analytics');
    const history = page.getByTestId(`session-history-item-${SESSION_ID}`);
    // #1258 D9 (Rev 2 §5.9): the row is titled by its date and time, never `session.title`.
    await expect(page.getByTestId(`session-detail-link-${SESSION_ID}`)).toHaveText(/^17 Jan 2025, \d{1,2}:\d{2}/);
    await expect(history).not.toContainText('U3 Cross-page Session');
    await screenshotMatrix(page, 'history');

    await navigateToRoute(page, `/analytics/${SESSION_ID}`);
    await expect(page.getByTestId('progress-panel')).toBeVisible();
    await expect(page.getByTestId('progress-what-worked')).toHaveCount(1);
    // PO/Sam 2026-12-24: a measured fact about this take, never the older clear-delivery comparison.
    await expect(page.getByTestId('progress-what-worked')).toContainText(/Pace stayed in range|At least \d+ filler words|Pace measured this session/);
    // #1258 G20 (PM 2026-09-25): the saved review at the top owns the ONE next action; Progress keeps its metrics
    // and drops its competing sentence and button. The linked repeat runs through the review's control.
    await expect(page.getByTestId('progress-practice-next')).toHaveCount(0);
    await expect(page.getByTestId('saved-review-practice')).toHaveCount(1);
    // PO/Sam 2026-12-24: Session improvement is the page's one comparison; the older clear-delivery movement is not shown.
    await expect(page.getByTestId('session-improvement')).toBeVisible();
    await expect(page.getByTestId('progress-direction')).toHaveText('You have an earlier comparable session for this recording setup.');
    await expect(page.getByTestId('progress-panel')).not.toContainText(/clearer than|clear-delivery points/i);
    await expect(page.getByTestId('progress-accept')).toHaveCount(0);
    await expect(page.getByText(/SpeakSharp Score/i)).toHaveCount(0);
    // #1306 Step 3: absence is correct HERE for a specific reason — this journey's session is seeded
    // with no transcript and no transcript_state (see the fixture above), so it is genuinely
    // not-captured rather than retained. Do not flip this to positive proof: a retained-transcript
    // assertion belongs on a session that actually produced one (saved-session-metrics-journey).
    // Assert the honest STATE, not just the absence, so a silently-empty pane cannot pass.
    await expect(page.getByTestId('session-detail-transcript')).toHaveCount(0);
    await expect(page.getByTestId('session-detail-transcript-unavailable')).toHaveCount(1);
    await expect(page.getByText(/same saved session truth with clear evidence/i)).toHaveCount(0);
    await expect(page.getByText('The saved-session evidence made the recommendation concrete.')).toHaveCount(0);
    // The ONE next action is the review's control, not a second Progress sentence beside it.
    await expect(page.getByText('Close the next attempt with the requested decision and owner.')).toHaveCount(0);
    await assertAxe(page);
    await screenshotMatrix(page, 'review-progress');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export PDF/i }).click();
    const download = await downloadPromise;
    const pdfPath = testInfo.outputPath('u3-session.pdf');
    await download.saveAs(pdfPath);
    const pdfText = await extractPdfText(pdfPath);
    // The report is this session's (its title and numbers) and carries no internal identifier.
    expect(pdfText).toContain('U3 Cross-page Session');
    expect(pdfText).not.toContain(SESSION_ID);
    expect(pdfText).not.toContain('Session ID');
    // #1306 Step 3: this session has no retained transcript (not-captured, above), so the artifact
    // carries none — and free-form AI coaching prose stays excluded regardless of transcript state.
    // The retained-transcript-reaches-PDF claim is proven in saved-session-metrics-journey, against a
    // session that actually produced one.
    expect(pdfText).not.toContain('Today I presented the same saved session truth with clear evidence.');
    expect(pdfText).not.toContain('SpeakSharp Score');
    expect(pdfText).not.toContain('The saved-session evidence made the recommendation concrete.');
    // PO/Sam 2026-12-24: one saved action, and no second action or clear-delivery comparison from the older Progress page.
    expect(pdfText.split('Your Next Action')).toHaveLength(2);
    expect(pdfText).not.toContain('Close the next attempt with the requested decision and owner.');
    expect(pdfText).not.toContain('Comparable Progress');
    expect(pdfText).not.toMatch(/Clearer than your/);
    expect(forbiddenCloudRequests).toEqual([]);
  });
});
