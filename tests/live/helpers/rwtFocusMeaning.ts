/**
 * PO human test 2026-12-23, findings #10 and #12, judged inside the existing Focus Points legs:
 *   #10 the on-device meaning check is ready before the recording starts;
 *   #12 a point made in the speaker's own words is marked by meaning while they are still speaking.
 *
 * #12 needs a point whose words the recording never uses. The recording and its manifest stay as they are; the full take's
 * brief types point 3 in other words. The shipped keyword matcher misses that wording (pinned in the unit test), so only the
 * meaning check can mark it.
 */
import type { Page } from '@playwright/test';
import { FOCUS_DECIDED_CONTRACT, POINT_RESULTS, focusDecidedEventVerdict, type FocusDecidedInput } from './rwtFocusDecidedEvent';

type Verdict = 'PASS' | 'FAIL' | 'HOLD';
interface Judged { verdict: Verdict; reason: string; detail: string }

export const PARAPHRASED_POINT = Object.freeze({ fixture: 'focus_points_tts', index: 2, label: 'One group will try it out for fourteen days.' });

/** The points typed into this fixture's brief: the recorded wording, except the one paraphrase. */
export function briefPointsFor(fixtureKey: string, recorded: readonly string[]): string[] {
    return recorded.map((label, i) => (fixtureKey === PARAPHRASED_POINT.fixture && i === PARAPHRASED_POINT.index ? PARAPHRASED_POINT.label : label));
}

export type MeaningSetupState = 'ready' | 'failed' | 'preparing' | 'absent' | 'unread';

/** How long a first download of the meaning model may take before the check says it never became ready. */
const MEANING_READY_LIMIT_MS = 180_000;

/**
 * What the meaning set-up card says, once it has an answer. The app lets a recording start while this model loads, so the
 * journey waits for the page's own ready (or failed) message; the wait ends the moment one shows, never after a fixed time.
 */
export async function settleMeaningSetup(page: Page, limitMs = MEANING_READY_LIMIT_MS): Promise<MeaningSetupState> {
    await page.locator('[data-testid="focus-meaning-ready"], [data-testid="focus-meaning-failed"]').first()
        .waitFor({ state: 'visible', timeout: limitMs }).catch(() => undefined);
    return page.evaluate(() => {
        const shown = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
        return shown('focus-meaning-ready') ? 'ready' : shown('focus-meaning-failed') ? 'failed' : shown('focus-meaning-opt-in') ? 'preparing' : 'absent';
    }).then((s) => s as MeaningSetupState, () => 'unread' as const);
}

/**
 * "Ready, then failed" (Elon, Dec 24: with more than one model thread the meaning worker reports ready, then fails within ~30 ms;
 * MeaningMatcher.ts worker.onerror turns `ready` into `failed`). A read at the first "ready" cannot see that, so from that read on an
 * in-page observer latches what the page shows: the set-up card's failure (focus-meaning-failed), and, while recording (the card is
 * not shown then), the live rail falling back to keywords (focus-points-detection-note[data-engine="keyword"] or
 * focus-points-detection-fallback), which the page shows only when the meaning check is not ready. Every DOM change is seen, so a
 * flip between two polls is not missed. Closed booleans only.
 */
export type MeaningHold = { readySeen: boolean; failedAfterReady: boolean; keywordAfterReady: boolean; failedNow: boolean };
/** In-page (self-contained). `reset` starts a new latch (a later Focus visit on the same page). */
export function armMeaningHoldInPage(reset = false): boolean {
    const w = globalThis as unknown as Record<string, { st: Omit<MeaningHold, 'failedNow'>; mo: MutationObserver } | undefined>;
    const held = w['__rwtMeaningHold__'];
    if (held && !reset) return true;
    held?.mo.disconnect();
    const st = { readySeen: false, failedAfterReady: false, keywordAfterReady: false };
    const has = (sel: string) => document.querySelector(sel) !== null;
    const look = () => {
        if (has('[data-testid="focus-meaning-ready"]')) st.readySeen = true;
        if (!st.readySeen) return;
        if (has('[data-testid="focus-meaning-failed"]')) st.failedAfterReady = true;
        if (has('[data-testid="focus-points-detection-note"][data-engine="keyword"]') || has('[data-testid="focus-points-detection-fallback"]')) st.keywordAfterReady = true;
    };
    look();
    const mo = new MutationObserver(look);
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid', 'data-engine'] });
    w['__rwtMeaningHold__'] = { st, mo };
    return true;
}
/** In-page (self-contained): the latch, read once more now. Null when it was never armed on this document. */
export function readMeaningHoldInPage(): MeaningHold | null {
    const held = (globalThis as unknown as Record<string, { st: Omit<MeaningHold, 'failedNow'> } | undefined>)['__rwtMeaningHold__'];
    if (!held) return null;
    const failedNow = document.querySelector('[data-testid="focus-meaning-failed"]') !== null;
    if (failedNow && held.st.readySeen) held.st.failedAfterReady = true;
    return { ...held.st, failedNow };
}
/** Never throws: false / null when the page could not be read. */
export const armMeaningHold = (page: Pick<Page, 'evaluate'>, reset = false): Promise<boolean> => page.evaluate(armMeaningHoldInPage, reset).catch(() => false);
export const readMeaningHold = (page: Pick<Page, 'evaluate'>): Promise<MeaningHold | null> => page.evaluate(readMeaningHoldInPage).catch(() => null);

/**
 * #10, and "ready, then failed": the card said ready before the recording started, AND that held to the decision (the end of the
 * live window, after the take's own meaning matching ran): no failure and no keyword fallback was shown after the ready. A latch
 * that could not be read is HOLD, never PASS.
 */
export function meaningReadyVerdict(o: { state: MeaningSetupState; readAtMs: number; startedAtMs: number | null; hold: MeaningHold | null }): Judged {
    const say = (verdict: Verdict, reason: string, detail: string): Judged => ({ verdict, reason, detail });
    if (o.state === 'unread') return say('HOLD', 'setup_unread', 'the meaning check\'s state could not be read before the start');
    if (o.startedAtMs === null || o.readAtMs > o.startedAtMs) return say('HOLD', 'order_unproven', 'the state was not read before the recording started');
    if (o.state === 'failed') return say('FAIL', 'setup_failed', 'the meaning check could not be set up, so this take is checked by keywords');
    if (o.state === 'absent') return say('FAIL', 'not_offered', 'Focus Points did not set up the meaning check');
    if (o.state === 'preparing') return say('FAIL', 'not_ready_in_time', 'the meaning check was still loading when the wait for it ended');
    if (o.hold?.failedAfterReady || o.hold?.failedNow) return say('FAIL', 'ready_then_failed', 'the meaning check said ready, then failed before the take was decided');
    if (o.hold?.keywordAfterReady) return say('FAIL', 'ready_then_fell_back', 'the meaning check said ready, then the take fell back to keywords');
    if (!o.hold || !o.hold.readySeen) return say('HOLD', 'ready_not_held_unread', 'whether the meaning check stayed ready through the take was not read');
    return say('PASS', 'ready_before_start', 'the page said the meaning check was ready before the recording started, and it stayed ready through the take');
}

export interface ParaphraseObservation {
    /** The live window was frozen before Stop. */
    sealed: boolean;
    /** The point's own mark in that window; the rail says `covered` only for a point the meaning check verified. */
    liveStatus: string | null;
    /** The point's own verdict from the existing `marker timing vs audio` check. */
    timing: string | null;
    /** The same take after Stop: the point's status, what decided the take, and whether it says it fell back to keywords. */
    finalStatus: string | null;
    finalEngine: string | null;
    fallbackShown: boolean | null;
    /** The same take's own `focus_points_decided` event, judged for this point (`focusDecidedPointReceipt`). */
    receipt: { status: Verdict; reason: string };
}

/**
 * Whether the take's own `focus_points_decided` event agrees that meaning decided it and covered this one point. The review's
 * engine attribute alone is not enough: the event row accepts a valid keyword event too, so the two could each pass and disagree.
 * Anything an event of this take says to the contrary FAILs, even when another part of it was not read; an event that was not
 * captured, was repeated or could be hidden HOLDs (the event's own row judges those).
 */
export function focusDecidedPointReceipt(input: FocusDecidedInput, index: number): { status: Verdict; reason: string } {
    const C = FOCUS_DECIDED_CONTRACT;
    if (!input.take) return { status: 'HOLD', reason: 'take_unbound' };
    for (const e of input.events) {
        const f = e.event === C.event && e.attemptId === input.take.attemptId ? e.focusDecided : undefined;
        if (!f) continue;
        if (f.decidedBy !== null && f.decidedBy !== C.meaningEngine) return { status: 'FAIL', reason: 'event_not_meaning' };
        if (f.fallbackReason !== null && f.fallbackReason !== C.meaningDecidedReason) return { status: 'FAIL', reason: 'event_fell_back' };
        const point = f.pointVerdicts?.[index] ?? null;
        if (point !== null && POINT_RESULTS.has(point) && point !== 'covered') return { status: 'FAIL', reason: 'event_point_not_covered' };
    }
    const whole = focusDecidedEventVerdict(input);
    return whole.status === 'PASS' ? { status: 'PASS', reason: whole.reason } : { status: 'HOLD', reason: whole.reason };
}

/** An observed keyword-only, early or unverified mark is a FAIL (a late one is not: PO 2026-12-25); a window or receipt that was never captured is a HOLD. */
export function paraphraseVerdict(o: ParaphraseObservation): Judged {
    const say = (verdict: Verdict, reason: string, detail: string): Judged => ({ verdict, reason, detail });
    if (o.receipt.status === 'FAIL') return say('FAIL', 'take_event_contradicts', 'the take\'s own event says meaning did not decide it, or did not cover this point');
    if (!o.sealed) return say('HOLD', 'live_window_unread', 'the live window was not captured before Stop');
    if (o.liveStatus !== 'covered') return say('FAIL', 'not_verified_live', 'the point was said in other words and was not marked by meaning before Stop');
    if (o.finalEngine === 'keyword' || o.fallbackShown === true) return say('FAIL', 'take_not_decided_by_meaning', 'the finished take was decided by keywords');
    if (o.finalStatus !== null && o.finalStatus !== 'covered') return say('FAIL', 'not_covered_at_the_end', 'the finished take does not keep the point as detected by meaning');
    if (o.timing === null || o.timing.startsWith('uncertain')) return say('HOLD', 'timing_unproven', 'when the point was marked is not established');
    if (!o.timing.startsWith('ok')) return say('FAIL', 'outside_audio_window', 'the point was marked before it was fully said, or though it was not fully made');
    if (o.finalEngine !== 'nli' || o.fallbackShown === null || o.finalStatus === null) return say('HOLD', 'take_receipt_missing', 'the finished take\'s own record of what decided it was not read');
    if (o.receipt.status !== 'PASS') return say('HOLD', 'take_event_missing', 'the take\'s own event was not captured whole, so what decided it is not confirmed');
    return say('PASS', 'verified_live', 'the point was said in other words and marked by meaning before Stop, and both the finished take and its own event were decided by meaning');
}

/** A sentence's telling words: longer than three letters, plural or not. */
const tellingWords = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((w) => w.replace(/s$/, '')));

/**
 * Sam, 2026-12-25: the finished take's quote can contradict a point, for every mark alike, but only when it is plainly another point's
 * sentence: all of that sentence's telling words and none of this point's own. A missing, shared or unclear quote says nothing. It never
 * proves which words the live check read. Returns the contradicted point numbers, never the words.
 */
export function quoteContradictions(quotes: readonly (string | null)[], recorded: readonly (string | null)[]): number[] {
    const words = recorded.map((sentence) => [...tellingWords(sentence ?? '')]);
    return quotes.flatMap((quote, i) => {
        const heard = tellingWords(quote ?? '');
        const plainlyAnothers = words.some((other, k) => k !== i && other.length > 0 && other.every((w) => heard.has(w)));
        return plainlyAnothers && !(words[i] ?? []).some((w) => heard.has(w)) ? [i + 1] : [];
    });
}

/** What decided the take now on screen, from its own review. */
export function readTakeEngine(page: Page): Promise<{ engine: string | null; fallbackShown: boolean | null }> {
    return page.evaluate(() => {
        const note = document.querySelector('[data-testid="focus-points-detection-note"]');
        return { engine: note?.getAttribute('data-engine') ?? null, fallbackShown: note ? document.querySelector('[data-testid="focus-points-detection-fallback"]') !== null : null };
    }).catch(() => ({ engine: null, fallbackShown: null }));
}
