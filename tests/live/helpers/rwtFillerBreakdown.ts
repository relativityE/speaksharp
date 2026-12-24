import { withDeadline } from './rwtMainThreadTrace';

/**
 * #1258 / #1550 — the filler counts a person sees after Stop, read from the Session page's FillerBreakdown.
 *
 * The whole read runs inside ONE outer deadline (Codex P1 r4161811889). The deployed-live config sets no action
 * timeout, so a stalled renderer can leave `locator.all()` or a parameterless `isVisible()` pending forever; per-row
 * timeouts only start after `all()` returns. A bounded read can never consume the test's own timeout.
 *
 * Results are collected locally and returned only on completion, so a read that resumes after the deadline cannot
 * change what the spec already recorded.
 *
 * Nightly audit Dec 23 (#5, #8): `headline` is ONLY the after-stats "N fillers" number. The empty state is no longer turned
 * into 0: it is reported as `emptyShown` with its own `data-evidence` (unobservable / no_speech / unavailable / verified_zero),
 * so an unverified zero can never read as a measured one. `stats` is the after-stats line itself, kept in memory for the
 * word-count check (it carries counts only, never transcript text).
 */
export type BreakdownRead =
    | { state: 'read'; perWord: Record<string, number>; headline: number | null; emptyShown: boolean; emptyEvidence: string | null; stats: string | null }
    | { state: 'absent' }
    | { state: 'timeout' };

/** The slice of a Playwright `Page` this reads — stubbable in unit tests. */
export interface BreakdownPage {
    getByTestId(id: string): BreakdownLocator;
}
interface BreakdownLocator {
    waitFor(o: { state: 'visible'; timeout: number }): Promise<unknown>;
    all(): Promise<BreakdownLocator[]>;
    getAttribute(name: string, o: { timeout: number }): Promise<string | null>;
    getByTestId(id: string): BreakdownLocator;
    innerText(o: { timeout: number }): Promise<string>;
    isVisible(): Promise<boolean>;
}

export async function readFillerBreakdown(
    page: BreakdownPage,
    o: { boundMs: number; visibleTimeoutMs: number; readTimeoutMs: number; normaliseKey: (word: string) => string },
): Promise<BreakdownRead> {
    const outcome = await withDeadline(async (): Promise<BreakdownRead> => {
        const visible = await page.getByTestId('filler-breakdown').waitFor({ state: 'visible', timeout: o.visibleTimeoutMs })
            .then(() => true).catch(() => false);
        if (!visible) return { state: 'absent' };
        const perWord: Record<string, number> = {};
        for (const row of await page.getByTestId('filler-breakdown-word').all()) {
            const word = o.normaliseKey((await row.getAttribute('data-word', { timeout: o.readTimeoutMs }).catch(() => null)) ?? '');
            const shown = await row.getByTestId('filler-breakdown-count').innerText({ timeout: o.readTimeoutMs }).catch(() => '');
            const count = Number(shown.replace(/[^0-9]/g, ''));
            if (word && shown && Number.isInteger(count)) perWord[word] = count;
        }
        const statsRead = await page.getByTestId('after-stats').innerText({ timeout: o.readTimeoutMs }).then((t) => t, () => null);
        const headline = /(\d+)\s+fillers?\b/.exec(statsRead ?? '');
        const emptyShown = await page.getByTestId('filler-breakdown-empty').isVisible().catch(() => false);
        const emptyEvidence = emptyShown
            ? await page.getByTestId('filler-breakdown-empty').getAttribute('data-evidence', { timeout: o.readTimeoutMs }).catch(() => null)
            : null;
        return { state: 'read', perWord, headline: headline ? Number(headline[1]) : null, emptyShown, emptyEvidence, stats: statsRead };
    }, o.boundMs);
    if (outcome.kind === 'ok') return outcome.value;
    return outcome.kind === 'timeout' ? { state: 'timeout' } : { state: 'absent' };
}

/** The slice of a Playwright `Page` the review-highlight read needs — stubbable in unit tests. */
export interface ReviewMarksPage {
    getByTestId(id: string): { getByTestId(id: string): { allInnerTexts(): Promise<string[]> }; count(): Promise<number> };
}

/**
 * #37 (nightly audit Dec 23): after Stop, the texts of the highlighted words in the REVIEW transcript (`review-transcript`
 * → `live-filler`, LiveTranscript.tsx), under one outer deadline. null when the review transcript is not exactly one element
 * or the read failed or timed out: unread, never "no highlights". The texts stay in memory; only counts are ever recorded.
 */
export async function readReviewFillerMarks(page: ReviewMarksPage, o: { boundMs: number }): Promise<string[] | null> {
    const outcome = await withDeadline(async (): Promise<string[] | null> => {
        const review = page.getByTestId('review-transcript');
        if ((await review.count().catch(() => 0)) !== 1) return null;
        return review.getByTestId('live-filler').allInnerTexts().then((t) => t, () => null);
    }, o.boundMs);
    return outcome.kind === 'ok' ? outcome.value : null;
}
