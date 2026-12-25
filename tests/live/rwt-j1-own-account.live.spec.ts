/**
 * G10/G11 (NOT-RUN-GATES.md, Dec 25: all 23 legs must run): J1.c and J1.d, each on its OWN run-owned account.
 *
 * J1 used to run J1.c and J1.d after J1.a's takes, on J1.a's account, inside J1's one test: a J1.a stop left both unrun. Here
 * each is its own test, its own disposable account, its own takes, its own receipt and its own run-owned cleanup (the reviewed isolation
 * terms), launched by its own nightly job beside J1. Save: Yes, AI coaching: No: neither makes a coaching or other provider
 * request. The journeys are shared: helpers/rwtJ1OwnAccount.ts (why J1.b is not split is there too).
 *
 * Live-only by necessity (the deployed model, the real sign-in form, the account's own saved takes). Receipts are content-free.
 * Preparation only: execution requires the nightly's protected, reviewed admission.
 */
import { test } from './helpers/rwtProductionTest';
import { rwtLaunchArgs } from './helpers/rwtJourney';
import { finalizer, fixture, runJ1cOwnAccount, runJ1dOwnAccount } from './helpers/rwtJ1OwnAccount';

test.use({
    permissions: ['microphone'],
    // Signup types a password and the DOM later holds transcript text: no trace, video or screenshot, ever.
    trace: 'off', video: 'off', screenshot: 'off',
    launchOptions: { args: rwtLaunchArgs(fixture, { webgpu: false }) },
});

test.describe('RWT — J1 legs on their own run-owned account @live', () => {
    test.afterEach(async () => {
        await finalizer.drain();
    });

    test('J1.c: a short Stop saves nothing, on its own run-owned account after its own saved take', async ({ page }, testInfo) => {
        test.setTimeout(1_200_000);
        await runJ1cOwnAccount(page, testInfo);
    });

    test('J1.d: sign out and return, deep link, history preserved, on its own run-owned account and saved takes', async ({ page }, testInfo) => {
        test.setTimeout(1_200_000);
        await runJ1dOwnAccount(page, testInfo);
    });
});
