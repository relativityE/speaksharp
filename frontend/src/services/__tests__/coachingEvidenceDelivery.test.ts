import { describe, expect, it } from 'vitest';
import { diagnosticEvent } from '../../components/session/AISuggestions';
import { isValidForEventField } from '../telemetryAllowlist';

/**
 * PR 2 (PO 2026-11-29): the coaching diagnostic reaches PostHog with the SAME fields whichever provider answered. Today's
 * defect: the browser collapsed any provider other than `google_gemini` to `none`, so a second provider would have been
 * invisible. This drives the real browser mapping and the real allowlist with a second provider's diagnostic.
 */
const SHA = 'b'.repeat(64);
const server = (provider: unknown, extra: Record<string, unknown> = {}) => ({
    request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', phase: 'complete', reason: 'none',
    status: 200, provider_status: 200, provider, configured_model: 'second-model-1', observed_model: 'second-model-1', source: 'fresh',
    provider_attempts: 1, prompt_sha256: 'a'.repeat(64), guard_decision: 'replaced_omission_claim', pre_guard_sha256: SHA, ...extra,
});
const input = { requestId: null, attemptId: null, clientAttempt: 1, outcome: 'success' as const, reason: 'none', totalMs: 10, product: 'focus_points' as const };
const delivered = (event: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(event).filter(([k, v]) => v !== null && v !== undefined && isValidForEventField('ai_coaching_diagnostic', k, v)));

describe('coaching evidence is delivered the same way for any provider', () => {
    it.each(['google_gemini', 'claude_double'])('%s: provider, models, guard decision and digest survive mapping and the allowlist', (provider) => {
        const event = diagnosticEvent(server(provider), input) as unknown as Record<string, unknown>;
        const out = delivered(event);
        expect(out).toMatchObject({ provider, configured_model: 'second-model-1', observed_model: 'second-model-1',
            guard_decision: 'replaced_omission_claim', pre_guard_sha256: SHA, source: 'fresh' });
    });
    it('controls: free text or a forged value is never forwarded', () => {
        const event = diagnosticEvent(server('Claude <script>', { guard_decision: 'rewrote everything', pre_guard_sha256: 'not-a-digest' }), input) as unknown as Record<string, unknown>;
        expect(event.provider).toBe('none');
        expect(event.guard_decision).toBeNull();
        expect(event.pre_guard_sha256).toBeNull();
        expect(isValidForEventField('ai_coaching_diagnostic', 'provider', 'Claude <script>')).toBe(false);
        expect(isValidForEventField('ai_coaching_diagnostic', 'guard_decision', 'rewrote everything')).toBe(false);
    });
});
