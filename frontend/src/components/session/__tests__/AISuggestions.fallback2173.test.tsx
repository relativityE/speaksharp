/**
 * R9 #2173 — what the person sees, and what analytics receives, when Gemini fails and Auto answers from Claude.
 *
 * The Edge moves inside ONE request (its own tests prove the same take, one coaching slot, one save). Here, on the real
 * review card: the Claude answer renders for the take that asked, with one request and no client retry; reopening the take
 * replays that saved answer without a move; and when Claude is capped or every provider fails, the card says the review
 * didn't load and that the session is saved, with no stale or other-take advice. Each terminal diagnostic carries the
 * fallback record, so a received receipt can tell a real move from a pin, a replay or an override.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '../../../../tests/support/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AISuggestions from '../AISuggestions';
import { POINTS_NOT_CREDITED } from '@/services/review/focusMeaningReview';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import { projectEventProps } from '@/services/telemetryAllowlist';
import { __resetPracticeLoopTelemetryForTests } from '@/services/telemetry/practiceLoopTelemetry';
import { __resetJourneyIdentityForTests, beginJourney } from '@/services/telemetry/journeyIdentity';
import { __resetCompletionStagesForTests } from '@/services/telemetry/completionStages';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';


// The coaching UI does not initialize a speech decoder in these isolated tests.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

vi.mock('@/lib/supabaseClient');
const invoke = vi.fn();
const events: Array<{ event: string; properties: Record<string, unknown> }> = [];

const SONNET = 'claude-sonnet-5-5';
const CLAUDE_PAIR = { version: 'gemini_coaching_focus_v1', what_worked: 'You named the deadline first.', what_to_try_next: 'Give the shared board one sentence.' };
const MOVED = { fallback_mode: 'auto', fallback_path: 'selected_gemini>claude', fallback_moved: true, fallback_claude: 'reserved', fallback_override: 'set' };
const diagnostics = (extra: Record<string, unknown>) => ({
    request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', phase: 'complete', reason: 'none',
    status: 200, provider_status: 200, provider: 'anthropic_claude', configured_model: 'gemini-3.6-flash', observed_model: SONNET,
    source: 'fresh', provider_attempts: 2, ...extra,
});
const answered = (diag: Record<string, unknown>) => ({ data: { suggestions: CLAUDE_PAIR, diagnostics: diag }, error: null });
const failedWith = (status: number, body: Record<string, unknown>) => {
    const err = Object.assign(new Error('Edge Function returned a non-2xx status code'), { name: 'FunctionsHttpError',
        context: new Response(JSON.stringify(body), { status }) });
    return { data: null, error: err };
};
/** What analytics would receive for each terminal coaching diagnostic (after the governed projection). */
const terminalDiagnostics = () => events.filter((e) => e.event === 'ai_coaching_diagnostic'
    && ['success', 'failure', 'network_failure'].includes(String(e.properties.outcome)))
    .map((e) => projectEventProps('ai_coaching_diagnostic', e.properties).props);
const fallbackOf = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([k]) => k.startsWith('fallback_')));
const card = (sessionId: string) => <AISuggestions transcript="Saved take" canReview sessionId={sessionId} product="focus_points" retryBackoffMs={10} />;

beforeEach(() => {
    grantPracticePrivacy();
    vi.clearAllMocks(); invoke.mockReset(); events.length = 0;
    vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke } } as unknown as ReturnType<typeof getSupabaseClient>);
    __resetPracticeLoopTelemetryForTests(); __resetJourneyIdentityForTests(); __resetCompletionStagesForTests(); beginJourney();
    vi.spyOn(analyticsBuffer, 'push').mockImplementation((event, properties) => { events.push({ event, properties: properties as Record<string, unknown> }); });
    vi.stubGlobal('IntersectionObserver', vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn(), takeRecords: vi.fn(() => []) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('R9 #2173: a Gemini failure answered from Claude on the same request', () => {
    it('the Claude answer renders for the take that asked, from ONE request, and its receipt records the move', async () => {
        invoke.mockResolvedValueOnce(answered(diagnostics(MOVED)));
        render(card('take-a'));
        // No finished meaning check here, so the review renders without the coach's sentence about the points (#16).
        expect(await screen.findByText(POINTS_NOT_CREDITED)).toBeInTheDocument();
        expect(screen.queryByText(CLAUDE_PAIR.what_worked)).not.toBeInTheDocument();
        expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'complete');
        expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-retry-scheduled', 'false');
        expect(screen.queryByTestId('ai-suggestions-retry')).not.toBeInTheDocument();
        // One request for this take: the move happened inside it, so the page never asks again or spends another slot.
        expect(invoke).toHaveBeenCalledTimes(1);
        expect((invoke.mock.calls[0][1] as { body: { sessionId: string; client_attempt: number } }).body).toMatchObject({ sessionId: 'take-a', client_attempt: 1 });
        const [terminal, ...extra] = terminalDiagnostics();
        expect(extra).toEqual([]);
        expect(terminal).toMatchObject({ outcome: 'success', provider: 'anthropic_claude', observed_model: SONNET, source: 'fresh', product: 'focus_points' });
        expect(fallbackOf(terminal)).toEqual(MOVED);
    });

    it('reopening that take shows the same saved answer as a replay: no move, nothing credited as a fallback', async () => {
        invoke.mockResolvedValueOnce(answered(diagnostics(MOVED)));
        const first = render(card('take-a'));
        expect(await screen.findByText(POINTS_NOT_CREDITED)).toBeInTheDocument();
        first.unmount();
        events.length = 0;
        invoke.mockResolvedValueOnce(answered(diagnostics({ source: 'cache', provider_attempts: 0, provider_status: null })));
        render(card('take-a'));
        expect(await screen.findByText(POINTS_NOT_CREDITED)).toBeInTheDocument();
        expect((invoke.mock.calls[1][1] as { body: { sessionId: string } }).body.sessionId).toBe('take-a');
        const [terminal] = terminalDiagnostics();
        expect(terminal).toMatchObject({ outcome: 'success', source: 'cache', provider: 'anthropic_claude', observed_model: SONNET });
        expect(fallbackOf(terminal)).toEqual({});
    });

    it.each([
        ['every provider failed after the move', 502, { reason: 'provider_http_5xx', provider_status: 503, provider: 'google_gemini', observed_model: null,
            provider_attempts: 3, fallback_path: 'selected_gemini>claude>other_gemini', fallback_override: 'none' }],
        ['Claude was capped and the other Gemini failed too', 502, { reason: 'provider_http_5xx', provider_status: 503, provider: 'google_gemini', observed_model: null,
            provider_attempts: 2, fallback_path: 'selected_gemini>other_gemini', fallback_claude: 'cap_reached', fallback_override: 'none' }],
    ])('%s: the card says the review did not load and the session is saved, with no advice, from one request', async (_label, status, extra) => {
        invoke.mockResolvedValue(failedWith(status, { code: 'provider_http_5xx', error: 'provider prose', diagnostics: diagnostics({ ...MOVED, status, phase: 'provider', ...extra }) }));
        render(card('take-b'));
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-lifecycle', 'terminal'));
        expect(screen.getByTestId('ai-suggestions-headline')).toHaveTextContent('Your session is saved.');
        expect(screen.getByTestId('ai-suggestions-card')).toHaveAttribute('data-retry-scheduled', 'false');
        expect(screen.getByTestId('ai-suggestions-retry')).toBeEnabled();
        expect(screen.queryByTestId('ai-suggestions-pair')).not.toBeInTheDocument();
        expect(screen.queryByText(CLAUDE_PAIR.what_to_try_next)).toBeNull();
        expect(screen.queryByText(/provider prose/i)).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(1);
        const [terminal, ...more] = terminalDiagnostics();
        expect(more).toEqual([]);
        expect(terminal).toMatchObject({ outcome: 'failure', status });
        expect(fallbackOf(terminal)).toMatchObject({ fallback_moved: true, fallback_path: extra.fallback_path });
    });
});
