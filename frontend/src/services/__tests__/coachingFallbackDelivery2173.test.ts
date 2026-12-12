import { describe, expect, it } from 'vitest';
import { diagnosticEvent } from '../coachingDiagnosticEvent';
import { isValidForEventField, projectEventProps } from '../telemetryAllowlist';

/**
 * R9 #2173 — when Gemini fails and Auto answers the same request from Claude, the Edge says so in its diagnostic
 * (`fallback_mode`, `fallback_path`, `fallback_moved`, `fallback_claude`, `fallback_override`). The browser dropped all five
 * before analytics, so no received receipt could ever show that a fallback happened. These drive the real mapping and the
 * real allowlist: the closed codes arrive, free text never does, and a request with no fallback says nothing about one.
 */
const server = (extra: Record<string, unknown> = {}) => ({
    request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', phase: 'complete', reason: 'none',
    status: 200, provider_status: 200, provider: 'anthropic_claude', configured_model: 'gemini-3.6-flash', observed_model: 'claude-sonnet-5-5',
    source: 'fresh', provider_attempts: 2, ...extra,
});
const MOVED = { fallback_mode: 'auto', fallback_path: 'selected_gemini>claude', fallback_moved: true, fallback_claude: 'reserved', fallback_override: 'set' };
const input = { requestId: null, attemptId: null, clientAttempt: 1, outcome: 'success' as const, reason: 'none', totalMs: 10, product: 'open_mic' as const };
const sent = (srv: Record<string, unknown>) => projectEventProps('ai_coaching_diagnostic', diagnosticEvent(srv, input) as unknown as Record<string, unknown>).props;

describe('R9 #2173: the Auto fallback facts reach analytics as closed codes', () => {
    it('a move from the selected Gemini to Claude arrives with its path, its Claude outcome and its override', () => {
        expect(sent(server(MOVED))).toMatchObject(MOVED);
    });

    it.each([
        ['Claude failed, another Gemini answered', { ...MOVED, fallback_path: 'selected_gemini>claude>other_gemini', fallback_override: 'none' }],
        ['the cap refused Claude', { ...MOVED, fallback_path: 'selected_gemini>other_gemini', fallback_claude: 'cap_reached', fallback_override: 'none' }],
        ['an override started the request on Claude (not a move)', { ...MOVED, fallback_path: 'claude', fallback_moved: false, fallback_claude: 'reserved', fallback_override: 'applied' }],
        ['the selected Gemini answered', { ...MOVED, fallback_path: 'selected_gemini', fallback_moved: false, fallback_claude: 'not_needed', fallback_override: 'cleared' }],
        ['Claude-last order ran out of time', { ...MOVED, fallback_path: 'selected_gemini>other_gemini', fallback_claude: 'no_time', fallback_override: 'not_set' }],
    ])('%s: every code arrives as itself', (_label, fallback) => {
        expect(sent(server(fallback))).toMatchObject(fallback);
    });

    it('a request with no fallback (switch off, a pin, a cache replay) carries no fallback fields at all', () => {
        const props = sent(server({ source: 'cache', provider_attempts: 0, provider_status: null }));
        expect(Object.keys(props).filter((k) => k.startsWith('fallback_'))).toEqual([]);
    });

    it('controls: a forged path, free text or a non-boolean move is never forwarded', () => {
        const props = sent(server({ fallback_mode: 'manual', fallback_path: 'selected_gemini>claude>claude', fallback_moved: 'true',
            fallback_claude: 'Claude said: hello', fallback_override: 'forever' }));
        expect(Object.keys(props).filter((k) => k.startsWith('fallback_'))).toEqual([]);
        for (const [field, value] of [['fallback_path', 'selected_gemini>evil'], ['fallback_claude', 'reserved '], ['fallback_moved', 1]] as const) {
            expect({ field, valid: isValidForEventField('ai_coaching_diagnostic', field, value) }).toEqual({ field, valid: false });
        }
    });
});
