/**
 * Nightly audit Dec 24 (M9, R1 + R5; #8 and the PO's J5.c rule "they don't count toward Progress, comparisons, or coaching"): the
 * left take's Interrupted item in History shows the numbers it was recovered with, and the Progress header that History sits under
 * leaves it out. Pure, plus one self-contained in-page reader. No Playwright import.
 *
 * Product: frontend/src/components/analytics/InterruptedTakes.tsx InterruptedTakeItem renders, from the row's `interrupted_metrics`
 * (lib/storage.ts getInterruptedTakes): m:ss = mmss(duration_seconds), and "<plural(total_words)> · <Math.round(wpm)> wpm. …".
 * The header (analytics/ProgressHeader.tsx) counts the History list, which holds only completed (or legacy null-status) takes:
 * the same rows as the product's completed-only read the leg already makes.
 */

export const INTERRUPTED_SHOWN_ROW = 'the interrupted take shows its recovered numbers in History and Progress leaves it out';

export interface InterruptedItemRead {
    items: number;
    /** The item's sentence (its <p>), and the item's spans that read as m:ss. */
    sentence: string | null;
    durations: string[];
    /** The Progress header's count line above the list, null when not shown. */
    headerLine: string | null;
}

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake. */
export function interruptedItemInPage(id: string, doc?: Pick<Document, 'querySelector' | 'querySelectorAll'>): InterruptedItemRead {
    const d = doc ?? document;
    const items = Array.from(d.querySelectorAll(`[data-testid="interrupted-take-item-${id}"]`));
    const item = items.length === 1 ? items[0] : null;
    const p = item ? item.querySelector('p') : null;
    const durations = item ? Array.from(item.querySelectorAll('span')).map((s) => (s.textContent ?? '').trim()).filter((t) => /^\d+:\d{2}$/.test(t)) : [];
    const header = d.querySelector('[data-testid="progress-header-line"]');
    return { items: items.length, sentence: p ? (p.textContent ?? '').replace(/\s+/g, ' ').trim() : null, durations,
        headerLine: header ? (header.textContent ?? '').replace(/\s+/g, ' ').trim() : null };
}

const mmss = (seconds: number): string => { const s = Math.max(0, Math.round(seconds)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export type InterruptedShownVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `metrics`: the left take's saved `interrupted_metrics` (service role); `completedTakes`: the account's completed-only take count
 * read at the end of the journey (null when unread).
 *  HOLD: History not read, the recovered numbers or the completed count not read.
 *  FAIL: not exactly one item; its words, pace or length not the recovered ones; a header that counts other than the completed
 *        takes (an interrupted take counted as a session), or no header although completed takes exist.
 */
export function interruptedShownVerdict(o: { read: InterruptedItemRead | null | undefined; metrics: unknown; completedTakes: number | null }): InterruptedShownVerdict {
    if (!o.read) return { status: 'HOLD', reason: 'history_unread', detail: 'History was not read after the recovery' };
    const m = o.metrics as Record<string, unknown> | null | undefined;
    if (!m || typeof m !== 'object' || !finite(m.duration_seconds) || !finite(m.total_words) || !finite(m.wpm)) {
        return { status: 'HOLD', reason: 'metrics_unread', detail: "the left take's recovered numbers were not read" };
    }
    if (o.read.items !== 1) return { status: 'FAIL', reason: 'item_not_once', detail: `the left take shows ${o.read.items} Interrupted item(s), not one` };
    const words = `${m.total_words} ${m.total_words === 1 ? 'word' : 'words'}`;
    if (!o.read.sentence || !o.read.sentence.startsWith(`${words} · ${Math.round(m.wpm)} wpm.`)) {
        return { status: 'FAIL', reason: 'numbers_not_recovered', detail: 'the Interrupted item does not show the words and pace the take was recovered with' };
    }
    if (o.read.durations.length !== 1 || o.read.durations[0] !== mmss(m.duration_seconds)) {
        return { status: 'FAIL', reason: 'length_not_recovered', detail: 'the Interrupted item does not show the length the take was recovered with' };
    }
    if (o.completedTakes === null) return { status: 'HOLD', reason: 'completed_unread', detail: "the account's completed takes were not read" };
    const line = o.read.headerLine;
    const counted = line === null ? 0 : line === 'Your first session is in.' ? 1 : Number(/^You've done (\d+) sessions since \S.*\.$/.exec(line)?.[1] ?? NaN);
    if (!Number.isSafeInteger(counted)) return { status: 'FAIL', reason: 'header_unreadable', detail: 'the Progress header line is not the product\'s count sentence' };
    if (counted !== o.completedTakes) {
        return { status: 'FAIL', reason: counted > o.completedTakes ? 'interrupted_counted' : 'header_count_not_completed',
            detail: `the Progress header counts ${counted} session(s); the account has ${o.completedTakes} completed take(s)` };
    }
    return { status: 'PASS', reason: 'recovered_numbers_shown_and_excluded',
        detail: 'the Interrupted item shows the recovered words, pace and length, and the Progress header counts only the completed takes' };
}
