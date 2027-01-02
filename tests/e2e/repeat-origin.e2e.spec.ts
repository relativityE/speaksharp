import { test, expect, type Page } from '@playwright/test';
import { mockLiveTranscript, navigateToRoute, programmaticLoginWithRoutes, startRecording, stopRecording } from './helpers';
import { persistedSessionId } from './helpers/shownNextStep';
import { MOCK_TRANSCRIPTS } from './fixtures/mockData';
import { TEST_IDS } from '../constants';
import { eligibleProgressTruth } from './helpers/progressFixtures';
import { TEST_USER_ID } from '../../frontend/src/mocks/test-user-utils';

/**
 * Outcome 4, first increment — the repeat shows what it repeated. Mocked Supabase (the existing progress fixtures; no
 * harness change). Original A (session-4), its linked repeat B (session-5) and a NEWER unrelated session C (session-6).
 * The repeat's Progress page links back to A and states the stored before → after; A and C show no block. The block
 * renders outside `progress-panel` with its own `repeat-origin-*` test ids, so nothing AHT-01 reads inside the panel moves.
 */
const ORIGINAL_ID = 'session-4';
const REFERENCE_ID = 'session-3';
const REPEAT_ID = 'session-5';
const UNRELATED_LATEST_ID = 'session-6';
/** `openAttempt.ts`'s browser-local handoff key: present only in the browser that pressed Practice again. */
const OPEN_ATTEMPT_KEY = 'ss_progress_open_attempt_v1';

const savedSession = (id: string, createdAt: string, words: number, fillers: number) => ({
  id, user_id: TEST_USER_ID, created_at: createdAt,
  duration: 420, total_words: words, engine: 'private', clarity_score: 88, wpm: 142,
  status: 'completed', product: 'open_mic', transcript_state: 'available',
  pause_metrics: id === ORIGINAL_ID
    ? {silencePercentage: 12, transitionPauses: 3, extendedPauses: 14, longestPause: 2.4}
    : {silencePercentage: 6, transitionPauses: 2, extendedPauses: 7, longestPause: 1.8},
  transcript: 'The price includes onboarding and support.', filler_counts: fillers ? { um: fillers } : {},
  ai_suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Name the price first.' },
});

async function seed(page: Page, attempt: Record<string, unknown>): Promise<void> {
  const progress = eligibleProgressTruth(ORIGINAL_ID, REFERENCE_ID);
  Object.assign(progress.recommendations[0], { user_id: TEST_USER_ID, source_metric_value: (4 / 245) * 100 });
  progress.evaluations.push(
    { ...progress.evaluations[0], session_id: REPEAT_ID, filler_count: 2, word_count: 250, baseline_session_id: REFERENCE_ID, previous_comparable_session_id: ORIGINAL_ID },
    { ...progress.evaluations[0], session_id: UNRELATED_LATEST_ID, filler_count: 0, word_count: 300, baseline_session_id: REFERENCE_ID, previous_comparable_session_id: REPEAT_ID },
  );
  // Real evaluation rows are owner-bound and carry the measured duration used to normalize pause counts.
  for (const row of progress.evaluations) {
    Object.assign(row, { user_id: TEST_USER_ID, duration_seconds: 420 });
  }
  const repeated = progress.evaluations.find(row => row.session_id === REPEAT_ID);
  if (!repeated) throw new Error('repeat fixture missing');
  repeated.clarity_raw = 92;
  progress.attempts = [{
    id: 'attempt-outcome4', recommendation_id: 'recommendation-u3', user_id: TEST_USER_ID,
    accepted_at: '2025-01-17T14:01:00.000Z', practice_session_id: REPEAT_ID, ...attempt,
  }];
  await programmaticLoginWithRoutes(page, {
    userType: 'free', progressFixtures: progress,
    sessions: [
      savedSession(ORIGINAL_ID, '2025-01-17T14:00:00.000Z', 245, 4),
      savedSession(REPEAT_ID, '2025-01-17T15:00:00.000Z', 250, 2),
      savedSession(UNRELATED_LATEST_ID, '2025-01-17T16:00:00.000Z', 300, 0),
    ],
  });
}

/** Wait until the page's own Progress panel has settled, so "no block" is read after the block's read had its chance. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId('progress-panel')).toBeVisible();
  await expect(page.getByTestId('progress-loading')).toHaveCount(0);
}

test.describe('outcome 4: the repeat shows what it repeated', () => {
  test('the repeat links to its original with the stored before → after, after reload, on a fresh browser and on return; the original shows the same target and result; a newer unrelated session shows none', async ({ page }) => {
    await seed(page, { lifecycle: 'completed', outcome: 'moved', next_comparable_session_id: REPEAT_ID, practised_tip: 'Pause instead of saying um.' });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    // A fresh browser: nothing here pressed Practice again, so no browser-local handoff exists. Everything below comes
    // from the stored attempt and recommendation, as it would on another device.
    expect(await page.evaluate((key) => window.localStorage.getItem(key), OPEN_ATTEMPT_KEY)).toBeNull();
    for (const reopening of [false, true]) {
      if (reopening) await page.reload();
      const block = page.getByTestId('repeat-origin');
      await expect(block).toBeVisible();
      await expect(block).toHaveCount(1);
      // Rendered beside the panel, never inside it.
      await expect(page.getByTestId('progress-panel').getByTestId('repeat-origin')).toHaveCount(0);
      const link = page.getByTestId('repeat-origin-link');
      await expect(link).toHaveText(/^Repeat of your \d{1,2} Jan, \d{2}:\d{2} session$/);
      await expect(link).toHaveAttribute('href', `/progress/${ORIGINAL_ID}`);
      await expect(page.getByTestId('repeat-origin-values'))
        .toHaveText('Fillers counted now (um, uh, ah, you know): 1.6 → 0.8 percent of words (original session → this repeat).');
      // PO/Sam 2026-12-24: the saved practice target with measured pace and pauses; no clarity, and "like" is no filler.
      await expect(page.getByTestId('repeat-origin-target')).toHaveText(/^Practice target: Filler rate, decrease toward \d+(\.\d+)? percent of words\.$/);
      await expect(page.getByTestId('repeat-pace-comparison')).toHaveText('Pace: 142 → 142 words per minute');
      await expect(block).not.toContainText(/clarity|like/i);
      await expect(page.getByTestId('repeat-pause-comparison')).toHaveText('Long pauses: 2.0 → 1.0 per minute');
      await expect(page.getByTestId('repeat-origin-outcome'))
        .toHaveText('Filler rate was lower on the repeat than in the original session.');
      await expect(page.getByTestId('repeat-origin-scope'))
        .toHaveText('This comparison measures delivery, not whether the coaching tip was followed.');
      await expect(page.getByTestId('repeat-origin-tip')).toHaveText('Coaching tip from the original session: “Pause instead of saying um.”');
      await expect(page.getByTestId('repeat-origin-tip-retention')).toHaveText('This tip is kept with this repeat until you save another session.');
      await expect(block).not.toContainText(/improv|reached|caused|because of/i);
      await expect(page.getByTestId('repeat-origin-error')).toHaveCount(0);
    }

    // The original keeps its own stored result in the panel, exactly as before, and is not itself a repeat.
    await page.getByTestId('repeat-origin-link').click();
    await expect(page).toHaveURL(new RegExp(`/progress/${ORIGINAL_ID}$`));
    await settled(page);
    await expect(page.getByTestId('progress-attempt-values'))
      .toHaveText('Fillers counted now (um, uh, ah, you know): 1.6 → 0.8 percent of words (original session → linked repeat).');
    // Same target on both pages: the original's saved target is the metric the repeat was measured on.
    await expect(page.getByTestId('progress-attempt-target')).toContainText('Filler rate');
    await expect(page.getByTestId('progress-attempt-outcome'))
      .toHaveText('Filler rate was lower on the repeat than in the original session.');
    await expect(page.getByTestId('repeat-origin')).toHaveCount(0);
    await expect(page.getByTestId('repeat-origin-error')).toHaveCount(0);

    // Returning to the repeat shows the same comparison again.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/progress/${REPEAT_ID}$`));
    await expect(page.getByTestId('repeat-origin-link')).toHaveAttribute('href', `/progress/${ORIGINAL_ID}`);
    await expect(page.getByTestId('repeat-origin-values'))
      .toHaveText('Fillers counted now (um, uh, ah, you know): 1.6 → 0.8 percent of words (original session → this repeat).');
    await expect(page.getByTestId('repeat-origin-outcome'))
      .toHaveText('Filler rate was lower on the repeat than in the original session.');

    await navigateToRoute(page, `/progress/${UNRELATED_LATEST_ID}`);
    await settled(page);
    await expect(page.getByTestId('repeat-origin')).toHaveCount(0);
    await expect(page.getByTestId('repeat-origin-error')).toHaveCount(0);
  });

  test('a repeat that could not be compared links back and says so, with no numbers', async ({ page }) => {
    await seed(page, { lifecycle: 'not_comparable', outcome: 'not_comparable', next_comparable_session_id: null });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    await expect(page.getByTestId('repeat-origin-link')).toHaveAttribute('href', `/progress/${ORIGINAL_ID}`);
    await expect(page.getByTestId('repeat-origin-outcome')).toHaveText('Filler rate could not be compared for this repeat.');
    await expect(page.getByTestId('repeat-origin-values')).toHaveCount(0);
    await expect(page.getByTestId('repeat-origin-scope')).toHaveCount(0);
  });
});

/** The saved Focus Points results, in the store the mocked backend reads them from (setupE2EManifest). */
const OBJECTIVE_STATE_KEY = '__e2e_objective_state_1258';
const POINTS = ['Open with the customer problem', 'Show the cost of waiting', 'Explain the two-week pilot', 'Ask for the decision today'];
type Verdict = 'covered' | 'partial' | 'missed' | 'unverified';

async function seedFocusRepeat(page: Page, take: { before: Verdict[]; after: Verdict[]; repeatBrief?: string; repeatFillers?: number }): Promise<void> {
  const progress = eligibleProgressTruth(ORIGINAL_ID, REFERENCE_ID);
  Object.assign(progress.recommendations[0], { user_id: TEST_USER_ID, source_metric_value: (7 / 150) * 100 });
  const base = { ...progress.evaluations[0], user_id: TEST_USER_ID, duration_seconds: 64, word_count: 150, wpm: 141 };
  progress.evaluations = [
    { ...base, session_id: ORIGINAL_ID, filler_count: 7, baseline_session_id: null, previous_comparable_session_id: null },
    { ...base, session_id: REPEAT_ID, filler_count: take.repeatFillers ?? 0, baseline_session_id: ORIGINAL_ID, previous_comparable_session_id: ORIGINAL_ID },
  ];
  progress.attempts = [{
    id: 'attempt-focus', recommendation_id: 'recommendation-u3', user_id: TEST_USER_ID, lifecycle: 'completed', outcome: 'moved',
    accepted_at: '2025-01-17T14:01:00.000Z', practice_session_id: REPEAT_ID, next_comparable_session_id: REPEAT_ID,
  }];
  const points = (brief: string) => POINTS.map((label, i) => ({ id: `${brief}-point-${i}`, brief_id: brief, label, cue: null, sort_order: i }));
  const evidence = (session: string, brief: string, verdicts: Verdict[]) => verdicts.map((verdict, i) => ({
    session_id: session, brief_point_id: `${brief}-point-${i}`, verdict: verdict === 'missed' ? 'not_detected' : 'detected',
    detected_at_seconds: verdict === 'missed' ? null : 60, coverage: verdict === 'missed' ? null : verdict === 'partial' ? 'partial' : 'covered',
    decided_by: verdict === 'unverified' ? null : 'nli',
  }));
  const repeatBrief = take.repeatBrief ?? 'brief-1';
  await page.addInitScript(([key, state]) => { if (!window.sessionStorage.getItem(key)) window.sessionStorage.setItem(key, state); }, [OBJECTIVE_STATE_KEY, JSON.stringify({
    seq: 9, points: [...new Set(['brief-1', repeatBrief])].map(brief => [brief, points(brief)]),
    briefs: Object.fromEntries([...new Set(['brief-1', repeatBrief])].map(brief => [brief, { id: brief, project_id: 'project-1', event_goal: 'Pilot decision' }])),
    sessions: [
      { id: 'objective-a', brief_id: 'brief-1', source_session_id: ORIGINAL_ID, created_at: '2025-01-17T14:00:00.000Z' },
      { id: 'objective-b', brief_id: repeatBrief, source_session_id: REPEAT_ID, created_at: '2025-01-17T15:00:00.000Z' },
    ],
    evidence: [...evidence('objective-a', 'brief-1', take.before), ...evidence('objective-b', repeatBrief, take.after)],
  })] as const);
  const session = (id: string, createdAt: string, fillers: number) => ({
    ...savedSession(id, createdAt, 150, fillers), duration: 64, wpm: 141, product: 'focus_points',
    // A finished count saves every counted word, zeros included; an empty map is not a proven zero.
    filler_counts: { um: fillers, uh: 0, ah: 0, you_know: 0 },
    pause_metrics: { silencePercentage: 12, transitionPauses: 6, extendedPauses: 1, longestPause: 1.8 },
  });
  await programmaticLoginWithRoutes(page, {
    userType: 'free', progressFixtures: progress,
    sessions: [session(ORIGINAL_ID, '2025-01-17T14:00:00.000Z', 7), session(REPEAT_ID, '2025-01-17T15:00:00.000Z', take.repeatFillers ?? 0)],
  });
}

test.describe('PO 2027-01-01: a repeat shows what changed from the take it repeats', () => {
  test('a point missed before and made this time, with the score, still there after a reload', async ({ page }, testInfo) => {
    await seedFocusRepeat(page, { before: ['covered', 'covered', 'covered', 'missed'], after: ['covered', 'covered', 'covered', 'covered'] });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    for (const reopening of [false, true]) {
      if (reopening) await page.reload();
      await expect(page.getByTestId('repeat-points-comparison')).toHaveText('Points made: 3 of 4 → 4 of 4');
      await expect(page.getByTestId('repeat-point-change')).toHaveText(`Missed before, made this time: “${POINTS[3]}”`);
      // The score beside it is each take's own: this page's score and the change shown must add up.
      await expect(page.getByTestId('repeat-score-comparison')).toHaveText(/^Score: \d+ → \d+ out of 100 \(\+\d+ pts\)$/);
      const [before, after, change] = (await page.getByTestId('repeat-score-comparison').innerText()).match(/\d+(?= →)|(?<=→ )\d+|(?<=\+)\d+/g)?.map(Number) ?? [];
      expect(after - before).toBe(change);
      await expect(page.getByTestId('session-improvement-value')).toHaveText(`${after} / 100`);
      // Each scored part, before and after, adding up to the same two scores.
      const parts = (await page.getByTestId('repeat-score-part').allInnerTexts()).map(text => text.match(/: (\d+) → (\d+) of \d+/)?.slice(1).map(Number) ?? []);
      expect([parts.reduce((sum, [was]) => sum + was, 0), parts.reduce((sum, [, is]) => sum + is, 0)]).toEqual([before, after]);
      await expect(page.getByTestId('repeat-score-part').filter({ hasText: 'Transcript' })).toHaveText('Transcript: 15 → 20 of 20 (+5 pts)');
      await expect(page.getByTestId('repeat-score-part').filter({ hasText: 'Pace' })).toHaveText(/\(no change\)$/);
    }
    await page.getByTestId('repeat-origin').screenshot({ path: testInfo.outputPath('repeat-what-changed.png') });
  });

  test('the link back to the earlier session is easy to read and underlined, in light and dark colors', async ({ page }) => {
    await seedFocusRepeat(page, { before: ['covered', 'covered', 'covered', 'missed'], after: ['covered', 'covered', 'covered', 'covered'] });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    const link = page.getByTestId('repeat-origin-link');
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark);
      await expect(link).toHaveCSS('text-decoration-line', 'underline');
      // WCAG contrast of the link's color on the card it sits on; 4.5 is the least for text this size.
      await expect.poll(() => link.evaluate((element) => {
        const light = (color: string) => {
          const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
            .map(value => value / 255).map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const card = element.closest('[data-testid="repeat-origin"]') as Element;
        const [low, high] = [light(getComputedStyle(element).color), light(getComputedStyle(card).backgroundColor)].sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      })).toBeGreaterThan(4.5);
    }
  });

  test('a worse repeat is shown as worse', async ({ page }) => {
    await seedFocusRepeat(page, { before: ['covered', 'covered', 'missed', 'covered'], after: ['missed', 'partial', 'missed', 'covered'], repeatFillers: 9 });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    await expect(page.getByTestId('repeat-points-comparison')).toHaveText('Points made: 3 of 4 → 1 of 4');
    await expect(page.getByTestId('repeat-point-change')).toHaveText([
      `Made before, missed this time: “${POINTS[0]}”`, `Made before, partly made this time: “${POINTS[1]}”`, `Still missing: “${POINTS[2]}”`]);
    await expect(page.getByTestId('repeat-score-comparison')).toHaveText(/\(−\d+ pts\)$/);
  });

  test('an unchecked point is never turned into a change', async ({ page }) => {
    await seedFocusRepeat(page, { before: ['covered', 'covered', 'covered', 'missed'], after: ['covered', 'covered', 'covered', 'unverified'] });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    await expect(page.getByTestId('repeat-points-comparison')).toHaveText('Points: not compared, because they weren’t all checked in both takes.');
    await expect(page.getByTestId('repeat-point-change')).toHaveCount(0);
  });

  test('a repeat with a different point set is not the same talk: neither score nor points are compared', async ({ page }) => {
    await seedFocusRepeat(page, { before: ['covered', 'covered', 'covered', 'missed'], after: ['covered', 'covered', 'covered', 'covered'], repeatBrief: 'brief-2' });
    await navigateToRoute(page, `/progress/${REPEAT_ID}`);
    await expect(page.getByTestId('repeat-points-comparison'))
      .toHaveText('Score and points: not compared, because we couldn’t confirm both takes used the same Focus Points.');
    await expect(page.getByTestId('repeat-score-comparison')).toHaveCount(0);
    await expect(page.getByTestId('repeat-score-part')).toHaveCount(0);
    // The session's own score and the general comparison are untouched.
    await expect(page.getByTestId('session-improvement-value')).toHaveText(/^\d+ \/ 100$/);
  });
});

/**
 * The mock backend has no attempt to resolve, so the take being recorded is made the repeat of ORIGINAL_ID here: its stored attempt
 * names whatever session the page has just saved. Everything read before that save finds no attempt, as on the real backend.
 */
async function nextSavedTakeRepeatsOriginal(page: Page): Promise<void> {
  await page.evaluate(([userId]) => {
    type Chain = Record<string, unknown>;
    const client = (window as unknown as { supabase: { from: (table: string) => Chain } }).supabase;
    const original = client.from.bind(client);
    client.from = (table) => {
      if (table !== 'progress_recommendation_attempts') return original(table);
      const filters: Record<string, unknown> = {};
      const rows = () => {
        const saved = document.documentElement.getAttribute('data-session-persisted-id');
        return saved && filters.practice_session_id === saved ? [{ id: 'attempt-recorded', recommendation_id: 'recommendation-u3', user_id: userId,
          lifecycle: 'not_comparable', outcome: 'not_comparable', accepted_at: '2025-01-17T14:01:00.000Z', practice_session_id: saved, next_comparable_session_id: null }] : [];
      };
      const chain: Chain = {};
      for (const op of ['select', 'in', 'order', 'limit', 'neq']) chain[op] = () => chain;
      chain.eq = (column: string, value: unknown) => { filters[column] = value; return chain; };
      chain.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve);
      return chain;
    };
  }, [TEST_USER_ID]);
}

test.describe('PO 2027-01-01: the screen right after recording', () => {
  for (const viewport of [{ name: 'desktop', width: 1280, height: 800 }, { name: 'phone', width: 375, height: 812 }]) {
    test(`${viewport.name}: a repeat names the take it repeats, without opening the saved session`, async ({ page }, testInfo) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await seed(page, { lifecycle: 'completed', outcome: 'moved', next_comparable_session_id: REPEAT_ID });
      await navigateToRoute(page, '/session');
      await nextSavedTakeRepeatsOriginal(page);
      await startRecording(page);
      await expect(page.getByTestId('after-take-repeat')).toHaveCount(0);
      await mockLiveTranscript(page, MOCK_TRANSCRIPTS as unknown as string[]);
      await expect(page.getByTestId(TEST_IDS.LIVE_TRANSCRIPT)).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(5_200); // past the 5 s under which a take is not saved
      await stopRecording(page);
      await expect.poll(() => persistedSessionId(page), { timeout: 15_000 }).not.toBeNull();
      const card = page.getByTestId('after-take-repeat');
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('repeat-origin-link')).toHaveAttribute('href', `/progress/${ORIGINAL_ID}`);
      await expect(page).toHaveURL(/\/session(\?|$)/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'no sideways scrolling').toBeLessThanOrEqual(0);
      await card.screenshot({ path: testInfo.outputPath(`after-take-${viewport.name}.png`) });
    });
  }
});

test.describe('PO 2027-01-01: an on-pace Open Mic take with clearly too much or too little silence gets a pause step', () => {
  const ON_TRACK = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
  for (const [label, silencePercentage, title, measure] of [
    ['too much silence', 32, 'Shorten your pauses.', 'This take: 32% silence. Aim for 5–20%.'],
    ['too little silence', 1, 'Pause between your ideas.', 'This take: 1% silence. Aim for 5–20%.'],
  ] as const) {
    test(label, async ({ page }, testInfo) => {
      await programmaticLoginWithRoutes(page, { userType: 'free', sessions: [{ ...savedSession(ORIGINAL_ID, '2025-01-17T14:00:00.000Z', 994, 2),
        next_action_signal: ON_TRACK, pause_metrics: { silencePercentage, transitionPauses: 8, extendedPauses: 2, longestPause: 2.5 } }] });
      await navigateToRoute(page, `/analytics/${ORIGINAL_ID}`);
      const review = page.getByTestId('saved-review');
      await expect(review).toBeVisible();
      await expect(review.getByTestId('review-next-action-title')).toHaveText(title);
      await expect(review.getByTestId('review-next-action-measure')).toHaveText(measure);
      await expect(review.getByTestId('review-next-action-source')).toHaveCount(0);
      await expect(review.getByTestId('review-no-measured-step')).toHaveCount(0);
      await review.screenshot({ path: testInfo.outputPath('pause-step.png') });
    });
  }
  // PO 2027-01-02: with both on target there is no measured step: the AI's own tip, or this sentence when the tip is about one of them.
  for (const [label, tip, shown] of [
    ['an AI tip it may show', 'Name the price first.', true],
    ['an AI tip about pauses', 'Pause before the price.', false],
  ] as const) {
    test(`both on target, ${label}`, async ({ page }, testInfo) => {
      await programmaticLoginWithRoutes(page, { userType: 'free', sessions: [{ ...savedSession(ORIGINAL_ID, '2025-01-17T14:00:00.000Z', 994, 2), wpm: 142,
        next_action_signal: ON_TRACK, pause_metrics: { silencePercentage: 12, transitionPauses: 8, extendedPauses: 2, longestPause: 2.5 },
        ai_suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: tip } }] });
      await navigateToRoute(page, `/analytics/${ORIGINAL_ID}`);
      const review = page.getByTestId('saved-review');
      await expect(review).toBeVisible();
      if (shown) {
        await expect(review.getByTestId('review-next-action-title')).toHaveText(tip);
        await expect(review.getByTestId('review-next-action-source')).toHaveText('AI coaching');
        await expect(review.getByTestId('review-next-action-measure')).toHaveText('AI suggestion, not measured.');
        await expect(review.getByTestId('review-no-measured-step')).toHaveCount(0);
      } else {
        await expect(review.getByTestId('review-no-measured-step')).toHaveText('Pace and pauses are on track. Practice again and compare the two takes.');
        await expect(review.getByText(tip)).toHaveCount(0);
        await expect(review.getByTestId('review-next-action')).toHaveCount(0);
      }
      await review.screenshot({ path: testInfo.outputPath('on-target.png') });
    });
  }
});
