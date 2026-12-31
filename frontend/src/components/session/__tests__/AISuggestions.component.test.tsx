import React from 'react';
import { render, screen, cleanup, waitFor, within } from '../../../../tests/support/test-utils';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { POINTS_NOT_CREDITED } from '@/services/review/focusMeaningReview';
import AISuggestions from '@/components/session/AISuggestions';
import { deriveReviewState } from '@/components/session/reviewState';
import { OnDeviceCountsContext } from '@/components/session/onDeviceCounts';
import { getSupabaseClient } from '@/lib/supabaseClient';

// Mock dependencies

// The coaching UI does not initialize a speech decoder in these isolated tests.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

vi.mock('@/lib/supabaseClient');
// The failure counter is the subject of one casualty below, so it is observed rather than stubbed away.
vi.mock('@/services/practiceLoopTelemetry', async (orig) => {
    const actual = await orig<typeof import('@/services/practiceLoopTelemetry')>();
    return { ...actual, trackPracticeLoopReviewFailed: vi.fn() };
});
import { trackPracticeLoopReviewFailed } from '@/services/practiceLoopTelemetry';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import { __resetPracticeLoopTelemetryForTests } from '@/services/telemetry/practiceLoopTelemetry';
import { __resetJourneyIdentityForTests, beginJourney } from '@/services/telemetry/journeyIdentity';
import { reachedStages, __resetCompletionStagesForTests } from '@/services/telemetry/completionStages';
import { coachingDiagnosticForSession } from '@/services/coachingDiagnosticLink';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';

// #1835: these suites cover the coaching / transcript path as it runs once the owner has opted in.
beforeEach(() => { sessionStorage.clear(); grantPracticePrivacy(); });


const edgeFailureBody = (status: number, body: unknown) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
    const value = body as Record<string, unknown>;
    const reason = value.reason ?? value.code;
    if (typeof reason !== 'string') return body;
    return { ...value, diagnostics: { ...(value.diagnostics as Record<string, unknown> | undefined),
        status, reason } };
};
const edgeFailure = (status: number, body: unknown) => ({
    data: null, error: Object.assign(new Error('Flow returned a non-2xx status'), {
        name: 'FunctionsHttpError', context: Response.json(edgeFailureBody(status, body), { status }),
    }),
});
const ambiguousCopy = /couldn’t confirm whether the review finished/i;

const mockSupabaseClient = {
    functions: {
        invoke: vi.fn(),
    },
};

describe('AISuggestions Integration', () => {
    /** The card root, which carries the lifecycle observables (`data-lifecycle`, `data-retry-scheduled`). */
    const card = () => screen.getByTestId('ai-suggestions-card');

    beforeEach(() => {
        vi.clearAllMocks();
        // `clearAllMocks` keeps queued `mockResolvedValueOnce` answers; an answer one case queues but never consumes
        // (for example a retry the component under test does not make) must not reach the next case's request.
        mockSupabaseClient.functions.invoke.mockReset();
        vi.mocked(getSupabaseClient).mockReturnValue(mockSupabaseClient as unknown as ReturnType<typeof getSupabaseClient>);
    });

    afterEach(() => {
        cleanup();
        if (global.gc) {
            global.gc();
        }
    });

    /*
     * S-14 — while the review is still coming, the ON-DEVICE counts fill the space the verdict will occupy.
     * They are published by the view (the one owner of those numbers) and never stubbed: an unmeasured
     * value is omitted, not zeroed or dashed.
     */
    describe('S-14 — on-device counts fill the still-coming state', () => {
        it('CASUALTY (#1498 P2): the review is a navigable section with a heading that parents its subsections', () => {
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* in flight */ }));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-heading" />);
            // A styled paragraph named nothing: screen-reader users could not jump to the review.
            expect(screen.getByRole('heading', { level: 3, name: /practice loop review/i })).toBeInTheDocument();
        });

        it('#1258 D3: published on-device counts are never repeated in the review band, in any state (THIS RUN shows them)', () => {
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* in flight */ }));
            render(
                <OnDeviceCountsContext.Provider value={{ fillers: 6, wordsPerMinute: 122.4 }}>
                    <AISuggestions transcript="Hello world" canReview sessionId="s-counts" />
                </OnDeviceCountsContext.Provider>,
            );
            expect(card()).toHaveAttribute('data-lifecycle', 'pending');
            expect(screen.queryByTestId('on-device-counts')).toBeNull();
            expect(card().textContent ?? '').not.toMatch(/\bfillers\b|words ?\/ ?min/i);
        });

        it('no counts at all ⇒ no strip, rather than an empty box', () => {
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* in flight */ }));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-none" />);
            expect(screen.queryByTestId('on-device-counts')).toBeNull();
        });
    });

    describe('Initial State', () => {
        it('#1416 P2-4 — a reviewable session is already requesting, not waiting to be asked', () => {
            // There is no call-to-action state any more: the request fires on readiness. Asserting a
            // "Get my review" button here would be asserting the click-first product that P2-4
            // removed.
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* in flight */ }));
            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            expect(screen.getByText(/Practice Loop review/i)).toBeInTheDocument();
            // The contract is "a pending lifecycle is visible", not "a button says this". The card exposes
            // the lifecycle structurally and the chip is the only progress indicator (S-14: never a spinner
            // where the verdict goes).
            expect(card()).toHaveAttribute('data-lifecycle', 'pending');
            // A first wait has not failed, so it is never called a retry.
            expect(screen.getByTestId('ai-suggestions-in-progress')).toHaveTextContent('IN PROGRESS');
            expect(card()).not.toHaveTextContent(/retrying/i);
            // #1258 D3 (PM 6045315752): existing approved copy, and no promise that a result will arrive.
            expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent('Your review is on its way.');
        });

        it('an unreviewable session neither fires nor offers the control', () => {
            render(<AISuggestions transcript="" sessionId="session-test" />);

            expect(mockSupabaseClient.functions.invoke).not.toHaveBeenCalled();
            // Nothing is in flight and nothing failed, so no retry affordance is offered — and the card
            // says why instead of showing a dead control.
            expect(screen.queryByRole('button', { name: /^(try again|trying again…)$/i })).toBeNull();
            expect(screen.getByTestId('practice-loop-review-not-ready')).toBeInTheDocument();
            expect(card()).toHaveAttribute('data-lifecycle', 'idle');
        });
    });

    describe('#1422 P3 — a failed review is classified by the SERVER\'S STATUS, not by its prose', () => {
        // The classifier matched substrings: '403', 'quota', 'transcript', 'not found'. Reword any of those
        // upstream and every outcome silently reclassifies, so the user is told the wrong thing about their
        // own session. The status is what the server actually decided.
        const httpError = (status: number) => {
            if (status === 425) return edgeFailure(425, { code: 'focus_results_pending' });
            const err = new Error('server said something') as Error & { name: string; context: { status: number } };
            err.name = 'FunctionsHttpError';
            err.context = { status };
            return { data: null, error: err };
        };

        // #1258 (PM review of 2f33457e6) — 425 focus_results_pending is sent before quota or any provider work, so it is
        // WAITED OUT, not reported: the automatic after-Stop review must survive a brief lag in the saved Focus results.
        it('#1258: a 425 focus_results_pending is waited out and the next request\'s review renders — no failure reported', async () => {
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce(httpError(425))
                .mockResolvedValueOnce(httpError(425))
                // #1538: a Focus take's coaching carries Focus provenance.
                .mockResolvedValueOnce({ data: { suggestions: {
                    version: 'gemini_coaching_focus_v1', what_worked: 'Clear opening on the problem.', what_to_try_next: 'Signpost the second point.',
                } }, error: null });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-pending" product="focus_points" retryBackoffMs={10} />);
            // No finished meaning check here, so the review renders without the coach's sentence about the points (#16).
            expect(await screen.findByText(POINTS_NOT_CREDITED)).toBeInTheDocument();
            expect(screen.queryByText('Clear opening on the problem.')).not.toBeInTheDocument();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(3);
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
            expect(screen.queryByTestId('ai-suggestions-retry')).not.toBeInTheDocument();
        });

        it('waits for the model and renders coaching for the same saved take', async () => {
            const pending = Object.assign(new Error('readiness pending'), {
                name: 'FunctionsHttpError',
                context: Response.json({ code: 'coaching_model_pending', diagnostics: { status: 425, reason: 'coaching_model_pending' } }, { status: 425 }),
            });
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce({ data: null, error: pending })
                .mockResolvedValueOnce({ data: { suggestions: {
                    version: 'gemini_coaching_v1', what_worked: 'The opening was clear.', what_to_try_next: 'Name the next action.',
                } }, error: null });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-model-pending" product="open_mic" retryBackoffMs={10} />);
            expect(await screen.findByText('The opening was clear.')).toBeInTheDocument();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(2);
            for (const [, options] of mockSupabaseClient.functions.invoke.mock.calls) {
                expect(options?.body).toMatchObject({ sessionId: 's-model-pending', client_attempt: 1 });
            }
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
        });

        it('#1258: the pending wait is BOUNDED — after it, the ordinary terminal "unavailable" with a manual retry', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(httpError(425));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-pending-forever" product="focus_points" retryBackoffMs={10} />);
            expect(await screen.findByText(/the review didn't load/i)).toBeInTheDocument();
            // 3 waited-out 425s + the attempt that ends the lifecycle; never an unbounded loop.
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(4);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('unavailable');
        });

        it.each([
            [403, /cannot request a new review/i],
            [401, /cannot request a new review/i],
            [429, /temporarily limited/i],
            [409, /does not have a transcript available/i],
            // #1538: a product refusal (422) is "unavailable" — never the transcript-missing claim.
            [422, /the review didn't load/i],
            [404, /could not be found/i],
            [500, ambiguousCopy],
            [502, ambiguousCopy],
            [400, /the review didn't load/i],
        ])('status %i produces the matching copy', async (status, expected) => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(httpError(status as number));
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-${status}`} />);
            expect(await screen.findByText(expected as RegExp)).toBeInTheDocument();
        });

        it('CASUALTY: a network failure whose message CONTAINS "transcript" is not a data claim', async () => {
            // The exact defect. The old classifier saw "transcript" in a connectivity error and told the
            // user their saved session had no transcript available — a false statement about their stored
            // data, produced by a blip. Only a 409 licenses that sentence.
            const err = new Error('failed to fetch transcript for review') as Error & { name: string };
            err.name = 'FunctionsFetchError';
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: err });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-net" />);

            // The server-classified copy occupies the headline slot; the raw provider prose never reaches
            // the user.
            // The missing response is ambiguous: do not claim a missing transcript or retry generation.
            await waitFor(() => expect(card()).toHaveAttribute('data-lifecycle', 'terminal'), { timeout: 3000 });
            expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(/couldn’t confirm whether the review finished/i);
            expect(screen.queryByText(/does not have a transcript available/i)).toBeNull();
            expect(screen.getByTestId('ai-suggestions-headline').textContent).not.toMatch(/failed to fetch/i);
        });

        it('CASUALTY: prose alone cannot grant access_denied', async () => {
            // A 503 whose message happens to mention a pro plan must not read as an account restriction.
            const err = new Error('pro plan check unavailable: 403 upstream') as Error & { name: string; context: { status: number } };
            err.name = 'FunctionsHttpError';
            err.context = { status: 503 };
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: err });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-503" />);

            expect(await screen.findByText(ambiguousCopy)).toBeInTheDocument();
            expect(screen.queryByText(/cannot request a new review/i)).toBeNull();
        });

        it('the raw server prose never reaches the user', async () => {
            const err = new Error('PGRST116: row for relation "sessions" violates policy') as Error & { name: string; context: { status: number } };
            err.name = 'FunctionsHttpError';
            err.context = { status: 500 };
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: err });
            const { container } = render(<AISuggestions transcript="Hello world" canReview sessionId="s-prose" />);

            expect(await screen.findByText(ambiguousCopy)).toBeInTheDocument();
            expect(container.textContent).not.toContain('PGRST116');
            expect(container.textContent).not.toContain('relation');
        });
    });

    describe('#1473 — closed service_configuration code and failure-aware retry', () => {
        it.each([
            [402, 'RESOURCE_EXHAUSTED', /service credit balance is depleted/i],
            [429, 'RESOURCE_EXHAUSTED', /service rate limit was exceeded/i],
            [503, 'UNAVAILABLE', /service is temporarily unavailable/i],
            [500, 'UNKNOWN', /unknown error/i],
        ])('#1742 displays the closed upstream %i verdict without retrying or echoing provider prose', async (http, canonical, expected) => {
            const code = http >= 500 ? 'provider_http_5xx' : 'provider_http_4xx';
            const body = { code, error: 'secret transcript echoed by provider', diagnostics: {
                status: 502, reason: code, provider_status: http, provider_error_status: canonical,
                error_descriptor: { origin: 'provider', http_status: http, canonical_status: canonical, local_code: null },
            } };
            const error = Object.assign(new Error('raw provider prose'), { name: 'FunctionsHttpError',
                context: new Response(JSON.stringify(body), { status: 502 }) });
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error });
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-catalog-${http}`} retryBackoffMs={10} />);
            await waitFor(() => expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(expected));
            expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(`${canonical}:`);
            expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent('Your session is saved.');
            expect(screen.queryByText(/secret transcript|raw provider prose/i)).toBeNull();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('unavailable');
        });

        it('#1742 rejects a forged descriptor without changing the status-based account verdict', async () => {
            const error = Object.assign(new Error('raw provider prose'), { name: 'FunctionsHttpError',
                context: new Response(JSON.stringify({ code: 'provider_http_5xx', diagnostics: {
                    status: 502, reason: 'provider_http_5xx', provider_status: 503, provider_error_status: 'UNAVAILABLE',
                    error_descriptor: { origin: 'provider', http_status: 503, canonical_status: 'UNAVAILABLE', local_code: null },
                } }), { status: 403 }) });
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-catalog-forged" />);
            expect(await screen.findByText(/your account cannot request a new review/i)).toBeInTheDocument();
            expect(screen.queryByText(/service is temporarily unavailable/i)).toBeNull();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('access_denied');
        });

        const okResponse = {
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'State the ask first.' } },
            error: null,
        };
        /** A FunctionsHttpError whose `context` is a Response-like object with a readable JSON body. */
        const httpErrorWithBody = (status: number, body: () => Promise<unknown>) => {
            const err = new Error('Edge Function returned a non-2xx status code') as Error & { name: string; context: unknown };
            err.name = 'FunctionsHttpError';
            const context = new Response(null, { status });
            context.clone = () => ({ json: async () => edgeFailureBody(status, await body()) } as Response);
            err.context = context;
            return { data: null, error: err };
        };
        // An explicit 425 promises it is safe to retry after the saved precondition arrives.
        const safePending = () => httpErrorWithBody(425, async () => ({ reason: 'focus_results_pending' }));
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        // `vi.clearAllMocks()` keeps queued `mockResolvedValueOnce` answers. A case that queues an answer the component
        // under test never consumes would otherwise hand it to the NEXT case's first request.
        beforeEach(() => { mockSupabaseClient.functions.invoke.mockReset(); });

        it('CASUALTY: a 503 carrying service_configuration is terminal — one request, its own copy, one terminal report', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(
                httpErrorWithBody(503, async () => ({ error: 'AI coaching is unavailable right now.', code: 'service_configuration' })),
            );
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-config" retryBackoffMs={10} />);

            await waitFor(() => expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent("AI coaching is down. Your session is saved."));
            await sleep(60);
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            // A TERMINAL failure schedules nothing, so the RETRYING chip must not appear: claiming coaching
            // is on its way when the lifecycle has ended is a false promise (the bug this split fixed).
            expect(card()).toHaveAttribute('data-retry-scheduled', 'false');
            expect(card()).toHaveAttribute('data-lifecycle', 'terminal');
            expect(screen.queryByTestId('ai-suggestions-retrying')).toBeNull();
            expect(screen.getByTestId('ai-suggestions-headline').textContent).not.toMatch(/still coming/i);
            expect(card()).toHaveAttribute('data-review-state', 'error');
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('service_configuration');
        });

        // Second review 12-24: the daily-limit check failed before anything was sent, so nothing can be lost or paid twice.
        const quotaFailure = (attempts: unknown) => httpErrorWithBody(503, async () => ({
            code: 'quota_unavailable', diagnostics: { phase: 'quota', provider_attempts: attempts } }));

        const accountCheckFailure = (attempts: unknown, status = 503) => httpErrorWithBody(status, async () => ({
            code: 'profile_unavailable', diagnostics: { phase: 'auth', provider_attempts: attempts } }));
        const sentAttempts = () => mockSupabaseClient.functions.invoke.mock.calls.map(([, options]) => options?.body?.client_attempt);

        // Live, Dec 31 (nightly J3.a): a review was left failed because our own account check gave no answer in time.
        it('a failed account check that sent nothing is asked once more by itself, and the review renders with no failure reported', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValueOnce(accountCheckFailure(0)).mockResolvedValue(okResponse);
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-check-once" retryBackoffMs={10} />);
            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            await sleep(60);
            expect(sentAttempts()).toEqual([1, 2]);
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
            expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
        });

        // The allowance write may have landed, so asking again by itself could use a second daily unit (Sam, Dec 31).
        it.each([
            ['daily-limit check that fails is never asked again by itself', () => quotaFailure(0), [1]],
            ['account check that fails twice stops there', () => accountCheckFailure(0), [1, 2]],
        ])('a %s: Try again is offered, and only a press sends more', async (name, failure, sentByItself) => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(okResponse);
            sentByItself.forEach(() => mockSupabaseClient.functions.invoke.mockResolvedValueOnce(failure()));
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-stops-${name.slice(0, 7)}`} retryBackoffMs={10} />);
            const again = await screen.findByRole('button', { name: /try again/i });
            expect(screen.queryByText(ambiguousCopy)).toBeNull();
            await sleep(60);
            await sleep(60);
            expect(sentAttempts()).toEqual(sentByItself);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            await userEvent.setup().click(again);
            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            expect(sentAttempts()).toEqual([...sentByItself, 1]);
        });

        it.each([
            ['after a provider attempt', 1, 503],
            ['with no attempt count', undefined, 503],
            ['with another status', 0, 502],
        ])('CONTROL: a failed account check %s is never resent on its own', async (_case, attempts, status) => {
            mockSupabaseClient.functions.invoke.mockResolvedValueOnce(accountCheckFailure(attempts, status)).mockResolvedValue(okResponse);
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-check-${String(attempts)}-${status}`} retryBackoffMs={10} />);
            await waitFor(() => expect(card()).toHaveAttribute('data-lifecycle', 'terminal'));
            await sleep(60);
            expect(sentAttempts()).toEqual([1]);
        });

        it.each([
            ['after a provider attempt', 1],
            ['with no attempt count', undefined],
            ['with a malformed attempt count', '0'],
        ])('CONTROL: the same reason %s stays unconfirmed, with no resend offered', async (_case, attempts) => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(quotaFailure(attempts));
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-quota-${String(attempts)}`} retryBackoffMs={10} />);
            expect(await screen.findByText(ambiguousCopy)).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
        });

        it('shows pre-provider coaching backoff honestly without automatic retries', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(
                httpErrorWithBody(503, async () => ({ code: 'coaching_model_backoff' })),
            );
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-backoff" retryBackoffMs={10} />);
            await waitFor(() => expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(/Coaching is busy.*saved/i));
            await sleep(60);
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            expect(card()).toHaveAttribute('data-retry-scheduled', 'false');
            expect(screen.getByRole('button', { name: /try again/i })).toBeVisible();
        });

        it.each([
            ['malformed JSON', async () => { throw new SyntaxError('Unexpected token'); }],
            ['an unknown code', async () => ({ code: 'database_role_missing' })],
            ['no code', async () => ({ error: 'AI coaching is unavailable right now.' })],
        // #1486 — these prove the CLASSIFICATION fallback. The reason is still `unavailable`; what changed is that
        // `unavailable` no longer re-enters the edge function, so the fallback now settles on its first answer.
        ])('CONTROL: a 503 with %s falls back to the status classification and is not retried from here', async (_label, body) => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(httpErrorWithBody(503, body as () => Promise<unknown>));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-fallback" retryBackoffMs={10} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            await sleep(60);
            expect(mockSupabaseClient.functions.invoke, 'one charged request, not two').toHaveBeenCalledTimes(1);
            expect(screen.queryByText(/isn't available for this session/i)).toBeNull();
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('unavailable');
        });

        it('CONTROL: the closed code is ignored on any status other than 503', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(httpErrorWithBody(401, async () => ({ code: 'service_configuration' })));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-401-code" retryBackoffMs={10} />);

            expect(await screen.findByText(/cannot request a new review/i)).toBeInTheDocument();
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('access_denied');
        });

        it('CASUALTY: a pre-provider pending response waits, retries ONCE before a terminal 502, then settles', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValueOnce(safePending())
                .mockResolvedValue(httpErrorWithBody(502, async () => ({ reason: 'provider_http_5xx' })));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-recoverable" retryBackoffMs={40} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-retry-scheduled', 'true'));
            expect(card(), 'a scheduled retry is still in motion').toHaveAttribute('data-review-state', 'loading');
            // While waiting out the backoff the chip is the only indicator; no attempt is CLAIMED to be
            // active, and the lifecycle still reads pending because one retry is genuinely coming.
            expect(screen.getByTestId('ai-suggestions-retrying')).toHaveTextContent('RETRYING');
            expect(card()).toHaveAttribute('data-lifecycle', 'pending');
            expect(trackPracticeLoopReviewFailed, 'the first recoverable failure is not yet an outcome').not.toHaveBeenCalled();

            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(2));
            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            await sleep(80);
            expect(mockSupabaseClient.functions.invoke, 'exactly ONE automatic retry, never a loop').toHaveBeenCalledTimes(2);
            expect(card(), 'nothing is scheduled once it has settled').toHaveAttribute('data-retry-scheduled', 'false');
            expect(card()).toHaveAttribute('data-lifecycle', 'terminal');
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledWith('unavailable');
        });

        it('CASUALTY: one safe retry after a pre-provider 425 renders the review and reports no failure', async () => {
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce(safePending())
                .mockResolvedValueOnce(okResponse);
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-recovers" retryBackoffMs={10} />);

            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(2);
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
        });

        it.each([401, 403, 429, 404, 409])('CONTROL: terminal status %i is never retried automatically', async (status) => {
            const err = new Error('terminal') as Error & { name: string; context: { status: number } };
            err.name = 'FunctionsHttpError';
            err.context = { status };
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: err });
            render(<AISuggestions transcript="Hello world" canReview sessionId={`s-terminal-${status}`} retryBackoffMs={10} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            await sleep(60);
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
        });

        /**
         * #1486 — A PROVIDER FAILURE IS NOT RETRIED HERE, BECAUSE HERE IS WHERE IT COSTS A SECOND SLOT.
         *
         * The edge function consumes quota before it calls the provider, so re-entering it charges the user twice
         * for one generation action. Worse, if the first attempt spent their last slot the retry returns 429, which
         * this component maps to `rate_limited` and shows as a limit the user never reached — the outage disappears
         * behind a false claim about their account. The provider retry lives inside the edge function now.
         */
        it('CASUALTY: a provider 502 is asked ONCE from here, and never becomes a false rate-limit', async () => {
            // Attempt 1 is the provider outage. Attempt 2, if it ever happened, would be the exhausted-quota 429
            // — the exact false claim this casualty exists to forbid.
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce(httpErrorWithBody(502, async () => ({ error: 'AI coaching could not be generated. Please try again.', reason: 'provider_http_5xx' })))
                .mockResolvedValue(httpErrorWithBody(429, async () => ({ error: 'Daily AI coaching limit reached. Try again tomorrow.' })));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-502-once" retryBackoffMs={10} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            await sleep(60);

            expect(mockSupabaseClient.functions.invoke, 'one user action, one charged request').toHaveBeenCalledTimes(1);
            expect(card(), 'nothing is scheduled').toHaveAttribute('data-retry-scheduled', 'false');
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed, 'reported as the outage it was').toHaveBeenCalledWith('unavailable');
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalledWith('rate_limited');
            expect(screen.queryByText(/temporarily limited/i), 'never a limit the user did not reach').toBeNull();
            expect(await screen.findByText("AI coaching is down. Your session is saved.")).toBeInTheDocument();
        });

        it('#1258 (PM 6171519534): after a provider 5xx outage the unavailable message and an enabled Try again are shown, and one press sends ONE new request', async () => {
            // The live receipt only OBSERVES Try again (pressing it there would be another provider request); this proves
            // the control is wired: the outage is terminal for the automatic lifecycle, the press starts exactly one more.
            const user = userEvent.setup();
            mockSupabaseClient.functions.invoke.mockReset();
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce(httpErrorWithBody(502, async () => ({
                    error: 'AI coaching could not be generated. Please try again.', reason: 'provider_http_5xx',
                    diagnostics: { provider_status: 503 },
                })))
                .mockResolvedValueOnce(okResponse);
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-provider-outage" retryBackoffMs={10} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent("AI coaching is down. Your session is saved.");
            const retry = screen.getByTestId('ai-suggestions-retry');
            expect(retry).toHaveTextContent('Try again');
            await waitFor(() => expect(retry).toBeEnabled());
            expect(mockSupabaseClient.functions.invoke, 'the outage itself sends no second request').toHaveBeenCalledTimes(1);

            await user.click(retry);
            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            expect(mockSupabaseClient.functions.invoke, 'one press, one new request').toHaveBeenCalledTimes(2);
        });

        /**
         * #1486 Codex P1 — THE COMPONENT IS TESTED THE WAY THE APP RENDERS IT.
         *
         * `main.tsx` wraps the app in `StrictMode`, whose replay runs effects as setup -> cleanup -> setup.
         * Every other casualty in this file renders `AISuggestions` bare, so none of them ever executed that
         * replay — which is exactly how a cleanup that invalidated the in-flight request could discard a
         * SUCCESSFUL response and leave the card empty while the whole suite stayed green. The bug was only
         * ever visible to someone running the real app.
         *
         * Wrapping the render in `StrictMode` is the point of this casualty: it reproduces the replay, and
         * then asserts the plain thing the user cares about — the review that the provider returned is on
         * screen, and it cost exactly one request.
         */
        it('P1 CASUALTY: the automatic review survives the StrictMode effect replay', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(okResponse);
            render(
                <React.StrictMode>
                    <AISuggestions transcript="Hello world" canReview sessionId="s-strictmode" retryBackoffMs={10} />
                </React.StrictMode>,
            );

            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            expect(await screen.findByText('Clear opening.')).toBeInTheDocument();
            // The state vocabulary is loading | error | ready | empty; a rendered valid review is 'ready'.
            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'ready'));
            // The replay must not cost the user a second generation, and must not lose the first one.
            expect(mockSupabaseClient.functions.invoke, 'one automatic request, replay included').toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
        });

        it('CASUALTY: leaving during the backoff cancels the automatic retry', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(safePending());
            const { unmount } = render(<AISuggestions transcript="Hello world" canReview sessionId="s-leave" retryBackoffMs={40} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-retry-scheduled', 'true'));
            unmount();
            await sleep(120);
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
            expect(trackPracticeLoopReviewFailed).not.toHaveBeenCalled();
        });

        it('CASUALTY: the manual action is unavailable while a retry is scheduled, and one press starts ONE new lifecycle', async () => {
            const err = new Error('limited') as Error & { name: string; context: { status: number } };
            err.name = 'FunctionsHttpError';
            err.context = { status: 429 };
            mockSupabaseClient.functions.invoke
                .mockResolvedValueOnce(safePending())
                .mockResolvedValue({ data: null, error: err });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-manual" retryBackoffMs={40} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-retry-scheduled', 'true'));
            // The manual action is a real Try again button (#1258 D3); one press must still start exactly ONE new lifecycle,
            // so it stays unavailable while the automatic retry is already scheduled.
            expect(screen.getByRole('button', { name: /trying again…/i }), 'no manual press while a retry is scheduled').toBeDisabled();

            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'error'));
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(2);
            // #1258 D3 (Rev 2 §2.2): the daily limit is terminal, so the band offers no Try again at all (mapping in
            // #1258 comment 6045241720). Nothing re-enters the function after the 429.
            expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
            await sleep(80);
            expect(mockSupabaseClient.functions.invoke, 'a terminal 429 is not retried').toHaveBeenCalledTimes(2);
            expect(trackPracticeLoopReviewFailed).toHaveBeenCalledTimes(1);
        });
    });

    describe('#1416 P2-4 — the first review fires itself', () => {
        const ok = {
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'a strength', what_to_try_next: 'an improvement' } },
            error: null,
        };

        it('fires exactly one request on reaching readiness, with no click', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-auto" />);

            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
            expect(await screen.findByText(/a strength/)).toBeInTheDocument();
        });

        it('does NOT auto-fire when the transcript authority says the session is not reviewable', async () => {
            // Composes with P2-2. An auto-fire on render readiness would send the doomed request
            // automatically, with no click left to stop it — strictly worse than the click it replaced.
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            render(<AISuggestions transcript="Hello world" canReview={false} sessionId="s-blocked" />);

            await new Promise((r) => setTimeout(r, 50));
            expect(mockSupabaseClient.functions.invoke).not.toHaveBeenCalled();
        });

        it('fires when readiness ARRIVES, not only when it is true at mount', async () => {
            // The real production sequence: the component mounts while finalization is still running
            // and becomes reviewable afterwards. If the guard latches before the session is
            // reviewable, the request is marked as already made and NEVER fires — the user waits
            // forever on a review nobody asked for. That is the failure the effect-level readiness
            // check prevents, and it is invisible if readiness is true at mount in every test.
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            const { rerender } = render(<AISuggestions transcript="Hello world" canReview={false} sessionId="s-later" />);
            await new Promise((r) => setTimeout(r, 30));
            expect(mockSupabaseClient.functions.invoke).not.toHaveBeenCalled();

            rerender(<AISuggestions transcript="Hello world" canReview sessionId="s-later" />);
            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
        });

        // #1258 (RWT run 37514078995, F4): the journey read `empty` ~20 ms before the automatic request started, recorded
        // "coaching did not render" and navigated away. Every state the card publishes is recorded here, so a transient
        // `empty` during save or request start fails the test, not only a wrong final state.
        const recordStates = () => {
            const seen: string[] = [];
            const push = () => {
                const v = screen.queryByTestId('ai-suggestions-card')?.getAttribute('data-review-state') ?? null;
                if (v && seen[seen.length - 1] !== v) seen.push(v);
            };
            push();
            const observer = new MutationObserver(push);
            observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-review-state'], childList: true });
            return { seen, stop: () => { push(); observer.disconnect(); } };
        };

        it('CASUALTY F4: while the session is still saving (not reviewable) the card is `pending`, never `empty`', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            render(<AISuggestions transcript="Hello world" canReview={false} sessionId="s-saving" />);
            await new Promise((r) => setTimeout(r, 30));
            expect(card()).toHaveAttribute('data-review-state', 'pending');
        });

        it('a stated reason that no review can be requested is `blocked` (settled), not `pending`', () => {
            render(<AISuggestions transcript="Hello world" canReview={false} sessionId="s-block" blockedReason="We could not check them." />);
            expect(card()).toHaveAttribute('data-review-state', 'blocked');
        });

        it('CASUALTY F4: a DELAYED save goes pending → loading → ready and never publishes `empty` on the way', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            const states = recordStates();
            const { rerender } = render(<AISuggestions transcript="Hello world" canReview={false} sessionId="s-delayed" />);
            await new Promise((r) => setTimeout(r, 30));
            rerender(<AISuggestions transcript="Hello world" canReview sessionId="s-delayed" />);
            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'ready'));
            states.stop();
            expect(states.seen).not.toContain('empty');
            expect(states.seen[0]).toBe('pending');
            expect(states.seen[states.seen.length - 1]).toBe('ready');
        });

        it('CASUALTY F4: reviewable at mount — request start never exposes a settled-looking state before the answer', async () => {
            let answer: (v: unknown) => void = () => undefined;
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise((r) => { answer = r; }));
            const states = recordStates();
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-start" />);
            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'loading'));
            answer(ok);
            await waitFor(() => expect(card()).toHaveAttribute('data-review-state', 'ready'));
            states.stop();
            expect(states.seen.filter((s) => !['pending', 'loading', 'ready'].includes(s))).toEqual([]);
        });

        it('does not fire twice while the first request is still in flight', async () => {
            // The window the per-session guard exists for: between the effect firing and `isLoading`
            // reaching the next render, a re-render would otherwise start a second provider call —
            // billed, and racing the first.
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* in flight */ }));
            const { rerender } = render(<AISuggestions transcript="Hello world" canReview sessionId="s-inflight" />);
            rerender(<AISuggestions transcript="Hello world" canReview sessionId="s-inflight" />);
            rerender(<AISuggestions transcript="Hello world more" canReview sessionId="s-inflight" />);
            await new Promise((r) => setTimeout(r, 40));

            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
        });

        it('does not fire twice across re-renders of the same session', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            const { rerender } = render(<AISuggestions transcript="Hello world" canReview sessionId="s-once" />);
            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));

            rerender(<AISuggestions transcript="Hello world" canReview sessionId="s-once" />);
            rerender(<AISuggestions transcript="Hello world different" canReview sessionId="s-once" />);
            await new Promise((r) => setTimeout(r, 50));

            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
        });

        it('an ambiguous transport failure is never automatically retried', async () => {
            const transport = Object.assign(new Error('boom'), { name: 'FunctionsFetchError' });
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: transport });
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-fail" retryBackoffMs={10} />);

            await waitFor(() => expect(card()).toHaveAttribute('data-lifecycle', 'terminal'));
            expect(screen.getByRole('button', { name: 'Check for review' })).toBeEnabled();
            await new Promise((r) => setTimeout(r, 80));
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);
        });

        it('does not re-request a session that already carries a stored review', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            render(
                <AISuggestions
                    transcript="Hello world"
                    canReview
                    sessionId="s-persisted"
                    initialSuggestions={{ version: 'gemini_coaching_v1', what_worked: 'stored', what_to_try_next: 'stored next' }}
                />,
            );
            await new Promise((r) => setTimeout(r, 50));
            expect(mockSupabaseClient.functions.invoke).not.toHaveBeenCalled();
        });

        it('the AI service provider disclosure is present in the AUTOMATIC path, not only beside the button', async () => {
            // With a press, copy beside the button was read at the moment of the decision. With an
            // automatic send, a user must not learn their saved inputs went to the provider from text
            // attached to a control they never touched.
            mockSupabaseClient.functions.invoke.mockResolvedValue(ok);
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-disclosure" />);

            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
            const disclosure = screen.getByTestId('ai-suggestions-disclosure');
            expect(disclosure).toHaveTextContent(/sent to an AI service for coaching/i);
            expect(disclosure).toHaveTextContent(/audio is never sent/i);
        });
    });

    describe('Fetching Suggestions', () => {
        it('shows loading state while fetching', async () => {

            // Mock a delayed response
            mockSupabaseClient.functions.invoke.mockImplementation(() =>
                new Promise(resolve => setTimeout(() => resolve({ data: { suggestions: null }, error: null }), 100))
            );

            render(<AISuggestions transcript="Hello world this is a test" sessionId="session-test" />);

            // No click: the request is already in flight because the session is reviewable. The pending
            // lifecycle is what is visible — never a spinner where the verdict goes (S-14).
            // The pending lifecycle is the observable; the old "Creating your session review…" spinner copy
            // is exactly what S-14 removed from the verdict's place.
            expect(card()).toHaveAttribute('data-lifecycle', 'pending');
            expect(screen.getByTestId('ai-suggestions-in-progress')).toBeInTheDocument();
        });

        it('calls the edge function with only the saved session id and the coaching capability — no caller-owned evidence', async () => {
            const mockTranscript = "This is a test transcript with some filler words like um and uh";

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'Your opening made the decision clear.',
                        what_to_try_next: 'Move the recommendation before the detail.',
                    },
                },
                error: null,
            });

            render(<AISuggestions transcript={mockTranscript} sessionId="session-test" />);

            // No click: a reviewable session requests on its own (#1416 P2-4).

            await waitFor(() => {
                expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledWith('get-ai-suggestions', {
                    signal: expect.any(AbortSignal), // #1593: route exit aborts the wait; not body content
                    // #1538 Codex P1 r4118176188: the closed capability declaring this client reads Focus provenance.
                    body: expect.objectContaining({
                        sessionId: 'session-test', accepted_coaching_versions: ['gemini_coaching_v1', 'gemini_coaching_focus_v1'],
                        client_attempt: 1,
                        diagnostic_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
                        diagnostic_attempt_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
                    }),
                });
            });
        });

        it('#1538 — a Focus Points request declares the capability alongside its product assertion, and renders the focus_v1 pair', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: { suggestions: { version: 'gemini_coaching_focus_v1', what_worked: 'Named the price first.', what_to_try_next: 'Signpost the guarantee next.' } },
                error: null,
            });
            render(<AISuggestions transcript="Hello world" sessionId="session-focus" product="focus_points" />);

            // No finished meaning check here, so the review renders without the coach's sentence about the points (#16).
            await waitFor(() => expect(screen.getByText(POINTS_NOT_CREDITED)).toBeInTheDocument());
            expect(screen.queryByText('Named the price first.')).not.toBeInTheDocument();
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledWith('get-ai-suggestions', {
                signal: expect.any(AbortSignal), // #1593: route exit aborts the wait; not body content
                body: expect.objectContaining({
                    sessionId: 'session-focus', product: 'focus_points',
                    accepted_coaching_versions: ['gemini_coaching_v1', 'gemini_coaching_focus_v1'],
                    client_attempt: 1,
                    diagnostic_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
                    diagnostic_attempt_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
                }),
            });
        });

        it('stores the returned request identity against only the exact saved session', async () => {
            const savedSessionId = '130bbc6c-5d89-465d-91e6-51f5a5951e34';
            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'The opening stated the decision.', what_to_try_next: 'Pause after the key point.' } },
                error: null,
            });
            render(<AISuggestions transcript="Hello world" sessionId={savedSessionId} />);
            await waitFor(() => expect(screen.getByText('The opening stated the decision.')).toBeInTheDocument());
            const requestId = coachingDiagnosticForSession(savedSessionId);
            expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
            const body = mockSupabaseClient.functions.invoke.mock.calls[0][1].body;
            expect(body.diagnostic_request_id).toBe(requestId);
            expect(coachingDiagnosticForSession('230bbc6c-5d89-465d-91e6-51f5a5951e34')).toBeNull();
        });
    });

    describe('Displaying Suggestions', () => {
        it('displays the persisted two-phrase coaching result', async () => {
            const mockSuggestions = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Your risk example made the decision concrete.',
                what_to_try_next: 'Lead with the recommendation before the bottleneck.',
            };

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: { suggestions: mockSuggestions },
                error: null,
            });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);


            await waitFor(() => {
                expect(screen.getByText(/your risk example made the decision concrete/i)).toBeInTheDocument();
                // PO 2026-12-23 (#40): no saved measurable action → the unverified AI tip is hidden.
                expect(screen.queryByText(/lead with the recommendation before the bottleneck/i)).toBeNull();
                expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('No measured next step for this take.');
            });
        });

        it('labels the two persisted coaching phrases', async () => {
            const mockSuggestions = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Your contrast between risk and speed clarified the tradeoff.',
                what_to_try_next: 'Cut the repeated setup and close on the decision.',
            };

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: { suggestions: mockSuggestions },
                error: null,
            });

            render(<AISuggestions transcript="Hello world um uh" sessionId="session-test" />);


            // The pair is rendered as the strength plus the fix; what the user must be able to read is the SENTENCES,
            // not the old labels. R3 #2176: with no saved measurable action the fix is the coach's note, never a
            // advice presented as an action.
            await waitFor(() => {
                expect(screen.getByTestId('ai-suggestions-pair')).toBeInTheDocument();
                expect(screen.getByText('What went well')).toBeInTheDocument();
                // #40: no saved measurable action → no coach's note, no AI tip; one honest no-step state.
                expect(screen.queryByText('Coach’s note')).toBeNull();
                expect(screen.queryByText('Cut the repeated setup and close on the decision.')).toBeNull();
                expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('No measured next step for this take.');
            });
            // #43: its heading stays, over that honest state.
                expect(within(screen.getByTestId('review-no-next-action')).getByRole('heading')).toHaveTextContent('What to improve');
        });

        it('rejects a malformed or expanded response instead of rendering partial coaching', async () => {
            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'A strength.',
                        what_to_try_next: 'An improvement.',
                        extra_generated_field: 'must not enter the review contract',
                    },
                },
                error: null,
            });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            // NEVER A DEAD END: the classified copy is the headline and the correction path stays offered.
            // `Review unavailable` over an empty box is what S-14 deleted.
            await waitFor(() => expect(card()).toHaveAttribute('data-lifecycle', 'terminal'));
            expect(screen.getByTestId('ai-suggestions-headline').textContent ?? '').not.toMatch(/review unavailable/i);
            expect(screen.queryByText('A strength.')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Check for review' })).toBeInTheDocument();
        });
    });

    describe('Error Handling', () => {
        it('displays error when Supabase function fails', async () => {

            // A real transport failure from `functions.invoke` is a FunctionsFetchError with NO status —
            // the request never reached a verdict. The previous mock was a bare object, which only
            // produced network copy because the classifier was matching the word "Network" in its prose.
            const transportError = new Error('Network error') as Error & { name: string };
            transportError.name = 'FunctionsFetchError';
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: transportError });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);


            // A missing transport response is ambiguous and must settle honestly rather than re-enter generation.
            await waitFor(() => expect(card()).toHaveAttribute('data-lifecycle', 'terminal'), { timeout: 3000 });
            await waitFor(() => {
                // The resolved UI is honest about uncertainty; raw transport prose never shows.
                expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent(/couldn’t confirm whether the review finished/i);
                expect(screen.queryByText(/network error/i)).not.toBeInTheDocument();
            });
        });

        it('displays error when function returns error in body', async () => {

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: { error: 'Rate limit exceeded' },
                error: null,
            });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);


            await waitFor(() => {
                // An error in the RESPONSE BODY carries no HTTP status, so the server gave no category we
                // can trust. This used to read "temporarily limited" purely because the prose contained
                // "Rate limit" — the substring guess this PR removes. Unknown means "not now", which makes
                // no claim about the account or the saved data.
                expect(screen.getByText(ambiguousCopy)).toBeInTheDocument();
                // The part that always mattered and still holds: the raw server prose never reaches them.
                expect(screen.queryByText(/rate limit exceeded/i)).not.toBeInTheDocument();
            });
        });

        it('handles missing Supabase client gracefully', async () => {
            vi.mocked(getSupabaseClient).mockReturnValue(null as unknown as ReturnType<typeof getSupabaseClient>);

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);


            await waitFor(() => {
                expect(screen.getByText(/the review didn't load/i)).toBeInTheDocument();
                expect(screen.queryByText(/supabase client not available/i)).not.toBeInTheDocument();
            });
        });
    });

    // #1538 (Codex P1 r4117321439, PM RETURN 5860537369): the Session reader accepts exactly the two coaching versions.
    describe('#1538 coaching version provenance', () => {
        it('renders a Focus-provenance (gemini_coaching_focus_v1) pair from the saved value', async () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-focus-v1"
                initialSuggestions={{ version: 'gemini_coaching_focus_v1', what_worked: 'Point two landed.', what_to_try_next: 'State point three earlier.' } as never} />);
            expect(screen.getByText('Point two landed.')).toBeInTheDocument();
            // #2187: the AI's step waits for the take's saved read (it has no saved action here).
            expect(await screen.findByText('Point two landed.')).toBeInTheDocument();
        });
        it('does not render an unknown version as coaching', () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-v2"
                initialSuggestions={{ version: 'gemini_coaching_v2', what_worked: 'Unknown A.', what_to_try_next: 'Unknown B.' } as never} />);
            expect(screen.queryByText('Unknown A.')).not.toBeInTheDocument();
        });
    });

    describe('Initial Suggestions', () => {
        it('renders with initial suggestions if provided', async () => {
            const initialSuggestions = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Initial session-specific strength.',
                what_to_try_next: 'Initial session-specific next step.',
            };
            render(<AISuggestions transcript="Hello world" sessionId="session-test" initialSuggestions={initialSuggestions} />);

            expect(screen.getByText('Initial session-specific strength.')).toBeInTheDocument();
            // #2187: the AI's step waits for the take's saved read (it has no saved action here).
            expect(await screen.findByText('Initial session-specific strength.')).toBeInTheDocument();
            expect(screen.queryByText(/one session-specific strength and one improvement/i)).not.toBeInTheDocument();
        });

        it('replaces session A coaching immediately when navigation switches to session B', async () => {
            const sessionA = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Session A strength.',
                what_to_try_next: 'Session A next step.',
            };
            const sessionB = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Session B strength.',
                what_to_try_next: 'Session B next step.',
            };
            const { rerender } = render(
                <AISuggestions transcript="Session A transcript" sessionId="session-a" initialSuggestions={sessionA} />,
            );

            rerender(
                <AISuggestions transcript="Session B transcript" sessionId="session-b" initialSuggestions={sessionB} />,
            );

            expect(screen.getByText('Session B strength.')).toBeInTheDocument();
            expect(screen.queryByText('Session A strength.')).not.toBeInTheDocument();
            expect(screen.queryByText('Session A strength.')).not.toBeInTheDocument();
            // #2187: B's own step shows once B's saved read settles; A's never comes back.
            expect(await screen.findByText('Session B strength.')).toBeInTheDocument();
            expect(screen.queryByText('Session A strength.')).not.toBeInTheDocument();
        });

        it('ignores a late session A response after navigation to session B', async () => {
            let resolveSessionA!: (value: { data: unknown; error: null }) => void;
            mockSupabaseClient.functions.invoke.mockImplementationOnce(() => new Promise((resolve) => {
                resolveSessionA = resolve;
            }));
            const sessionB = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Session B persisted strength.',
                what_to_try_next: 'Session B persisted next step.',
            };
            const { rerender } = render(
                <AISuggestions transcript="Session A transcript" sessionId="session-a" />,
            );

            rerender(
                <AISuggestions transcript="Session B transcript" sessionId="session-b" initialSuggestions={sessionB} />,
            );
            expect(screen.getByText('Session B persisted strength.')).toBeInTheDocument();

            resolveSessionA({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'Late session A strength.',
                        what_to_try_next: 'Late session A next step.',
                    },
                },
                error: null,
            });

            await waitFor(() => {
                expect(screen.getByText('Session B persisted strength.')).toBeInTheDocument();
                expect(screen.queryByText('Late session A strength.')).not.toBeInTheDocument();
            });
        });
    });

    describe('AI service provider disclosure persistence', () => {
        // Disclose saved provider inputs without promising a coaching outcome or count.
        const DISCLOSURE = "Your transcript is sent to an AI service for coaching. Your filler counts and pace go with it; audio is never sent.";

        it('shows the provider/input disclosure in the empty state', () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            expect(screen.getByTestId('ai-suggestions-disclosure')).toHaveTextContent(DISCLOSURE);
        });

        it('keeps the provider/input disclosure visible when suggestions are prefilled', () => {
            const initialSuggestions = {
                version: 'gemini_coaching_v1' as const,
                what_worked: 'Initial session-specific strength.',
                what_to_try_next: 'Initial session-specific next step.',
            };
            render(<AISuggestions transcript="Hello world" sessionId="session-test" initialSuggestions={initialSuggestions} />);

            expect(screen.getByText('Initial session-specific strength.')).toBeInTheDocument();
            expect(screen.getByTestId('ai-suggestions-disclosure')).toHaveTextContent(DISCLOSURE);
        });

        it('keeps the provider/input disclosure visible after suggestions are generated', async () => {

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'The launch example made the decision concrete.',
                        what_to_try_next: 'Put the recommendation before the implementation details.',
                    },
                },
                error: null,
            });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);


            await waitFor(() => {
                expect(screen.getByText('The launch example made the decision concrete.')).toBeInTheDocument();
            });
            expect(screen.getByTestId('ai-suggestions-disclosure')).toHaveTextContent(DISCLOSURE);
        });

        // PO6175213749: reflect the authoritative server prompt's saved evidence.
        const FOCUS_DISCLOSURE = "Your transcript is sent to an AI service for coaching. Your Focus Points topic, points and results and relevant speaking measurements go with it; audio is never sent.";
        const OPEN_MIC_DISCLOSURE = DISCLOSURE;

        it('#1538 — a Focus Points take discloses saved topic, points/results and relevant measurements, exactly', () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-test" product="focus_points" />);

            expect(screen.getByTestId('ai-suggestions-disclosure').textContent).toBe(`${FOCUS_DISCLOSURE} What we share for coaching`);
        });

        it('#1820 — the disclosure names no provider and opens the Privacy Policy in the same tab', () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-test" product="open_mic" />);
            const disclosure = screen.getByTestId('ai-suggestions-disclosure');
            expect(disclosure.textContent).not.toMatch(/Gemini|Google|OpenAI|Anthropic/i);
            const link = screen.getByTestId('coaching-provider-detail-link');
            expect(link).toHaveAttribute('href', '/privacy#service-providers');
            expect(link).not.toHaveAttribute('target', '_blank'); // The one-tab app must not block the privacy disclosure.
            expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        });

        it('#1538 — an Open Mic take discloses transcript, filler counts and pace, exactly', () => {
            render(<AISuggestions transcript="Hello world" sessionId="session-test" product="open_mic" />);

            expect(screen.getByTestId('ai-suggestions-disclosure').textContent).toBe(`${OPEN_MIC_DISCLOSURE} What we share for coaching`);
        });

        it('#1538 — the Focus disclosure is shown before the review is requested', async () => {
            let resolveInvoke: (value: unknown) => void = () => {};
            mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise((resolve) => { resolveInvoke = resolve; }));
            render(<AISuggestions transcript="Hello world" canReview sessionId="s-focus-disclosure" product="focus_points" />);

            expect(screen.getByTestId('ai-suggestions-disclosure').textContent).toBe(`${FOCUS_DISCLOSURE} What we share for coaching`);
            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
            resolveInvoke({ data: { suggestions: null }, error: null });
        });

        it('#1416 P2-4 — generation no longer waits for a click, and the disclosure is still shown', async () => {
            // This asserted the click-first contract directly. The PO ruling withdrew it: `LegalPage`
            // conditions provider processing on a coaching feature being USED, not on a press, and
            // the provider line is a disclosure rather than a consent gate. Inverted rather than
            // deleted, because the disclosure half of what it protected still matters — MORE so now
            // that nobody presses anything.
            mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: null }, error: null });
            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
            const disclosure = screen.getByTestId('ai-suggestions-disclosure');
            expect(disclosure).toHaveTextContent(/sent to an AI service for coaching/i);
            expect(disclosure).toHaveTextContent(/audio is never sent/i);
        });
    });

    describe('Button State Management', () => {
        it('disables button while loading', async () => {

            mockSupabaseClient.functions.invoke.mockImplementation(() =>
                new Promise(resolve => setTimeout(() => resolve({ data: { suggestions: null }, error: null }), 100))
            );

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            // No click: a reviewable session requests on its own (#1416 P2-4), so the lifecycle is already
            // pending and no manual affordance is offered to press.
            expect(card()).toHaveAttribute('data-lifecycle', 'pending');
            expect(screen.queryByRole('button', { name: /^try again$/i })).toBeNull();
        });

        it('CASUALTY: once a review is on screen, NO control is offered to refresh it', async () => {
            // This assertion is the inverse of the one it replaces, and the inversion is the point.
            //
            // The old control read "Refresh review" and promised something the product cannot do: the
            // coaching is generated once and persisted, so pressing it re-read the stored review and
            // rendered the identical two phrases. The user is invited to improve what they are looking
            // at, waits, and gets the same words back — which reads as the feature being broken rather
            // than working exactly as designed.
            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'The concise opening established the decision quickly.',
                        what_to_try_next: 'Close by restating the requested decision.',
                    },
                },
                error: null,
            });

            render(<AISuggestions transcript="Hello world" sessionId="session-test" />);

            // The FIRST review arrives on its own.
            await waitFor(() => expect(screen.getByText(/concise opening established the decision/i)).toBeInTheDocument());
            expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1);

            // No refresh, and no retry either — there is nothing here left to retry.
            expect({
                refresh: screen.queryByRole('button', { name: /refresh/i }),
                retry: screen.queryByRole('button', { name: /^(try again|trying again…)$/i }),
            }).toEqual({ refresh: null, retry: null });

            // The review itself is untouched: this removes an ACTION, not the coaching.
            // (#40: with no saved measurable action the AI tip itself is hidden; "What went well" is the review on screen.)
            expect(screen.getByTestId('review-what-went-well')).toBeInTheDocument();
        });

        it('CONTROL: after a FAILURE the retry is still offered and still works', async () => {
            // The control must survive exactly where pressing it can change the outcome. Removing it
            // there would strand a user on a failed review with no way forward — a worse defect than
            // the one being fixed.
            const user = userEvent.setup();

            // #1486: a 500 is the provider class, which is TERMINAL here — the edge function has already retried the
            // provider behind its single quota consumption, so this lifecycle settles on one answer. The manual
            // action belongs to the lifecycle once it has settled as a failure, which is now immediately.
            const failure = edgeFailure(502, { reason: 'provider_http_5xx' });
            mockSupabaseClient.functions.invoke.mockReset();
            mockSupabaseClient.functions.invoke.mockResolvedValueOnce(failure);

            render(<AISuggestions transcript="Hello world" sessionId="session-retry" retryBackoffMs={10} />);

            await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalledTimes(1));
            const retry = await screen.findByRole('button', { name: /^(try again|trying again…)$/i });
            await waitFor(() => expect(retry).toBeEnabled());

            mockSupabaseClient.functions.invoke.mockResolvedValue({
                data: {
                    suggestions: {
                        version: 'gemini_coaching_v1',
                        what_worked: 'The concise opening established the decision quickly.',
                        what_to_try_next: 'Close by restating the requested decision.',
                    },
                },
                error: null,
            });

            await user.click(retry);

            await waitFor(() => expect(screen.getByText(/concise opening established the decision/i)).toBeInTheDocument());
            // ...and once it succeeds, the control goes away, like any other success.
            expect(screen.queryByRole('button', { name: /review/i })).toBeNull();
        });
    });
});


/**
 * #1422 — A SUPERSEDED REQUEST REPORTS NOTHING.
 *
 * A late malformed answer for session A is correctly discarded by the UI, and used to be counted as a
 * review failure anyway — after the user had already moved to session B. The funnel then showed
 * failures nobody experienced, which is the same class of untruth as a silently missing event: a
 * number no one can act on.
 */
describe('#1422 — superseded review requests are silent', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // `clearAllMocks` keeps queued `mockResolvedValueOnce` answers; an answer one case queues but never consumes
        // (for example a retry the component under test does not make) must not reach the next case's request.
        mockSupabaseClient.functions.invoke.mockReset();
        vi.mocked(getSupabaseClient).mockReturnValue(mockSupabaseClient as unknown as ReturnType<typeof getSupabaseClient>);
    });
    afterEach(cleanup);

    it('CASUALTY: an invalid response for a SUPERSEDED session emits no failure', async () => {
        // A's request is still in flight when the component moves to B.
        let settleA!: (v: unknown) => void;
        mockSupabaseClient.functions.invoke.mockImplementationOnce(
            () => new Promise((resolve) => { settleA = resolve; }),
        );

        const view = render(<AISuggestions transcript="hello" sessionId="session-A" />);
        await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalled());

        // B takes over. Its own request answers normally.
        mockSupabaseClient.functions.invoke.mockResolvedValue({
            data: { suggestions: {
                version: 'gemini_coaching_v1',
                what_worked: 'Clear opening.',
                what_to_try_next: 'Lead with the recommendation.',
            } },
            error: null,
        });
        view.rerender(<AISuggestions transcript="hello" sessionId="session-B" />);
        await waitFor(() => expect(screen.getByText(/Clear opening/i)).toBeInTheDocument());

        vi.mocked(trackPracticeLoopReviewFailed).mockClear();

        // NOW A answers, malformed. The UI already discards it; the funnel must too.
        settleA({ data: { suggestions: { nonsense: true } }, error: null });
        await new Promise((resolve) => setTimeout(resolve, 40));

        expect({ failuresReported: vi.mocked(trackPracticeLoopReviewFailed).mock.calls.length })
            .toEqual({ failuresReported: 0 });
        // ...and B's review is untouched by A's late answer.
        expect(screen.getByText(/Clear opening/i)).toBeInTheDocument();
    });

    it('CONTROL: an invalid response for the CURRENT session still reports once', async () => {
        // The counter must keep counting the failures users actually meet.
        mockSupabaseClient.functions.invoke.mockResolvedValue({
            data: { suggestions: { nonsense: true } },
            error: null,
        });

        render(<AISuggestions transcript="hello" sessionId="session-current" />);

        await waitFor(() => expect(vi.mocked(trackPracticeLoopReviewFailed).mock.calls.length).toBe(1));
        expect(vi.mocked(trackPracticeLoopReviewFailed).mock.calls[0][0]).toBe('invalid_response');
    });
});


/**
 * #1422 P1 (Codex 3994409733) — THE REVIEW RECEIPT IS EMITTED WHERE THE REVIEW EXISTS.
 *
 * `SessionOverhaulView` emitted the `coaching_verdict` receipt — one strength, one improvement, both
 * `generated`, `rendered: true` — the moment the Raw Takes review SETTLED, which is a fact about the
 * transcript, not about the generated review. It also marked `practice_loop_ready` and
 * `review_rendered` there. That view never sees the review: while it published that receipt this card
 * could still be requesting, could have been refused by the server, or could have been handed a
 * malformed answer it discards. Decoded, every completed Open Mic session claimed a review the user
 * may never have been shown, and the two completion links said the loop closed when it had not.
 *
 * The receipt and the two stages therefore live here, behind the same condition that puts the review
 * on screen.
 */
describe('#1422 P1 — the Open Mic review receipt belongs to the rendered review', () => {
    let pushSpy: ReturnType<typeof vi.spyOn>;
    let intersectionCallback: IntersectionObserverCallback;
    const scrollIntoView = vi.fn();

    const VALID = {
        version: 'gemini_coaching_v1' as const,
        what_worked: 'Clear opening.',
        what_to_try_next: 'Lead with the ask.',
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getSupabaseClient).mockReturnValue(mockSupabaseClient as unknown as ReturnType<typeof getSupabaseClient>);
        __resetPracticeLoopTelemetryForTests();
        __resetJourneyIdentityForTests();
        __resetCompletionStagesForTests();
        beginJourney();
        pushSpy = vi.spyOn(analyticsBuffer, 'push').mockImplementation(() => undefined);
        Object.defineProperty(Element.prototype, 'scrollIntoView', {
            configurable: true,
            value: scrollIntoView,
        });
        vi.stubGlobal('IntersectionObserver', vi.fn((callback: IntersectionObserverCallback) => {
            intersectionCallback = callback;
            return {
                root: null,
                rootMargin: '0px',
                thresholds: [0.01],
                observe: vi.fn(),
                unobserve: vi.fn(),
                disconnect: vi.fn(),
                takeRecords: vi.fn(() => []),
            } as unknown as IntersectionObserver;
        }));
    });

    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    const receipts = () => pushSpy.mock.calls
        .filter((c) => c[0] === 'practice_loop')
        .map((c) => c[1] as Record<string, unknown>);

    const stages = () => ({
        ready: reachedStages().includes('practice_loop_ready'),
        rendered: reachedStages().includes('review_rendered'),
    });

    const revealReview = () => {
        const card = screen.getByTestId('ai-suggestions-card');
        intersectionCallback([
            { target: card, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry,
        ], {} as IntersectionObserver);
    };

    it('a visible 1+1 review emits exactly one truthful receipt and marks both stages once', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: VALID }, error: null });

        const view = render(<AISuggestions transcript="hello" sessionId="session-ok" />);
        await waitFor(() => expect(screen.getByText('Clear opening.')).toBeInTheDocument());

        // #1466 Codex P1 (PM RETURN 4010857491) — READINESS IS NOT RENDERING. The validated review is available the
        // moment it arrives, so `practice_loop_ready` is marked now; only the rendered receipt and `review_rendered`
        // wait for the card to be seen. Gating readiness on intersection folded the user's scroll time into the
        // generation interval and collapsed the render interval to zero.
        expect({ count: receipts().length, ...stages() }).toEqual({ count: 0, ready: true, rendered: false });
        revealReview();

        // A re-render of the same session is not a second review.
        view.rerender(<AISuggestions transcript="hello" sessionId="session-ok" />);
        revealReview();

        const emitted = receipts();
        expect({ count: emitted.length, ...stages() }).toEqual({ count: 1, ready: true, rendered: true });
        expect({
            phase: emitted[0]?.phase,
            surface: emitted[0]?.review_surface,
            wentWell: emitted[0]?.what_went_well_count,
            toImprove: emitted[0]?.what_to_improve_count,
            wentWellSource: emitted[0]?.what_went_well_source,
            toImproveSource: emitted[0]?.what_to_improve_source,
            rendered: emitted[0]?.rendered,
            suppression: emitted[0]?.suppression_reason,
        }).toEqual({
            phase: 'rendered',
            surface: 'coaching_verdict',
            wentWell: 1,
            toImprove: 1,
            wentWellSource: 'generated',
            toImproveSource: 'generated',
            rendered: true,
            suppression: 'none',
        });
        // #1466 — placement provides visibility; the card never scrolls the page (and the saved confirmation with it).
        expect(scrollIntoView).not.toHaveBeenCalled();
    });

    // #1538 Codex P2 r4117513455 (PM RETURN 5861000210): the response version must match the requested product. During a
    // frontend-first rollout the old Edge can return generic coaching for a Focus take; it must not render or qualify.
    it.each([
        ['focus_points', 'gemini_coaching_v1'],
        ['open_mic', 'gemini_coaching_focus_v1'],
    ] as const)('#1538 CASUALTY: a %s take given a %s pair shows the unavailable state and emits NO qualifying receipt', async (product, version) => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: { ...VALID, version } }, error: null });
        render(<AISuggestions transcript="hello" sessionId={`session-mismatch-${product}`} product={product} retryBackoffMs={1} />);
        expect(await screen.findByText(ambiguousCopy)).toBeInTheDocument();
        expect(screen.queryByText('Clear opening.')).not.toBeInTheDocument();
        expect(screen.queryByText(POINTS_NOT_CREDITED)).not.toBeInTheDocument();
        expect(receipts().filter((r) => r?.review_surface === 'coaching_verdict' && r?.phase === 'rendered')).toEqual([]);
    });

    it.each([
        ['focus_points', 'gemini_coaching_focus_v1'],
        ['open_mic', 'gemini_coaching_v1'],
    ] as const)('#1538 CONTROL: a %s take given a %s pair renders and emits its receipt', async (product, version) => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: { ...VALID, version } }, error: null });
        render(<AISuggestions transcript="hello" sessionId={`session-match-${product}`} product={product} />);
        const shown = product === 'focus_points' ? POINTS_NOT_CREDITED : 'Clear opening.';
        await waitFor(() => expect(screen.getByText(shown)).toBeInTheDocument());
        revealReview();
        expect(receipts().filter((r) => r?.review_surface === 'coaching_verdict' && r?.phase === 'rendered')).toHaveLength(1);
    });

    it('CASUALTY: a review still in flight emits no receipt and marks neither stage', async () => {
        mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* never settles */ }));

        render(<AISuggestions transcript="hello" sessionId="session-pending" />);
        await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalled());

        // The old emitter fired on the settled transcript, so this state reported a rendered review.
        expect({ count: receipts().length, ...stages() }).toEqual({ count: 0, ready: false, rendered: false });
    });

    it('CASUALTY: a refused review emits no receipt and marks neither stage', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(edgeFailure(502, { reason: 'provider_http_5xx' }));

        render(<AISuggestions transcript="hello" sessionId="session-failed" />);
        await screen.findByText("AI coaching is down. Your session is saved.");

        expect({ count: receipts().length, ...stages() }).toEqual({ count: 0, ready: false, rendered: false });
    });

    it('CASUALTY: a malformed answer the card refuses to render emits no receipt and marks neither stage', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: { nonsense: true } }, error: null });

        render(<AISuggestions transcript="hello" sessionId="session-invalid" />);
        await waitFor(() => expect(vi.mocked(trackPracticeLoopReviewFailed).mock.calls.length).toBe(1));

        expect({ count: receipts().length, ...stages() }).toEqual({ count: 0, ready: false, rendered: false });
    });

    it('CASUALTY: a superseded session cannot emit a receipt for the session on screen', async () => {
        // A is still in flight when the user moves to B. B renders its own stored review; A's late
        // answer is discarded by the UI and must not add a receipt — the receipt would be counted
        // against B's journey for a review B never showed.
        let settleA!: (v: unknown) => void;
        mockSupabaseClient.functions.invoke.mockImplementationOnce(
            () => new Promise((resolve) => { settleA = resolve; }),
        );

        const view = render(<AISuggestions transcript="hello" sessionId="session-A" />);
        await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalled());
        expect(receipts().length).toBe(0);

        view.rerender(<AISuggestions transcript="hello" sessionId="session-B" initialSuggestions={VALID} />);
        await waitFor(() => expect(screen.getByText('Clear opening.')).toBeInTheDocument());
        revealReview();
        expect(receipts().length).toBe(1);

        settleA({ data: { suggestions: { version: 'gemini_coaching_v1', what_worked: 'A strength.', what_to_try_next: 'A next step.' } }, error: null });
        await new Promise((resolve) => setTimeout(resolve, 40));

        // Still exactly one, and it is still B's review that is on screen.
        expect({ count: receipts().length, aOnScreen: screen.queryByText('A strength.') !== null })
            .toEqual({ count: 1, aOnScreen: false });
        expect(screen.getByText('Clear opening.')).toBeInTheDocument();
    });

    // #1466 Codex P1 (PM RETURN) — readiness and rendering are separate intervals, each published exactly once.
    // Counted from the real `stage_latency` rows, not only the reached-stage set: the chain is seeded at
    // `session_saved` so every later stage publishes one row, and a duplicate mark would publish a second.
    it('CASUALTY: an offscreen valid review is ready once and rendered zero; first intersection renders once; repeats add nothing', async () => {
        const { markCompletionStage } = await import('@/services/telemetry/completionStages');
        markCompletionStage('session_saved');
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: { suggestions: VALID }, error: null });
        const latencyRows = (stage: string) => pushSpy.mock.calls
            .filter((c) => c[0] === 'stage_latency' && (c[1] as Record<string, unknown> | undefined)?.stage === stage)
            .length;
        const snapshot = () => ({
            readyRows: latencyRows('practice_loop_ready'),
            renderedRows: latencyRows('review_rendered'),
            receipts: receipts().length,
            ...stages(),
        });

        const view = render(<AISuggestions transcript="hello" sessionId="session-offscreen" />);
        await waitFor(() => expect(screen.getByText('Clear opening.')).toBeInTheDocument());

        // Available but not yet seen: ready once, nothing rendered.
        expect(snapshot()).toEqual({ readyRows: 1, renderedRows: 0, receipts: 0, ready: true, rendered: false });
        view.rerender(<AISuggestions transcript="hello" sessionId="session-offscreen" />);
        expect(snapshot()).toEqual({ readyRows: 1, renderedRows: 0, receipts: 0, ready: true, rendered: false });

        // First intersection renders once; repeated observer notifications and rerenders add nothing.
        revealReview();
        revealReview();
        view.rerender(<AISuggestions transcript="hello" sessionId="session-offscreen" />);
        revealReview();
        expect(snapshot()).toEqual({ readyRows: 1, renderedRows: 1, receipts: 1, ready: true, rendered: true });
    });

    it('CASUALTY: an empty review (blank takeaways) is neither ready nor rendered', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({
            data: { suggestions: { version: 'gemini_coaching_v1', what_worked: '   ', what_to_try_next: '' } },
            error: null,
        });

        render(<AISuggestions transcript="hello" sessionId="session-empty" />);
        await waitFor(() => expect(vi.mocked(trackPracticeLoopReviewFailed).mock.calls.length).toBe(1));

        expect({ count: receipts().length, ...stages() }).toEqual({ count: 0, ready: false, rendered: false });
    });
});

describe('#1258 punch list D3 — manual Try again policy by failure reason (PM disposition 6045315752)', () => {
    const httpErrorStatus = (status: number, body: unknown = {}) => {
        const err = new Error('Edge Function returned a non-2xx status code') as Error & { name: string; context: unknown };
        err.name = 'FunctionsHttpError';
        err.context = Response.json(edgeFailureBody(status, body), { status });
        return { data: null, error: err };
    };
    beforeEach(() => {
        mockSupabaseClient.functions.invoke.mockReset();
        vi.mocked(getSupabaseClient).mockReturnValue(mockSupabaseClient as unknown as ReturnType<typeof getSupabaseClient>);
    });
    afterEach(() => cleanup());

    it.each([
        ['service_configuration', httpErrorStatus(503, { code: 'service_configuration' })],
        ['rate_limited', httpErrorStatus(429)],
        ['access_denied', httpErrorStatus(403)],
        ['not_found', httpErrorStatus(404)],
        ['transcript_unavailable', httpErrorStatus(409)],
    ])('%s: no Try again; the disclosure stays', async (_reason, answer) => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(answer);
        render(<AISuggestions transcript="Hello world" canReview sessionId={`s-no-${_reason}`} product="open_mic" />);
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal'));
        expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
        expect(screen.getByTestId('ai-suggestions-disclosure')).toHaveTextContent(/sent to an AI service for coaching/);
    });

    it.each([
        ['unavailable', httpErrorStatus(502, { reason: 'provider_http_5xx' }), 'Try again'],
        ['invalid_response', { data: { suggestions: { what_worked: 'only one half' } }, error: null }, 'Check for review'],
    ])('%s: offers only the action justified by the response', async (_reason, answer, action) => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(answer);
        render(<AISuggestions transcript="Hello world" canReview sessionId={`s-yes-${_reason}`} />);
        expect(await screen.findByRole('button', { name: action })).toBeEnabled();
    });

    it('Focus Points keeps its own disclosure in a terminal failure', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(httpErrorStatus(503, { code: 'service_configuration' }));
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-fp" product="focus_points" />);
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal'));
        expect(screen.getByTestId('ai-suggestions-disclosure')).toHaveTextContent(/Your Focus Points topic, points and results and relevant speaking measurements/);
    });

    it("a session change never shows the previous session's failure", async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValueOnce(httpErrorStatus(502, { reason: 'provider_http_5xx' }))
            .mockImplementation(() => new Promise(() => { /* the new session's request stays in flight */ }));
        const { rerender } = render(<AISuggestions transcript="Hello world" canReview sessionId="s-a" />);
        expect(await screen.findByRole('button', { name: /^try again$/i })).toBeInTheDocument();
        rerender(<AISuggestions transcript="Hello world" canReview sessionId="s-b" />);
        await waitFor(() => expect(screen.queryByText("AI coaching is down. Your session is saved.")).toBeNull());
        expect(screen.queryByRole('button', { name: /^try again$/i })).toBeNull();
    });
});

describe('#1258 punch list D3 (Rev 2 §2) — the failed review band', () => {
    const httpError = (status: number, body: unknown) => {
        const err = new Error('Edge Function returned a non-2xx status code') as Error & { name: string; context: unknown };
        err.name = 'FunctionsHttpError';
        err.context = Response.json(edgeFailureBody(status, body), { status });
        return { data: null, error: err };
    };
    beforeEach(() => {
        mockSupabaseClient.functions.invoke.mockReset();
        vi.mocked(getSupabaseClient).mockReturnValue(mockSupabaseClient as unknown as ReturnType<typeof getSupabaseClient>);
    });
    afterEach(() => cleanup());

    it('a retryable failure shows one message, a real Try again button, the disclosure under it, and no counts panel', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(httpError(502, { reason: 'provider_http_5xx' }));
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-d3" onDeviceCounts={{ fillers: 0, wordsPerMinute: 95 }} />);
        expect(await screen.findByText("AI coaching is down. Your session is saved.")).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^try again$/i })).toBeEnabled();
        const band = screen.getByTestId('ai-suggestions-still-coming');
        expect(band.textContent ?? '').not.toMatch(/\bfillers\b|words ?\/ ?min/i);
        expect(screen.queryByTestId('on-device-counts')).toBeNull();
        expect(band).toContainElement(screen.getByTestId('ai-suggestions-disclosure'));
        expect(screen.getAllByTestId('ai-suggestions-disclosure')).toHaveLength(1);
        expect(screen.queryByText(/these counts came from your device/i)).toBeNull();
    });

    it.each([
        ['the service is not set up', 503, { code: 'service_configuration' }, true],
        ['the service is down', 502, { reason: 'provider_http_5xx' }, true],
        ['the daily limit is reached', 429, {}, true],
        ['the person has not agreed to coaching', 403, { code: 'consent_required' }, false],
        ['no transcript was kept', 409, {}, false],
    ])('U17: tells the score card only when the service could not answer: %s', async (_name, status, body, told) => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(httpError(status, body));
        const onReviewUnavailable = vi.fn();
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-u17" onReviewUnavailable={onReviewUnavailable} />);
        await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).not.toHaveAttribute('data-lifecycle', 'pending'));
        expect(onReviewUnavailable.mock.calls.some(([take]) => take === 's-u17')).toBe(told);
    });

    it('U17: a lost connection counts as unavailable, and is never called an outage', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error('Failed to send a request to the Edge Function'), { name: 'FunctionsFetchError' }) });
        const onReviewUnavailable = vi.fn();
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-u17-net" retryBackoffMs={1} onReviewUnavailable={onReviewUnavailable} />);
        await waitFor(() => expect(onReviewUnavailable).toHaveBeenLastCalledWith('s-u17-net'));
        expect(screen.getByTestId('ai-suggestions-headline')).not.toHaveTextContent(/down/i);
    });

    it('U17: while coaching is still on its way, nothing is called unavailable', async () => {
        mockSupabaseClient.functions.invoke.mockImplementation(() => new Promise(() => { /* no answer yet */ }));
        const onReviewUnavailable = vi.fn();
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-u17-wait" onReviewUnavailable={onReviewUnavailable} />);
        await waitFor(() => expect(mockSupabaseClient.functions.invoke).toHaveBeenCalled());
        expect(onReviewUnavailable.mock.calls.every(([take]) => take === null)).toBe(true);
    });

    it('a terminal service-setup failure shows its message and no Try again', async () => {
        mockSupabaseClient.functions.invoke.mockResolvedValue(httpError(503, { code: 'service_configuration' }));
        render(<AISuggestions transcript="Hello world" canReview sessionId="s-d3-terminal" />);
        expect(await screen.findByText("AI coaching is down. Your session is saved.")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    });
});

/**
 * #1258 (F4; Consultant review): every combination of the inputs that decide the published review state. Only a returned
 * request (`ready` / `error`) or a stated block settles the card; no combination may publish `empty`.
 */
describe('deriveReviewState — exhaustive', () => {
    const bools = [false, true];
    const combos = bools.flatMap((isLoading) => bools.flatMap((retrying) => bools.flatMap((error) => bools.flatMap((hasSuggestions) =>
        bools.flatMap((reviewReady) => bools.map((blocked) => ({ isLoading, retrying, error, hasSuggestions, reviewReady, blocked })))))));
    const expected = (c: (typeof combos)[number]) => (c.isLoading || c.retrying ? 'loading' : c.error ? 'error' : c.hasSuggestions ? 'ready'
        : !c.reviewReady && c.blocked ? 'blocked' : 'pending');
    it.each(combos)('%o', (c) => {
        expect(deriveReviewState(c)).toBe(expected(c));
    });
    it('covers all 64 combinations and never publishes a settled-looking `empty`', () => {
        expect(combos).toHaveLength(64);
        expect(new Set(combos.map((c) => deriveReviewState(c)))).toEqual(new Set(['loading', 'error', 'ready', 'blocked', 'pending']));
    });
    it('CASUALTY F4 (Consultant counterexample): eligible, request not yet issued, nothing loading, no suggestions → pending', () => {
        expect(deriveReviewState({ isLoading: false, retrying: false, error: false, hasSuggestions: false, reviewReady: true, blocked: false })).toBe('pending');
    });
});
