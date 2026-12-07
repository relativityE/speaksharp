import type { Page } from '@playwright/test';
import type { CoachingSuggestionPair } from './coachingGenerationTap';
import { readBoundFocusReviewPairInPage } from './rwtCoachingCollector';
import { loadedReviewSessionId } from './rwtJ1dJourney';

/**
 * #2055 ONE APP INSTANCE PER USER — the journey reads every saved review in its ONE page.
 * A second tab of the same browser is refused by the product's tab lock ("already open in another tab") and a second
 * context would be a second instance, so neither may ever stand in for this page (J3.b 12-07 HOLDs: six rows read a
 * refused tab). The read is bound to the take's EXACT card: in place when this page already shows that card on its
 * canonical route, otherwise after opening that route and proving the loaded card carries that id. Another take's card
 * is never read (null: the caller HOLDs). The caller restores nothing: each later step opens its own route first.
 */
export async function readBoundReviewPairOnPage(page: Page, sessionId: string,
    o: { loadMs?: number; pairMs?: number; pollMs?: number; now?: () => number } = {}): Promise<CoachingSuggestionPair | null> {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
    const route = `/progress/${sessionId}`;
    const now = o.now ?? Date.now;
    const pollMs = o.pollMs ?? 250;
    const here = (): string => { try { return new URL(page.url()).pathname; } catch { return ''; } };
    const read = (): Promise<CoachingSuggestionPair | null> => page.evaluate(readBoundFocusReviewPairInPage, sessionId).catch(() => null);
    if (here() === route) {
        const inPlace = await read();
        if (inPlace) return inPlace;
    }
    if (!(await page.goto(route).then(() => true, () => false)) || here() !== route) return null;
    if (await loadedReviewSessionId(page, o.loadMs ?? 45_000, now) !== sessionId) return null; // the wrong card is never read
    const deadline = now() + (o.pairMs ?? 30_000);
    for (;;) {
        const pair = await read();
        if (pair || now() >= deadline) return pair;
        await page.waitForTimeout(pollMs);
    }
}
