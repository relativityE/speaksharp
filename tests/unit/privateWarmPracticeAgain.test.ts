// @vitest-environment node
/**
 * Private cached-Start (runs 50905513190, 50905532205, 51068849144: cache warm-start, control=none, readiness=ready). The
 * confirmed cold save writes `?review=<cold take>` (SessionPage), so the warm reload restores that saved take read-only
 * (SavedSessionReturn: no mic card, so no Start). The spec now leaves it the way a person does, with the saved take's own
 * "Practice again?", and only then checks the surface, picks Private, waits for it and records. The model-network block
 * and the warm-start probe are installed before the reload and stay on through Stop. These pins hold that order; the
 * negative controls show each one fails when the order is broken.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const src = (f: string) => readFileSync(f, 'utf8');
const SPEC = 'tests/live/private-cache.live.spec.ts';

const ORDER = [
    'const warmNetwork = await blockPrivateModelNetwork(page.context(), pinnedUrls);',
    'await installWarmStartProbe(page, RECORDER_STOP);',
    "await page.reload({ waitUntil: 'domcontentloaded' });",
    'await practiceAgainFromSavedReturn(page, coldTakeId);',
    'await account.assertSurface();',
    "await selectBenchmarkMode(page, 'private');",
    'await waitForPrivateReady(page);',
    "await recordAndStopPrivateTake(page, 'private-cache-warm', account, coldTakeId);",
    'await warmNetwork.stop();',
    "expect(warmNetwork.attemptedPaths, 'warm reload through Stop must not attempt a model fetch').toEqual([]);",
] as const;

/** Every way the warm path can leave the reviewed order. Empty means it is in order, each step exactly once. */
function warmOrderFailures(spec: string): string[] {
    const start = spec.indexOf("account.markStage('warm-ready');");
    const end = spec.indexOf("account.markStage('warm-network');", start);
    if (start < 0 || end < 0) return ['warm block not found'];
    const block = spec.slice(start, end + spec.slice(end).indexOf('\n', 200));
    const failures: string[] = [];
    let last = -1;
    for (const step of ORDER) {
        const at = block.indexOf(step);
        if (at < 0) { failures.push(`missing: ${step}`); continue; }
        if (block.indexOf(step, at + 1) >= 0) failures.push(`twice: ${step}`);
        if (at < last) failures.push(`out of order: ${step}`);
        last = Math.max(last, at);
    }
    // The block is released only in `finally`, after the warm take's Stop.
    if (!/\} finally \{\s*await warmNetwork\.stop\(\);\s*\}/.test(block)) failures.push('warmNetwork.stop must be the finally of the warm take');
    return failures;
}

function helperFailures(spec: string): string[] {
    const at = spec.indexOf('async function practiceAgainFromSavedReturn(page: Page, coldTakeId: string): Promise<void> {');
    if (at < 0) return ['helper missing'];
    const body = spec.slice(at, spec.indexOf('\n}\n', at));
    const steps = [
        "const saved = page.getByTestId('saved-session-return');",
        "await expect(saved, 'the warm reload restores the saved cold take').toBeVisible(",
        "await expect(saved, 'the restored take is the cold take').toHaveAttribute('data-session-id', coldTakeId);",
        "const practice = saved.getByTestId('saved-review-practice');",
        "await expect(practice, 'the saved take offers Practice again').toHaveText('Practice again?'",
        "await expect(practice, 'Practice again is pressable').toBeEnabled(",
        'await practice.click();',
        "await expect(saved, 'Practice again leaves the saved take for a fresh session').toBeHidden(",
    ];
    const failures: string[] = [];
    let last = -1;
    for (const step of steps) {
        const i = body.indexOf(step);
        if (i < 0) failures.push(`helper missing: ${step}`);
        else if (i < last) failures.push(`helper out of order: ${step}`);
        else last = i;
    }
    // Only the real control: never a URL edit, a new navigation or a reload in place of the press.
    if (/page\.goto|page\.reload|location\.|evaluate\(/.test(body)) failures.push('helper must press the real control, not navigate');
    return failures;
}

describe('Private cached-Start: leave the restored saved take with its own Practice again, then Start', () => {
    it('the warm path is in the reviewed order, and the model block stays on through Stop', () => {
        expect(warmOrderFailures(src(SPEC))).toEqual([]);
        expect(helperFailures(src(SPEC))).toEqual([]);
    });

    it('negative controls: no press, a press after Private is chosen, a second reload, or an early unblock are rejected', () => {
        const spec = src(SPEC);
        const press = '            await practiceAgainFromSavedReturn(page, coldTakeId);\n';
        expect(spec).toContain(press);
        expect(warmOrderFailures(spec.replace(press, ''))).toContain('missing: await practiceAgainFromSavedReturn(page, coldTakeId);');
        const choose = "            await selectBenchmarkMode(page, 'private');\n";
        const late = spec.replace(press, '').replace(choose, choose + press);
        expect(warmOrderFailures(late).some(f => f.startsWith('out of order:'))).toBe(true);
        const reloadTwice = spec.replace(press, press + "            await page.reload({ waitUntil: 'domcontentloaded' });\n");
        expect(warmOrderFailures(reloadTwice)).toContain("twice: await page.reload({ waitUntil: 'domcontentloaded' });");
        const unblockEarly = spec.replace(press, press + '            await warmNetwork.stop();\n');
        expect(warmOrderFailures(unblockEarly).length).toBeGreaterThan(0);
        const navigate = spec.replace('  await practice.click();\n', "  await page.goto('/session');\n");
        expect(helperFailures(navigate).length).toBeGreaterThan(0);
        const wrongTake = spec.replace("toHaveAttribute('data-session-id', coldTakeId)", "toHaveAttribute('data-session-id', /.+/)");
        expect(helperFailures(wrongTake).length).toBeGreaterThan(0);
    });

    it('the product still restores ?review= read-only and offers that exact control (the selectors the spec depends on)', () => {
        const page = src('frontend/src/pages/SessionPage.tsx');
        expect(page).toContain("next.set('review', completedSessionId);");
        expect(page).toMatch(/restoreId \? \(\s*restoredSession\s*\? <SavedSessionReturn session=\{restoredSession\}/);
        expect(src('frontend/src/components/session/SavedSessionReturn.tsx'))
            .toContain('data-testid="saved-session-return" data-session-id={session.id}');
        const review = src('frontend/src/components/analytics/SavedPracticeLoopReview.tsx');
        expect(review).toContain("const PRACTICE_AGAIN = 'Practice again?';");
        expect(review).toContain('data-testid="saved-review-practice"');
    });
});
