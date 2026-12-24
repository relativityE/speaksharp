import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { navigateToRoute, programmaticLoginWithRoutes, simulateTranscription, startRecording, stopRecording, storedPointVerdicts, waitForFeature } from './helpers';
import { loadedReviewSessionId } from '../live/helpers/rwtJ1dJourney';
import { readJ3bSavedPanel } from '../live/helpers/rwtJ3Evidence';

/**
 * J3.b run 46282594793 (regression, offline): the repeat take's coaching failed (provider 503), so nothing was saved for it.
 * Its four point results WERE saved, but the live read of the reopened repeat came back empty ("visible point count
 * mismatch"). This drives the same no-coaching reopen locally — scripted coaching failure, no provider — and records each
 * step the live helper takes, so the refusing branch is observed rather than guessed.
 */
const POINTS = ['Name the price', 'State the guarantee', 'Explain the timeline'] as const;

async function failCoaching(page: Page) {
    await page.waitForFunction(() => Boolean((window as unknown as { supabase?: unknown }).supabase));
    await page.evaluate(() => {
        type Invoke = (name: string, options?: unknown) => Promise<unknown>;
        const w = window as unknown as { supabase: { functions: { invoke: Invoke } } };
        const original: Invoke = w.supabase.functions.invoke.bind(w.supabase.functions);
        w.supabase.functions.invoke = (name, options) => {
            if (name !== 'get-ai-suggestions') return original(name, options);
            const context = new Response(JSON.stringify({ error: 'scripted' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
            return Promise.resolve({ data: null, error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context } });
        };
    });
}

test('J3.b: a Focus take whose coaching failed reopens in Analytics with its saved point results readable', async ({ page }) => {
    test.setTimeout(120_000);
    page.removeAllListeners('console');
    await programmaticLoginWithRoutes(page, { userType: 'pro' });
    await navigateToRoute(page, '/practice');
    await page.getByTestId('practice-card-objective').click();
    await page.getByTestId('objective-goal-select').selectOption('Sales or product pitch');
    for (let i = 0; i < POINTS.length; i++) await page.getByTestId(`objective-point-label-${i}`).fill(POINTS[i]);
    await page.getByTestId('objective-setup-submit').click();
    await page.waitForURL('**/session');
    await failCoaching(page);
    await startRecording(page);
    await simulateTranscription(page, 'First I will name the price clearly for everyone. Then I state the guarantee we offer on every order.', true);
    await page.waitForTimeout(5_200);
    await stopRecording(page);
    await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 20_000 });
    const sessionId = await page.locator('html').getAttribute('data-session-persisted-id');
    expect(sessionId).toBeTruthy();
    await expect.poll(() => storedPointVerdicts(page, sessionId!), { message: 'the stored result of this take', timeout: 15_000 })
        .toEqual(POINTS.map((label, i) => ({ label, verdict: i === 2 ? 'not_detected' : 'detected' })));

    // The live helper's sequence on the reopen (rwtFocusPointsJourney: repeat, no saved coaching), via the legacy link that
    // redirects to the canonical /progress/<take> detail.
    await navigateToRoute(page, `/analytics/${sessionId}`);
    await waitForFeature(page, 'analytics');
    const cardId = await loadedReviewSessionId(page as never, 20_000);
    const panel = page.getByTestId('saved-focus-points');
    const wait = await panel.waitFor({ state: 'visible', timeout: 15_000 }).then(() => 'shown', (e: Error) => e.message.split('\n')[0]);
    const dom = await page.evaluate(() => ({
        path: document.location.pathname,
        reviews: [...document.querySelectorAll('[data-testid="saved-review"]')].map((el) => ({
            sessionId: el.getAttribute('data-session-id'), product: el.getAttribute('data-product'), state: el.getAttribute('data-review-state') })),
        panels: document.querySelectorAll('[data-testid="saved-focus-points"]').length,
        panelErrors: document.querySelectorAll('[data-testid="saved-focus-points-error"]').length,
    }));
    const read = await page.evaluate(readJ3bSavedPanel, sessionId!);
    console.log('J3B_REOPEN_DIAGNOSIS', JSON.stringify({ sessionId, cardId, wait, dom, read }));
    expect(cardId).toBe(sessionId);
    expect(wait).toBe('shown');
    // Regression for run 46282594793: the reader refused the canonical route and returned nothing.
    expect(read).toEqual({ rows: POINTS.map((label, i) => ({ ordinal: i + 1, label, status: 'unverified' })) });
    // Negative control (review of #2014): a visible saved panel that belongs to ANOTHER take is refused, never read.
    await page.evaluate(() => document.querySelector('[data-testid="saved-review"]')!.setAttribute('data-session-id', 'another-take'));
    expect(await page.evaluate(readJ3bSavedPanel, sessionId!)).toEqual({ refused: 'review_other_take' });
    await page.evaluate((id) => document.querySelector('[data-testid="saved-review"]')!.setAttribute('data-session-id', id), sessionId!);
    // Negative control: the same page under the legacy alias path is refused by name, never read as an empty list.
    await page.evaluate(() => history.replaceState(null, '', `/analytics/${document.location.pathname.split('/').pop()}`));
    expect(await page.evaluate(readJ3bSavedPanel, sessionId!)).toEqual({ refused: 'wrong_route' });
});
