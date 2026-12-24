/**
 * PO (Dec 13): what the person sees when BOTH coaching providers fail after a take saves.
 *
 * The Edge answers 502 once every provider in the Auto order has failed (selected Gemini, Claude, the other Gemini). The
 * take is already saved; coaching is the only thing that failed. On the real review card, across the journeys a person
 * actually runs, three things must hold:
 *   1. the save stays visible: the card says the review didn't load and that the session is saved;
 *   2. no stale advice: an earlier take's review never shows under the failed take, however late it arrives;
 *   3. no duplicate request: each failure is one request (one daily generation), and a manual Try again is one more.
 */
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '../../../../tests/support/test-utils';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import AISuggestions from '../AISuggestions';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import { __resetPracticeLoopTelemetryForTests } from '@/services/telemetry/practiceLoopTelemetry';
import { __resetJourneyIdentityForTests, beginJourney } from '@/services/telemetry/journeyIdentity';
import { __resetCompletionStagesForTests } from '@/services/telemetry/completionStages';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';

vi.mock('@/lib/supabaseClient');
const invoke = vi.fn();

const ADVICE_A = { version: 'gemini_coaching_v1', what_worked: 'Take A opened with the deadline.', what_to_try_next: 'Take A: pause before the ask.' };
const BOTH_FAILED_DIAGNOSTICS = {
    request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', phase: 'provider',
    reason: 'provider_http_5xx', status: 502, provider_status: 503, provider: 'google_gemini', configured_model: 'gemini-3.6-flash',
    observed_model: null, source: 'fresh', provider_attempts: 3, fallback_mode: 'auto', fallback_path: 'selected_gemini>claude>other_gemini',
    fallback_moved: true, fallback_claude: 'reserved', fallback_override: 'none',
};
/** Exactly what the Edge returns when every provider failed: its generic sentence, its reason, and its diagnostics. */
const bothProvidersFailed = () => {
    const body = { error: 'AI coaching could not be generated. Please try again.', reason: 'provider_http_5xx', diagnostics: BOTH_FAILED_DIAGNOSTICS };
    const err = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
        name: 'FunctionsHttpError', context: new Response(JSON.stringify(body), { status: 502 }) });
    return { data: null, error: err };
};
const answered = (suggestions: Record<string, unknown>) => ({ data: { suggestions }, error: null });
const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
};
/** Longer than the card's automatic-retry backoff (retryBackoffMs below), so a retry that WOULD happen has happened. */
const outlastBackoff = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });
const card = (sessionId: string) => <AISuggestions transcript="Saved take" canReview sessionId={sessionId} retryBackoffMs={10} />;
const bodies = () => invoke.mock.calls.map((c) => (c[1] as { body: { sessionId: string; client_attempt: number; diagnostic_request_id?: string } }).body);
const terminalCard = async () => waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal'));
const expectSavedNoAdvice = () => {
    expect(screen.getByTestId('ai-suggestions-headline'), 'the save is stated on the failed review').toHaveTextContent(/Your session is saved\./);
    expect(screen.queryByText(ADVICE_A.what_worked), 'take A\'s advice never shows under take B').toBeNull();
    expect(screen.queryByText(ADVICE_A.what_to_try_next), 'take A\'s next step never shows under take B').toBeNull();
    expect(screen.queryByTestId('ai-suggestions-pair'), 'no coaching pair renders for a failed review').toBeNull();
    expect(screen.queryByTestId('ai-suggestions-retrying'), 'nothing claims a retry is under way').toBeNull();
};

beforeEach(() => {
    grantPracticePrivacy();
    vi.clearAllMocks(); invoke.mockReset();
    vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke } } as unknown as ReturnType<typeof getSupabaseClient>);
    __resetPracticeLoopTelemetryForTests(); __resetJourneyIdentityForTests(); __resetCompletionStagesForTests(); beginJourney();
    vi.spyOn(analyticsBuffer, 'push').mockImplementation(() => undefined);
    vi.stubGlobal('IntersectionObserver', vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn(), takeRecords: vi.fn(() => []) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('both coaching providers fail after a take saves', () => {
    it('take A was coached, Practice again, take B saves and both providers fail: B says saved, shows none of A, one request for B', async () => {
        invoke.mockResolvedValueOnce(answered(ADVICE_A));
        const view = render(card('take-a'));
        expect(await screen.findByText(ADVICE_A.what_worked)).toBeInTheDocument();

        invoke.mockResolvedValue(bothProvidersFailed());
        view.rerender(card('take-b'));
        await terminalCard();
        expectSavedNoAdvice();
        await outlastBackoff();
        expectSavedNoAdvice();
        expect(bodies().map((b) => b.sessionId), 'A once, then B once: no automatic retry of a provider failure').toEqual(['take-a', 'take-b']);
        expect(bodies()[1].client_attempt).toBe(1);
    });

    it('take A\'s answer arrives AFTER take B failed: it is discarded, and nothing is requested again', async () => {
        const lateA = deferred<unknown>();
        invoke.mockReturnValueOnce(lateA.promise);
        const view = render(card('take-a'));
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

        invoke.mockResolvedValue(bothProvidersFailed());
        view.rerender(card('take-b'));
        await terminalCard();

        await act(async () => { lateA.resolve(answered(ADVICE_A)); await lateA.promise; });
        await outlastBackoff();
        expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal');
        expectSavedNoAdvice();
        expect(bodies().map((b) => b.sessionId)).toEqual(['take-a', 'take-b']);
    });

    it('take A\'s late FAILURE after take B failed does not replace B\'s state or start another request', async () => {
        const lateA = deferred<unknown>();
        invoke.mockReturnValueOnce(lateA.promise);
        const view = render(card('take-a'));
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

        invoke.mockResolvedValueOnce(bothProvidersFailed());
        view.rerender(card('take-b'));
        await terminalCard();
        const shownForB = screen.getByTestId('ai-suggestions-headline').textContent;

        await act(async () => { lateA.resolve(bothProvidersFailed()); await lateA.promise; });
        await outlastBackoff();
        expect(screen.getByTestId('ai-suggestions-headline').textContent).toBe(shownForB);
        expect(screen.getByTestId('ai-suggestions-retry'), 'B keeps its own Try again').toBeEnabled();
        expect(bodies().map((b) => b.sessionId)).toEqual(['take-a', 'take-b']);
    });

    it('Try again after both providers failed sends exactly ONE more request for the same take, and a second failure still says saved', async () => {
        invoke.mockResolvedValue(bothProvidersFailed());
        render(card('take-b'));
        await terminalCard();
        expect(invoke).toHaveBeenCalledTimes(1);

        const user = userEvent.setup();
        await user.click(screen.getByTestId('ai-suggestions-retry'));
        await terminalCard();
        await outlastBackoff();
        expectSavedNoAdvice();
        const sent = bodies();
        expect(sent.map((b) => b.sessionId), 'one press is one request for the same take').toEqual(['take-b', 'take-b']);
        expect(sent[1].diagnostic_request_id, 'the press is its own request').not.toBe(sent[0].diagnostic_request_id);
        expect(screen.getByTestId('ai-suggestions-retry'), 'the person can still choose to try again').toBeEnabled();
    });

    it('a double-click on Try again sends ONE request, not two', async () => {
        const pending = deferred<unknown>();
        invoke.mockResolvedValueOnce(bothProvidersFailed()).mockReturnValueOnce(pending.promise);
        render(card('take-b'));
        await terminalCard();

        const user = userEvent.setup();
        await user.dblClick(screen.getByTestId('ai-suggestions-retry'));
        await outlastBackoff();
        expect(invoke, 'a double-click spends one daily generation, not two').toHaveBeenCalledTimes(2);

        await act(async () => { pending.resolve(bothProvidersFailed()); await pending.promise; });
        await terminalCard();
        expectSavedNoAdvice();
        expect(invoke).toHaveBeenCalledTimes(2);
    });
});
