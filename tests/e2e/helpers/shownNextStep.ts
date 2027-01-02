import { expect, type Locator, type Page } from '@playwright/test';

/** The sentence a review shows when the take saved no measurable action (pinned to the component by a unit test). */
export const NO_MEASURED_STEP = 'No measured next step for this take.';

/** PO 2027-01-02: the Open Mic sentence when pace and pauses were both measured on target and there is no tip to show. */
export const ON_TRACK_STEP = 'Pace and pauses are on track. Practice again and compare the two takes.';

/**
 * PO 2026-12-23 (#40): a saved review shows ONE next step — this take's saved, measured action (`review-next-action`), or,
 * when it has none, exactly the "no measured next step" sentence. The AI's own free-standing step is never on the page; its tip
 * appears only as the TITLE of this take's action, and then it is labelled. PO 2027-01-02: an Open Mic take with no measured action
 * shows that tip the same way, bound and labelled, or the "on track" sentence. The Session page holds both back until the take's
 * saved read settles, so whichever appears first is final.
 */
export async function expectShownNextStep(page: Page, scope: Page | Locator, aiStep: string, sessionId: string | null,
    label: string): Promise<'saved_action' | 'no_measured_step'> {
    const action = scope.getByTestId('review-next-action');
    const none = scope.getByTestId('review-no-measured-step');
    await expect(action.or(none).first(), `${label}: a next step is shown`).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('review-try-next'), `${label}: the AI's own step is never shown by itself`).toHaveCount(0);
    if (await action.count()) {
        await expect(action, `${label}: exactly one saved next action`).toHaveCount(1);
        await expect(none, `${label}: no "no measured next step" beside an action`).toHaveCount(0);
        expect(sessionId, `${label}: the take the action must be bound to is known`).not.toBeNull();
        await expect(action, `${label}: the saved action is this take's`).toHaveAttribute('data-next-action-session', sessionId ?? '');
        await expect(action.getByTestId('review-next-action-title'), `${label}: the saved action names its step`).not.toHaveText('');
        await expect(action.getByTestId('review-next-action-measure'), `${label}: the saved action states its measurement`).not.toHaveText('');
        const labelled = await action.getByTestId('review-next-action-source').count();
        await expect(action, `${label}: an AI-worded action is labelled, a rule's is not`).toHaveAttribute('data-next-action-source', labelled === 1 ? 'ai' : 'app');
        if (labelled !== 1) await expect(page.getByText(aiStep, { exact: true }), `${label}: the AI's own step is nowhere on the page`).toHaveCount(0);
        return 'saved_action';
    }
    await expect(none, `${label}: the exact "no measured next step" sentence`).toHaveText(new RegExp(`^(${[NO_MEASURED_STEP, ON_TRACK_STEP].map((s) => s.replace(/\./g, '\\.')).join('|')})$`));
    await expect(page.getByText(aiStep, { exact: true }), `${label}: the AI's own step is nowhere on the page`).toHaveCount(0);
    return 'no_measured_step';
}

/** The visible next step of a saved review: the saved action's title, or the "no measured next step" sentence. */
export const nextStepLocator = (scope: Page | Locator): Locator =>
    scope.getByTestId('review-next-action-title').or(scope.getByTestId('review-no-measured-step')).first();

/** The persisted id of the take the Session page shows. */
export const persistedSessionId = (page: Page): Promise<string | null> =>
    page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
