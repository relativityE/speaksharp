/**
 * RWT R3 (row 17) — mic denied, on the deployed product with its own run-owned account and fresh browser: the site's
 * microphone permission is Blocked before Start. The page must say so, capture must never start, no take may be saved for the
 * test account, and no Cloud request may be made. Then same-page recovery (PO 2026-12-05; Sam's review): the test allows the
 * site's microphone and presses the page's own Start once more on the SAME page; the take must save, stay Private and reopen
 * from Analytics. Denial and recovery keep separate rows, and EXERCISED is recorded apart from PASS (`rwtMicRecovery.ts`).
 * The journey is shared with `rwt-adverse-mic-model.live.spec.ts` (helpers/rwtAdverseJourney.ts); this variant lives in its own
 * file because its browser and launch options must be file-level — Playwright refuses `launchOptions` inside a describe group.
 * Live-only by necessity. Receipts are content-free. Preparation only: execution requires a fresh release-bound RWT
 * authorization.
 */
import { test } from './helpers/rwtProductionTest';
import { rwtLaunchArgs } from './helpers/rwtJourney';
import { finalizer, fixture, runVariant } from './helpers/rwtAdverseJourney';

/**
 * The site setting must decide the microphone, in both directions, on the same page. Local probes (Playwright 1.57, Chromium
 * 143, 2026-12-05) on the default headless-shell build: `--use-fake-ui-for-media-stream=deny` refused every acquisition even
 * after the permission read `granted`; the plain flag granted one even when blocked (also #1593 live case 12, run 39167876945);
 * no flag gave NotSupportedError; and CDP `Browser.setPermission` did not change the permission there. On full Chromium
 * (`channel: 'chromium'`, installed by `playwright install chromium`) with NO fake-UI flag, the fake device and audio file kept,
 * and one open browser CDP session: block → NotAllowedError, allow → a live track, both on the same page. So this variant runs
 * there, with every `--use-fake-ui-for-media-stream` form removed. J7.b/c (`rwt-adverse-mic-model`) are unchanged.
 */
test.use({
    permissions: [], trace: 'off', video: 'off', screenshot: 'off',
    launchOptions: {
        channel: 'chromium',
        args: rwtLaunchArgs(fixture, { webgpu: false }).filter((a) => !a.startsWith('--use-fake-ui-for-media-stream')),
    },
});
test.describe.configure({ mode: 'serial' });

test.describe('RWT — adverse microphone and model states @live', () => {
    test.afterEach(async () => {
        await finalizer.drain();
    });

    test.describe('mic denied (real permission decision)', () => {
        test('mic denied: stated truthfully, capture never starts, no take saved, no Cloud; then allowed on the same page, a take saves and reopens', async ({ page, browser }, testInfo) => {
            test.setTimeout(1_800_000);
            await runVariant(page, browser, testInfo, 'mic-denied');
        });
    });
});
