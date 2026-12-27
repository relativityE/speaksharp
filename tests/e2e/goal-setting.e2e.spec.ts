import { test, expect } from './fixtures';
import { navigateToRoute } from './helpers';
import { mockRecentSessions } from './dynamic-mocks';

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
