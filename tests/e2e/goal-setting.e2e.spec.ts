import { test, expect } from './fixtures';
import { navigateToRoute } from './helpers';
import { mockRecentSessions } from './dynamic-mocks';

/**
 * Runs in the page before the app. Playwright does not define which init script runs first, so the records are put back now and again
 * right after the setup's own clear: whichever comes first, the app finds them.
 */
function keepAcrossSetupClear(records: Array<[string, string]>) {
    const putBack = () => records.forEach(([key, value]) => localStorage.setItem(key, value));
    const clear = Storage.prototype.clear;
    Storage.prototype.clear = function (this: Storage) { clear.call(this); if (this === localStorage) putBack(); };
    putBack();
}

/** PO 2026-12-27: goals are a ranked choice of what to improve, kept in this browser; Compare is one visible press. */
test.describe('Progress goals and Compare', () => {
    test('picks goals in the clicked order and keeps them over a reload', async ({ userPage }) => {
        await mockRecentSessions(userPage, { count: 5, daysBack: 7 });
        await navigateToRoute(userPage, '/analytics');
        await userPage.getByRole('button', { name: 'Set goals' }).click({ timeout: 15000 });
        await expect(userPage.getByRole('heading', { name: 'What do you want to improve?' })).toBeVisible();
        await userPage.getByTestId('goal-option-pace').click();
        await userPage.getByTestId('goal-option-pauses').click();
        await userPage.getByTestId('save-goals-button').click();
        await expect(userPage.getByTestId('edit-goals-dialog')).not.toBeVisible();
        const ranked = () => userPage.locator('[data-goal]').evaluateAll((all) => all.map((e) => e.getAttribute('data-goal')));
        expect(await ranked()).toEqual(['pace', 'pauses']);
        await expect(userPage.getByTestId('goals-section')).not.toContainText(/week/i);

        // The test setup empties localStorage on every document load, which a real browser never does. Put back exactly what the app itself
        // saved, and nothing else, so the reloaded page has to read its own record.
        const saved = await userPage.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('speaksharp_progress_goals_v1:')));
        expect(saved.map(([, value]) => value)).toEqual(['["pace","pauses"]']);
        await userPage.addInitScript(keepAcrossSetupClear, saved);
        await userPage.reload();
        await expect(userPage.getByTestId('goal-1')).toBeVisible({ timeout: 15000 });
        expect(await ranked()).toEqual(['pace', 'pauses']);
    });

    test('Compare is offered without ticking anything', async ({ userPage }) => {
        await mockRecentSessions(userPage, { count: 5, daysBack: 7 });
        await navigateToRoute(userPage, '/analytics');
        await userPage.getByRole('button', { name: 'Compare sessions' }).click({ timeout: 15000 });
        await expect(userPage.getByLabel('Session Comparison')).toBeVisible();
        await expect(userPage.getByTestId('compare-column-2')).toBeVisible();
    });
});
