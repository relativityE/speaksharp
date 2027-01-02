/** F-07 casualty: the real completed-session parent must expose the saved-session 1+1 review. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, act } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import { reconcileFinalizedFillers } from '@/utils/finalizedSessionAnalysis';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { webcrypto } from 'node:crypto';
import { authEpoch, setCurrentLogin } from '@/services/loginSessionLog';
import { clearOpenAttempt, getOpenAttemptForUser, setOpenAttempt } from '@/services/progress/openAttempt';
import { progressOutcomeAllowsNextRecording, wireProgressEvaluationOnSave } from '@/services/progress/recordProgress';
import { validateDisplayedTarget } from '@/services/progress/repeatPracticeTarget';
import { grantPracticePrivacy } from '../../../tests/test-utils/practicePrivacy';

// #1835: these suites cover the coaching / transcript path as it runs once the owner has opted in.
beforeEach(() => {
    // Each test is a fresh tab; same-tab reloads inside a test keep the pending marker.
    sessionStorage.clear();
    grantPracticePrivacy();
});

/** #1538 Codex P1 r4118176188: every coaching request declares the closed capability. */
const ACCEPTED_COACHING_VERSIONS = ['gemini_coaching_v1', 'gemini_coaching_focus_v1'];
/**
 * #1589 diagnostics (accepted contract): every coaching invocation also carries an opaque UUIDv4 `diagnostic_request_id`
 * (one per review lifecycle) and `diagnostic_attempt_id` (one per network invocation), plus `client_attempt`. The body is
 * still matched EXACTLY — any other key fails — so the saved-session/product binding stays the assertion's subject.
 * Within-lifecycle continuity across a retry is asserted in AISuggestions.component.test.tsx; here, cross-take isolation.
 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const coachingRequest = (sessionId: string, product: 'open_mic' | 'focus_points', clientAttempt = 1) => ({
    body: {
        sessionId, product, accepted_coaching_versions: ACCEPTED_COACHING_VERSIONS,
        diagnostic_request_id: expect.stringMatching(UUID_V4),
        diagnostic_attempt_id: expect.stringMatching(UUID_V4),
        client_attempt: clientAttempt,
    },
    // #1593 (PO route-exit requirement): the invoke carries an abort signal so leaving the review cancels the wait.
    // A transport option, not body content: the body above is still exactly the saved session id and capability.
    signal: expect.any(AbortSignal),
});
type CoachingBody = { sessionId: string; diagnostic_request_id: string; diagnostic_attempt_id: string; client_attempt: number };

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
// These review tests do not run transcription.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@/lib/supabaseClient');
// Readiness is the SERVER's transcript state (#1422 P2), so the saved-session read is part of the
// journey now — not an incidental dependency. `getSessionById` is the one place it comes from.
vi.mock('@/lib/storage', async (orig) => {
    const actual = await orig<typeof import('@/lib/storage')>();
    return { ...actual, getSessionById: (...args: unknown[]) => getSessionById(...args) };
});
// Practice again first asks whether this take can be compared; here it can't, so it starts with no link.
vi.mock('@/services/progress/loadSessionProgress', () => ({ loadSessionProgress: async () => ({ status: 'ineligible', reasons: ['too_short'] }) }));
vi.mock('@/components/session/StatusNotificationBar', () => ({ StatusNotificationBar: () => <div /> }));
vi.mock('@/components/session/MobileActionBar', () => ({ MobileActionBar: () => <div /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), id: vi.fn() } }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const actual = await orig<typeof import('@/contexts/AuthProvider')>();
    // The real provider exposes `user` alongside `session`, and `useSession` reads `user` directly —
    // without it the saved-session query stays disabled and readiness can never be granted, which is
    // now the thing under test rather than an incidental detail.
    const user = { id: 'owner-1' };
    return { ...actual, useAuthProvider: () => ({ session: { user }, user }) };
});

const invoke = vi.fn();
// `vi.hoisted`, because the mock factory below is hoisted above ordinary consts and would otherwise
// capture an uninitialised binding.
const { getSessionById } = vi.hoisted(() => ({ getSessionById: vi.fn() }));

/** The saved row as the server reports it. `transcript_state` is the only thing that grants readiness. */
const savedRow = (transcriptState: string | null, transcript: string | null = 'A completed saved transcript', id = 'session-complete-1') => ({
    id, user_id: 'owner-1', transcript, transcript_state: transcriptState,
    total_words: 4, duration: 42, created_at: new Date().toISOString(), status: 'completed',
});
/**
 * Drive the review read to the end of its budget.
 *
 * The bound does not strand the read on its first expiry — it cancels the obsolete request and starts
 * one fresh one, because cancelling and stopping there lost Focus Points users their coverage card when
 * a first read merely ran long. Two bounds is the end of it, and that is when `unavailable` + Retry is
 * the honest reading. Tests that want the exhausted state have to spend both.
 */
const settleMicrotasks = async () => {
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
};
const exhaustReviewReadBudget = async () => {
    await act(async () => { vi.advanceTimersByTime(15_000); });
    await settleMicrotasks();
    await act(async () => { vi.advanceTimersByTime(15_000); });
    await settleMicrotasks();
};

const mockLifecycle = vi.mocked(SessionLifecycleHook.useSessionLifecycle);
const mockRecovery = vi.mocked(RecoveryHook.useUnresolvedRecovery);

const lifecycle = () => ({
    isListening: false,
    isReady: true,
    metrics: {
        formattedTime: '00:42', wpm: 120, wpmLabel: 'Optimal', clarityScore: 80,
        clarityLabel: 'Good', fillerCount: 0, fillerData: {},
    },
    sttStatus: { type: 'ready' as const, message: 'Ready' },
    modelLoadingProgress: null,
    privateModelStatus: 'ready',
    mode: 'private' as const,
    setMode: vi.fn(),
    elapsedTime: 0,
    handleStartStop: vi.fn(),
    showAnalyticsPrompt: true,
    setShowAnalyticsPrompt: vi.fn(),
    // #1428's review-latency reporter — see the note in SessionPage.reviewReadProgress.
    settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null,
    micLevel: 0,
    transcriptContent: '',
    interimTranscript: '',
    canUsePrivateStt: true,
    isButtonDisabled: false,
    sunsetModal: { type: 'daily', open: false },
});

const publishCompletedSession = (wordCount: number, sessionId = 'session-complete-1') => {
    const store = useSessionStore.getState();
    store.setFinalizedWordCount(wordCount);
    store.setFinalizedFillerData({});
    store.setFinalizedFillerCount(0);
    store.setFinalizedAnalysis({
        sessionId,
        mode: 'private',
        reconciliation: reconcileFinalizedFillers('A completed saved transcript', {}),
        persistedTotal: 0,
    });
};

beforeEach(() => {
    vi.clearAllMocks();
    clearOpenAttempt(); setCurrentLogin('owner-1', 100);
    useSessionStore.getState().resetSession();
    mockLifecycle.mockReturnValue(lifecycle() as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
    mockRecovery.mockReturnValue({
        recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn(),
    } as unknown as ReturnType<typeof RecoveryHook.useUnresolvedRecovery>);
    vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke } } as unknown as ReturnType<typeof getSupabaseClient>);
    // Default: the server retained the transcript, so the review is genuinely ready.
    getSessionById.mockResolvedValue(savedRow('available'));
});

// R3 #2176 (Sam, #2187): the accepted target is the source take's saved pace cue ("Slow toward 150 words per minute."), never
// its cached AI sentence, which the row still holds and which must never reach the Session page.
const SLOW_SIGNAL = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target', templateVersion: 'rec_v1' };
const SAVED_ACTION = 'Slow toward 150 words per minute.';
describe('#1548 accepted instruction reaches the actual Session parent', () => {
    it.each(['delayed', 'failed'] as const)('save B through the normal progress caller then start C with %s advancement: no inherited A advice', async advancement => {
        localStorage.clear();
        Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: webcrypto.subtle });
        let releaseAdvance!: (value: { data: null; error: { code: string } }) => void;
        const advancing = new Promise(resolve => { releaseAdvance = resolve; });
        const rpc = vi.fn(async (name: string) => {
            if (name === 'record_progress_evaluation') return { data: 'evaluation-B', error: null };
            if (name === 'advance_recommendation_attempt') return advancing;
            return { data: null, error: { code: 'downstream-unavailable' } };
        });
        vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke }, rpc, from: (table: string) => ({ select: () => {
            const query = { eq: () => query, maybeSingle: async () => ({ data: table === 'sessions' ? { product: 'open_mic', next_action_signal: SLOW_SIGNAL, ai_suggestions: {
                version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Name the price first.',
            } } : null, error: null }) }; return query;
        } }) } as unknown as ReturnType<typeof getSupabaseClient>);
        const reference = await validateDisplayedTarget({ ownerId: 'owner-1', epoch: authEpoch(), sessionId: 'source-A',
            product: 'open_mic', instruction: SAVED_ACTION, focus: null, isCurrent: () => true });
        setOpenAttempt({ userId: 'owner-1', attemptId: 'repeat-B', sourceSessionId: 'source-A',
            acceptedAtIso: '2026-10-19T10:00:00.000Z', repeatTarget: reference });
        const start = vi.fn();
        mockLifecycle.mockReturnValue({ ...lifecycle(), showAnalyticsPrompt: false, handleStartStop: start } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
        useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'owner-1' });
        const page = render(<SessionPage />);
        try {
            expect(await screen.findByText(SAVED_ACTION)).toBeInTheDocument();
            expect(document.body).not.toHaveTextContent('Name the price first.');
            let outcome: Awaited<ReturnType<typeof wireProgressEvaluationOnSave>> | undefined;
            await act(async () => { outcome = await wireProgressEvaluationOnSave({ sessionId: 'saved-repeat-B', status: 'completed',
                attributionStatus: 'verified', metricsPersisted: true, userId: 'owner-1', takeStartedAtIso: '2026-10-19T10:01:00.000Z' }); });
            expect(outcome).toEqual({ kind: 'recorded' });
            expect(progressOutcomeAllowsNextRecording(outcome!)).toBe(true);
            expect(getOpenAttemptForUser('owner-1')).toMatchObject({ attemptId: 'repeat-B', resolutionSessionId: 'saved-repeat-B' });
            await waitFor(() => expect(rpc).toHaveBeenCalledWith('advance_recommendation_attempt', expect.objectContaining({ p_practice_session_id: 'saved-repeat-B' })));
            if (advancement === 'failed') await act(async () => { releaseAdvance({ data: null, error: { code: 'offline' } }); });
            // Evaluation is durable and the existing save caller has unlocked the next recording; advancement is not its gate.
            expect(screen.getByTestId('mic-start')).toBeEnabled();
            screen.getByTestId('mic-start').click();
            expect(start).toHaveBeenCalledOnce();
            mockLifecycle.mockReturnValue({ ...lifecycle(), isListening: true, showAnalyticsPrompt: false,
                handleStartStop: start, sttStatus: { type: 'recording', message: 'Recording active' } } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
            act(() => { useSessionStore.getState().setCaptureLive(true); page.rerender(<SessionPage />); });
            expect(screen.getByTestId('coaching-card')).toHaveAttribute('data-coaching-state', 'during');
            expect(screen.queryByText(SAVED_ACTION)).not.toBeInTheDocument();
            expect(getOpenAttemptForUser('owner-1')?.resolutionSessionId).toBe('saved-repeat-B');
        } finally {
            await act(async () => { releaseAdvance({ data: null, error: { code: 'offline' } }); for (let i = 0; i < 25; i++) await Promise.resolve(); });
            clearOpenAttempt();
        }
    });
    it('renders the same instruction before/during, then immediately removes it after account invalidation', async () => {
        Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: webcrypto.subtle });
        const sourceRead = vi.fn().mockResolvedValue({ data: { product: 'open_mic', next_action_signal: SLOW_SIGNAL, ai_suggestions: {
            version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Name the price first.',
        } }, error: null });
        vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke }, from: () => ({ select: () => {
            const query = { eq: () => query, maybeSingle: sourceRead }; return query;
        } }) } as unknown as ReturnType<typeof getSupabaseClient>);
        const reference = await validateDisplayedTarget({ ownerId: 'owner-1', epoch: authEpoch(), sessionId: 'source-1',
            product: 'open_mic', instruction: SAVED_ACTION, focus: null, isCurrent: () => true });
        setOpenAttempt({ userId: 'owner-1', attemptId: 'repeat-1', sourceSessionId: 'source-1', repeatTarget: reference });
        mockLifecycle.mockReturnValue({ ...lifecycle(), showAnalyticsPrompt: false } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
        const page = render(<SessionPage />);
        expect(await screen.findByText(SAVED_ACTION)).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('Name the price first.');
        expect(screen.getByTestId('coaching-card')).toHaveAttribute('data-coaching-state', 'before');
        mockLifecycle.mockReturnValue({ ...lifecycle(), isListening: true, showAnalyticsPrompt: false,
            sttStatus: { type: 'recording', message: 'Recording active' } } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
        act(() => { useSessionStore.getState().setCaptureLive(true); page.rerender(<SessionPage />); });
        expect(screen.getByTestId('coaching-card')).toHaveAttribute('data-coaching-state', 'during');
        expect(screen.getByTestId('repeat-practice-target')).toHaveTextContent(SAVED_ACTION);
        act(() => { setCurrentLogin('owner-2', 200); page.rerender(<SessionPage />); });
        expect(screen.queryByText(SAVED_ACTION)).not.toBeInTheDocument();
        clearOpenAttempt();
    });
});

describe('F-07 completed-session Practice Loop review', () => {
    it('CASUALTY: requests the owner-scoped saved session and renders exactly one approved 1+1 pair', async () => {
        publishCompletedSession(4);
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Your opening stated the decision clearly.',
                what_to_try_next: 'Put the supporting example before the implementation detail.',
            } },
            error: null,
        });
        render(<SessionPage />);

        // #1416 P2-4 — NO CLICK. The completed session reaches post-save readiness and the review
        // requests itself. This is the parent-level proof of the PO ruling: the whole journey, from a
        // finished session to a request, with nobody pressing anything.
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
        const [first] = invoke.mock.calls.map((call) => (call[1] as { body: CoachingBody }).body);
        expect(first.diagnostic_attempt_id, 'the attempt id identifies the invocation, not the lifecycle').not.toBe(first.diagnostic_request_id);
        expect(await screen.findAllByText('What went well')).toHaveLength(1);
        // The fix sits in the signature block (S-12b). Still exactly one of each: the 1+1 contract is unchanged.
        // #40 (PO 2026-12-23): this take has no saved measurable action, so the unverified AI sentence is hidden,
        // one honest no-step state shows under "What to improve" and no action is shown.
        expect(screen.queryByText('Coach’s note')).toBeNull();
        expect(screen.getAllByTestId('review-no-measured-step')).toHaveLength(1);
        expect(screen.getByText('Your opening stated the decision clearly.')).toBeInTheDocument();
        expect(screen.getAllByText('What to improve')).toHaveLength(1);
        expect(screen.queryByTestId('review-next-action-title')).not.toBeInTheDocument();
        expect(screen.queryByText('Put the supporting example before the implementation detail.')).not.toBeInTheDocument();
        expect(screen.getByText('Your opening stated the decision clearly.')).toBeInTheDocument();
        expect(screen.queryByText(/Session saved — nice work/i)).not.toBeInTheDocument();
    });

    it('P2/P5 CASUALTY: a RETENTION FAILURE withholds the review and sends no doomed request', async () => {
        // `complete_session_v2` can save the session and still report `transcript_outcome:
        // "retention_failed"`. The controller publishes `finalizedAnalysis` either way and the LOCAL word
        // count stays positive, so readiness derived from that count said "ready" while the row held no
        // readable transcript. With the request firing automatically, that sent a call
        // `get-ai-suggestions` MUST reject — it requires `transcript_state === "available"` and answers
        // 409 — spending one of the user's ten daily generations to land them on an error for a session
        // that saved perfectly well.
        publishCompletedSession(4);
        getSessionById.mockResolvedValue(savedRow('expired', null));

        render(<SessionPage />);

        expect(await screen.findByTestId('practice-loop-review-not-ready')).toBeInTheDocument();
        // Long enough for an auto-fire to have happened if the gate were wrong.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(invoke).not.toHaveBeenCalled();
    });

    it('P2/P5 CASUALTY: a transcript that was never captured also withholds', async () => {
        publishCompletedSession(4);
        getSessionById.mockResolvedValue(savedRow('not_captured', null));

        render(<SessionPage />);

        expect(await screen.findByTestId('practice-loop-review-not-ready')).toBeInTheDocument();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(invoke).not.toHaveBeenCalled();
    });

    it('#2187 Codex P2: a saved take whose transcript was not saved still shows its one saved action, with no coaching request', async () => {
        publishCompletedSession(4);
        getSessionById.mockResolvedValue(savedRow('not_captured', null));
        vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke }, from: (table: string) => ({ select: () => {
            const query = { eq: () => query, maybeSingle: async () => ({ data: table === 'sessions' ? { id: 'session-complete-1', product: 'open_mic',
                next_action_signal: SLOW_SIGNAL, ai_suggestions: null, transcript_state: 'not_captured', duration: 60 } : null, error: null }) };
            return query;
        } }) } as unknown as ReturnType<typeof getSupabaseClient>);

        render(<SessionPage />);

        expect(await screen.findByTestId('practice-loop-review-not-ready')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', 'session-complete-1'));
        expect(screen.getAllByTestId('review-next-action')).toHaveLength(1);
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(SAVED_ACTION.replace(/\.$/, ''));
        expect(invoke).not.toHaveBeenCalledWith('get-ai-suggestions', expect.anything());
    });

    it('CASUALTY: a STALLED read settles as unavailable WITH Retry, not a permanent spinner', async () => {
        // The read that never answers. `reviewFetching` stays true forever, so the notice reported
        // "Loading your transcript…" indefinitely — and Retry belongs to the FAILED reading, not the
        // pending one, so the user was left on a spinner with nothing to press for a session that saved
        // perfectly well.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4);
            getSessionById.mockReturnValue(new Promise(() => { /* never settles */ }));

            render(<SessionPage />);

            // Before the bound: still honestly pending, and no recovery offered yet.
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'pending');

            await exhaustReviewReadBudget();

            // After it: the honest statement is "we could not load it", which is the reading that offers
            // recovery.
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');
            expect(screen.getByTestId('review-transcript-retry')).toBeInTheDocument();
            // FAIL-CLOSED PRESERVED: a stall must never become a doomed automatic request.
            expect(invoke).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: Retry re-READS and recovers — it does not regenerate', async () => {
        vi.useFakeTimers();
        try {
            publishCompletedSession(4);
            getSessionById.mockReturnValue(new Promise(() => { /* stalls */ }));
            render(<SessionPage />);
            await exhaustReviewReadBudget();
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');

            // The server answers on the retry.
            getSessionById.mockResolvedValue(savedRow('available'));
            invoke.mockResolvedValue({
                data: { suggestions: {
                    version: 'gemini_coaching_v1', what_worked: 'Clear opening.',
                    what_to_try_next: 'Lead with the recommendation.',
                } },
                error: null,
            });
            // Real timers from here: the recovery is asynchronous and `waitFor` cannot advance a fake
            // clock. The bound has already been exercised above; what follows is the recovery itself.
            vi.useRealTimers();
            await act(async () => { screen.getByTestId('review-transcript-retry').click(); });

            // Recovered: the retry RE-READ the saved row rather than regenerating coaching, and the
            // bound reset with the new read.
            await waitFor(() => expect(screen.queryByTestId('review-transcript-notice')).toBeNull());
            expect(getSessionById.mock.calls.length).toBeGreaterThan(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: a stalled read for one session cannot condemn the NEXT session', async () => {
        // The timeout verdict belongs to the read that earned it. Carrying it across sessions would mark
        // a perfectly readable transcript unavailable because a previous one stalled.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4);
            getSessionById.mockReturnValue(new Promise(() => { /* stalls */ }));
            const view = render(<SessionPage />);
            await exhaustReviewReadBudget();
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');
            view.unmount();

            // A new session, which reads cleanly.
            useSessionStore.getState().resetSession();
            getSessionById.mockResolvedValue(savedRow('available'));
            publishCompletedSession(4);
            render(<SessionPage />);
            await act(async () => { await vi.advanceTimersByTimeAsync(100); });

            expect(screen.queryByTestId('review-transcript-notice')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: a timed-out verdict does not carry into the NEXT read in the same mount', async () => {
        // The bound belongs to the read that earned it. Without resetting per read, one stalled session
        // would mark every later session unavailable for the life of the page — and unmounting is not the
        // production shape: the user records again on the same screen.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4, 'session-stalled');
            getSessionById.mockReturnValue(new Promise(() => { /* stalls */ }));
            render(<SessionPage />);
            await exhaustReviewReadBudget();
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');

            // Real timers from here: `waitFor` cannot advance a fake clock, and the bound has already
            // been exercised above.
            vi.useRealTimers();

            // A NEW session on the same mounted page whose read is STILL IN FLIGHT.
            //
            // This is the case that discriminates. Asserting the notice disappears would prove nothing:
            // it disappears whenever the transcript resolves as available, flag or no flag. The flag only
            // decides what an UNAVAILABLE view is called — "loading" or "we could not load it" — so the
            // second read has to still be pending for the difference to be visible.
            getSessionById.mockReturnValue(new Promise(() => { /* the next read is pending too */ }));
            await act(async () => { publishCompletedSession(4, 'session-next'); });

            // Pending, not the previous read's verdict. Without the per-read reset this still says
            // `unavailable`, telling the user a session we have not finished asking about is unreadable.
            await waitFor(() => expect(screen.getByTestId('review-transcript-notice'))
                .toHaveAttribute('data-outcome', 'pending'));
        } finally {
            vi.useRealTimers();
        }
    });

    // ---------------------------------------------------------------------------------------------
    // #1422 Codex P2 — AN ABANDONED READ'S ANSWER MUST NOT BECOME THE REVIEW.
    //
    // The first version bounded the UI and left the request running, and its casualties used promises
    // that NEVER resolve — a combination that cannot fail, because if nothing ever arrives a test
    // proves nothing about what happens when something arrives late.
    //
    // What is guaranteed here is at the CACHE, not the wire: a cancelled query's result is discarded
    // rather than published under its key. Aborting the request itself was implemented twice and
    // reverted — it killed reads that were going to succeed. See `useSession`.
    // ---------------------------------------------------------------------------------------------

    it('CASUALTY: the first bound RE-READS rather than stranding the review', async () => {
        // This is the regression CI caught. Cancelling on the first bound and stopping there took the
        // Focus Points coverage card away from anyone whose first read merely ran long — permanently,
        // with no request left in flight and nothing on screen yet offering Retry. Abandoning the
        // obsolete request has to come with a fresh one.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4, 'session-slow');
            getSessionById.mockReturnValue(new Promise(() => { /* the first read runs long */ }));
            render(<SessionPage />);
            expect(getSessionById.mock.calls.length).toBe(1);

            await act(async () => { vi.advanceTimersByTime(15_000); });
            await settleMicrotasks();

            // A SECOND read is in flight, and the surface still says pending — not "we could not load
            // it", because we are in fact still asking.
            expect({ reads: getSessionById.mock.calls.length }).toEqual({ reads: 2 });
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'pending');
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: an abandoned read that answers LATE cannot publish its row', async () => {
        // Each read gets its OWN promise, because that is the shape of the defect: the ABANDONED first
        // request answers while a newer one is still in flight. A shared promise cannot express that —
        // resolving it settles both reads at once, so the test could not say which one published.
        //
        // The provider here also IGNORES the abort and answers anyway, which is realistic: aborting is a
        // request to stop, not a guarantee. A promise that never resolves — what the first version of
        // these casualties used — cannot detect late publication at all.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4, 'session-late');
            const settlers: Array<(row: unknown) => void> = [];
            getSessionById.mockImplementation(() => new Promise((resolve) => { settlers.push(resolve); }));

            render(<SessionPage />);
            await act(async () => { vi.advanceTimersByTime(15_000); });
            await settleMicrotasks();

            // The first read was abandoned and a second is in flight.
            expect({ reads: settlers.length }).toEqual({ reads: 2 });

            await act(async () => {
                settlers[0](savedRow('available', 'A completed saved transcript', 'session-late'));
                await vi.advanceTimersByTimeAsync(50);
            });

            // The abandoned answer must not become the review. Publishing it would resurrect a read we
            // stopped believing — and, worse, grant readiness and fire the automatic request off it.
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'pending');
            expect(invoke).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: Retry clears the verdict — the fresh read reads as PENDING, not still-failed', async () => {
        // The existing recovery casualty above cannot catch this. It lets the retry SUCCEED, and once the
        // transcript is available the notice disappears whether or not the stale verdict was cleared —
        // the same non-discriminating shape that hid the inert retry in the first place.
        //
        // The difference is only visible while the SECOND read is still in flight: a cleared verdict says
        // "asking again", a stale one says "we could not load it" underneath a request that is running.
        // That second reading is the dead end this whole finding is about.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4);
            getSessionById.mockReturnValue(new Promise(() => { /* stalls */ }));
            render(<SessionPage />);
            await exhaustReviewReadBudget();
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');

            vi.useRealTimers();

            // The retry's read is ALSO still pending.
            getSessionById.mockReturnValue(new Promise(() => { /* the re-read is in flight */ }));
            await act(async () => { screen.getByTestId('review-transcript-retry').click(); });

            await waitFor(() => expect(screen.getByTestId('review-transcript-notice'))
                .toHaveAttribute('data-outcome', 'pending'));
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: a saved session is READ even when the optional analysis never publishes', async () => {
        // `finalizedAnalysis` is published only when the finalized reconciliation ALSO succeeded, and
        // that reconciliation's failure is explicitly caught as non-fatal. A session could therefore
        // save perfectly, reach the after-state, and leave the review reader with no id at all: the
        // query never enabled, the settling expression never false, and the saved transcript replaced
        // indefinitely by "Loading your transcript…" for a session that had finished saving.
        //
        // The store here is in exactly that state — persisted id present, analysis absent.
        const store = useSessionStore.getState();
        store.setFinalizedWordCount(4);
        store.setFinalizedFillerData({});
        store.setFinalizedFillerCount(0);
        store.setCompletedSessionId('session-complete-1');
        store.setFinalizedAnalysis(null);

        getSessionById.mockResolvedValue(savedRow('available'));
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });

        render(<SessionPage />);

        // The saved row is read from the persisted id, so the review appears.
        await waitFor(() => expect(getSessionById).toHaveBeenCalledWith('session-complete-1'));
        await waitFor(() => expect(screen.queryByTestId('review-transcript-notice')).toBeNull());
    });

    it('CASUALTY: without the optional analysis, an UNAVAILABLE transcript still settles', async () => {
        // The other half of the same defect, and the half the successful-read casualty cannot see.
        //
        // The settling expression waited on `finalizedAnalysis`. When the optional reconciliation fails
        // that value never arrives, so the expression stayed true for the rest of the session and the
        // surface claimed to be loading FOREVER — even for a transcript the server had already told us
        // was gone. The user is shown a spinner instead of the honest sentence, and never offered the
        // retry that belongs to it.
        const store = useSessionStore.getState();
        store.setFinalizedWordCount(4);
        store.setFinalizedFillerData({});
        store.setFinalizedFillerCount(0);
        store.setCompletedSessionId('session-complete-1');
        store.setFinalizedAnalysis(null);

        // The server ANSWERS, and the answer does not yield a readable transcript. `expired` would not
        // discriminate here — that reading short-circuits the notice's copy — so this is the plain
        // unreadable case, which is the one the settling flag actually governs.
        getSessionById.mockResolvedValue(null);

        render(<SessionPage />);

        // It SETTLES. The exact settled reading is the server's — here `expired`, which is more precise
        // than a generic failure — and what matters is that it is no longer claiming to be loading.
        // It SETTLES: the honest sentence and the retry that belongs to it, not a permanent spinner for
        // a session the server has already answered about.
        await waitFor(() => expect(screen.getByTestId('review-transcript-notice'))
            .toHaveAttribute('data-outcome', 'unavailable'));
        expect(screen.getByTestId('review-transcript-notice')).not.toHaveTextContent(/Loading your transcript/i);
        expect(screen.getByTestId('review-transcript-retry')).toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });

    it('CASUALTY: without the optional analysis, the automatic review STILL fires', async () => {
        // The other half of the persistence fallback, and the half that was missing. The reader was moved
        // onto the persisted id; `AISuggestions` and its readiness condition were not. So in exactly the
        // state the fallback exists for — reconciliation failed, transcript saved and readable — the
        // transcript loaded and the review never ran, with a Retry control that could not fire either.
        const store = useSessionStore.getState();
        store.setFinalizedWordCount(4);
        store.setFinalizedFillerData({});
        store.setFinalizedFillerCount(0);
        store.setCompletedSessionId('session-complete-1');
        store.setFinalizedAnalysis(null);          // the optional analysis never published

        getSessionById.mockResolvedValue(savedRow('available'));
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });

        render(<SessionPage />);

        // The automatic post-save submission fires against the PERSISTED id.
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
    });

    it('CASUALTY: TWO CONSECUTIVE TAKES — the second must not review the first', async () => {
        // "Practice this again" does not unmount the page. `showAnalyticsPrompt` stays true and the
        // saved-session query can still hold take one's available transcript, so if the completed-session
        // identity outlives its take, the moment take two finalizes the after-state remounts the review
        // and authorizes an automatic request for the PREVIOUS session.
        //
        // That is not only a wrong render: it replays stale coaching, duplicates its telemetry, and — if
        // take one's review was not cached — spends a generation from the user's daily budget on the
        // wrong take. Budget is the part that cannot be undone by a refresh.
        publishCompletedSession(4, 'session-take-one');
        getSessionById.mockResolvedValue(savedRow('available', 'take one transcript', 'session-take-one'));
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });

        render(<SessionPage />);
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-take-one', 'open_mic')));
        invoke.mockClear();

        // Take two begins. The controller supersedes the previous take's finalized signal AND its
        // completed-session identity; nothing here unmounts the page or clears the prompt.
        await act(async () => {
            const store = useSessionStore.getState();
            store.setFinalizedAnalysis(null);
            store.setCompletedSessionId(null);
        });

        // No request may fire for take one, and none may fire at all until take two has saved.
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
        expect({ requestsForPreviousTake: invoke.mock.calls.length }).toEqual({ requestsForPreviousTake: 0 });
    });

    it('P2/P5 CASUALTY: an UNSETTLED read withholds — unknown is not permission', async () => {
        // The read has not answered yet. "We do not know whether a transcript is there" must not fire a
        // request on optimism; the request is not free.
        publishCompletedSession(4);
        getSessionById.mockReturnValue(new Promise(() => { /* never settles */ }));

        render(<SessionPage />);

        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(invoke).not.toHaveBeenCalled();
    });

    it('P2/P5: readiness follows the SERVER, not the local word count', async () => {
        // The mirror of the above: zero locally-counted words but a transcript the server retained is
        // ready. The local count was never the authority — it just looked like one.
        publishCompletedSession(0);
        getSessionById.mockResolvedValue(savedRow('available'));
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });

        render(<SessionPage />);

        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
    });

    it('MEASUREMENT: the whole two-attempt budget issues exactly two reads, never a third', async () => {
        // The budget is two attempts. Anything that issues a third read spends a request the bound
        // never accounted for, and the surface can then settle unavailable while a request it does not
        // know about is still in flight. Counting reads across BOTH bounds is the only way to see it:
        // a single-bound count cannot distinguish a chained refetch that deduped from one that did not.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4, 'session-budget');
            getSessionById.mockReturnValue(new Promise(() => { /* every read runs long */ }));
            render(<SessionPage />);
            expect(getSessionById.mock.calls.length, 'the initial read').toBe(1);

            await act(async () => { vi.advanceTimersByTime(15_000); });
            await settleMicrotasks();
            const afterFirstBound = getSessionById.mock.calls.length;

            await act(async () => { vi.advanceTimersByTime(15_000); });
            await settleMicrotasks();
            const afterSecondBound = getSessionById.mock.calls.length;

            expect({ afterFirstBound, afterSecondBound }).toEqual({ afterFirstBound: 2, afterSecondBound: 2 });
            // ...and the budget is genuinely spent: the surface has settled, not still asking.
            expect(screen.getByTestId('review-transcript-notice')).toHaveAttribute('data-outcome', 'unavailable');
        } finally {
            vi.useRealTimers();
        }
    });

    it('JOURNEY A→B: take A reviewed, Practice again, take B saved — Gemini is asked for B and never again for A', async () => {
        // The PM-specified journey, end to end in one mount, because that is how the user meets it:
        // nobody unmounts the page between takes. `showAnalyticsPrompt` stays true throughout, so every
        // guard that protects take B has to hold while take A's review is still on screen.
        //
        // The existing consecutive-takes casualty stops at "B does not review A". This one continues
        // through B's own save and asserts the POSITIVE half: B is reviewed, with B's persisted id, and
        // A's id never appears in a request again after B starts. Without the positive half a page that
        // simply stopped reviewing anything would pass.
        publishCompletedSession(4, 'session-take-A');
        getSessionById.mockResolvedValue(savedRow('available', 'take A transcript', 'session-take-A'));
        invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });

        render(<SessionPage />);
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-take-A', 'open_mic')));
        const takeA = (invoke.mock.calls[invoke.mock.calls.length - 1][1] as { body: CoachingBody }).body;

        // ---- "Practice again": take B STARTS. The controller supersedes A's finalized signal and its
        // completed-session identity at the accepted-start boundary. Nothing unmounts the page.
        invoke.mockClear();
        await act(async () => {
            const store = useSessionStore.getState();
            store.setFinalizedAnalysis(null);
            store.setCompletedSessionId(null);
        });

        // While B is recording there is no completed session at all, so no review may be requested.
        await settleMicrotasks();
        expect(invoke, 'a recording take has nothing to review').not.toHaveBeenCalled();

        // ---- Take B STOPS and SAVES. Its own persisted row becomes the review authority.
        getSessionById.mockResolvedValue(savedRow('available', 'take B transcript', 'session-take-B'));
        await act(async () => {
            publishCompletedSession(7, 'session-take-B');
        });

        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-take-B', 'open_mic')));

        // THE CLAIM: after B started, every request belongs to B. Asserting only "B was requested"
        // would pass while A was requested too — which is the exact defect, because a duplicate
        // request for A spends a generation from the user's daily budget on the wrong take.
        const requestedIds = invoke.mock.calls.map(
            (call) => (call[1] as { body: { sessionId: string } }).body.sessionId,
        );
        expect(requestedIds, 'every post-B request is for B').toEqual(
            requestedIds.map(() => 'session-take-B'),
        );
        expect(requestedIds, 'take A is never requested again').not.toContain('session-take-A');
        expect(requestedIds.length, 'B is reviewed exactly once').toBe(1);
        // #1589: B is a NEW review lifecycle — its diagnostic identity is never A's, so a report about B cannot be
        // correlated to A's request (and vice versa).
        const takeB = (invoke.mock.calls[0][1] as { body: CoachingBody }).body;
        expect(takeB.diagnostic_request_id, 'take B gets its own request id').not.toBe(takeA.diagnostic_request_id);
        expect(takeB.diagnostic_attempt_id, 'take B gets its own attempt id').not.toBe(takeA.diagnostic_attempt_id);
        expect(takeB.client_attempt, 'B starts its own lifecycle at attempt 1').toBe(1);
    });

    it('CASUALTY: a read RETIRED by a session change cannot publish under its old identity', async () => {
        // The retirement case, distinct from the bound case above: the observer is not cancelled by a
        // timeout, it is retired because the page moved to a different session. The wire request is
        // deliberately NOT aborted anywhere in this codebase, so take A's read really does answer after
        // take B has taken over, and the question is whether that answer can still reach the surface.
        vi.useFakeTimers();
        try {
            publishCompletedSession(4, 'session-retired-A');
            const settlers: Array<(row: unknown) => void> = [];
            getSessionById.mockImplementation(() => new Promise((resolve) => { settlers.push(resolve); }));

            render(<SessionPage />);
            await settleMicrotasks();
            expect(settlers.length, "take A's read is in flight").toBe(1);

            // The page moves to take B while A's read is still outstanding.
            await act(async () => {
                const store = useSessionStore.getState();
                store.setFinalizedAnalysis(null);
                store.setCompletedSessionId(null);
                publishCompletedSession(7, 'session-retired-B');
            });
            await settleMicrotasks();

            // A's abandoned read answers LATE, with a perfectly valid row for A.
            await act(async () => {
                settlers[0](savedRow('available', 'take A transcript', 'session-retired-A'));
                await vi.advanceTimersByTimeAsync(50);
            });

            // It must not become B's review, and it must not authorize a request for A.
            const requestedIds = invoke.mock.calls.map(
                (call) => (call[1] as { body: { sessionId: string } }).body.sessionId,
            );
            expect(requestedIds, 'the retired identity must never be requested').not.toContain('session-retired-A');
            expect(screen.queryByText('take A transcript'), "A's row must not render as B's review").toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('CASUALTY: a retired read cannot leave an obsolete transcript in the five-minute cache', async () => {
        // THE REACHABLE HARM, which my earlier casualty missed by asking the wrong question.
        //
        // That one asked whether A's late answer could change B's CURRENT surface. It cannot — a
        // retired read lands under its own key. But `useSession` sets `staleTime` to five minutes and
        // the wire request is deliberately never aborted, so A's answer really does arrive and really
        // does sit FRESH under `['session', A]`. A user who goes back to A inside that window is then
        // served a transcript that B's save has since expired.
        //
        // PRODUCTION CACHE TIMING IS REQUIRED HERE. The shared test render builds its QueryClient with
        // `gcTime: 0`, which collects A's entry the instant its observer retires — under it this
        // casualty cannot fail, and the earlier version of it duly passed with the cancellation
        // removed. A nested provider with production-like timing takes precedence for the page.
        let answerA!: (row: unknown) => void;
        getSessionById.mockImplementationOnce(() => new Promise((resolve) => { answerA = resolve; }));

        publishCompletedSession(4, 'session-cache-A');
        const productionCache = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 5 * 60 * 1000, staleTime: 5 * 60 * 1000 } },
        });
        render(<SessionPage />, {
            wrapper: ({ children }: { children: React.ReactNode }) => (
                <QueryClientProvider client={productionCache}>{children}</QueryClientProvider>
            ),
        });
        await settleMicrotasks();

        // ---- The observer retires: the page moves to take B.
        await act(async () => {
            const store = useSessionStore.getState();
            store.setFinalizedAnalysis(null);
            store.setCompletedSessionId(null);
            publishCompletedSession(7, 'session-cache-B');
        });
        getSessionById.mockResolvedValue(savedRow('available', 'take B transcript', 'session-cache-B'));
        await settleMicrotasks();

        // ---- A's abandoned read answers LATE with what was true when it was issued.
        await act(async () => {
            answerA(savedRow('available', 'obsolete take A transcript', 'session-cache-A'));
            await Promise.resolve();
        });

        // ---- B's save expired A. A later observer navigates back to A.
        getSessionById.mockResolvedValue(savedRow('expired', null, 'session-cache-A'));
        await act(async () => {
            const store = useSessionStore.getState();
            store.setFinalizedAnalysis(null);
            store.setCompletedSessionId(null);
            publishCompletedSession(4, 'session-cache-A');
        });
        await settleMicrotasks();
        await settleMicrotasks();

        // THE OBSERVABLE. `ReviewTranscriptNotice` renders nothing when the view is `available`, and
        // renders with `data-outcome="expired"` when the server says the transcript is gone. So:
        //
        //   - cancelled retired read  -> A's cache entry is discarded, the re-observation issues a
        //                                FRESH read, the server says expired, the notice appears;
        //   - uncancelled retired read -> A's late `available` row is still fresh under its key, is
        //                                served without refetching, and the notice is ABSENT while the
        //                                user reads a transcript that no longer exists.
        //
        // Asserting on the absence of the text was not enough — the page does not render raw
        // transcript text at this surface, so that assertion passed either way.
        const notice = await screen.findByTestId('review-transcript-notice');
        expect(notice, 'the re-read must reach the server, not the retired answer')
            .toHaveAttribute('data-outcome', 'expired');
    });

    // ── #1258 (runbook v12, PM order item 4) — Focus Points coaching waits for its saved point results ──────────
    const FOCUS_BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Updates get lost', 'Shared board'], topic: 'Weekly handoff' };
    const PAIR = { data: { suggestions: {
        version: 'gemini_coaching_v1', what_worked: 'Clear opening on scattered updates.', what_to_try_next: 'Signpost the shared board earlier.',
    } }, error: null };

    it('#1258 Focus Points: NO coaching request until the point results are finalized, then one request marked focus_points', async () => {
        publishCompletedSession(4);
        useSessionStore.getState().setCompletedObjectiveBrief(FOCUS_BRIEF);
        invoke.mockResolvedValue(PAIR);
        render(<SessionPage />);

        // Saved and transcript-ready, but the Focus results are not written yet: asking now would find none.
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(invoke).not.toHaveBeenCalled();

        act(() => {
            useSessionStore.getState().setObjectiveCoverageResult([
                { id: 'p1', label: 'Updates get lost', status: 'covered' },
                { id: 'p2', label: 'Shared board', status: 'missing' },
            ]);
        });
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'focus_points')));
        expect(invoke).toHaveBeenCalledTimes(1);
    });

    it('#1258 CASUALTY: a Focus Points check that ENDED without results says so — no request, no retry, no stale copy', async () => {
        publishCompletedSession(4);
        useSessionStore.getState().setCompletedObjectiveBrief(FOCUS_BRIEF);
        useSessionStore.getState().setObjectiveCoverageFailed();
        render(<SessionPage />);

        expect(await screen.findByTestId('practice-loop-review-blocked'))
            .toHaveTextContent('Coaching uses your Focus Points results, and we couldn’t check them for this take. Your session is saved.');
        expect(screen.queryByTestId('practice-loop-review-not-ready')).not.toBeInTheDocument();
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(invoke).not.toHaveBeenCalled();
    });

    it('#1258 CONTROL: an Open Mic take is not held for Focus results', async () => {
        publishCompletedSession(4);
        useSessionStore.getState().setObjectiveCoverageFailed(); // irrelevant to Open Mic
        invoke.mockResolvedValue(PAIR);
        render(<SessionPage />);
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
    });
});

describe('#1258 PR A — next-take prewarm and page visibility (Codex r4291244687)', () => {
    const setVisibility = (state: 'visible' | 'hidden') => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    };
    // Only THIS block's own spies are restored — a global restore would also undo the setup's observer mocks.
    const spies: Array<{ mockRestore: () => void }> = [];
    const spy = <T extends { mockRestore: () => void }>(s: T): T => { spies.push(s); return s; };
    afterEach(() => { setVisibility('visible'); spies.splice(0).forEach((s) => s.mockRestore()); });

    it('a review that became eligible while HIDDEN prewarms when the tab becomes visible again', async () => {
        const { speechRuntimeController } = await import('@/services/SpeechRuntimeController');
        const prepare = spy(vi.spyOn(speechRuntimeController, 'prepareNextTake').mockResolvedValue(undefined));
        invoke.mockResolvedValue({ data: null, error: null });
        setVisibility('hidden');
        act(() => { useSessionStore.getState().setRuntimeState('READY'); });
        publishCompletedSession(4);
        render(<SessionPage />);
        await settleMicrotasks();
        expect(prepare, 'nothing is prepared while the page is hidden').not.toHaveBeenCalled();

        setVisibility('visible');
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await waitFor(() => expect(prepare).toHaveBeenCalledWith('private'));
    });

    it('a review that is NO LONGER eligible when the tab returns (an unresolved save appeared) is not prepared — visibility is not permission', async () => {
        const { speechRuntimeController } = await import('@/services/SpeechRuntimeController');
        const prepare = spy(vi.spyOn(speechRuntimeController, 'prepareNextTake').mockResolvedValue(undefined));
        invoke.mockResolvedValue({ data: null, error: null });
        setVisibility('hidden');
        act(() => { useSessionStore.getState().setRuntimeState('READY'); });
        publishCompletedSession(4);
        render(<SessionPage />);
        await settleMicrotasks();
        act(() => { useSessionStore.getState().setEngineSelectionLock(true, 'full_save'); });
        setVisibility('visible');
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await settleMicrotasks();
        expect(prepare).not.toHaveBeenCalled();
    });

    it('the visibility listener is removed on unmount: a later tab return prepares nothing', async () => {
        const { speechRuntimeController } = await import('@/services/SpeechRuntimeController');
        const prepare = spy(vi.spyOn(speechRuntimeController, 'prepareNextTake').mockResolvedValue(undefined));
        const added = spy(vi.spyOn(document, 'addEventListener'));
        const removed = spy(vi.spyOn(document, 'removeEventListener'));
        invoke.mockResolvedValue({ data: null, error: null });
        setVisibility('hidden');
        act(() => { useSessionStore.getState().setRuntimeState('READY'); });
        publishCompletedSession(4);
        const { unmount } = render(<SessionPage />);
        await settleMicrotasks();
        const handlers = added.mock.calls.filter(([type]) => type === 'visibilitychange').map(([, h]) => h);
        expect(handlers.length, 'the page listens for tab return').toBeGreaterThan(0);
        unmount();
        const removedHandlers = removed.mock.calls.filter(([type]) => type === 'visibilitychange').map(([, h]) => h);
        expect(handlers.every((h) => removedHandlers.includes(h)), 'every visibility listener the page added is removed').toBe(true);
        setVisibility('visible');
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await settleMicrotasks();
        expect(prepare).not.toHaveBeenCalled();
    });
});

describe('PO 2026-11-30 — the review keeps the product its take was RECORDED as', () => {
    it('Open Mic take → Focus Points queued and applied at unlock → the review still requests Open Mic coaching', async () => {
        // The controller publishes the locked product at the RECORDING boundary.
        useSessionStore.getState().setReviewedTakeProduct('open_mic');
        publishCompletedSession(4);
        // The queued Focus choice is applied once the lock releases: it binds the NEXT take's brief.
        useSessionStore.getState().setActiveObjectiveBrief({ projectId: 'p-next', briefId: 'b-next', points: ['Budget', 'Timeline'], topic: 'Next', paceGuideSecPerPoint: null });
        invoke.mockResolvedValue({
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Lead with the example.' } },
            error: null,
        });
        render(<SessionPage />);
        // Without the recorded product this review would wait for Focus coverage that an Open Mic take never has.
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
        expect(invoke.mock.calls.every((call) => (call[1] as { body: { product?: string } }).body.product === "open_mic")).toBe(true);
        // The review SURFACE is the Open Mic review too — no Focus rail from the next take's brief.
        expect(await screen.findByTestId('open-mic-practice-loop-review')).toBeInTheDocument();
        expect(screen.queryByTestId('focus-practice-loop-review')).toBeNull();
        // The next take is still Focus Points: the choice was applied, not discarded.
        expect(useSessionStore.getState().activeObjectiveBrief?.briefId).toBe('b-next');
    });

    it('recovered review with no recorded product: the fallback uses the SAVED take, never the next take\'s active draft', async () => {
        expect(useSessionStore.getState().reviewedTakeProduct).toBeNull();
        publishCompletedSession(4);
        useSessionStore.getState().setActiveObjectiveBrief({ projectId: 'p-next', briefId: 'b-draft', points: ['Budget'], topic: 'Draft', paceGuideSecPerPoint: null });
        invoke.mockResolvedValue({
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Lead with the example.' } },
            error: null,
        });
        render(<SessionPage />);
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('get-ai-suggestions', coachingRequest('session-complete-1', 'open_mic')));
    });

    it('Focus take on set A, set B queued and applied at unlock → the review shows set A, never set B', async () => {
        useSessionStore.getState().setReviewedTakeProduct('focus_points');
        publishCompletedSession(4);
        useSessionStore.getState().setCompletedObjectiveBrief({ projectId: 'p-1', briefId: 'b-A', points: ['Alpha budget point'], topic: 'A', paceGuideSecPerPoint: null });
        useSessionStore.getState().setObjectiveCoverageResult([]);
        useSessionStore.getState().setActiveObjectiveBrief({ projectId: 'p-1', briefId: 'b-B', points: ['Bravo timeline point'], topic: 'B', paceGuideSecPerPoint: null });
        render(<SessionPage />);
        expect(await screen.findByTestId('focus-practice-loop-review')).toBeInTheDocument();
        expect(screen.getAllByText(/Alpha budget point/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/Bravo timeline point/)).toBeNull();
    });

    it('click-through: Open Mic take → Focus B queued → settle → Practice again STARTS Open Mic, not Focus B', async () => {
        let briefAtStart: unknown = 'not-started';
        const start = vi.fn(async () => { briefAtStart = useSessionStore.getState().activeObjectiveBrief; });
        mockLifecycle.mockReturnValue({ ...lifecycle(), handleStartStop: start } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
        // The progress gate is resolved for this owner, as after any ordinary saved take.
        useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'owner-1' });
        useSessionStore.getState().setReviewedTakeProduct('open_mic');
        publishCompletedSession(4);
        // Focus B was queued during the Open Mic take and applied at unlock.
        useSessionStore.getState().setActiveObjectiveBrief({ projectId: 'p-1', briefId: 'b-B', points: ['Bravo timeline point'], topic: 'B', paceGuideSecPerPoint: null });
        invoke.mockResolvedValue({
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Lead with the example.' } },
            error: null,
        });
        render(<SessionPage />);
        const again = await screen.findByTestId('verdict-practice-again');
        await act(async () => { again.click(); });
        // The mode the controller snapshots at Start is whatever brief is bound when Start is called: none.
        await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
        expect(briefAtStart).toBeNull();
    });
});

/**
 * PO (Dec 13): BOTH coaching providers fail after a take saves. The Edge answers 502 once the whole Auto order failed
 * (selected Gemini, Claude, the other Gemini). On the real page, in the journey a person runs without leaving it, the
 * failure must not hide the save, must not show the previous take's advice, and must not repeat the take or the request.
 */
describe('PO Dec 13 — both coaching providers fail after take B saves', () => {
    const ADVICE_A = { version: 'gemini_coaching_v1', what_worked: 'Take A opened clearly.', what_to_try_next: 'Take A: lead with the recommendation.' };
    const bothProvidersFailed = () => {
        const body = {
            error: 'AI coaching could not be generated. Please try again.', reason: 'provider_http_5xx',
            diagnostics: { request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
                phase: 'provider', reason: 'provider_http_5xx', status: 502, provider_status: 503, provider: 'google_gemini',
                configured_model: 'gemini-3.6-flash', observed_model: null, source: 'fresh', provider_attempts: 3, fallback_mode: 'auto',
                fallback_path: 'selected_gemini>claude>other_gemini', fallback_moved: true, fallback_claude: 'reserved', fallback_override: 'none' },
        };
        const err = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
            name: 'FunctionsHttpError', context: new Response(JSON.stringify(body), { status: 502 }) });
        return { data: null, error: err };
    };

    it('JOURNEY A→B: A coached, Practice again, B saved and every provider fails — B says saved, keeps its take, shows none of A, asks once', async () => {
        const start = vi.fn();
        mockLifecycle.mockReturnValue({ ...lifecycle(), handleStartStop: start } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
        publishCompletedSession(4, 'session-take-A');
        getSessionById.mockResolvedValue(savedRow('available', 'take A transcript', 'session-take-A'));
        invoke.mockResolvedValue({ data: { suggestions: ADVICE_A }, error: null });

        render(<SessionPage />);
        expect(await screen.findByText(ADVICE_A.what_worked)).toBeInTheDocument();

        // Practice again: B starts (A's completed identity is superseded), then B stops and SAVES.
        await act(async () => {
            const store = useSessionStore.getState();
            store.setFinalizedAnalysis(null);
            store.setCompletedSessionId(null);
        });
        invoke.mockReset();
        invoke.mockResolvedValue(bothProvidersFailed());
        getSessionById.mockClear();
        getSessionById.mockResolvedValue(savedRow('available', 'take B transcript', 'session-take-B'));
        await act(async () => {
            publishCompletedSession(7, 'session-take-B');
            // B's save resolved the Progress gate for this owner with nothing owed (as the save caller does), so the
            // only thing left that could hold Practice again is the coaching failure itself.
            useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'owner-1' });
        });

        await waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal'));
        // Longer than the card's automatic-retry backoff: a retry that WOULD happen has happened by now.
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2_800)); });

        // The save is not hidden: the failed review states it, and the take's own saved words are still on the page.
        expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(/Your session is saved\./);
        expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal');
        expect((document.body.textContent ?? '').replace(/\s+/g, ' '), 'take B\'s saved words are still on the page').toContain('take B transcript');
        // No stale advice: nothing of A's review is anywhere on B's page.
        expect(screen.queryByText(ADVICE_A.what_worked)).not.toBeInTheDocument();
        expect(screen.queryByText(ADVICE_A.what_worked)).not.toBeInTheDocument();
        expect(screen.queryByTestId('ai-suggestions-pair')).not.toBeInTheDocument();
        // No duplicate request: B is asked exactly once, and A is never asked again.
        expect(invoke.mock.calls.map((call) => (call[1] as { body: CoachingBody }).body.sessionId)).toEqual(['session-take-B']);
        // No duplicate take: the failure starts nothing and reads B's saved row a bounded number of times, never A's.
        expect(start, 'a coaching failure never starts or saves another take').not.toHaveBeenCalled();
        expect(getSessionById.mock.calls.every(([id]) => id === 'session-take-B'), 'only B\'s saved row is read').toBe(true);
        expect(getSessionById.mock.calls.length, 'B\'s row is not re-read because coaching failed').toBeLessThanOrEqual(1);
        // The loop goes on without the review: Practice again stays available.
        expect(screen.getByTestId('verdict-practice-again')).toBeEnabled();
    }, 15_000);
});
