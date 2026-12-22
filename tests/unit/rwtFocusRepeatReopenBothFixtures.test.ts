import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Nightly 50909366995, J3.a HOLD `repeat:rendered_pair_unavailable` / `two-saved-pairs-needed`: the repeat take had a successful
 * generation, saved inputs and server authority, and held only because its coaching pair never rendered on the journey page. The
 * bound saved-review read that J3.b already used now runs for both Focus fixtures, after the last passive sample and before the
 * prompt-binding and takes-differ rows judge the two pairs. It can only add a witness through the collector's checks.
 */
const JOURNEY = 'tests/live/helpers/rwtFocusPointsJourney.ts';

/** Every failure of the repeat reopen's placement and gating in `src`; empty when it holds. */
export function repeatReopenFailures(src: string): string[] {
    const failures: string[] = [];
    const step = src.indexOf("await test.step('coaching prompt binding — restricted synthetic artifact'");
    if (step < 0) return ['the coaching prompt binding step is missing'];
    const body = src.slice(step, src.indexOf("receipt.row(FOCUS_TAKES_DIFFER_ROW", step));
    const at = (needle: string) => body.indexOf(needle);
    const offReturn = at('receipt.row(FOCUS_OFF_NO_COACHING_ROW');
    const lastSample = at('if (repeatSessionId) await coachingCapture?.sample(repeatSessionId);');
    const gate = at('if (coachingCapture && repeatSessionId && repeatSessionId !== persistedId) {');
    const held = at("if ('hold' in current && current.hold === 'rendered_pair_unavailable') {");
    const read = at('const rendered = await readBoundReviewPairOnPage(page, repeatSessionId, journeyDoc, { loadMs: 15_000, pairMs: 15_000 });');
    const sampled = at('if (rendered) await coachingCapture.sample(repeatSessionId, rendered);');
    const binding = at('await coachingPromptBindingRow({');
    const differ = at('const differ = focusTakesDifferRow({');
    if ([offReturn, lastSample, gate, held, read, sampled, binding, differ].some((i) => i < 0)) failures.push('a step of the repeat reopen is missing');
    else if (!(offReturn < lastSample && lastSample < gate && gate < held && held < read && read < sampled && sampled < binding && binding < differ))
        failures.push('the repeat reopen is out of order');
    // Not gated to one fixture: J3.a (focus_points_tts) gets the same read as J3.b.
    const block = gate >= 0 && binding > gate ? body.slice(Math.max(0, gate - 400), binding) : '';
    if (/fixtureKey\s*===\s*'focus_points_partial_tts'\s*&&\s*coachingCapture/.test(block) || /fixtureKey\s*[!=]==[^\n]*\n?[^\n]*readBoundReviewPairOnPage\(page, repeatSessionId/.test(block))
        failures.push('the repeat reopen is gated to one Focus fixture');
    // Exactly one read of the repeat's card, on the journey page, with the bounded waits; no new document.
    if ((body.match(/readBoundReviewPairOnPage\(page, repeatSessionId/g) ?? []).length !== 1) failures.push('the repeat card is read more than once');
    if (/\.goto\(|\.reload\(|\.newPage\(/.test(body)) failures.push('the binding step loads a new document');
    return failures;
}

describe('the repeat reopen runs for both Focus fixtures (J3.a and J3.b)', () => {
    const src = readFileSync(JOURNEY, 'utf8');

    it('is placed after the last passive sample and before both pair rows, gated only on a held repeat pair', () => {
        expect(repeatReopenFailures(src)).toEqual([]);
    });

    it('negative controls: each regression is named', () => {
        const gate = 'if (coachingCapture && repeatSessionId && repeatSessionId !== persistedId) {';
        expect(src).toContain(gate);
        // The J3.b-only gate it replaced.
        expect(repeatReopenFailures(src.replace(gate,
            "if (fixtureKey === 'focus_points_partial_tts' && coachingCapture && repeatSessionId\n                && repeatSessionId !== persistedId) {")))
            .toContain('a step of the repeat reopen is missing');
        expect(repeatReopenFailures(src.replace(gate, `if (fixtureKey === 'focus_points_partial_tts' && coachingCapture) {}\n            ${gate}`)))
            .toContain('the repeat reopen is gated to one Focus fixture');
        // The read removed, or moved after the binding row.
        const read = 'const rendered = await readBoundReviewPairOnPage(page, repeatSessionId, journeyDoc, { loadMs: 15_000, pairMs: 15_000 });';
        expect(repeatReopenFailures(src.replace(read, 'const rendered = null;'))).toContain('a step of the repeat reopen is missing');
        const sampled = 'if (rendered) await coachingCapture.sample(repeatSessionId, rendered);';
        expect(repeatReopenFailures(src.replace(sampled, '').replace('const differ = focusTakesDifferRow({', `${sampled}\n            const differ = focusTakesDifferRow({`)))
            .toContain('the repeat reopen is out of order');
        // Read before the last passive sample.
        const last = 'if (repeatSessionId) await coachingCapture?.sample(repeatSessionId);';
        expect(repeatReopenFailures(src.replace(last, '').replace('await coachingPromptBindingRow({', `${last}\n            await coachingPromptBindingRow({`)))
            .toContain('the repeat reopen is out of order');
        // A second read, or a new document.
        expect(repeatReopenFailures(src.replace(sampled, `${sampled}\n                    await readBoundReviewPairOnPage(page, repeatSessionId, journeyDoc);`)))
            .toContain('the repeat card is read more than once');
        expect(repeatReopenFailures(src.replace(sampled, `${sampled}\n                    await page.reload();`)))
            .toContain('the binding step loads a new document');
    });

    it('the collector still holds a repeat with no rendered pair, and the read is the existing bound card reader', () => {
        const collector = readFileSync('tests/live/helpers/rwtCoachingCollector.ts', 'utf8');
        expect(collector).toContain("if (!rendered) return { hold: 'rendered_pair_unavailable' };");
        const reader = readFileSync('tests/live/helpers/rwtOnePageReview.ts', 'utf8');
        expect(reader).toContain("if (await loadedReviewSessionId(page, o.loadMs ?? 45_000, now) !== sessionId) return null; // the wrong card is never read");
    });
});
