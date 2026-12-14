import { expect, type Locator, type Page } from '@playwright/test';

/**
 * #2187 (Sam's call on review P2: "Keep What went well; omit the independent AI action when a saved action exists").
 *
 * A saved review shows ONE next step: the take's saved, measured action (`review-next-action`) when the take has one, and
 * otherwise the AI's own step (`review-try-next`). The Session page holds both back until the take's saved read settles, so
 * whichever appears first is final. When the action is shown it must be the only next step, bound to `sessionId`, with
 * the AI's step absent; otherwise the AI's step must be exactly `aiStep`.
 */
export async function expectShownNextStep(page: Page, scope: Page | Locator, aiStep: string, sessionId: string | null,
    label: string): Promise<'ai' | 'saved_action'> {
    const ai = scope.getByTestId('review-try-next');
    const action = scope.getByTestId('review-next-action');
    await expect(ai.or(action).first(), `${label}: a next step is shown`).toBeVisible({ timeout: 15_000 });
    if (await action.count()) {
        await expect(action, `${label}: exactly one saved next action`).toHaveCount(1);
        expect(sessionId, `${label}: the take the action must be bound to is known`).not.toBeNull();
        await expect(action, `${label}: the saved action is this take's`).toHaveAttribute('data-next-action-session', sessionId ?? '');
        await expect(action.getByTestId('review-next-action-title'), `${label}: the saved action names its step`).not.toHaveText('');
        await expect(ai, `${label}: the AI's own step is not shown beside the take's saved action`).toHaveCount(0);
        await expect(page.getByText(aiStep, { exact: true }), `${label}: the AI's own step is nowhere on the page`).toHaveCount(0);
        return 'saved_action';
    }
    await expect(ai, `${label}: the exact saved AI step`).toHaveText(aiStep);
    return 'ai';
}

/** The visible next step of a saved review: the saved action's title, or the AI's own step. */
export const nextStepLocator = (scope: Page | Locator): Locator =>
    scope.getByTestId('review-try-next').or(scope.getByTestId('review-next-action-title')).first();

/** The persisted id of the take the Session page shows. */
export const persistedSessionId = (page: Page): Promise<string | null> =>
    page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
