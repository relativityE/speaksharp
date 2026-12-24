/**
 * Nightly audit Dec 23, P1 (PM: "replace vacuous row with actual coaching integrity/no truncation and hard ceiling; do not fail
 * soft length target"). The J3 row `Focus coaching length` was always PASS (rwtJourney.ts). It now proves the coaching the person
 * sees is the coaching that was saved, whole:
 *  - each visible phrase equals the saved phrase (whitespace aside), and is not a cut-short prefix of it or an ellipsis;
 *  - neither phrase's box clips its text (overflow with hidden/clip, a line clamp, or an ellipsis overflow);
 *  - each saved phrase is within the server's hard character ceiling (the provider schema's maxLength, the number the Edge
 *    function enforces: backend/supabase/functions/get-ai-suggestions/index.test.ts "#1258: the character ceiling is exact —
 *    240 is served, 241 is refused (over_character_ceiling)").
 * The 8–10 word target is a SOFT target (PO 2026-10-02, the same server test file's "#1258: LENGTH IS A SOFT TARGET"): its word
 * counts are evidence only and never decide the row.
 *
 * Pure: no browser import. `readCoachingClipInPage` runs in the page (serialized by `locator.evaluate`) and is self-contained.
 * Fail closed: a contradiction is FAIL; an unread clip measurement is HOLD; PASS only when every part is proved.
 */
export type IntegrityVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

export const FOCUS_COACHING_INTEGRITY_ROW = 'Focus coaching length';

/** Per phrase: true when its box clips its text, false when it shows it whole, null when the node was absent or unread. */
export interface CoachingClipRead { well: boolean | null; next: boolean | null }

export interface CoachingIntegrityObservation {
    /** The visible phrases, trimmed (`readCoachingPhrase`). `next` is the AI's own step: '' under #2300, which never shows it. */
    shownWell: string;
    shownNext: string;
    /** #2187: the take's saved next action is shown in place of the AI's step, so only "What went well" is on screen. */
    actionShown: boolean;
    savedWell: string;
    savedNext: string;
    /**
     * #2302 (rwtShownNext expectedLiveFocusWell / focusMeaningReview strengthFor): what "What went well" must show on a Focus
     * take — the coach's saved sentence only when every point was fully made, otherwise the take's own results line. Absent =
     * the saved sentence (Open Mic, pre-#2302 callers). null = the take's results were not read (HOLD). The ceiling is still
     * judged on the SAVED pair: the server serves the saved sentence whether or not the review shows it.
     */
    expectedWell?: string | null;
    clip: CoachingClipRead | null;
    ceiling: { what_worked: number; what_to_try_next: number };
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const ELLIPSIS = /(?:\u2026|\.\.\.)$/;

function phraseFault(shown: string, saved: string): 'visible_truncated' | 'visible_differs' | null {
    const a = norm(shown), b = norm(saved);
    if (a === b) return null;
    const stem = a.replace(ELLIPSIS, '').trimEnd();
    if (a !== '' && (b.startsWith(stem) || ELLIPSIS.test(a))) return 'visible_truncated';
    return 'visible_differs';
}

export function focusCoachingIntegrityVerdict(o: CoachingIntegrityObservation): IntegrityVerdict {
    if (o.savedWell.trim() === '' || o.savedNext.trim() === '') return { status: 'FAIL', reason: 'saved_pair_missing' };
    // The hard ceiling is the server's: a saved phrase over it was served against the contract.
    if (o.savedWell.length > o.ceiling.what_worked || o.savedNext.length > o.ceiling.what_to_try_next) return { status: 'FAIL', reason: 'over_server_ceiling' };
    if (o.shownWell.trim() === '') return { status: 'FAIL', reason: 'visible_missing' };
    if (o.expectedWell === null) return { status: 'HOLD', reason: 'expected_unread' };
    const well = phraseFault(o.shownWell, o.expectedWell ?? o.savedWell);
    if (well) return { status: 'FAIL', reason: well };
    // #2300 (one next step, PO 2026-12-23 #40): the AI's own step (`review-try-next`) is never on screen. The review shows the
    // take's saved action or "No measured next step"; that contract, and an AI step that shows anyway, are judged by #2300's own
    // shown-next rows (rwtShownNext.ts classifyShownNext → conflict). Here a shown AI step is still judged whole if one appears.
    const nextShown = !o.actionShown && o.shownNext.trim() !== '';
    if (nextShown) {
        const next = phraseFault(o.shownNext, o.savedNext);
        if (next) return { status: 'FAIL', reason: next };
    }
    if (o.clip === null || o.clip.well === null || (nextShown && o.clip.next === null)) return { status: 'HOLD', reason: 'clip_unread' };
    if (o.clip.well || (nextShown && o.clip.next)) return { status: 'FAIL', reason: 'visible_clipped' };
    return { status: 'PASS', reason: 'served_whole' };
}

/**
 * Runs IN the page on the coaching card (`ai-suggestions-card`): for each review phrase node, whether it or an ancestor inside
 * the card clips its text. Self-contained (serialized). A missing node is null.
 */
export function readCoachingClipInPage(card: Element): CoachingClipRead {
    const clips = (el: HTMLElement): boolean => {
        for (let n: HTMLElement | null = el; n && n !== card.parentElement; n = n.parentElement) {
            const cs = getComputedStyle(n);
            const lineClamp = (cs as unknown as Record<string, string>).webkitLineClamp ?? (cs as unknown as Record<string, string>).lineClamp ?? 'none';
            if (lineClamp && lineClamp !== 'none' && lineClamp !== '0' && n.scrollHeight > n.clientHeight + 1) return true;
            const hides = (v: string) => v === 'hidden' || v === 'clip';
            if ((hides(cs.overflowY) || hides(cs.overflow)) && n.scrollHeight > n.clientHeight + 1) return true;
            if ((hides(cs.overflowX) || hides(cs.overflow) || cs.textOverflow === 'ellipsis') && n.scrollWidth > n.clientWidth + 1) return true;
            if (n === card) break;
        }
        return false;
    };
    const one = (id: string): boolean | null => {
        const el = card.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        return el ? clips(el) : null;
    };
    return { well: one('review-what-went-well'), next: one('review-try-next') };
}
