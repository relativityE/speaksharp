/**
 * R3 #2176 — one measurable next action that belongs to the saved take.
 *
 * PO, Dec 12: "approve one saved, measurable next action per take — pace when relevant in Open Mic, a point/coverage action in
 * Focus; AI may explain it but not add a second action; no valid signal means no action."
 * Reopening a saved take renders `SavedPracticeLoopReview` through the REAL `loadSavedSessionReview`. An Open Mic take whose
 * saved cue asks for a pace change shows exactly ONE next action toward the pace target; a reopened Focus Points take
 * names no missed point (its saved row does not record what judged it) and never shows a pace cue. The saved AI sentence
 * is never presented as a second action. The action is bound to the take it was read from (reopen, a second reopen on the same
 * page, a cross-wired store), and a take with no measurable action shows none. All rows are SYNTHETIC CONTROLS.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import type { SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';

const X = '20000000-0000-4000-8000-00000000000a'; // Open Mic, too fast
const Y = '20000000-0000-4000-8000-00000000000b'; // Open Mic, too slow
const F = '20000000-0000-4000-8000-00000000000f'; // Focus Points: one point missed (and a pace cue saved on the same row)
const B = '20000000-0000-4000-8000-0000000000b0'; // Open Mic, too little speech
const T = '20000000-0000-4000-8000-0000000000c0'; // Open Mic, on track
const N = '20000000-0000-4000-8000-0000000000e0'; // Open Mic, no valid saved cue
// #2187 review: takes saved with AI coaching OFF (no saved AI review at all).
const XO = '20000000-0000-4000-8000-0000000001a0'; // Open Mic, too fast, no AI review
const FO = '20000000-0000-4000-8000-0000000001f0'; // Focus Points, one point missed, no AI review
const NO = '20000000-0000-4000-8000-0000000001e0'; // Open Mic, on track, no AI review

const PAIR = { version: 'gemini_coaching_v1', what_worked: 'Synthetic worked line.', what_to_try_next: 'Lead with the recommendation.' };
const FOCUS_PAIR = { ...PAIR, version: 'gemini_coaching_focus_v1' };
const cue = (reasonCode: string, actionCode: string, metric: string, value: number, comparator: string) =>
    ({ reasonCode, actionCode, metric, value, comparator, templateVersion: 'rec_v1' });
const FAST = cue('PACE_TOO_FAST', 'SLOW_DOWN', 'wpm', 172, 'above_target');
const SLOW = cue('PACE_TOO_SLOW', 'SPEED_UP', 'wpm', 112, 'below_target');
const BASELINE = cue('ESTABLISH_BASELINE', 'RECORD_BASELINE', 'none', 0, 'no_baseline');
const ON_TRACK = cue('ON_TRACK', 'MAINTAIN', 'none', 0, 'within_target');

const row = (id: string, product: 'open_mic' | 'focus_points', signal: unknown, ai = true) => ({
    id, ai_suggestions: ai ? (product === 'focus_points' ? FOCUS_PAIR : PAIR) : null, transcript_state: 'available', next_action_signal: signal, duration: 75, product,
});
/** Saved in this order; F is the newest. */
const ROWS = [row(X, 'open_mic', FAST), row(Y, 'open_mic', SLOW), row(B, 'open_mic', BASELINE), row(T, 'open_mic', ON_TRACK),
    row(N, 'open_mic', { reasonCode: 'PACE_TOO_FAST', note: 'not a contract cue' }),
    row(XO, 'open_mic', FAST, false), row(FO, 'focus_points', FAST, false), row(NO, 'open_mic', ON_TRACK, false), row(F, 'focus_points', FAST)];
const F_COVERAGE: SavedFocusPointsCoverage = {
    kind: 'coverage', detected: 1, total: 2, evidenceRows: 2, brief: { briefId: 'brief-f', projectId: 'proj-f', topic: 'Synthetic topic' },
    points: [{ label: 'One', status: 'detected', detectedAtSeconds: 4 }, { label: 'Two', status: 'not_detected', detectedAtSeconds: null }],
};

const store = { crossWired: false };
const invoke = vi.fn(() => Promise.reject(new Error('no coaching call on a reopen')));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: () => ({
        functions: { invoke },
        from: (table: string) => ({
            select: () => {
                const filters: Record<string, unknown> = {};
                const query = {
                    eq: (column: string, value: unknown) => { filters[column] = value; return query; },
                    maybeSingle: () => {
                        if (table !== 'sessions') return Promise.resolve({ data: null, error: null });
                        const found = store.crossWired ? ROWS[ROWS.length - 1] : ROWS.find((r) => r.id === filters.id);
                        return Promise.resolve({ data: found ?? null, error: null });
                    },
                };
                return query;
            },
        }),
    }),
}));
vi.mock('@/services/objective/savedFocusPointsCoverage', () => ({
    loadSavedFocusPointsCoverage: (id: string) => Promise.resolve(
        [F, FO].includes((store.crossWired ? ROWS[ROWS.length - 1]?.id : id) ?? '') ? F_COVERAGE : { kind: 'none' },
    ),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('@/hooks/useLinkedRepeat', () => ({
    useLinkedRepeat: () => ({
        userId: 'owner-1', signedOutByUser: false, recommendationId: null, linkState: 'direct', view: undefined,
        query: { refetch: vi.fn(), isFetching: false, isPending: false, isError: false },
        accept: vi.fn(), accepting: false, actionError: null, retryBlocked: false,
    }),
}));
vi.mock('@/services/reviewSurfaceTelemetry', () => ({
    trackSavedReviewRevisited: vi.fn(), trackSavedReviewPracticeSelected: vi.fn(),
    trackSavedReviewPracticeAction: vi.fn(), trackSavedReviewPracticeState: vi.fn(),
}));
vi.mock('@/stores/useSessionStore', () => ({ useSessionStore: { getState: () => ({ setActiveObjectiveBrief: vi.fn() }) } }));
vi.mock('@/services/practiceProductSelection', () => ({ chooseFocusPoints: () => 'applied', chooseOpenMic: () => 'applied' }));

const { SavedPracticeLoopReview } = await import('../SavedPracticeLoopReview');

beforeEach(() => { store.crossWired = false; invoke.mockClear(); cleanup(); });

const settle = (id: string) => waitFor(() => expect(screen.getByTestId('saved-review')).toHaveAttribute('data-session-id', id));
const actions = () => screen.queryAllByTestId('review-next-action');

/** The R3 check for one reopened take: exactly one next action, bound to that take, naming the expected measurable change. */
function oneMeasurableActionFor(id: string, target: RegExp): string[] {
    const why: string[] = [];
    const shown = actions();
    if (shown.length !== 1) why.push(`expected exactly one next action, saw ${shown.length}`);
    const action = shown[0];
    if (action && action.getAttribute('data-next-action-session') !== id) why.push('the next action is not bound to the reopened take');
    if (action && !target.test(action.textContent ?? '')) why.push(`the next action does not name the measurable change (${action.textContent})`);
    // The saved AI sentence may explain, never act: one "What to improve" heading on the card, and it is the saved action's.
    const headings = screen.queryAllByRole('heading', { name: 'What to improve' });
    if (headings.length !== 1 || (action && !action.contains(headings[0]))) why.push('the AI sentence is shown as a second next action');
    if (invoke.mock.calls.length !== 0) why.push('the coaching function was called on a reopen');
    return why;
}

describe('R3 #2176: one measurable next action that belongs to the saved take', () => {
    it('Open Mic, too fast: exactly one next action, the take\'s own, toward 150 words per minute', async () => {
        render(<SavedPracticeLoopReview sessionId={X} />);
        await settle(X);
        expect(oneMeasurableActionFor(X, /150 words per minute/)).toEqual([]);
    });

    it('Open Mic, too slow: exactly one next action, the take\'s own, toward 130 words per minute', async () => {
        render(<SavedPracticeLoopReview sessionId={Y} />);
        await settle(Y);
        expect(oneMeasurableActionFor(Y, /130 words per minute/)).toEqual([]);
    });

    // A saved row does not record what judged the point, so a reopened take never names one as missed (PO 2026-12-23, item 7).
    it('Focus Points reopened: names no missed point, and never falls back to the pace cue', async () => {
        render(<SavedPracticeLoopReview sessionId={F} />);
        await settle(F);
        expect(screen.getByTestId('saved-review')).toHaveAttribute('data-product', 'focus_points');
        expect(actions()).toHaveLength(0);
        expect(screen.getByTestId('saved-review').textContent ?? '').not.toMatch(/words per minute|Make (this|these) points?/);
    });

    it('reopen and reopen again on the same page: X, Y, X each show their own single action, never the last one shown', async () => {
        const { rerender } = render(<SavedPracticeLoopReview sessionId={X} />);
        for (const [id, target] of [[X, /150 words per minute/], [Y, /130 words per minute/], [X, /150 words per minute/]] as const) {
            rerender(<SavedPracticeLoopReview sessionId={id} />);
            await settle(id);
            await waitFor(() => expect(oneMeasurableActionFor(id, target)).toEqual([]));
        }
    });

    // PO 2027-01-02: these takes may show the AI's own tip, but only as an unmeasured suggestion, never as a measured action.
    it('too little speech, on track, or no contract-valid cue: no measured action and no number, only the labelled AI tip', async () => {
        for (const id of [B, T, N]) {
            cleanup();
            render(<SavedPracticeLoopReview sessionId={id} />);
            await settle(id);
            expect(actions()).toHaveLength(1);
            expect(actions()[0]).toHaveAttribute('data-next-action-kind', 'ai_tip');
            expect(actions()[0]).toHaveAttribute('data-next-action-session', id);
            expect(screen.queryAllByRole('heading', { name: 'What to improve' })).toHaveLength(1);
            expect(screen.getByTestId('review-next-action-title')).toHaveTextContent(PAIR.what_to_try_next);
            expect(screen.getByTestId('review-next-action-measure').textContent).toBe('AI suggestion, not measured.');
        }
    });

    describe('PO 2027-01-02: an Open Mic take with no measured step', () => {
        const TIP = 'Name the price first.';
        const withTip = (id: string, over: Record<string, unknown> = {}) => {
            const at = ROWS.findIndex((r) => r.id === id);
            const before = ROWS[at];
            ROWS[at] = { ...before, ai_suggestions: { ...before.ai_suggestions, ...PAIR, what_to_try_next: TIP }, ...over } as typeof before;
            return () => { ROWS[at] = before; };
        };
        const measured = (silencePercentage: number) => ({ wpm: 140, pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } });

        it('reopened: its own saved tip, labelled and called not measured; a measured step still wins on another take', async () => {
            const undo = [withTip(T, measured(12)), withTip(X)];
            const { rerender } = render(<SavedPracticeLoopReview sessionId={T} />);
            await settle(T);
            const block = screen.getByTestId('review-next-action');
            expect(block).toHaveAttribute('data-next-action-session', T);
            expect(block).toHaveTextContent(/^What to improveAI coachingName the price first\.AI suggestion, not measured\./);
            expect(screen.queryByTestId('review-no-measured-step')).toBeNull();
            rerender(<SavedPracticeLoopReview sessionId={X} />);
            await settle(X);
            await waitFor(() => expect(screen.getByTestId('review-next-action-title')).toHaveTextContent(/150 words per minute/));
            expect(screen.queryByText(TIP)).toBeNull();
            undo.forEach((u) => u());
        });
        it.each([[12, 'Pace and pauses are on track. Practice again and compare the two takes.'], [23, 'No measured next step for this take.']])(
            'reopened with a pause tip at %s%% silence: the tip is hidden and the sentence follows the measurements', async (silence, sentence) => {
                const undo = withTip(T, { ...measured(silence), ai_suggestions: { ...PAIR, what_to_try_next: 'Pause before the price.' } });
                render(<SavedPracticeLoopReview sessionId={T} />);
                await settle(T);
                expect(screen.getByTestId('review-no-measured-step').textContent).toBe(sentence);
                expect(screen.queryByText('Pause before the price.')).toBeNull();
                undo();
            });
        it('no AI review saved: an on-target take still says so', async () => {
            const undo = withTip(NO, { ...measured(12), ai_suggestions: null });
            render(<SavedPracticeLoopReview sessionId={NO} />);
            await waitFor(() => expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('Pace and pauses are on track.'));
            expect(actions()).toHaveLength(0);
            undo();
        });
        it('Focus Points keeps its own rule: the AI tip is never shown', async () => {
            const undo = withTip(F, measured(12));
            render(<SavedPracticeLoopReview sessionId={F} />);
            await settle(F);
            expect(screen.queryByText(TIP)).toBeNull();
            expect(actions()).toHaveLength(0);
            undo();
        });
    });


    it('FAULT: a store that ignores the take id must not show the newest take\'s action on X\'s card', async () => {
        store.crossWired = true;
        render(<SavedPracticeLoopReview sessionId={X} />);
        await waitFor(() => expect(screen.getByTestId('saved-review').getAttribute('data-review-state')).not.toBe('loading'));
        // The row read is F's, so the card cannot prove it is X's; it must show no next action at all.
        expect(screen.getByTestId('saved-review').getAttribute('data-session-id')).toBeNull();
        expect(actions()).toHaveLength(0);
    });

    /**
     * #2187 review (Sam): with AI coaching off there is no saved AI review, and the reopened take must still show its one
     * saved action, with zero coaching calls, on both reopen screens: the Analytics detail (the band) and the reopened
     * session (`noneFallback`, which carries its own Try again).
     */
    for (const [screenName, withFallback] of [['Analytics detail', false], ['reopened session', true]] as const) {
        const view = (id: string) => (
            <SavedPracticeLoopReview sessionId={id} noneFallback={withFallback ? ({ action }) => <div data-testid="fallback">{action}</div> : undefined} />
        );
        const settledNone = () => waitFor(() => expect(
            withFallback ? screen.getByTestId('fallback') : screen.getByTestId('saved-review-none'),
        ).toBeInTheDocument());

        it(`coaching off, ${screenName}: Open Mic out-of-range pace shows one action bound to the take, zero coaching calls`, async () => {
            render(view(XO));
            await settledNone();
            await waitFor(() => expect(actions()).toHaveLength(1));
            expect(actions()[0]).toHaveAttribute('data-next-action-session', XO);
            expect(actions()[0]?.textContent ?? '').toMatch(/150 words per minute[\s\S]*This take: 172 words per minute/);
            expect(screen.queryAllByRole('heading', { name: 'What to improve' })).toHaveLength(1);
            expect(invoke).not.toHaveBeenCalled();
        });

        it(`coaching off, ${screenName}: a Focus Points take names no missed point, never pace, zero coaching calls`, async () => {
            render(view(FO));
            await settledNone();
            expect(actions()).toHaveLength(0);
            expect(document.body.textContent ?? '').not.toMatch(/words per minute|Make (this|these) points?/);
            expect(invoke).not.toHaveBeenCalled();
        });

        it(`coaching off, ${screenName}: CONTROL, a take with no measurable action shows none`, async () => {
            render(view(NO));
            await settledNone();
            expect(actions()).toHaveLength(0);
            expect(invoke).not.toHaveBeenCalled();
        });

        it(`coaching off, ${screenName}: FAULT, a cross-wired store shows no action on the requested take`, async () => {
            store.crossWired = true;
            render(view(XO));
            await waitFor(() => expect(screen.getByTestId('saved-review').getAttribute('data-review-state')).not.toBe('loading'));
            expect(actions()).toHaveLength(0);
            expect(invoke).not.toHaveBeenCalled();
        });
    }
});
