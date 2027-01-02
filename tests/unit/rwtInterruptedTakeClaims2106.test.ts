// @vitest-environment jsdom
/**
 * #2106 (Sam, J1 interrupted take; #2055 one app instance per user): two distinct claims, either missing = HOLD.
 *  1. timing — the account's own bounded reads inside the repeat's recording window (no page);
 *  2. visible — the exact card in the journey's ONE admitted document after the Stop, agreeing with the account's read made
 *     after it rendered, with zero new coaching sends. A retention-expired take can pass app-only, never "pair shown".
 * The old path opened second tabs (refused by #2055 → reopen-outside-window HOLD).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import type { SavedRead } from '../live/helpers/rwtLateCoaching';
import { SAVED_NEXT_ACTION_HEADING, coachingSaveTiming, combineInterruptedClaims, expiredNextActionBinding, interruptedTimingClaim, interruptedVisibleClaim } from '../live/helpers/rwtInterruptedTakeClaims';

const ID = '00000000-0000-4000-8000-0000000000a2';
const OTHER = '00000000-0000-4000-8000-0000000000b3';
const UID = '00000000-0000-4000-8000-0000000000ee';
const TEXT = 'so I think the plan is ready';
const DOC_KEY = '__rwtJourneyDocument';
const JOURNEY_TOKEN = 'journey-document-1';
const PAIR = { what_worked: 'Clear opening.', what_to_try_next: 'Pause before the close.' };

/** The take's saved pace cue: the app turns it into this take's one next step. */
const FAST = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target', templateVersion: 'rec_v1' };
const STEP = { kind: 'saved_action', sessionId: ID, actionKind: 'pace', source: 'app', title: 'Slow toward 150 words per minute.', measure: 'This take: 172 words per minute.' };
/** The take's other saved measures, read with its cue: silence on target, so they give no step of their own. */
const MEASURED = { wpm: 140, duration: 60, pause_metrics: { silencePercentage: 12, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } };
const SHOWN = { version: 'gemini_coaching_v1', what_worked: PAIR.what_worked, next_step: STEP, view: 'saved' };

const row = (o: { signal?: unknown; id?: string; uid?: string; state?: 'available' | 'expired'; coaching?: unknown } = {}): SavedRead => ({
    ok: true,
    row: {
        id: o.id ?? ID, user_id: o.uid ?? UID, status: 'completed', created_at: '2026-12-07T15:00:00Z',
        transcript_state: o.state ?? 'available', transcript: (o.state ?? 'available') === 'expired' ? null : TEXT,
        ai_suggestions: (o.state ?? 'available') === 'expired' ? null : (o.coaching === undefined ? PAIR : o.coaching),
        ...((o.state ?? 'available') === 'expired' ? {} : { ...MEASURED, next_action_signal: o.signal === undefined ? FAST : o.signal }),
    },
});

describe('claim 1 — timing: the account\'s own reads inside the repeat window, never a page', () => {
    const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };

    it('app-only: the saved, retained row in the window → PASS (no pair needed)', async () => {
        const c = clock();
        const r = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => row({ coaching: null }),
            closesAt: 5_000, requirePair: false, ...c });
        expect(r).toEqual({ claim: { verdict: 'PASS', reason: 'saved-in-window' }, pair: null });
    });
    it('late coaching: the pair saved in the window → PASS, its text registered as forbidden at once', async () => {
        const c = clock(); const forbid = vi.fn();
        const r = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => row(), closesAt: 5_000, requirePair: true, forbid, ...c });
        expect(r.claim).toEqual({ verdict: 'PASS', reason: 'saved-in-window' });
        expect(r.pair).toEqual(PAIR);
        expect(forbid).toHaveBeenCalledWith(PAIR.what_worked, PAIR.what_to_try_next);
    });
    it('PO 12-20: a save the longer hold waited for is reported with its time, and never as one the short hold saw', async () => {
        const at = async (savedAt: number) => {
            const c = clock(); const closesAt = 45_000; // the repeat began recording at 0; the save take stopped 3 s before
            const timing = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, closesAt, requirePair: true, ...c,
                readSaved: async () => row(c.now() < savedAt ? { coaching: null } : {}) });
            return [timing.claim.verdict, coachingSaveTiming({ timing, settledAt: c.now(), stoppedAt: -3_000, closesAt })];
        };
        expect(await at(6_000)).toEqual(['PASS', { coachingSavedWithinMs: 9_000, observedBeforeShortStop: true }]);
        expect(await at(20_000)).toEqual(['PASS', { coachingSavedWithinMs: 23_000, observedBeforeShortStop: false }]);
        expect(await at(60_000)).toEqual(['HOLD', { coachingSavedWithinMs: null, observedBeforeShortStop: null }]);
        const spec = readFileSync('tests/live/rwt-open-mic-first-session.live.spec.ts', 'utf8');
        expect(spec).toContain('{ ...both.evidence, ...interruptedSave });');
        expect(spec).toContain('stoppedAt: saveTakeStoppedAt, closesAt });');
        // Timed from the Stop press itself, not from the page settling after it.
        expect(readFileSync('tests/live/helpers/rwtJourney.ts', 'utf8')).toContain('saveTakeStoppedAt: stopClickedAt }))');
    });
    it('control: no pair before the window closes → HOLD', async () => {
        const c = clock();
        const r = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => row({ coaching: null }), closesAt: 3_000, requirePair: true, ...c });
        expect(r.claim).toEqual({ verdict: 'HOLD', reason: 'pair-not-saved-in-window' });
        expect(c.now()).toBe(3_000);
    });
    it('control: another account\'s or another take\'s row → FAIL identity-contradiction', async () => {
        for (const bad of [row({ uid: OTHER }), row({ id: OTHER })]) {
            const r = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => bad, closesAt: 5_000, requirePair: false, ...clock() });
            expect(r.claim).toEqual({ verdict: 'FAIL', reason: 'identity-contradiction' });
        }
    });
    it('control: malformed coaching → FAIL; already expired in the window → HOLD; unreadable → HOLD', async () => {
        expect((await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => row({ coaching: { what_worked: 1 } }), closesAt: 5_000, requirePair: true, ...clock() })).claim)
            .toEqual({ verdict: 'FAIL', reason: 'malformed' });
        expect((await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => row({ state: 'expired' }), closesAt: 5_000, requirePair: false, ...clock() })).claim)
            .toEqual({ verdict: 'HOLD', reason: 'target-expired' });
        expect((await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, readSaved: async () => ({ ok: false }), closesAt: 2_000, requirePair: false, ...clock() })).claim)
            .toEqual({ verdict: 'HOLD', reason: 'owner-read-failed' });
    });
    it('control: a read that settles after the close is never accepted', async () => {
        let t = 0;
        const r = await interruptedTimingClaim({ sessionId: ID, expectedUid: UID, closesAt: 1_000, requirePair: false,
            now: () => t, sleep: async (ms) => { t += ms; },
            readSaved: async () => { t = 1_500; return row(); } });
        expect(r.claim).toEqual({ verdict: 'HOLD', reason: 'not-saved-in-window' });
    });
    it('control: no interrupted take, or a non-UUID id → HOLD without reading', async () => {
        const readSaved = vi.fn(async () => row());
        for (const id of [null, '"] , *']) {
            expect((await interruptedTimingClaim({ sessionId: id, expectedUid: UID, readSaved, closesAt: 5_000, requirePair: false, ...clock() })).claim)
                .toEqual({ verdict: 'HOLD', reason: 'no-session' });
        }
        expect(readSaved).not.toHaveBeenCalled();
    });
});

// ── claim 2: a stand-in admitted page (jsdom) whose router renders the detail for a route; goto/reload/second page refused ──
type Detail = { card?: string | null; pair?: typeof PAIR | null; transcript?: 'available' | 'expired' | 'none'; text?: string;
    /** The take's one next step: its saved action (this take's by default), the "none" sentence, or the AI's own step beside it. */
    action?: { for?: string; withAiStep?: boolean; title?: string; none?: boolean; onTrack?: boolean };
    /** Sam's D2 review controls: extra markup inside the card (e.g. one leftover coaching phrase without its pair). */
    extra?: string };
function render(d: Detail): void {
    const action = d.action?.onTrack ? '<p data-testid="review-no-measured-step">Pace and pauses are on track. Practice again and compare the two takes.</p>' : d.action?.none ? '<p data-testid="review-no-measured-step">No measured next step for this take.</p>'
        : `<div data-testid="review-next-action" data-next-action-session="${d.action?.for ?? ID}" data-next-action-kind="pace" data-next-action-source="app">
        <p data-testid="review-next-action-title">${d.action?.title ?? STEP.title}</p><p data-testid="review-next-action-measure">${STEP.measure}</p></div>`;
    const step = d.pair && d.action?.withAiStep ? `<p data-testid="review-try-next">${d.pair.what_to_try_next}</p>` : '';
    const pair = d.pair ? `<div data-testid="saved-review-pair">${action}<p data-testid="review-what-went-well">${d.pair.what_worked}</p>
        ${step}</div>` : '';
    const card = d.card === null ? '' : `<section data-testid="saved-review" data-session-id="${d.card ?? ID}" data-review-state="review">${pair}${d.extra ?? ''}</section>`;
    const tr = d.transcript === 'expired'
        ? '<div data-testid="session-detail-transcript-expired">This transcript is no longer available; session metrics are unaffected.</div>'
        : d.transcript === 'none' ? '' : `<div data-testid="session-detail-transcript">${d.text ?? TEXT}</div>`;
    document.body.innerHTML = card + tr;
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
        // `data-test-hidden` models an element the browser does not render (no boxes, not visible).
        const hidden = el.hasAttribute('data-test-hidden');
        el.style.visibility = hidden ? 'hidden' : 'visible';
        Object.defineProperty(el, 'innerText', { configurable: true, get: () => el.textContent });
        vi.spyOn(el, 'getClientRects').mockReturnValue((hidden ? [] : [new DOMRect()]) as unknown as DOMRectList);
    }
}
function admittedPage(detail: Detail, o: { newDocument?: boolean } = {}) {
    vi.spyOn(window.history, 'pushState').mockImplementation((_s, _t, url) => { window.location.pathname = String(url); });
    window.location.pathname = '/session';
    document.body.innerHTML = '<p>review of the repeat</p>';
    const refused: string[] = [];
    let t = 0;
    const onPop = () => { if (o.newDocument) delete (window as unknown as Record<string, unknown>)[DOC_KEY]; render(detail); };
    window.addEventListener('popstate', onPop);
    const page = {
        url: () => `https://app.test${window.location.pathname}`,
        goto: async () => { refused.push('goto'); throw new Error('new document'); },
        reload: async () => { refused.push('reload'); throw new Error('new document'); },
        evaluate: async <A, R>(fn: (arg: A) => R, arg: A) => fn(arg),
        getByTestId: (id: string) => ({ first: () => ({
            getAttribute: async (name: string) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute(name) ?? null,
        }) }),
        waitForTimeout: async (ms: number) => { t += ms; },
        context: () => ({ newPage: async () => { refused.push('newPage'); throw new Error('second page'); } }),
    };
    live = () => window.removeEventListener('popstate', onPop);
    // The journey minted its ONE document identity earlier (the Practice-again step); the claim never mints.
    (window as unknown as Record<string, unknown>)[DOC_KEY] = JOURNEY_TOKEN;
    return { page: page as unknown as Page, refused, now: () => t, token: JOURNEY_TOKEN as string | null };
}
let live: (() => void) | null = null;
afterEach(() => {
    live?.(); live = null; vi.restoreAllMocks(); document.body.replaceChildren();
    delete (window as unknown as Record<string, unknown>)[DOC_KEY];
    window.location.pathname = '/';
});

type Sent = { sessionId: string | null };
const visible = (h: ReturnType<typeof admittedPage>, read: SavedRead, o: {
    requirePairShown: boolean; timingPair?: typeof PAIR | null;
    /** The tap's request-time log before the window opens, and sends the page makes DURING the reopen (at the owner read). */
    sentBefore?: Sent[]; sendDuringReopen?: Sent[]; inFlight?: number;
    /** Something that happens to the page during the account's read (a replacement, a move away). */
    duringOwnerRead?: () => void; token?: string | null;
}) => {
    const log: Sent[] = [...(o.sentBefore ?? [])];
    return interruptedVisibleClaim({ page: h.page, sessionId: ID, expectedUid: UID, token: o.token === undefined ? h.token : o.token,
        readSaved: async () => { log.push(...(o.sendDuringReopen ?? [])); o.duringOwnerRead?.(); return read; },
        coachingSent: () => log, coachingInFlight: () => o.inFlight ?? 0,
        requirePairShown: o.requirePairShown, timingPair: o.timingPair ?? null, loadMs: 2_000, settleMs: 1_000, now: h.now });
};

describe('claim 2 — visible: the exact card in the admitted document after the Stop', () => {
    it('app-only, expired take: the exact card with the truthful expired presentation and no new send → PASS', async () => {
        const h = admittedPage({ transcript: 'expired' });
        await expect(visible(h, row({ state: 'expired' }), { requirePairShown: false })).resolves
            .toEqual({ claim: { verdict: 'PASS', reason: 'expired-presented' }, shownPair: null });
        expect(window.location.pathname).toBe(`/progress/${ID}`);
        expect(h.refused).toEqual([]);
    });
    it('PO 12-20 (J1.b): the pair was saved in time, then the take expired; its exact card reopens with no new send → PASS', async () => {
        const h = admittedPage({ transcript: 'expired', pair: null });
        const v = await visible(h, row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
        expect(v).toEqual({ claim: { verdict: 'PASS', reason: 'expired-after-saved-pair' }, shownPair: null });
        const both = combineInterruptedClaims({ verdict: 'PASS', reason: 'saved-in-window' }, v.claim);
        expect(both).toEqual({ verdict: 'PASS', evidence: { timingClaim: 'PASS', timingReason: 'saved-in-window', visibleClaim: 'PASS', visibleReason: 'expired-after-saved-pair' } });
        // The in-window API pair never becomes a UI witness.
        expect(v.shownPair).toBeNull();
    });
    it('PO 12-20 negative controls: no pair saved in time, a new send, a shown pair or an untruthful presentation never PASS', async () => {
        const noPair = await visible(admittedPage({ transcript: 'expired', pair: null }), row({ state: 'expired' }), { requirePairShown: true, timingPair: null });
        expect(noPair.claim).toEqual({ verdict: 'HOLD', reason: 'visible-after-expiry' });
        const sent = await visible(admittedPage({ transcript: 'expired', pair: null }), row({ state: 'expired' }),
            { requirePairShown: true, timingPair: PAIR, sendDuringReopen: [{ sessionId: ID }] });
        expect(sent.claim.verdict).toBe('FAIL');
        const shown = await visible(admittedPage({ transcript: 'expired', pair: PAIR }), row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
        expect(shown.claim).toEqual({ verdict: 'FAIL', reason: 'expired-pair-shown' });
        // Sam D2 review: ANY leftover phrase fails, not only a complete pair: the "went well" line alone, or the step alone.
        for (const extra of ['<p data-testid="review-what-went-well">You paused well.</p>', '<p data-testid="review-try-next">Drop the um.</p>']) {
            const leftover = await visible(admittedPage({ transcript: 'expired', pair: null, extra }), row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
            expect(leftover.claim).toEqual({ verdict: 'FAIL', reason: 'expired-coaching-phrase-shown' });
        }
        // #2272 option B: a saved action that names no take is unbound guidance and still FAILs (its own reason code).
        const unboundAction = await visible(admittedPage({ transcript: 'expired', pair: null,
            extra: '<div data-testid="review-next-action"><p data-testid="review-next-action-title">Slow down.</p></div>' }),
        row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
        expect(unboundAction.claim).toEqual({ verdict: 'FAIL', reason: 'expired-next-action-unbound' });
        // An empty placeholder element is not a phrase.
        const empty = await visible(admittedPage({ transcript: 'expired', pair: null, extra: '<p data-testid="review-try-next">  </p>' }),
            row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
        expect(empty.claim).toEqual({ verdict: 'PASS', reason: 'expired-after-saved-pair' });
        const notExpired = await visible(admittedPage({ pair: null }), row({ state: 'expired' }), { requirePairShown: true, timingPair: PAIR });
        expect(notExpired.claim.verdict).not.toBe('PASS');
        // The timing claim still has to pass on its own: a held timing claim holds the row.
        expect(combineInterruptedClaims({ verdict: 'HOLD', reason: 'not-saved-in-window' }, { verdict: 'PASS', reason: 'expired-after-saved-pair' }).verdict).toBe('HOLD');
    });
    it('retained take: transcript digest and the shown pair equal the account\'s read → PASS, the shown pair is the witness', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR })).resolves
            .toEqual({ claim: { verdict: 'PASS', reason: 'saved-and-shown' }, shownPair: SHOWN });
    });
    it('a take on target whose AI tip is about pauses shows the exact "on track" sentence → PASS', async () => {
        const h = admittedPage({ pair: PAIR, action: { onTrack: true } });
        const signal = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
        await expect(visible(h, row({ signal }), { requirePairShown: true, timingPair: PAIR })).resolves.toEqual({
            claim: { verdict: 'PASS', reason: 'saved-and-shown' }, shownPair: { ...SHOWN, next_step: { kind: 'on_track' } } });
    });
    it.each([
        ['another target than the saved one', { title: 'Lift pace toward 130 words per minute.' }, undefined],
        ['no step though the take saved one', { none: true }, undefined],
        ['a step though the take saved none', {}, null],
    ] as const)('control: %s → FAIL shown-differs', async (_label, action, signal) => {
        const h = admittedPage({ pair: PAIR, action });
        await expect(visible(h, row({ signal }), { requirePairShown: true, timingPair: PAIR })).resolves.toMatchObject({ claim: { verdict: 'FAIL', reason: 'shown-differs' } });
    });
    it.each([
        ['another take\'s saved action', { for: OTHER }],
        ['the AI\'s step beside the saved action', { for: ID, withAiStep: true }],
    ] as const)('#2187 control: %s is never the shown pair → FAIL not-shown', async (_label, action) => {
        const h = admittedPage({ pair: PAIR, action });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR })).resolves
            .toEqual({ claim: { verdict: 'FAIL', reason: 'not-shown' }, shownPair: null });
    });
    it('app-only, retained take: digest equal, no pair needed → PASS', async () => {
        const h = admittedPage({ pair: null });
        await expect(visible(h, row({ coaching: null }), { requirePairShown: false })).resolves
            .toMatchObject({ claim: { verdict: 'PASS', reason: 'available-presented' } });
    });
    it.each([
        ['another take\'s card loads', { card: OTHER }, row(), false, 'FAIL', 'wrong-session-rendered'],
        ['no card ever loads', { card: null }, row(), false, 'HOLD', 'identity-unread'],
        ['the page shows expiry while the account still holds the take', { transcript: 'expired' as const }, row(), false, 'FAIL', 'expiry-presented-while-available'],
        ['the page shows the take that has since expired (window moved)', {}, row({ state: 'expired' }), false, 'HOLD', 'window-changed'],
        ['expired take, but a pair is still shown', { transcript: 'expired' as const, pair: PAIR }, row({ state: 'expired' }), false, 'FAIL', 'expired-pair-shown'],
        ['expired take shown with no presentation at all', { transcript: 'none' as const }, row({ state: 'expired' }), false, 'FAIL', 'expiry-not-presented'],
        ['the rendered transcript is not the saved one', { text: 'something else' }, row(), false, 'FAIL', 'transcript-differs'],
        ['the shown pair differs from the saved pair', { pair: { what_worked: 'Other.', what_to_try_next: 'Other next.' } }, row(), true, 'FAIL', 'shown-differs'],
        ['the saved pair is not shown', { pair: null }, row(), true, 'FAIL', 'not-shown'],
        ['another account\'s row comes back', { pair: PAIR }, row({ uid: OTHER }), true, 'FAIL', 'identity-contradiction'],
        ['the account\'s read fails', { pair: PAIR }, { ok: false } as SavedRead, true, 'HOLD', 'owner-read-failed'],
    ] as const)('control: %s', async (_label, detail, read, requirePairShown, verdict, reason) => {
        const h = admittedPage(detail);
        await expect(visible(h, read, { requirePairShown })).resolves.toMatchObject({ claim: { verdict, reason } });
        expect(h.refused).toEqual([]);
    });
    it('control: the pair changed between the window and the reopen → FAIL pair-changed', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: { what_worked: 'Earlier.', what_to_try_next: 'Earlier next.' } }))
            .resolves.toMatchObject({ claim: { verdict: 'FAIL', reason: 'pair-changed' } });
    });
    it('control: the reopen sent a coaching request naming the take → FAIL', async () => {
        const h = admittedPage({ transcript: 'expired' });
        await expect(visible(h, row({ state: 'expired' }), { requirePairShown: false, sendDuringReopen: [{ sessionId: ID }] }))
            .resolves.toMatchObject({ claim: { verdict: 'FAIL', reason: 'reopen-requested-coaching' } });
    });
    it.each([
        ['carries no id', null], ['carries a malformed id', 'not-a-session'], ['carries an empty id', ''],
    ])('#2106 (Sam): a NEW UNBOUND send during the reopen (%s) is counted at the request event → FAIL', async (_l, sessionId) => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, sendDuringReopen: [{ sessionId }] }))
            .resolves.toMatchObject({ claim: { verdict: 'FAIL', reason: 'reopen-requested-coaching' } });
    });
    it('control: a send naming exactly another take lands in the window → HOLD (not attributable), never PASS', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, sendDuringReopen: [{ sessionId: OTHER }] }))
            .resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'reopen-window-not-isolated' } });
        const h2 = admittedPage({ pair: PAIR });
        await expect(visible(h2, row(), { requirePairShown: true, timingPair: PAIR, sendDuringReopen: [{ sessionId: OTHER }, { sessionId: null }] }))
            .resolves.toMatchObject({ claim: { verdict: 'FAIL', reason: 'reopen-requested-coaching' } });
    });
    it('the window counts from its own start: sends before it never count; a request still in flight → HOLD before any move', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, sentBefore: [{ sessionId: ID }, { sessionId: null }] }))
            .resolves.toEqual({ claim: { verdict: 'PASS', reason: 'saved-and-shown' }, shownPair: SHOWN });
        live?.(); live = null; vi.restoreAllMocks();
        const h2 = admittedPage({ pair: PAIR });
        await expect(visible(h2, row(), { requirePairShown: true, timingPair: PAIR, inFlight: 1 }))
            .resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'reopen-window-not-isolated' } });
        expect(window.location.pathname).toBe('/session');
    });
    it('#2106 (Sam): replacement DURING the owner read → HOLD, even though the page then shows a perfect card', async () => {
        const h = admittedPage({ pair: PAIR });
        const v = await visible(h, row(), { requirePairShown: true, timingPair: PAIR, duringOwnerRead: () => {
            (window as unknown as Record<string, unknown>)[DOC_KEY] = 'a-new-document';
        } });
        expect(v).toEqual({ claim: { verdict: 'HOLD', reason: 'journey-document-changed' }, shownPair: null });
    });
    it('#2106 (Sam 0e933a05): a same-URL reload during the owner read (fresh document, same card) → HOLD', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, duringOwnerRead: () => {
            delete (window as unknown as Record<string, unknown>)[DOC_KEY];
            (window as unknown as Record<string, unknown>)[DOC_KEY] = 'fresh-document-same-url';
            render({ pair: PAIR });
        } })).resolves.toEqual({ claim: { verdict: 'HOLD', reason: 'journey-document-changed' }, shownPair: null });
        expect(window.location.pathname).toBe(`/progress/${ID}`);
    });
    it('control: the page moved off the card during the owner read → HOLD, no witness', async () => {
        const h = admittedPage({ pair: PAIR });
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, duringOwnerRead: () => { window.location.pathname = '/session'; } }))
            .resolves.toEqual({ claim: { verdict: 'HOLD', reason: 'journey-document-changed' }, shownPair: null });
    });
    it('#2106 (Sam): the page is already a replaced document (its own fresh identity) → HOLD before any move; the claim never mints', async () => {
        const h = admittedPage({ pair: PAIR });
        (window as unknown as Record<string, unknown>)[DOC_KEY] = 'a-new-document';
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR }))
            .resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'journey-document-changed' } });
        expect(window.location.pathname).toBe('/session');
        delete (window as unknown as Record<string, unknown>)[DOC_KEY];
        await expect(visible(h, row(), { requirePairShown: true, timingPair: PAIR, token: null }))
            .resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'journey-document-changed' } });
        expect((window as unknown as Record<string, unknown>)[DOC_KEY]).toBeUndefined();
    });
    it('control: the move lands in a NEW document → HOLD, never a read of the fresh load', async () => {
        const h = admittedPage({ transcript: 'expired' }, { newDocument: true });
        await expect(visible(h, row({ state: 'expired' }), { requirePairShown: false }))
            .resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'route-not-opened' } });
        expect(h.refused).toEqual([]);
    });
    it('control: no take → HOLD without moving', async () => {
        const h = admittedPage({});
        await expect(interruptedVisibleClaim({ page: h.page, sessionId: null, expectedUid: UID, readSaved: async () => row(), token: h.token,
            coachingSent: () => [], coachingInFlight: () => 0, requirePairShown: false, timingPair: null })).resolves.toMatchObject({ claim: { verdict: 'HOLD', reason: 'no-session' } });
        expect(window.location.pathname).toBe('/session');
    });
});

describe('one row from two claims', () => {
    const P = { verdict: 'PASS' as const, reason: 'p' }, H = { verdict: 'HOLD' as const, reason: 'h' }, F = { verdict: 'FAIL' as const, reason: 'f' };
    it.each([[P, P, 'PASS'], [P, H, 'HOLD'], [H, P, 'HOLD'], [H, H, 'HOLD'], [F, P, 'FAIL'], [P, F, 'FAIL'], [H, F, 'FAIL'], [F, H, 'FAIL']] as const)(
        'timing %o + visible %o → %s', (timing, vis, verdict) => {
            expect(combineInterruptedClaims(timing, vis).verdict).toBe(verdict);
        });
    it('the evidence carries both claims, fixed verdicts and reasons only', () => {
        expect(combineInterruptedClaims(P, H).evidence).toEqual({ timingClaim: 'PASS', timingReason: 'p', visibleClaim: 'HOLD', visibleReason: 'h' });
    });
});

describe('the J1 spec wires the two claims in one admitted document (structural control)', () => {
    const spec = readFileSync('tests/live/rwt-open-mic-first-session.live.spec.ts', 'utf8');
    const fromWitness = spec.slice(spec.indexOf('journeyDoc = await journeyDocument(page);'));
    it('no second tab, context or browser anywhere; no goto/reload/back after the first witness move', () => {
        expect(spec).not.toMatch(/\.newPage\(|newContext\(|reopenWithinCutoff\(|lateCoachingSavedRow\(|observeWithinRepeatCutoff\(/);
        expect(fromWitness.length).toBeGreaterThan(5_000);
        expect(fromWitness).not.toMatch(/\.goto\(|\.reload\(|\.goBack\(|\.goForward\(/);
    });
    it('claim 1 runs in the repeat window and never touches the page\'s route', () => {
        const start = spec.indexOf('const timingWitness = async');
        const body = spec.slice(start, spec.indexOf('const again = await practiceAgainEvidence(', start));
        expect(body).toContain('interruptedTimingClaim({');
        expect(body).not.toMatch(/routeInJourneyDocument|interruptedVisibleClaim|evaluate\(/);
        // J1.b D2 (PO 2026-12-20): the repeat's scripted source is the one other key, armed before the press (never in the window).
        expect(spec).toContain('duringRepeatHold: timingWitness,\n                        beforeRepeatPress: armRepeatSource });');
        expect(spec).toContain('openDetail: (route) => routeInJourneyDocument(page, route, journeyDoc)');
    });
    it('#2106 (Sam e4c715a8): ONE token minted once and passed everywhere; Repeat and next Start fenced; sends counted at the request', () => {
        expect(spec.match(/journeyDocument\(page\)/g)).toHaveLength(1);
        expect(spec.match(/routeInJourneyDocument\([^)]*\)/g)?.every((c) => /, journeyDoc\)$/.test(c))).toBe(true);
        expect(spec).toMatch(/beforeCapture: async \(\) => \{ await armBaselineSource\(\); await captureGate\(\)\.confirm\(\); await pressFence\('a Practice-again press'\); \}/);
        expect(spec).toMatch(/nextStartEvidence\(page, `\$\{SUITE\}-next`, async \(\) => \{ await captureGate\(\)\.confirm\(\); await pressFence\('the next Start'\); \},\s*\{ holdPastSaveMinimum: true, openSession: \(\) => openFreshSessionInJourneyDocument\(page, journeyDoc\) \}\);/);
        expect(spec).toMatch(/const pressFence = \(press: string\): Promise<void> => journeyDocumentFence\(page, journeyDoc,[\s\S]{0,400}receipt\.row\(JOURNEY_STOPPED_ROW, 'HOLD'[\s\S]{0,300}throw new RwtJourneyStopped\(where\);/);
        const late = spec.slice(spec.indexOf("await test.step('interrupted take coaching saved and shown in its saved review'"));
        expect(late).toMatch(/await generations\.settle\(\);\s*const visible = interruptedId/);
        expect(late).toContain('token: journeyDoc,');
        expect(late).toContain('coachingSent: () => generations.sentLog, coachingInFlight: () => generations.inFlight().length,');
        expect(late.slice(0, late.indexOf('combineInterruptedClaims('))).not.toContain('settledForSession');
    });
    it('claim 2 runs after the next take\'s Stop, both rows combine the two claims, and only the shown pair witnesses B', () => {
        const next = spec.indexOf("await test.step('next Start without a hold'");
        const late = spec.indexOf("await test.step('interrupted take coaching saved and shown in its saved review'");
        const vis = spec.indexOf('await interruptedVisibleClaim({');
        expect(next).toBeLessThan(late);
        expect(vis).toBeGreaterThan(late);
        expect(spec.match(/combineInterruptedClaims\(/g)).toHaveLength(1);
        expect(spec).toContain("receipt.row('interrupted take reopened without coaching', both.verdict,");
        expect(spec).toContain('lateCoaching.sink.row(LATE_COACHING_ROW, both.verdict,');
        expect(spec).toContain("await coachingCapture.sample(interruptedId, visible.shownPair)");
        expect(spec).not.toMatch(/witnessShownTake|interruptedTiming[^;]*\.pair[^;]*coachingCapture\.sample/);
    });
    it('the Progress panel is a router move, and a changed document stops the journey before J1.c', () => {
        expect(spec).toContain('if (!(await routeInJourneyDocument(page, route, journeyDoc))) {');
        const guard = spec.indexOf('if (journeyDoc && !page.isClosed() && !(await unchangedDocument(page, journeyDoc))) {');
        expect(guard).toBeGreaterThan(spec.indexOf("await test.step('saved and displayed comparison numbers match'"));
        expect(guard).toBeLessThan(spec.indexOf("await test.step('J1.c — a short Stop saves nothing'"));
        expect(spec.slice(guard, guard + 600)).toMatch(/receipt\.row\(JOURNEY_STOPPED_ROW, 'HOLD'[\s\S]*throw new RwtJourneyStopped\(/);
    });
});

describe('#2272 option B: on an expired take, only the take\'s OWN saved metrics action may show; AI prose and unbound guidance never pass', () => {
    // The saved signal the app turns into this take's action (copy lives in code): 172 wpm → "Slow toward 150 words per minute."
    const BASELINE = { reasonCode: 'ESTABLISH_BASELINE', actionCode: 'RECORD_BASELINE', metric: 'none', value: 0, comparator: 'no_baseline', templateVersion: 'rec_v1' };
    const TITLE = 'Slow toward 150 words per minute.';
    const MEASURE = 'This take: 172 words per minute.';
    const expiredWith = (signal?: unknown): SavedRead => {
        const base = row({ state: 'expired' });
        return base.ok ? { ok: true, row: { ...base.row, ...(signal === undefined ? {} : { ...MEASURED, next_action_signal: signal }) } } : base;
    };
    // Mirrors SavedNextActionBlock as the saved review renders it (no children): the fixed heading, the title, the measure.
    const actionHtml = (o: { session?: string | null; kind?: string; title?: string; measure?: string; heading?: string; before?: string; inside?: string; after?: string } = {}) =>
        `<div data-testid="review-next-action"${o.session === null ? '' : ` data-next-action-session="${o.session ?? ID}"`} data-next-action-kind="${o.kind ?? 'pace'}" data-next-action-source="app">`
        + `${o.before ?? ''}<h4>${o.heading ?? 'What to improve'}</h4>`
        + `<p data-testid="review-next-action-title">${o.title ?? TITLE}${o.inside ?? ''}</p><p data-testid="review-next-action-measure">${o.measure ?? MEASURE}</p>${o.after ?? ''}</div>`;
    const claimFor = async (extra: string, read: SavedRead, requirePairShown = true) =>
        (await visible(admittedPage({ transcript: 'expired', pair: null, extra }), read, { requirePairShown, timingPair: PAIR })).claim;

    it('the take\'s own action, exactly the copy derived from its saved signal, is the designed metrics guidance: the row passes on', async () => {
        expect(await claimFor(actionHtml(), expiredWith(FAST))).toEqual({ verdict: 'PASS', reason: 'expired-after-saved-pair' });
        expect(await claimFor(actionHtml(), expiredWith(FAST), false)).toEqual({ verdict: 'PASS', reason: 'expired-presented' });
    });
    it('NEGATIVE: another take\'s action, no binding, wrong kind, wrong or missing copy, or two actions FAIL as unbound', async () => {
        for (const extra of [actionHtml({ session: OTHER }), actionHtml({ session: null }), actionHtml({ kind: 'focus_coverage' }),
            actionHtml({ title: 'Slow toward 140 words per minute.' }), actionHtml({ measure: 'This take: 171 words per minute.' }),
            actionHtml({ title: '' }), actionHtml() + actionHtml()]) {
            expect(await claimFor(extra, expiredWith(FAST))).toEqual({ verdict: 'FAIL', reason: 'expired-next-action-unbound' });
        }
    });
    // Sam's review of bd4d0dfe: the WHOLE visible block must hold only the approved metrics guidance, not just a matching title and
    // measure. Any other visible copy anywhere in it (untagged prose, a changed heading, text inside the title) is unbound.
    it('NEGATIVE: unexpected visible copy ANYWHERE in the saved-action block FAILs as unbound, tagged or not', async () => {
        for (const extra of [actionHtml({ after: '<p>Drop the um and pause before key points.</p>' }),
            actionHtml({ before: '<span>Your coach says:</span>' }), actionHtml({ heading: 'Coach tip' }),
            actionHtml({ inside: '<span> You rushed the opening.</span>' }), actionHtml({ after: '<div><div><em>x</em></div></div>' })]) {
            expect(await claimFor(extra, expiredWith(FAST))).toEqual({ verdict: 'FAIL', reason: 'expired-next-action-unbound' });
        }
        // Copy that is present but not visible is not shown copy: the block still binds.
        expect(await claimFor(actionHtml({ after: '<p data-test-hidden>hidden</p>' }), expiredWith(FAST)))
            .toEqual({ verdict: 'PASS', reason: 'expired-after-saved-pair' });
    });
    it('the fixed heading the binding expects is the one SavedNextActionBlock renders', () => {
        const block = readFileSync('frontend/src/components/review/PracticeLoopReviewPair.tsx', 'utf8');
        expect(block).toContain(`>${SAVED_NEXT_ACTION_HEADING}</h4>`);
    });
    it('NEGATIVE: AI prose beside a perfectly bound action still FAILs as a leftover coaching phrase', async () => {
        expect(await claimFor(actionHtml() + '<p data-testid="review-try-next">Drop the um.</p>', expiredWith(FAST)))
            .toEqual({ verdict: 'FAIL', reason: 'expired-coaching-phrase-shown' });
        // The "went well" line beside the take's own action IS a complete shown pair (#2187): it fails earlier, as a shown pair.
        expect(await claimFor(actionHtml() + '<p data-testid="review-what-went-well">You paused well.</p>', expiredWith(FAST)))
            .toEqual({ verdict: 'FAIL', reason: 'expired-pair-shown' });
    });
    it('UNKNOWN stays HOLD: a bound-looking action whose saved signal was not read, is empty, invalid or yields no action', async () => {
        for (const read of [expiredWith(), expiredWith(null), expiredWith({ metric: 'made_up' }), expiredWith(BASELINE)]) {
            expect(await claimFor(actionHtml(), read)).toEqual({ verdict: 'HOLD', reason: 'next-action-unverified' });
        }
    });
    it('the binding check alone: session first, then the saved signal, then exact copy; unread copy never matches', () => {
        const r = (signal?: unknown) => { const x = expiredWith(signal); if (!x.ok) throw new Error('row'); return x.row; };
        const action = { session: ID, kind: 'pace', title: TITLE, measure: MEASURE, lines: [SAVED_NEXT_ACTION_HEADING, TITLE, MEASURE] };
        expect(expiredNextActionBinding(1, action, ID, r(FAST))).toBe('bound');
        expect(expiredNextActionBinding(2, action, ID, r(FAST))).toBe('unbound');
        expect(expiredNextActionBinding(1, null, ID, r(FAST))).toBe('unbound');
        expect(expiredNextActionBinding(1, { ...action, session: OTHER }, ID, r())).toBe('unbound');
        expect(expiredNextActionBinding(1, action, ID, r())).toBe('unverified');
        expect(expiredNextActionBinding(1, { ...action, title: '', measure: '' }, ID, r(FAST))).toBe('unbound');
        expect(expiredNextActionBinding(1, { ...action, lines: [...action.lines, 'Drop the um.'] }, ID, r(FAST))).toBe('unbound');
        expect(expiredNextActionBinding(1, { ...action, lines: [TITLE, MEASURE] }, ID, r(FAST))).toBe('unbound');
    });
});
