import type { Page } from '@playwright/test';
import { classifyTarget, sha256Hex, type SavedRead, type TargetRow } from './rwtLateCoaching';
import { openMicNextAction, savedNextActionCopy } from '../../../frontend/src/services/review/savedNextAction';
import { loadedReviewSessionId } from './rwtJ1dJourney';
import { routeInJourneyDocument, stillInJourneyDocumentOn, unchangedDocument } from './rwtOnePageReview';
import type { RenderedCoaching } from './rwtCoachingEvidence';
import { classifyShownNext, expectedOpenMicNext, renderedCoachingOf, shownNextAgrees, type ShownActionRaw, type ShownNextRaw } from './rwtShownNext';
import { REPEAT_HOLD_MAX_MS, SAVE_HOLD_BUFFER_MS, SAVE_MINIMUM_MS } from './rwtSaveHold';

/**
 * #2055 ONE APP INSTANCE PER USER — J1's interrupted (save) take is proven by TWO distinct claims (Sam, #2106):
 *
 *  1. TIMING (in the repeat's recording window, no page): the account's own bounded reads see the take saved — and, where the
 *     row needs it, its coaching pair — before the repeat's Stop. It establishes persistence only: it never satisfies or
 *     populates a UI "shown" witness.
 *  2. VISIBLE (after the Stop, in the journey's ONE admitted document): a router move to the take's own route, the exact card
 *     loaded, a presentation that agrees with the account's read made after it rendered, and zero new coaching sends. Newest-one
 *     retention may already have expired the take (transcript AND coaching) when the repeat saved: then the truthful expired
 *     presentation can pass an app-only claim. A row that needs the pair passes `expired-after-saved-pair` only when claim 1 saw
 *     the pair saved in time (PO 12-20, J1.b); otherwise it HOLDs `visible-after-expiry`.
 *
 * A second tab or a goto would be a second instance (refused, or racing the account's one slot). IDs, digests and pair text
 * stay in memory; claims carry fixed verdicts and reasons only.
 */

export type ClaimVerdict = 'PASS' | 'FAIL' | 'HOLD';
export interface Claim { verdict: ClaimVerdict; reason: string }
export interface SavedPair { what_worked: string; what_to_try_next: string }
/** What the reopened review SHOWS: "What went well" with the one next step beside it. */
export type ShownPair = RenderedCoaching;
export interface TimingObservation { claim: Claim; pair: SavedPair | null }
export interface VisibleObservation { claim: Claim; shownPair: ShownPair | null }

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const TIMING_POLL_MS = 1_000;

/** Claim 1. Polls the account's own read until the window closes; a read that settles after `closesAt` is never accepted. */
export async function interruptedTimingClaim(o: {
    sessionId: string | null; expectedUid: string; readSaved: () => Promise<SavedRead>; closesAt: number; requirePair: boolean;
    /** Redaction: the pair text is registered as forbidden in the receipt the moment it is seen. */
    forbid?: (...values: string[]) => void;
    now?: () => number; sleep?: (ms: number) => Promise<void>; pollMs?: number;
}): Promise<TimingObservation> {
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const hold = (reason: string): TimingObservation => ({ claim: { verdict: 'HOLD', reason }, pair: null });
    if (!o.sessionId || !UUID.test(o.sessionId) || !o.expectedUid) return hold('no-session');
    const read = async (): Promise<SavedRead | null> => {
        const left = o.closesAt - now();
        if (!(left > 0)) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const r = await Promise.race([
                o.readSaved().catch((): SavedRead => ({ ok: false })),
                new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), left); }),
            ]);
            return r && now() <= o.closesAt ? r : null;
        } finally { clearTimeout(timer); }
    };
    let last = 'not-saved-in-window';
    while (o.closesAt - now() > 0) {
        const r = await read();
        if (r && !r.ok) last = 'owner-read-failed';
        if (r && r.ok) {
            const c = classifyTarget(r.row, { sessionId: o.sessionId, uid: o.expectedUid });
            if (c.kind === 'identity-contradiction') return { claim: { verdict: 'FAIL', reason: 'identity-contradiction' }, pair: null };
            if (c.kind === 'expired') return hold('target-expired');
            if (c.kind === 'available') {
                if (c.coaching.state === 'malformed') return { claim: { verdict: 'FAIL', reason: 'malformed' }, pair: null };
                if (c.coaching.state === 'pair') {
                    o.forbid?.(c.coaching.well, c.coaching.next);
                    return { claim: { verdict: 'PASS', reason: 'saved-in-window' }, pair: { what_worked: c.coaching.well, what_to_try_next: c.coaching.next } };
                }
                if (!o.requirePair) return { claim: { verdict: 'PASS', reason: 'saved-in-window' }, pair: null };
                last = 'pair-not-saved-in-window';
            } else {
                last = c.kind === 'inconsistent' ? 'target-inconsistent' : 'nonblank-ambiguous';
            }
        }
        const left = o.closesAt - now();
        if (left > 0) await sleep(Math.min(o.pollMs ?? TIMING_POLL_MS, left));
    }
    return hold(last);
}

/**
 * PO 12-20 (J1.b): the longer hold must never hide a slow save, so the row reports it. `coachingSavedWithinMs` is from the save
 * take's Stop to the first account read that held its coaching: an upper bound, since reads start with the repeat and are a
 * second apart. `observedBeforeShortStop`: was it OBSERVED by the time the earlier, shorter hold (6.5 s)
 * ended? False is not proof that it was unsaved then, only that no read had shown it yet. Null = never seen.
 */
export function coachingSaveTiming(o: { timing: TimingObservation; settledAt: number; stoppedAt: number | null; closesAt: number }): {
    coachingSavedWithinMs: number | null; observedBeforeShortStop: boolean | null;
} {
    if (o.timing.claim.verdict !== 'PASS' || !o.timing.pair) return { coachingSavedWithinMs: null, observedBeforeShortStop: null };
    return { coachingSavedWithinMs: o.stoppedAt === null ? null : Math.max(0, o.settledAt - o.stoppedAt),
        observedBeforeShortStop: o.settledAt <= o.closesAt - REPEAT_HOLD_MAX_MS + SAVE_MINIMUM_MS + SAVE_HOLD_BUFFER_MS };
}

/** In-page, one DOM snapshot: the exact Open Mic card's shown pair and the detail's transcript presentation. Never throws. */
export function readInterruptedReviewInPage(sessionId: string): {
    onRoute: boolean; cards: number; reviewState: string | null; well: string; next: ShownNextRaw;
    /** Sam's D2 review: visible non-empty coaching phrases on the card, complete pair or not (well, AI step, saved action). */
    coachingPhrases: number;
    /** #2272 option B: the same phrases counted per kind (well, AI step, saved action), so the verdict can tell AI prose from the action. */
    shown: { well: number; tryNext: number; nextAction: number };
    /** The ONE visible saved action's binding and copy, read only when exactly one is shown; compared in memory, never reported. */
    action: { session: string | null; kind: string | null; title: string; measure: string; lines: readonly string[] } | null;
    transcript: 'available' | 'expired' | 'other' | 'none'; transcriptText: string | null;
} {
    const shown = (el: HTMLElement): boolean => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
    const onRoute = location.pathname === '/progress/' + sessionId || location.pathname === '/analytics/' + sessionId;
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="saved-review"]')]
        .filter((el) => el.getAttribute('data-session-id') === sessionId && shown(el));
    let well = '';
    const next: { aiSteps: string[]; actions: ShownActionRaw[]; noStep: string[] } = { aiSteps: [], actions: [], noStep: [] };
    let coachingPhrases = 0;
    const shownCounts = { well: 0, tryNext: 0, nextAction: 0 };
    let action: { session: string | null; kind: string | null; title: string; measure: string; lines: readonly string[] } | null = null;
    if (cards.length === 1) {
        const phrases = (id: string) => [...cards[0].querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter((el) => shown(el) && el.innerText.trim() !== '');
        shownCounts.well = phrases('review-what-went-well').length;
        shownCounts.tryNext = phrases('review-try-next').length;
        const actionEls = phrases('review-next-action');
        shownCounts.nextAction = actionEls.length;
        coachingPhrases = shownCounts.well + shownCounts.tryNext + shownCounts.nextAction;
        if (actionEls.length === 1) {
            const text = (id: string) => {
                const m = [...actionEls[0].querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
                return m.length === 1 ? m[0].innerText.trim() : '';
            };
            // Sam's review of bd4d0dfe: EVERY visible piece of copy in the block, in order, tagged or not, so the verdict can
            // require the whole block to be exactly the approved guidance. A text node counts when its element is shown.
            const lines: string[] = [];
            const walk = document.createTreeWalker(actionEls[0], NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                const t = (n.textContent ?? '').trim();
                if (t !== '' && n.parentElement && shown(n.parentElement)) lines.push(t);
            }
            action = { session: actionEls[0].getAttribute('data-next-action-session'), kind: actionEls[0].getAttribute('data-next-action-kind'),
                title: text('review-next-action-title'), measure: text('review-next-action-measure'), lines };
        }
        // Serialised into the page, so it repeats `collectShownNextInPage` inline; judged in Node.
        const all = (from: Element, id: string) => [...from.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
        const joined = (from: Element, id: string) => all(from, id).map((el) => el.innerText.trim()).join('\n');
        const wells = all(cards[0], 'review-what-went-well');
        well = wells.length === 1 ? wells[0].innerText.trim() : '';
        next.aiSteps = all(cards[0], 'review-try-next').map((el) => el.innerText);
        next.actions = all(cards[0], 'review-next-action').map((el) => ({
            sessionId: el.getAttribute('data-next-action-session'), kind: el.getAttribute('data-next-action-kind'),
            source: el.getAttribute('data-next-action-source'), label: joined(el, 'review-next-action-source'),
            title: joined(el, 'review-next-action-title'), measure: joined(el, 'review-next-action-measure'),
        }));
        next.noStep = all(cards[0], 'review-no-measured-step').map((el) => el.innerText);
    }
    const visible = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
    const available = visible('session-detail-transcript');
    const expired = visible('session-detail-transcript-expired');
    const other = visible('session-detail-transcript-not_captured').length + visible('session-detail-transcript-unavailable').length;
    const transcript = available.length === 1 && expired.length === 0 && other === 0 ? 'available'
        : expired.length === 1 && available.length === 0 && other === 0 ? 'expired'
            : available.length + expired.length + other === 0 ? 'none' : 'other';
    return { onRoute, cards: cards.length, reviewState: cards.length === 1 ? cards[0].getAttribute('data-review-state') : null,
        well, next, coachingPhrases, shown: shownCounts, action, transcript, transcriptText: transcript === 'available' ? available[0].innerText : null };
}

/**
 * Claim 2. After the repeat's Stop, in the journey's admitted document. The account's read is made AFTER the page rendered,
 * so a page showing expiry while that read still holds the take is a contradiction (expiry never reverses), while a page
 * showing the take that has since expired is the window moving (HOLD).
 */
/**
 * #2272 option B: whether the ONE saved action shown on an expired take is positively this take's own metrics guidance. Unbound
 * (FAIL) when more than one is shown or it names another take; unverified (HOLD) when the take's saved signal was not read or
 * yields no action to compare; bound only when its kind and its exact title and measure equal the copy the app derives from the
 * take's saved signal, and the block's whole visible copy is exactly the fixed heading, that title and that measure. Unread copy
 * is never a match.
 */
/** The fixed heading SavedNextActionBlock renders above the take's saved action (pinned to the component by a unit test). */
export const SAVED_NEXT_ACTION_HEADING = 'Try this next run';

export function expiredNextActionBinding(count: number, action: { session: string | null; kind: string | null; title: string; measure: string; lines: readonly string[] } | null,
    sessionId: string, row: TargetRow): 'bound' | 'unbound' | 'unverified' {
    if (count !== 1 || !action || action.session !== sessionId) return 'unbound';
    if (!('next_action_signal' in row)) return 'unverified';
    const expected = openMicNextAction(row.next_action_signal);
    if (!expected) return 'unverified';
    const copy = savedNextActionCopy(expected);
    // The whole visible block must be exactly the heading, the title and the measure (Sam's review of bd4d0dfe): any other shown
    // copy anywhere in it, a changed heading or extra text inside the title is unbound, never passed as guidance.
    const exact = [SAVED_NEXT_ACTION_HEADING, copy.title, copy.measure];
    return action.kind === expected.kind && action.title !== '' && action.title === copy.title && action.measure === copy.measure
        && action.lines.length === exact.length && action.lines.every((line, i) => line === exact[i]) ? 'bound' : 'unbound';
}

export async function interruptedVisibleClaim(o: {
    page: Page; sessionId: string | null; expectedUid: string; readSaved: () => Promise<SavedRead>;
    /** The journey's ONE document identity, minted once by the journey (never here): any other document HOLDs. */
    token: string | null;
    /**
     * The journey page's request-time coaching sends (non-readiness, every one, bound or not), in send order. The reopen
     * window is counted from its own start; the caller settles first and the window opens only with nothing in flight.
     */
    coachingSent: () => readonly { sessionId: string | null }[];
    coachingInFlight: () => number;
    /** The row needs the saved pair visibly shown (late coaching), not only the exact card (app-only). */
    requirePairShown: boolean;
    /** The pair claim 1 saw in the window, compared in memory only. */
    timingPair: SavedPair | null;
    same?: (a: string, b: string) => boolean;
    loadMs?: number; settleMs?: number; now?: () => number;
}): Promise<VisibleObservation> {
    const same = o.same ?? ((a: string, b: string) => a.trim() === b.trim());
    const out = (verdict: ClaimVerdict, reason: string, shownPair: ShownPair | null = null): VisibleObservation =>
        ({ claim: { verdict, reason }, shownPair });
    if (!o.sessionId || !UUID.test(o.sessionId) || !o.expectedUid) return out('HOLD', 'no-session');
    const id = o.sessionId;
    const doc = o.token;
    const route = `/progress/${id}`;
    if (!(await unchangedDocument(o.page, doc))) return out('HOLD', 'journey-document-changed');
    // The reopen window: isolated (nothing in flight when it opens), counted at the request event from its own start.
    if (o.coachingInFlight() !== 0) return out('HOLD', 'reopen-window-not-isolated');
    const sentFrom = o.coachingSent().length;
    if (!(await routeInJourneyDocument(o.page, route, doc))) return out('HOLD', 'route-not-opened');
    const loaded = await loadedReviewSessionId(o.page, o.loadMs ?? 30_000, o.now);
    if (loaded === null) return out('HOLD', 'identity-unread');
    if (loaded !== id) return out('FAIL', 'wrong-session-rendered');
    // Let the detail settle (the card's review state and the transcript block load separately), bounded.
    const now = o.now ?? Date.now;
    const settleBy = now() + (o.settleMs ?? 10_000);
    let view = await o.page.evaluate(readInterruptedReviewInPage, id).catch(() => null);
    while (view && (view.transcript === 'none' || view.reviewState === 'loading') && now() < settleBy) {
        await o.page.waitForTimeout(250);
        view = await o.page.evaluate(readInterruptedReviewInPage, id).catch(() => null);
    }
    if (!(await unchangedDocument(o.page, doc))) return out('HOLD', 'journey-document-changed');
    if (!view || !view.onRoute) return out('HOLD', 'view-unread');
    if (view.cards !== 1) return out('FAIL', 'card-not-exact');
    const saved = await o.readSaved().catch((): SavedRead => ({ ok: false }));
    if (!saved.ok) return out('HOLD', 'owner-read-failed');
    const c = classifyTarget(saved.row, { sessionId: id, uid: o.expectedUid });
    if (c.kind === 'identity-contradiction') return out('FAIL', 'identity-contradiction');
    // Re-proved AFTER every await (the owner read, the settle): the same document, still on this card's route, before any
    // verdict below can PASS. A changed document never awards a witness.
    if (!(await stillInJourneyDocumentOn(o.page, doc, route))) return out('HOLD', 'journey-document-changed');
    const windowSends = o.coachingSent().slice(sentFrom);
    if (windowSends.length > 0) {
        // A send naming exactly another valid take is that take's own request landing in the window: not attributable (HOLD).
        // A send naming this take, or carrying no valid id, is the reopen requesting coaching (FAIL).
        const foreign = windowSends.every((s) => typeof s.sessionId === 'string' && UUID.test(s.sessionId) && s.sessionId !== id);
        return foreign ? out('HOLD', 'reopen-window-not-isolated') : out('FAIL', 'reopen-requested-coaching');
    }
    const shownNext = classifyShownNext(view.next);
    const shownPair = renderedCoachingOf('gemini_coaching_v1', view.well, shownNext, id, 'saved');
    if (c.kind === 'expired') {
        if (view.transcript !== 'expired') return view.transcript === 'available'
            ? out('HOLD', 'window-changed') : out('FAIL', 'expiry-not-presented');
        if (shownPair) return out('FAIL', 'expired-pair-shown');
        // Sam's D2 review: ANY leftover coaching phrase on an expired take fails, not only a complete pair. AI prose (the "went well"
        // line or the AI step) always fails. #2272 option B: the take's own saved action is designed to show in every state
        // (SavedPracticeLoopReview R3 #2176); it is metrics guidance, not coaching, and is allowed ONLY when positively bound.
        if (view.shown.well > 0 || view.shown.tryNext > 0) return out('FAIL', 'expired-coaching-phrase-shown');
        if (view.shown.nextAction > 0) {
            const bound = expiredNextActionBinding(view.shown.nextAction, view.action, id, saved.row);
            if (bound === 'unbound') return out('FAIL', 'expired-next-action-unbound');
            if (bound === 'unverified') return out('HOLD', 'next-action-unverified');
        }
        if (!o.requirePairShown) return out('PASS', 'expired-presented');
        // PO 12-20 (J1.b): newest-one retention removed the pair before it could be shown. The row passes on what is still
        // provable: claim 1 saw the pair saved in time (combine still requires its PASS), and this exact card reopened with the
        // truthful expired presentation, no pair shown and no new coaching send. Without the in-window pair it stays HOLD.
        return o.timingPair ? out('PASS', 'expired-after-saved-pair') : out('HOLD', 'visible-after-expiry');
    }
    if (c.kind !== 'available') return out('HOLD', c.kind === 'inconsistent' ? 'target-inconsistent' : 'nonblank-ambiguous');
    if (view.transcript === 'expired') return out('FAIL', 'expiry-presented-while-available');
    if (view.transcript !== 'available' || view.transcriptText === null) return out('HOLD', 'transcript-unread');
    if (sha256Hex(view.transcriptText) !== c.transcriptDigest) return out('FAIL', 'transcript-differs');
    if (!o.requirePairShown) return out('PASS', 'available-presented');
    if (c.coaching.state === 'malformed') return out('FAIL', 'malformed');
    if (c.coaching.state !== 'pair') return out('HOLD', 'pair-not-saved');
    if (!shownPair) return out('FAIL', 'not-shown');
    // The one next step is judged against the take's OWN saved cue, read after the card rendered; unread is never a match.
    const expected = expectedOpenMicNext(saved.row);
    if (expected === 'unread') return out('HOLD', 'next-action-unverified');
    const shownMatches = same(shownPair.what_worked, c.coaching.well) && shownNextAgrees(shownNext, id, c.coaching.next, expected);
    if (!shownMatches) return out('FAIL', 'shown-differs');
    if (o.timingPair && !(same(o.timingPair.what_worked, c.coaching.well) && same(o.timingPair.what_to_try_next, c.coaching.next))) {
        return out('FAIL', 'pair-changed');
    }
    return out('PASS', 'saved-and-shown', shownPair);
}

/** One row from two claims: a contradiction in either FAILs, a missing proof in either HOLDs, both proven PASS. */
export function combineInterruptedClaims(timing: Claim, visible: Claim): {
    verdict: ClaimVerdict; evidence: { timingClaim: ClaimVerdict; timingReason: string; visibleClaim: ClaimVerdict; visibleReason: string };
} {
    const verdict: ClaimVerdict = timing.verdict === 'FAIL' || visible.verdict === 'FAIL' ? 'FAIL'
        : timing.verdict === 'HOLD' || visible.verdict === 'HOLD' ? 'HOLD' : 'PASS';
    return { verdict, evidence: { timingClaim: timing.verdict, timingReason: timing.reason, visibleClaim: visible.verdict, visibleReason: visible.reason } };
}
