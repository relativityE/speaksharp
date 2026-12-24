// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { INTERRUPTED_SHOWN_ROW, type InterruptedItemRead, interruptedItemInPage, interruptedShownVerdict } from '../live/helpers/rwtInterruptedShown';

const ID = 'left-take';
const METRICS = { duration_seconds: 41, total_words: 96, wpm: 140.6, clarity_score: 71, filler_counts: { um: 1 }, pause_metrics: null };
const SENTENCE = '96 words · 141 wpm. It ended before it was saved, so it was recovered only through its last checkpoint, with no transcript. It’s partial and doesn’t count toward Progress, comparisons or coaching.';

/** InterruptedTakeItem and the header, as a fake document. */
const doc = (o: { items?: number; sentence?: string; duration?: string; header?: string | null }) => {
    const span = (t: string) => ({ textContent: t });
    const item = {
        querySelector: (sel: string) => (sel === 'p' ? { textContent: o.sentence ?? SENTENCE } : null),
        querySelectorAll: (sel: string) => (sel === 'span' ? [span('Interrupted'), span('Dec 24, 9:41 AM'), span(o.duration ?? '0:41')] : []),
    };
    return {
        querySelectorAll: (sel: string) => (sel === `[data-testid="interrupted-take-item-${ID}"]` ? Array.from({ length: o.items ?? 1 }, () => item) : []),
        querySelector: (sel: string) => (sel === '[data-testid="progress-header-line"]' && o.header !== null ? { textContent: o.header ?? "You've done 2 sessions since 24 Dec." } : null),
    } as unknown as Pick<Document, 'querySelector' | 'querySelectorAll'>;
};
const read = (o: Parameters<typeof doc>[0] = {}): InterruptedItemRead => interruptedItemInPage(ID, doc(o));

describe('J5.c: the Interrupted item shows its recovered numbers and Progress leaves it out (nightly audit Dec 24, M9)', () => {
    it('names the J5.c row and reads the item in the page (the date is not a length)', () => {
        expect(INTERRUPTED_SHOWN_ROW).toBe('the interrupted take shows its recovered numbers in History and Progress leaves it out');
        expect(read()).toEqual({ items: 1, sentence: SENTENCE, durations: ['0:41'], headerLine: "You've done 2 sessions since 24 Dec." });
    });
    it("PASS on today's History: recovered numbers shown, the header counts the two completed takes", () => {
        expect(interruptedShownVerdict({ read: read(), metrics: METRICS, completedTakes: 2 })).toMatchObject({ status: 'PASS' });
        expect(interruptedShownVerdict({ read: read({ header: 'Your first session is in.' }), metrics: METRICS, completedTakes: 1 }).status).toBe('PASS');
    });
    it('fail-before: a header that counts the interrupted take as a session FAILs', () => {
        expect(interruptedShownVerdict({ read: read({ header: "You've done 3 sessions since 24 Dec." }), metrics: METRICS, completedTakes: 2 }))
            .toMatchObject({ status: 'FAIL', reason: 'interrupted_counted' });
    });
    it.each([
        ['a recovered take of 96 words shown as 97', { sentence: SENTENCE.replace('96 words', '97 words') }, 'numbers_not_recovered'],
        ['the unrounded pace', { sentence: SENTENCE.replace('141 wpm', '140.6 wpm') }, 'numbers_not_recovered'],
        ['another length', { duration: '0:42' }, 'length_not_recovered'],
        ['the item twice', { items: 2 }, 'item_not_once'],
        ['no item', { items: 0 }, 'item_not_once'],
        ['a header that misses a completed take', { header: 'Your first session is in.' }, 'header_count_not_completed'],
        ['no header although completed takes exist', { header: null }, 'header_count_not_completed'],
    ])('FAILs %s', (_n, over, reason) => {
        expect(interruptedShownVerdict({ read: read(over), metrics: METRICS, completedTakes: 2 })).toMatchObject({ status: 'FAIL', reason });
    });
    it('HOLDs on unread evidence', () => {
        expect(interruptedShownVerdict({ read: null, metrics: METRICS, completedTakes: 2 }).reason).toBe('history_unread');
        expect(interruptedShownVerdict({ read: read(), metrics: null, completedTakes: 2 }).reason).toBe('metrics_unread');
        expect(interruptedShownVerdict({ read: read(), metrics: { ...METRICS, wpm: null }, completedTakes: 2 }).reason).toBe('metrics_unread');
        expect(interruptedShownVerdict({ read: read(), metrics: METRICS, completedTakes: null }).reason).toBe('completed_unread');
    });
});
