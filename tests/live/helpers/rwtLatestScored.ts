/**
 * PO human test 2026-12-27: Progress lost the score ("--") as soon as the newest take was too short to have one. J1.d, last: one
 * more take, long enough to save and too short to score, then the Progress card. Pure verdict and an in-page read.
 */
export const LATEST_SCORED_ROW = 'progress-keeps-latest-score-after-short-take';
/** Saved (over 5 s), never scored (under 30 s), and longer than the fixture's 15.1 s silence, so some speech is always heard. */
export const SHORT_TAKE_MS = 20_000;

/** `takeId`: the saved session whose score the card shows, as the page states it. Two takes can share a score, never an id. */
export interface LatestScoredCard { score: string | null; note: string | null; takeId: string | null }

/** Self-contained (page.evaluate serialises it). null: the card is not on the page. */
export function readLatestScoredInPage(_arg?: unknown, doc?: Pick<Document, 'querySelector'>): LatestScoredCard | null {
    const d = doc ?? document;
    const text = (id: string) => (d.querySelector(`[data-testid="${id}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!d.querySelector('[data-testid="stat-card-session_improvement"]')) return null;
    const score = /^(\d+) ?\/ ?(\d+)$/.exec(text('stat-card-session_improvement-interpretation'));
    const takeId = d.querySelector('[data-testid="session-improvement-scored-take"]')?.getAttribute('data-session-id') || null;
    return { takeId, score: score ? `${score[1]} / ${score[2]}` : null, note: /Score from .+$/.exec(text('stat-card-session_improvement-detail'))?.[0] ?? null };
}

export interface LatestScoredInput { signedIn?: boolean; saved: boolean; want: string | null; wantTake: string | null; card: LatestScoredCard | null }

/** The leg before this ends signed out (nightly 52581830652), so: sign in again, record the short take, then read Progress. */
export async function latestScoredAfterShortTake(o: { signIn: () => Promise<void>; recordShort: () => Promise<string | null>; readCard: () => Promise<LatestScoredCard | null>;
    want: string | null; wantTake: string | null }): Promise<LatestScoredInput> {
    const { want, wantTake } = o;
    try { await o.signIn(); } catch { return { signedIn: false, saved: false, want, wantTake, card: null }; }
    const saved = (await o.recordShort()) !== null;
    return { signedIn: true, saved, want, wantTake, card: saved ? await o.readCard() : null };
}

/** `want`, `wantTake`: the score the last full take showed when it was recorded, and that take's saved id. `card`: null when Progress was not read. */
export function latestScoredVerdict(o: LatestScoredInput | null | undefined): { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string } {
    if (o?.signedIn === false) return { status: 'HOLD', reason: 'not_signed_in_again', detail: 'the sign-in before the short take did not complete, so it was not recorded' };
    if (!o?.saved) return { status: 'HOLD', reason: 'short_take_not_saved', detail: 'the short take after the scored one did not save, so Progress had nothing new to handle' };
    if (!o.want || !o.wantTake) return { status: 'HOLD', reason: 'no_earlier_score', detail: 'the last full take showed no score to compare with' };
    if (!o.card) return { status: 'HOLD', reason: 'card_unread', detail: 'the Session improvement card was not read on Progress' };
    if (!o.card.score) return { status: 'FAIL', reason: 'score_lost', detail: 'after a take too short to score, Progress shows no score although an earlier session has one' };
    if (o.card.takeId !== o.wantTake) return { status: 'FAIL', reason: 'score_of_another_take', detail: 'Progress shows the score of a session that is not the latest scored one' };
    if (o.card.score !== o.want) return { status: 'FAIL', reason: 'score_differs', detail: 'Progress shows another score than the latest scored session showed when it was recorded' };
    if (!/^Score from .+\. Your newest session has no score: .+\.$/.test(o.card.note ?? '')) return { status: 'FAIL', reason: 'no_reason_shown', detail: 'Progress does not say whose score it is and why the newest session has none' };
    return { status: 'PASS', reason: 'latest_score_kept', detail: 'after a take too short to score, Progress keeps the latest scored session\'s score and says why the newest one has none' };
}
