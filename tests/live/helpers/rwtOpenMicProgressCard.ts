/**
 * Nightly audit Dec 24, M5 (#25/#27/#38; R2 + R11): Open Mic's start screen shows no legacy clarity score and makes no promise of
 * a comparison it will not give. Sam's ruling (Dec 24, Slack): remove the legacy clarity from the Open Mic start, with no
 * replacement score. Pure, plus one self-contained in-page reader. No Playwright import.
 *
 * Product today (v5): the before-state's slot D (components/session/SessionOverhaulView.tsx:1125-1137) always renders
 * ClarityVsLastSessionCard (components/session/ClarityVsLastSessionCard.tsx:41-102), `clarity-vs-last-session`, aria-label
 * "Your progress". With two comparable runs its numeric body (`data-progress-body="numeric"`) shows the legacy clarity move
 * "72% → 78%" (`clarity-vs-last-session-value`), "Clearer than your <date> session." and "Fillers, errors, pace"; otherwise
 * "No comparable run yet." (or "First session — …") over the promise "Comparisons start after your next full session." The PO's
 * progress signals are pace, pause rhythm and filler rate (PO Dec 22 13:38Z), so neither body is the ruled start screen.
 *
 * Wiring: J4.b, on the Open Mic start screen of its next take (after the Retry Save take is saved and reopened, before Start):
 * one page read, no wait.
 */

export const OPEN_MIC_PROGRESS_CARD_ROW = 'the Open Mic start shows no clarity score or unkept comparison';

/** v5's promise (ClarityVsLastSessionCard.tsx:95). A ruled start screen has no score, so this promise can never be kept. */
export const COMPARISON_PROMISE = 'Comparisons start after your next full session.';

export interface ProgressCardRead {
    /** Cards named "Your progress" (`clarity-vs-last-session`, or any region labelled "Your progress"). */
    cards: number;
    /** The one card's text, whitespace-collapsed; null when not exactly one. */
    text: string | null;
    /** The card's `data-progress-body`; null when absent. */
    body: string | null;
}

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake. */
export function progressCardInPage(doc?: Pick<Document, 'querySelectorAll'>): ProgressCardRead {
    const d = doc ?? document;
    const found = new Set<Element>([
        ...Array.from(d.querySelectorAll('[data-testid="clarity-vs-last-session"]')),
        ...Array.from(d.querySelectorAll('[aria-label="Your progress"]')),
    ]);
    const cards = Array.from(found);
    const card = cards.length === 1 ? cards[0] : null;
    return { cards: cards.length, text: card ? (card.textContent ?? '').replace(/\s+/g, ' ').trim() : null,
        body: card ? card.getAttribute('data-progress-body') : null };
}

export type ProgressCardVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `previousFullSave`: this account already has a full saved take before this start screen (null: unknown).
 * HOLD: unread; the promise shown with the previous save unknown. FAIL: two cards; any score (a percentage, the numeric body, or
 * clarity named) on the card; the comparison promise after a full saved take. PASS: no card, or a card with no score and no
 * unkept promise.
 */
export function progressCardVerdict(read: ProgressCardRead | null | undefined, previousFullSave: boolean | null): ProgressCardVerdict {
    if (!read) return { status: 'HOLD', reason: 'start_unread', detail: 'the Open Mic start screen was not read' };
    if (read.cards === 0) return { status: 'PASS', reason: 'no_progress_card', detail: 'the Open Mic start shows no progress score' };
    if (read.cards > 1) return { status: 'FAIL', reason: 'card_twice', detail: 'the Open Mic start shows more than one progress card' };
    const text = read.text ?? '';
    if (read.body === 'numeric' || /\d\s*%/.test(text) || /clarit|clearer|less clear/i.test(text)) {
        return { status: 'FAIL', reason: 'clarity_score_shown', detail: 'the Open Mic start shows the legacy clarity score as progress' };
    }
    if (text.includes(COMPARISON_PROMISE)) {
        if (previousFullSave === null) return { status: 'HOLD', reason: 'previous_save_unknown', detail: 'the comparison promise shows and the earlier save was not read' };
        if (previousFullSave) return { status: 'FAIL', reason: 'promise_not_kept', detail: 'after a full saved take the start still promises a comparison after the next full session' };
    }
    return { status: 'PASS', reason: 'no_score', detail: 'the Open Mic start shows no clarity score and no unkept promise' };
}
