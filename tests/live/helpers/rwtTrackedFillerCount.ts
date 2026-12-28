/**
 * Nightly audit Dec 24, M13 (#4/#38, #32 class; R3 + R11): the Open Mic start states the fillers the app actually counts. Sam's
 * ruling (Dec 24, Slack): counted fillers are exactly um, uh, ah and you know, matched to the app's exported counted set. Pure, plus
 * one self-contained in-page reader. No Playwright import.
 *
 * Product today (v5, components/session/TrackedFillerWordsCard.tsx:17-28): `tracked-filler-words-count` "Tracking {13 + own} filler
 * words": all thirteen FILLER_WORD_KEYS (config.ts:4-18), though only four are counted (contracts/fillerCounts.ts
 * COUNTED_FILLER_KEYS; config.ts TRUE_FILLER_WORDS) and the other nine are discourse markers (config.ts DISCOURSE_MARKER_WORDS).
 * The expected number is the app's own counted set plus the person's own words (`user_filler_words`, useUserFillerWords.ts:108).
 *
 * v6b2 (this tree, TrackedFillerWordsCard.tsx:18, :30-37): `tracked-filler-words-count` "Filler words tracked: um, uh, ah, you know" (TRUE_FILLER_WORDS,
 * lower-cased, joined by ", "), and only when the person has own words a separate `tracked-own-words` "Your N own word(s) are counted
 * separately"; no total of every listened-for word.
 *
 * Wiring: J4.a, on its first Open Mic start (Products → Open Mic, before the faulted take's Start): one bounded wait for the card
 * (returns at once), one read, and one owner-scoped count of the account's own words. ≤ 1 s. Deterministic: the card renders on
 * every Open Mic start, so v5 always says "Tracking 13 filler words" on J4.a's fresh account and v6b2 always names the four.
 */
import { COUNTED_FILLER_KEYS } from '../../../frontend/src/contracts/fillerCounts';
import { DISCOURSE_MARKER_WORDS } from '../../../frontend/src/config';

export const TRACKED_COUNT_ROW = 'J4.a: the Open Mic start states the counted filler words';

/** v5's form: a number of filler words ("Tracking 13 filler words", TrackedFillerWordsCard.tsx:26-28 at v5). */
export const FILLER_NUMBER_COPY = /(\d+)\s+filler words?\b/i;
/** v6b2's form (TrackedFillerWordsCard.tsx:31): "Filler words tracked: " and the counted words, comma-separated; group 1 is the list. */
export const COUNTED_FILLERS_COPY = /^Filler words tracked: (.+)$/;
/** v6b2's separate own-words line (TrackedFillerWordsCard.tsx:33-37); group 1 is the number. */
export const OWN_WORDS_COPY = /^Your (\d+) own words? (?:is|are) counted separately$/;
/** v6b2 keeps the count line, so an absent line is not a pass. */
export const COUNT_MAY_BE_ABSENT = false;

export interface TrackedCountRead { lines: number; text: string | null; ownLines?: number; ownText?: string | null }

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake. */
export function trackedCountInPage(doc?: Pick<Document, 'querySelectorAll'>): TrackedCountRead {
    const d = doc ?? document;
    const read = (id: string) => { const els = Array.from(d.querySelectorAll(`[data-testid="${id}"]`)); return { n: els.length, text: els.length === 1 ? (els[0].textContent ?? '').replace(/\s+/g, ' ').trim() : null }; };
    const count = read('tracked-filler-words-count');
    const own = read('tracked-own-words');
    return { lines: count.n, text: count.text, ownLines: own.n, ownText: own.text };
}

const display = (key: string) => key.replace(/_/g, ' ').toLowerCase();

export type TrackedCountVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `ownWords`: the account's own filler words (null: unread). HOLD: unread; no line (unless COUNT_MAY_BE_ABSENT); a line with no
 * number and no list; own words not stated when the account has some. FAIL: two lines; a discourse word named as counted; an
 * own-words line that is not the account's; a number other than the counted set plus own words; a listed set other than the
 * counted set. PASS: the counted number, or exactly the counted words listed.
 */
export function trackedCountVerdict(read: TrackedCountRead | null | undefined, ownWords: number | null): TrackedCountVerdict {
    if (!read || ownWords === null) return { status: 'HOLD', reason: 'start_unread', detail: 'the Open Mic start or the account\'s own words were not read' };
    if (read.lines === 0) {
        return COUNT_MAY_BE_ABSENT ? { status: 'PASS', reason: 'no_count_shown', detail: 'the Open Mic start states no filler count' }
            : { status: 'HOLD', reason: 'count_not_shown', detail: 'the Open Mic start showed no filler-word count' };
    }
    if (read.lines > 1) return { status: 'FAIL', reason: 'count_twice', detail: 'the Open Mic start states its filler count more than once' };
    const text = read.text ?? '';
    const named = DISCOURSE_MARKER_WORDS.find((w) => new RegExp(`\\b${w.replace(/\s+/g, '\\s+')}\\b`, 'i').test(text));
    if (named) return { status: 'FAIL', reason: 'discourse_named_as_counted', detail: 'the Open Mic start names a discourse word among the counted fillers' };
    // The own-words line, when shown, must state the account's own words.
    if ((read.ownLines ?? 0) > 1) return { status: 'FAIL', reason: 'own_words_twice', detail: 'the Open Mic start states the own words more than once' };
    const own = read.ownText ? OWN_WORDS_COPY.exec(read.ownText) : null;
    if (read.ownText && (!own || Number(own[1]) !== ownWords)) return { status: 'FAIL', reason: 'own_words_miscounted', detail: 'the Open Mic start\'s own-words line is not the account\'s own words' };
    const n = FILLER_NUMBER_COPY.exec(text);
    if (!n) {
        const listed = COUNTED_FILLERS_COPY.exec(text);
        const words = listed ? listed[1].replace(/\.$/, '').split(/\s*,\s*|\s+and\s+/).map((w) => w.trim().toLowerCase()).filter(Boolean) : null;
        const counted = COUNTED_FILLER_KEYS.map(display);
        if (words && words.length === counted.length && counted.every((w) => words.includes(w))) {
            if (ownWords > 0 && !read.ownText) return { status: 'HOLD', reason: 'own_words_unstated', detail: 'the account has own words and the start does not say how they count' };
            return { status: 'PASS', reason: 'names_counted_fillers', detail: 'the Open Mic start names exactly the fillers the app counts' };
        }
        if (words) return { status: 'FAIL', reason: 'names_other_fillers', detail: 'the Open Mic start names a set other than the fillers the app counts' };
        return { status: 'HOLD', reason: 'count_unread', detail: 'the Open Mic start\'s filler line states no number and names no counted set' };
    }
    const expected = COUNTED_FILLER_KEYS.length + ownWords;
    if (Number(n[1]) !== expected) {
        return { status: 'FAIL', reason: Number(n[1]) > expected ? 'overstates_counted_fillers' : 'understates_counted_fillers',
            detail: `the Open Mic start states ${n[1]} filler words while the app counts ${expected}` };
    }
    return { status: 'PASS', reason: 'states_counted_fillers', detail: 'the Open Mic start states the fillers the app counts' };
}
