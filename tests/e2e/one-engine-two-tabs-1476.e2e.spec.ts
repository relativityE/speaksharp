/** Browser regression for strict second-tab refusal and retained recording authority. */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { mockLiveTranscript, navigateToRoute, programmaticLoginWithRoutes, startRecording, stopRecording, waitForModelReady } from './helpers';

const SAME_BROWSER_TAB = 'SpeakSharp is already open in another tab. Close that tab before continuing here.';
const PROGRESS_HELD = 'Finishing up your last session — this will retry automatically. You can start again once it completes.';

/** Opt this tab into the shared lease — for future documents AND the one already loaded (the auth fixtures load the app first). */
async function optIntoSharedLease(page: Page) {
    await page.addInitScript(() => { (window as unknown as { __E2E_SHARED_LEASE_1476__?: boolean }).__E2E_SHARED_LEASE_1476__ = true; });
    await page.evaluate(() => { (window as unknown as { __E2E_SHARED_LEASE_1476__?: boolean }).__E2E_SHARED_LEASE_1476__ = true; }).catch(() => undefined);
}
type Engine = { controllerState: string | null; serviceState: string | null; micHeld: boolean };
const engine = (page: Page): Promise<Engine> => page.evaluate(() => {
    const w = window as unknown as {
        __SPEECH_RUNTIME_DEBUG__?: () => { controllerState?: string; serviceState?: string | null };
        __TRANSCRIPTION_SERVICE__?: { service?: { mic?: unknown } | null };
    };
    const dbg = w.__SPEECH_RUNTIME_DEBUG__?.() ?? {};
    return {
        controllerState: dbg.controllerState ?? null,
        serviceState: dbg.serviceState ?? null,
        micHeld: w.__TRANSCRIPTION_SERVICE__?.service?.mic != null,
    };
});
const recording = { controllerState: 'RECORDING', serviceState: 'RECORDING', micHeld: true };
const notRecording = (e: Engine) => e.controllerState !== 'RECORDING' && e.serviceState !== 'RECORDING' && !e.micHeld;

async function pressStart(page: Page) {
    await waitForModelReady(page);
    await page.getByTestId('mic-start').click();
}

test.describe('#1476 one account, one engine — two tabs', () => {
    test('the second tab is refused before Start and the first finishes and saves', async ({ proPage: tabA }) => {
        test.setTimeout(120_000);
        await optIntoSharedLease(tabA);
        await navigateToRoute(tabA, '/session');
        await startRecording(tabA);
        expect(await engine(tabA)).toEqual(recording);
        const speech = 'The first device keeps recording and saves exactly this take.';
        await mockLiveTranscript(tabA, [speech]);
        await expect(tabA.getByTestId('live-transcript')).toContainText(speech);

        const tabB = await tabA.context().newPage();
        await programmaticLoginWithRoutes(tabB, { userType: 'pro', expectOccupiedApp: true });
        await expect(tabB.getByText(SAME_BROWSER_TAB)).toBeVisible();
        await expect(tabB.getByTestId('mic-start')).toHaveCount(0);
        expect(notRecording(await engine(tabB))).toBe(true);
        expect(await engine(tabA)).toEqual(recording);

        await tabA.waitForTimeout(5_200); // Product minimum-duration save guard.
        await stopRecording(tabA);
        await expect.poll(async () => notRecording(await engine(tabA))).toBe(true);
        await expect(tabA.locator('html')).toHaveAttribute('data-session-persisted', 'true');
        await expect(tabA.locator('html')).toHaveAttribute('data-session-persisted-id', /\S+/);
        await tabA.close();
        await tabB.getByRole('button', { name: 'Try again' }).click();
        await expect(tabB.getByText(SAME_BROWSER_TAB)).toHaveCount(0);
        await navigateToRoute(tabB, '/session');
        await expect(tabB.getByTestId('mic-start')).toBeVisible();
    });

    test('an outstanding Progress obligation from ANOTHER device holds Start in this tab: no engine, no mic, and the copy says why', async ({ proPage: page }) => {
        test.setTimeout(90_000);
        await optIntoSharedLease(page);
        await navigateToRoute(page, '/session');
        // Just before this Start, another device records a session whose Progress is still owed and cannot be settled yet
        // (attribution not terminal: the evaluation returns NULL). This browser has never seen it; the Start's own check
        // with the server finds it. (Seeded now rather than at page load: the E2E double answers evaluations like the
        // server, so debt present at load would be retried — and released or settled — before the person presses Start.)
        await page.evaluate(() => {
            localStorage.setItem('__e2e_progress_obligations_1476', JSON.stringify([{ session_id: 'sess-other-device-1476', state: 'pending', created_at: '2026-09-23T12:00:00.000Z' }]));
        });
        await pressStart(page);
        // The Start's scan now publishes the gate (canary 36142201470), so the reason is the gate's own notice: rendered
        // in the recorder and, for small screens, in the mobile bar's blocked reason — hence the first visible match.
        await expect(page.getByText(PROGRESS_HELD).first()).toBeVisible({ timeout: 15_000 });
        expect(notRecording(await engine(page)), 'Start held before any engine work').toBe(true);
    });
});
