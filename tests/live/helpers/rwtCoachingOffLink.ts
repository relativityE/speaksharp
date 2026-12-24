/**
 * Nightly audit Dec 24 (M15, R7 + R8; #33): the one way out of "AI coaching is off" on a Coaching No review works. Pure, plus one
 * self-contained in-page reader. No Playwright import.
 *
 * Product: frontend/src/components/session/AISuggestions.tsx, the off band's `ai-suggestions-privacy-link` "Turn on AI coaching"
 * (saving on) or "Change in Privacy & data" (saving off), href /account#privacy-data. There, components/privacy/
 * PrivacySettingsCard.tsx (`privacy-settings`, `data-status`) shows the two switches (Radix: role switch, aria-checked):
 * `privacy-save-switch` and `privacy-ai-switch`, the AI switch enabled only while saving is on. A person who presses "Turn on AI
 * coaching" must land on that card, see the choice they saved (saving on, coaching off), and be able to turn coaching on. Nothing
 * is pressed on the card.
 */

export const COACHING_OFF_LINK_ROW_J7B = 'the coaching-off link opens Privacy & data showing the saved choice';

export interface PrivacyCardRead {
    path: string | null;
    cards: number;
    status: string | null;
    save: { checked: string | null; disabled: boolean } | null;
    ai: { checked: string | null; disabled: boolean } | null;
}

/** Self-contained (page.evaluate serialises it). `doc`/`loc` are the unit test's fakes. */
export function privacyCardInPage(doc?: Pick<Document, 'querySelector' | 'querySelectorAll'>, loc?: { pathname: string }): PrivacyCardRead {
    const d = doc ?? document;
    const where = loc ?? location;
    const cards = Array.from(d.querySelectorAll('[data-testid="privacy-settings"]'));
    const sw = (id: string) => {
        const el = d.querySelector(`[data-testid="${id}"]`);
        return el ? { checked: el.getAttribute('aria-checked'), disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' } : null;
    };
    return { path: where ? where.pathname : null, cards: cards.length, status: cards.length === 1 ? cards[0].getAttribute('data-status') : null,
        save: sw('privacy-save-switch'), ai: sw('privacy-ai-switch') };
}

/** The card as the page shows it; null when it could not be read. The reader itself is handed over: a wrapper naming it would not exist in the browser. */
export async function readPrivacyCard(page: { evaluate<R>(fn: (doc?: undefined) => R, arg: undefined): Promise<R> }): Promise<PrivacyCardRead | null> {
    return page.evaluate(privacyCardInPage as (doc?: undefined) => PrivacyCardRead, undefined).catch(() => null);
}

export type CoachingOffLinkVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `link`: the off band's link text before the press (null: no link shown); `pressed`: the press happened; `card`: the page after it
 * settled; `saved`: the owner's saved choice (the run's fixed mode, read back before every press of the leg).
 *  HOLD: no saved choice; the press not made for a link that was shown; the card not read.
 *  FAIL: no link on a Coaching No review; the wrong link for the saved choice; the press lands elsewhere; the card missing, twice or
 *        still loading; a switch not showing the saved choice; the AI switch unusable while saving is on.
 */
export function coachingOffLinkVerdict(o: { link: string | null; pressed: boolean; card: PrivacyCardRead | null | undefined;
    saved: { transcriptSave: boolean; aiCoaching: boolean } | null }): CoachingOffLinkVerdict {
    if (!o.saved) return { status: 'HOLD', reason: 'choice_unread', detail: 'the saved privacy choice was not read' };
    if (o.saved.aiCoaching) return { status: 'HOLD', reason: 'coaching_on', detail: 'coaching is on for this account, so no off link applies' };
    const want = o.saved.transcriptSave ? 'Turn on AI coaching' : 'Change in Privacy & data';
    if (o.link === null) return { status: 'FAIL', reason: 'link_missing', detail: 'the "AI coaching is off" review offers no way to change it' };
    if (o.link !== want) return { status: 'FAIL', reason: 'link_wrong_for_choice', detail: `the off band's link does not match the saved choice (expected "${want}")` };
    if (!o.pressed) return { status: 'HOLD', reason: 'link_not_pressed', detail: 'the link was not pressed' };
    if (!o.card) return { status: 'HOLD', reason: 'card_unread', detail: 'the page after the press could not be read' };
    if (o.card.path !== '/account') return { status: 'FAIL', reason: 'landed_elsewhere', detail: 'the link did not open Account' };
    if (o.card.cards !== 1) return { status: 'FAIL', reason: 'card_not_once', detail: `Account shows ${o.card.cards} Privacy & data card(s)` };
    if (o.card.status === 'loading' || o.card.status === 'signed_out' || o.card.status === 'unavailable') {
        return { status: 'FAIL', reason: 'card_not_settled', detail: `Privacy & data did not show the saved choice (${o.card.status})` };
    }
    const on = (s: PrivacyCardRead['save']) => s?.checked === 'true';
    if (!o.card.save || !o.card.ai) return { status: 'FAIL', reason: 'switch_missing', detail: 'a Privacy & data switch is missing' };
    if (on(o.card.save) !== o.saved.transcriptSave || on(o.card.ai) !== o.saved.aiCoaching) {
        return { status: 'FAIL', reason: 'switch_not_saved_choice', detail: 'Privacy & data shows another choice than the one saved' };
    }
    if (o.saved.transcriptSave && o.card.ai.disabled) return { status: 'FAIL', reason: 'ai_switch_unusable', detail: '"Turn on AI coaching" leads to an AI switch that cannot be turned on' };
    return { status: 'PASS', reason: 'link_opens_saved_choice', detail: 'the off band\'s link opened Privacy & data showing the saved choice, with AI coaching ready to turn on' };
}
