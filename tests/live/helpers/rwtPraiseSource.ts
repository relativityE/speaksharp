/**
 * Nightly audit Dec 24 (#23, R5 "the app never claims what it didn't do"): the "What went well" card's "AI coaching" label appears
 * exactly when the text under it is the take's saved AI coaching. Pure, plus one self-contained in-page reader. No Playwright import.
 * The colour half of #23 stays a component test (components/review/__tests__/PracticeLoopReviewPair.test.tsx).
 *
 * Product (frontend/src/components/review/PracticeLoopReviewPair.tsx): `review-what-went-well-card` holds `review-what-went-well`
 * and, only when its source is 'ai', `review-what-went-well-source` "AI coaching". Open Mic (AISuggestions.tsx shownStrength,
 * analytics/SavedPracticeLoopReview.tsx strength) always shows the saved AI `what_worked` with source 'ai'; a Focus Points take
 * shows the AI sentence (source 'ai') only when its own meaning check found every point (services/review/focusMeaningReview.ts
 * strengthFor), else the app's line with no label. Wiring: J1.a's review and reopened detail (Elon's spec; prepared hunk).
 */

export const PRAISE_SOURCE_ROW = '"What went well" is labelled AI coaching only for AI text';

export interface PraiseRead { cards: number; labels: number; labelText: string | null; text: string | null }

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake. */
export function praiseInPage(doc?: Pick<Document, 'querySelectorAll'>): PraiseRead {
    const d = doc ?? document;
    const cards = Array.from(d.querySelectorAll('[data-testid="review-what-went-well-card"]'));
    const card = cards.length === 1 ? cards[0] : null;
    const labels = card ? Array.from(card.querySelectorAll('[data-testid="review-what-went-well-source"]')) : [];
    const text = card ? card.querySelector('[data-testid="review-what-went-well"]') : null;
    return { cards: cards.length, labels: labels.length, labelText: labels.length === 1 ? (labels[0].textContent ?? '').trim() : null,
        text: text ? (text.textContent ?? '').replace(/\s+/g, ' ').trim() : null };
}

export type PraiseVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const norm = (t: unknown) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : '');

/**
 * `savedAiWell`: the take's saved, validated AI "what went well" (null: none saved; undefined: not read). `aiExpected`: whether this
 * surface shows the AI sentence (Open Mic: true whenever one is saved; Focus: only when all points were found live).
 *  HOLD: page or saved coaching unread. FAIL: a label on app text, no label on the saved AI text, a label without its card, text
 *  under the label that is not the saved AI sentence, two cards or two labels.
 */
export function praiseSourceVerdict(o: { read: PraiseRead | null | undefined; savedAiWell: string | null | undefined; aiExpected: boolean }): PraiseVerdict {
    if (!o.read) return { status: 'HOLD', reason: 'review_unread', detail: 'the review could not be read' };
    if (o.savedAiWell === undefined) return { status: 'HOLD', reason: 'saved_unread', detail: 'the saved coaching was not read' };
    if (o.read.cards > 1 || o.read.labels > 1) return { status: 'FAIL', reason: 'duplicated', detail: '"What went well" or its label is shown more than once' };
    const ai = o.aiExpected && norm(o.savedAiWell) !== '';
    if (o.read.cards === 0) {
        return ai ? { status: 'FAIL', reason: 'ai_card_missing', detail: 'the saved AI coaching\'s "What went well" is not shown' }
            : { status: 'PASS', reason: 'no_card_no_label', detail: 'no "What went well" card, so no AI label is claimed' };
    }
    if (!ai) {
        return o.read.labels === 0 ? { status: 'PASS', reason: 'app_text_unlabelled', detail: '"What went well" shows app text with no AI label' }
            : { status: 'FAIL', reason: 'app_text_labelled_ai', detail: '"What went well" shows text that is not saved AI coaching under an "AI coaching" label' };
    }
    if (o.read.labels !== 1 || o.read.labelText !== 'AI coaching') return { status: 'FAIL', reason: 'ai_text_unlabelled', detail: 'the saved AI coaching is shown without its "AI coaching" label' };
    if (norm(o.read.text) !== norm(o.savedAiWell)) return { status: 'FAIL', reason: 'labelled_text_not_saved', detail: 'the text under the "AI coaching" label is not the saved AI coaching' };
    return { status: 'PASS', reason: 'ai_text_labelled', detail: '"What went well" shows the saved AI coaching under its "AI coaching" label' };
}
