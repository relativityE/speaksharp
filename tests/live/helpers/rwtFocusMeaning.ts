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

export function meaningReadyVerdict(o: { state: MeaningSetupState; readAtMs: number; startedAtMs: number | null }): Judged {
    const say = (verdict: Verdict, reason: string, detail: string): Judged => ({ verdict, reason, detail });
    if (o.state === 'unread') return say('HOLD', 'setup_unread', 'the meaning check\'s state could not be read before the start');
    if (o.startedAtMs === null || o.readAtMs > o.startedAtMs) return say('HOLD', 'order_unproven', 'the state was not read before the recording started');
    if (o.state === 'failed') return say('FAIL', 'setup_failed', 'the meaning check could not be set up, so this take is checked by keywords');
    if (o.state === 'absent') return say('FAIL', 'not_offered', 'Focus Points did not set up the meaning check');
    if (o.state === 'preparing') return say('FAIL', 'not_ready_in_time', 'the meaning check was still loading when the wait for it ended');
    return say('PASS', 'ready_before_start', 'the page said the meaning check was ready before the recording started');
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

/** An observed keyword-only, late or unverified mark is a FAIL; a window or receipt that was never captured is a HOLD. */
export function paraphraseVerdict(o: ParaphraseObservation): Judged {
    const say = (verdict: Verdict, reason: string, detail: string): Judged => ({ verdict, reason, detail });
    if (o.receipt.status === 'FAIL') return say('FAIL', 'take_event_contradicts', 'the take\'s own event says meaning did not decide it, or did not cover this point');
    if (!o.sealed) return say('HOLD', 'live_window_unread', 'the live window was not captured before Stop');
    if (o.liveStatus !== 'covered') return say('FAIL', 'not_verified_live', 'the point was said in other words and was not marked by meaning before Stop');
    if (o.finalEngine === 'keyword' || o.fallbackShown === true) return say('FAIL', 'take_not_decided_by_meaning', 'the finished take was decided by keywords');
    if (o.finalStatus !== null && o.finalStatus !== 'covered') return say('FAIL', 'not_covered_at_the_end', 'the finished take does not keep the point as detected by meaning');
    if (o.timing === null || o.timing.startsWith('uncertain')) return say('HOLD', 'timing_unproven', 'when the point was marked is not established');
    if (!o.timing.startsWith('ok')) return say('FAIL', 'outside_audio_window', 'the point was marked outside the time it was spoken');
    if (o.finalEngine !== 'nli' || o.fallbackShown === null || o.finalStatus === null) return say('HOLD', 'take_receipt_missing', 'the finished take\'s own record of what decided it was not read');
    if (o.receipt.status !== 'PASS') return say('HOLD', 'take_event_missing', 'the take\'s own event was not captured whole, so what decided it is not confirmed');
    return say('PASS', 'verified_live', 'the point was said in other words and marked by meaning while it was spoken, and both the finished take and its own event were decided by meaning');
}

/** What decided the take now on screen, from its own review. */
export function readTakeEngine(page: Page): Promise<{ engine: string | null; fallbackShown: boolean | null }> {
    return page.evaluate(() => {
        const note = document.querySelector('[data-testid="focus-points-detection-note"]');
        return { engine: note?.getAttribute('data-engine') ?? null, fallbackShown: note ? document.querySelector('[data-testid="focus-points-detection-fallback"]') !== null : null };
    }).catch(() => ({ engine: null, fallbackShown: null }));
}
