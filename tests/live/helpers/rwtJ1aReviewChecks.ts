/**
 * Nightly audit Dec 23 — J1.a/J1.b review checks that compare what the person is shown with the take's SAVED row, as pure
 * rules (the spec reads the page and the row; these decide). Each returns a closed verdict and content-free evidence.
 *
 *  - #8  after-stats word count: the review's "N words" equals saved `sessions.total_words`;
 *  - #37 review filler highlights: after Stop, the highlighted words in the review transcript, per key, equal the saved
 *        `filler_counts` for the four counted keys um, uh, ah and you_know (#38, #2300: "you know" is a counted filler and the
 *        review highlights the phrase as ONE mark, highlightUtils.ts matching longest phrases first);
 *  - #5  coachable filler headline: a numeric headline is required whenever the saved coachable count is > 0 (the caller passes
 *        the saved counted-filler total; which keys count — um/uh/ah on main, plus "you know" under #38 — is PR-A's, not this
 *        rule's, so nothing here special-cases "you know"); an empty state
 *        (any `data-evidence`) shown for a take with saved fillers is an unverified zero and FAILs; a 0 headline is never a claim
 *        the product may make (fillerEvidence.ts: a zero is unobservable, never verified);
 *  - #40 next-step rules: no shown or saved next step is filler advice (the Edge prompt's own rule, rwtCoachingEvidence.ts
 *        FILLER_LOWER_BOUND_RULE: "never make filler words the next step"), and a pace step never contradicts the take's saved
 *        pace action (SLOW_DOWN never says speed up; SPEED_UP never says slow down; MAINTAIN says neither).
 *
 * Nothing here returns or logs page or transcript text.
 */
import { REFERENCE_VARIANTS } from './rwtFillerReference';

export type CheckVerdict = { verdict: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string; evidence: Record<string, unknown> };

export const REVIEW_WORD_COUNT_ROW = 'review word count matches saved';
export const REVIEW_HIGHLIGHT_ROW = 'live filler highlighting';
export const HIGHLIGHT_KEYS = ['um', 'uh', 'ah', 'you_know'] as const;
type HighlightKey = (typeof HIGHLIGHT_KEYS)[number];

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** The "N words" part of the review's after-stats line ("5 fillers · 142 words"); null when it shows none. */
export function afterStatsWordCount(stats: string | null | undefined): number | null {
    if (typeof stats !== 'string') return null;
    const m = /(\d[\d,]*)\s+words?\b/i.exec(stats);
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, ''));
    return Number.isInteger(n) ? n : null;
}

/** #8: the word count the review shows equals the saved total. Unread stats or an unreadable saved total is HOLD. */
export function afterStatsWordsVerdict(o: { stats: string | null; savedTotalWords: unknown }): CheckVerdict {
    const shown = afterStatsWordCount(o.stats);
    const saved = isCount(o.savedTotalWords) ? o.savedTotalWords : null;
    const evidence = { shownWords: shown, savedTotalWords: saved, statsRead: o.stats !== null };
    if (o.stats === null) return { verdict: 'HOLD', reason: 'stats-unread', detail: 'the review\'s after-stats line was not read', evidence };
    if (saved === null) return { verdict: 'HOLD', reason: 'saved-total-unreadable', detail: 'the saved total_words is missing or not a count', evidence };
    if (shown === null) return { verdict: 'FAIL', reason: 'word-count-not-shown', detail: 'the review shows no word count for a take that saved one', evidence };
    if (shown !== saved) return { verdict: 'FAIL', reason: 'word-count-differs', detail: 'the review\'s word count differs from the saved total_words', evidence };
    return { verdict: 'PASS', reason: 'word-count-matches', detail: 'the review\'s word count equals the saved total_words', evidence };
}

// Mark texts and variants are compared letters-only, so "You know," and "you know" (and "y'know") are one key.
const letters = (t: string) => t.toLowerCase().replace(/[^a-z]/g, '');
const VARIANT_KEY = new Map<string, HighlightKey>(
    HIGHLIGHT_KEYS.flatMap((k) => REFERENCE_VARIANTS[k].map((v) => [letters(v), k] as [string, HighlightKey])),
);

/** Per-key counts of the review transcript's highlighted words (mark texts); anything not a counted filler counts under `other`. */
export function reviewHighlightCounts(texts: readonly string[]): Record<HighlightKey | 'other', number> {
    const out: Record<HighlightKey | 'other', number> = { um: 0, uh: 0, ah: 0, you_know: 0, other: 0 };
    for (const t of texts) {
        const key = VARIANT_KEY.get(letters(t));
        out[key ?? 'other'] += 1;
    }
    return out;
}

/** A saved filler map's per-key counts, or null when it is not a map of counts (missing/malformed is unavailable, never zero). */
export function savedKeyCounts(raw: unknown): Record<string, number> | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (!isCount(v)) return null;
        out[k] = v;
    }
    return out;
}

/** #37: after Stop, the review's highlights per key equal the saved counts for um, uh, ah and you_know. */
export function reviewHighlightsVerdict(o: { marks: readonly string[] | null; savedFillerCounts: unknown; duringTakeMarks: number | null }): CheckVerdict {
    const saved = savedKeyCounts(o.savedFillerCounts);
    const shown = o.marks === null ? null : reviewHighlightCounts(o.marks);
    const evidence: Record<string, unknown> = { duringTakeMarks: o.duringTakeMarks };
    for (const k of HIGHLIGHT_KEYS) { evidence[`${k}Highlighted`] = shown ? shown[k] : null; evidence[`${k}Saved`] = saved ? saved[k] ?? 0 : null; }
    if (shown === null) return { verdict: 'HOLD', reason: 'review-highlights-unread', detail: 'the review transcript\'s highlights were not read after Stop', evidence };
    if (saved === null) return { verdict: 'HOLD', reason: 'saved-counts-unreadable', detail: 'the saved filler_counts is missing or malformed', evidence };
    const differ = HIGHLIGHT_KEYS.filter((k) => shown[k] !== (saved[k] ?? 0));
    if (differ.length > 0) {
        return { verdict: 'FAIL', reason: 'highlights-differ-from-saved', detail: `the review highlights ${differ.join(', ')} a different number of times than saved`, evidence };
    }
    return { verdict: 'PASS', reason: 'highlights-match-saved', detail: 'after Stop, the review highlights um, uh, ah and "you know" exactly as many times as saved', evidence };
}

/**
 * #5: the coachable headline. `read` is null when the breakdown was not read (absent or timed out): the existing row FAILs that.
 * `headline` is only the after-stats number ("N fillers"), never derived from the empty state. `countRan`: the saved map holds its own
 * number for every counted word, so a saved 0 is a best-effort zero the review must show; without it no zero may be shown.
 */
export function fillerHeadlineVerdict(o: {
    read: { headline: number | null; emptyShown: boolean; emptyEvidence: string | null } | null;
    coachable: number;
    countRan: boolean;
}): CheckVerdict {
    const r = o.read;
    const evidence = { headline: r?.headline ?? null, emptyShown: r?.emptyShown ?? null, emptyEvidence: r?.emptyEvidence ?? null, coachable: o.coachable, countRan: o.countRan };
    if (!r) return { verdict: 'FAIL', reason: 'breakdown-not-read', detail: 'the filler breakdown was not shown after Stop', evidence };
    if (o.coachable > 0) {
        if (r.emptyShown) {
            return { verdict: 'FAIL', reason: 'unverified-zero-shown', detail: 'the review shows an empty filler state for a take that saved fillers (an unverified zero)', evidence };
        }
        if (r.headline === null) return { verdict: 'FAIL', reason: 'headline-missing', detail: 'the review shows no numeric filler headline for a take that saved fillers', evidence };
        if (r.headline === o.coachable) return { verdict: 'PASS', reason: 'headline-matches', detail: 'the headline equals the saved counted-filler total', evidence };
        return { verdict: 'FAIL', reason: 'headline-differs', detail: 'the headline differs from the saved counted-filler total', evidence };
    }
    if (!r.emptyShown) return { verdict: 'FAIL', reason: 'empty-state-missing', detail: 'the review does not show its empty filler state for a take with no counted filler', evidence };
    if (o.countRan) {
        if (r.headline !== 0 || r.emptyEvidence !== 'zero_detected') {
            return { verdict: 'FAIL', reason: 'zero-not-shown', detail: 'the count ran and found none, but the review does not show 0 detected (best effort)', evidence };
        }
        return { verdict: 'PASS', reason: 'zero-detected-shown', detail: 'the count ran and found none, and the review shows 0 detected (best effort)', evidence };
    }
    if (r.headline !== null || r.emptyEvidence === 'zero_detected') {
        return { verdict: 'FAIL', reason: 'zero-claimed', detail: 'the review claims a zero for a take whose saved map shows no count ran', evidence };
    }
    return { verdict: 'PASS', reason: 'zero-withheld', detail: 'no coachable filler was saved and the review withholds a zero claim', evidence };
}

/** The Edge prompt's own rule: fillers are never the next step (FILLER_ADVICE in rwtCoachingConsistency.ts, copied, not imported). */
const FILLER_STEP = /\b(filler(s| words?)?|ums?|uhs?|u+m+|u+h+)\b/i;
const SPEED_UP_STEP = /\b(speed\s+(?:it\s+)?up|pick\s+up\s+(?:the\s+|your\s+)?pace|quicken|increase\s+(?:the\s+|your\s+)?pace|(?:speak|talk|go|read)\s+(?:a\s+(?:bit|little)\s+)?(?:faster|quicker|more\s+quickly))\b/i;
const SLOW_DOWN_STEP = /\b(slow\s+(?:it\s+|yourself\s+)?down|slow\s+your\b|reduce\s+(?:the\s+|your\s+)?pace|ease\s+off|(?:speak|talk|go|read)\s+(?:a\s+(?:bit|little)\s+)?(?:slower|more\s+slowly))\b/i;
const NEGATED = /\b(?:don'?t|do\s+not|no\s+need\s+to|never|not|without|avoid(?:ing)?)\s+(?:\S+\s+){0,2}$/i;

/** Whether a step tells the speaker to change pace in a direction, ignoring a negated form ("no need to slow down"). */
export function paceDirectionOf(step: string): { speedUp: boolean; slowDown: boolean } {
    const says = (re: RegExp) => {
        const g = new RegExp(re.source, 'gi');
        for (let m = g.exec(step); m; m = g.exec(step)) if (!NEGATED.test(step.slice(Math.max(0, m.index - 40), m.index))) return true;
        return false;
    };
    return { speedUp: says(SPEED_UP_STEP), slowDown: says(SLOW_DOWN_STEP) };
}

/**
 * #40: one take's next steps (shown and saved; blanks ignored) against its saved pace action. `paceRequired` is true where the
 * leg's proof depends on the pace rule (J1.b's B and C): there an unread or unscored action is HOLD; elsewhere (A) the filler
 * rule alone decides and an unread action skips the pace part.
 */
export function nextStepRuleVerdict(o: { take: string; steps: readonly string[]; actionCode: string | null; paceRequired: boolean }): CheckVerdict {
    const steps = o.steps.map((s) => s.trim()).filter((s) => s !== '');
    const evidence = { take: o.take, stepsChecked: steps.length, actionCode: o.actionCode };
    if (steps.length === 0) return { verdict: 'HOLD', reason: 'no-next-step', detail: `take ${o.take} has no next step to check`, evidence };
    if (steps.some((s) => FILLER_STEP.test(s))) {
        return { verdict: 'FAIL', reason: 'filler-next-step', detail: `take ${o.take}'s next step is filler advice, which the coaching rule forbids`, evidence };
    }
    const dir = steps.map(paceDirectionOf);
    const speedUp = dir.some((d) => d.speedUp);
    const slowDown = dir.some((d) => d.slowDown);
    const action = o.actionCode;
    if (action === 'SLOW_DOWN' && speedUp) return { verdict: 'FAIL', reason: 'speed-up-for-fast-take', detail: `take ${o.take} saved slow down but its next step says speed up`, evidence };
    if (action === 'SPEED_UP' && slowDown) return { verdict: 'FAIL', reason: 'slow-down-for-slow-take', detail: `take ${o.take} saved speed up but its next step says slow down`, evidence };
    if (action === 'MAINTAIN' && (speedUp || slowDown)) {
        return { verdict: 'FAIL', reason: 'pace-change-for-in-band-take', detail: `take ${o.take} saved maintain but its next step says to ${speedUp ? 'speed up' : 'slow down'}`, evidence };
    }
    if (o.paceRequired && (action === null || !['SLOW_DOWN', 'SPEED_UP', 'MAINTAIN'].includes(action))) {
        return { verdict: 'HOLD', reason: 'action-not-pace-scored', detail: `take ${o.take}'s saved pace action is unread or not pace-scored`, evidence };
    }
    return { verdict: 'PASS', reason: 'next-step-consistent', detail: `take ${o.take}'s next step is not filler advice and does not contradict its saved pace`, evidence };
}

/** Several next-step verdicts as one: any FAIL wins, then any HOLD, else PASS. */
export function worstOf(verdicts: readonly CheckVerdict[]): CheckVerdict {
    return verdicts.find((v) => v.verdict === 'FAIL') ?? verdicts.find((v) => v.verdict === 'HOLD') ?? verdicts[0]
        ?? { verdict: 'HOLD', reason: 'nothing-checked', detail: 'no next step was checked', evidence: {} };
}
