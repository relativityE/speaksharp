/**
 * Nightly audit Dec 24 (M3, R4 "nothing I said is lost or clipped"; #7, #36): the review's transcript card as a person reads it.
 * Pure, plus one self-contained in-page reader. No Playwright import.
 *
 * The after-state transcript card (frontend/src/components/session/TranscriptCard.tsx, `capped` from SessionAfterState.tsx):
 *   `transcript-content`  max-h 280 px with internal scroll while `data-transcript-capped="true"`;
 *   `read-full-transcript` "Read full transcript", offered only when the capped content overflows; pressing it lifts the cap in
 *                          place (`data-transcript-capped="false"`) and the button goes.
 * A DOM text read includes words clipped below the cap, so a digest of it passes even when the cap cannot be lifted. Here, when the
 * card clips, the check presses the control and then requires the cap gone, nothing still overflowing, and the now-visible text
 * (`review-transcript` inside the card) to hold exactly the saved words. When the text fits, no control may be offered.
 */
import { shownTranscriptVerdict } from './rwtSaveRetryAttempts';

/** One read of the card. `content` counts `transcript-content` elements; null fields mean "not present". */
export interface FullTranscriptRead {
    content: number;
    capped: string | null;
    overflows: boolean | null;
    button: number;
    /** The rendered text of `review-transcript` inside the card (innerText), null when absent. */
    text: string | null;
}

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake document. */
export function fullTranscriptInPage(doc?: Pick<Document, 'querySelectorAll'>): FullTranscriptRead {
    const d = doc ?? document;
    const contents = Array.from(d.querySelectorAll('[data-testid="transcript-content"]')) as HTMLElement[];
    const c = contents.length === 1 ? contents[0] : null;
    const review = c ? (c.querySelector('[data-testid="review-transcript"]') as HTMLElement | null) : null;
    return {
        content: contents.length,
        capped: c ? c.getAttribute('data-transcript-capped') : null,
        overflows: c ? c.scrollHeight > c.clientHeight + 1 : null,
        button: d.querySelectorAll('[data-testid="read-full-transcript"]').length,
        text: review ? (review.innerText ?? review.textContent ?? null) : null,
    };
}

export const FULL_TRANSCRIPT_ROW_J4A = 'J4.a: the full transcript opens on the review and holds the saved words';

export type FullTranscriptVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `before`: the card as the review first showed it; `pressed`: whether "Read full transcript" was pressed; `after`: the card after
 * the press settled (or `before` again when nothing needed pressing). `saved`: this owner's saved row for this take.
 *  HOLD: the card or the saved row was not read, the saved transcript is not available, or a needed press was not made.
 *  FAIL: more than one card; the card clips with no way to read the rest; a press that does not lift the cap (or leaves the content
 *        overflowing, or the button shown); a control offered when nothing is clipped; the readable text is not the saved words.
 */
export function fullTranscriptVerdict(o: { before: FullTranscriptRead | null | undefined; pressed: boolean; after: FullTranscriptRead | null | undefined;
    saved: { state: unknown; text: unknown } | null | undefined }): FullTranscriptVerdict {
    const where = 'the review\'s full transcript';
    if (!o.saved) return { status: 'HOLD', reason: 'saved_unread', detail: 'the saved row was not read, so the full transcript cannot be compared' };
    if (!o.before) return { status: 'HOLD', reason: 'card_unread', detail: 'the review\'s transcript card could not be read' };
    if (o.before.content > 1) return { status: 'FAIL', reason: 'several_cards', detail: 'the review shows more than one transcript card' };
    if (o.before.content === 0) {
        const none = shownTranscriptVerdict({ savedState: o.saved.state, savedText: o.saved.text, shown: { surface: null, text: null }, where });
        return { status: none.status, reason: none.reason, detail: none.detail };
    }
    const clipped = o.before.capped === 'true' && o.before.overflows === true;
    let readable: FullTranscriptRead = o.before;
    if (clipped) {
        if (o.before.button === 0) return { status: 'FAIL', reason: 'clipped_without_expand', detail: 'the transcript is cut off at the cap and no "Read full transcript" control is offered' };
        if (!o.pressed) return { status: 'HOLD', reason: 'expand_not_pressed', detail: '"Read full transcript" was not pressed, so the rest of the transcript was not read' };
        if (!o.after) return { status: 'HOLD', reason: 'after_unread', detail: 'the card could not be read after "Read full transcript" was pressed' };
        if (o.after.capped !== 'false' || o.after.overflows !== false || o.after.button !== 0) {
            return { status: 'FAIL', reason: 'expand_did_not_lift_cap', detail: 'pressing "Read full transcript" did not lift the cap: the transcript is still cut off' };
        }
        readable = o.after;
    } else if (o.before.overflows === null) {
        return { status: 'HOLD', reason: 'overflow_unread', detail: 'whether the transcript card clips could not be read' };
    } else if (o.before.button > 0) {
        return { status: 'FAIL', reason: 'expand_offered_without_clip', detail: '"Read full transcript" is offered although nothing is cut off' };
    } else if (o.before.overflows === true) {
        return { status: 'FAIL', reason: 'clipped_uncapped', detail: 'the transcript overflows its card without a cap to lift' };
    }
    const words = shownTranscriptVerdict({ savedState: o.saved.state, savedText: o.saved.text,
        shown: { surface: readable.text === null ? null : 'review-transcript', text: readable.text }, where });
    if (words.status !== 'PASS') return { status: words.status, reason: words.reason, detail: words.detail };
    return clipped
        ? { status: 'PASS', reason: 'expanded_words_equal', detail: '"Read full transcript" lifted the cap and the whole transcript shows exactly the saved words' }
        : { status: 'PASS', reason: 'fits_words_equal', detail: 'the whole transcript fits its card (no control needed) and shows exactly the saved words' };
}
