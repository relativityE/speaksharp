import { providerCodeFields } from '@/services/telemetry/providerCodes';
import { coachingFallbackFields } from '@/services/telemetry/coachingFallbackCodes';
import { coachingSlowCheckFields } from '@/services/telemetry/coachingSlowCheck';
import { reportedProviderAttempts, type AiCoachingDiagnosticTelemetry } from '@/services/practiceLoopTelemetry';

/**
 * The content-free coaching diagnostic sent to PostHog, built from the Edge's diagnostic and the client's own facts. Lives in
 * its own module (PR 2) so the provider-neutral delivery test can drive the real mapping.
 */
export const validUuid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const diagnosticEvent = (
  server: Record<string, unknown> | null,
  input: { requestId: string | null; attemptId: string | null; clientAttempt: number; outcome: AiCoachingDiagnosticTelemetry['outcome']; reason: string; totalMs: number; product?: 'open_mic' | 'focus_points'; },
): AiCoachingDiagnosticTelemetry => {
  const release = typeof window !== 'undefined' ? window.__APP_RUNTIME_CONFIG__?.release : null;
  const boundedInt = (value: unknown, max: number): number | null =>
    Number.isInteger(value) && Number(value) >= 0 ? Math.min(max, Number(value)) : null;
  const knownReason = new Set([
    'none', 'invalid_request', 'auth_failed', 'profile_unavailable', 'session_not_found', 'product_mismatch',
    'focus_context_unavailable', 'focus_results_pending', 'coaching_model_pending', 'coaching_model_backoff', 'transcript_unavailable', 'product_unknown',
    'service_configuration', 'entitlement_unavailable', 'access_denied', 'quota_unavailable', 'quota_exceeded',
    'provider_http_4xx', 'provider_http_5xx', 'provider_transport', 'provider_timeout', 'missing_text',
    'invalid_shape', 'over_character_ceiling', 'missing_model_version', 'authority_unverified', 'persist_failed',
    'internal_error', 'network', 'invalid_response', 'unavailable', 'provider_malformed_response',
    'consent_unavailable', 'consent_required',
  ]);
  const phase = new Set(['request', 'auth', 'session', 'focus', 'cache', 'entitlement', 'quota', 'provider', 'persist', 'complete', 'client']);
  return {
    ...(validUuid(server?.request_id) || input.requestId
      ? { diagnostic_request_id: validUuid(server?.request_id) ? server!.request_id as string : input.requestId! } : {}),
    ...(validUuid(server?.attempt_id) || input.attemptId
      ? { diagnostic_attempt_id: validUuid(server?.attempt_id) ? server!.attempt_id as string : input.attemptId! } : {}),
    client_attempt: input.clientAttempt,
    outcome: input.outcome,
    phase: typeof server?.phase === 'string' && phase.has(server.phase) ? server.phase : 'client',
    reason: typeof server?.reason === 'string' && knownReason.has(server.reason) ? server.reason : input.reason,
    status: boundedInt(server?.status, 599),
    provider_status: boundedInt(server?.provider_status, 599),
    // PR 2 (PO 2026-11-29): any catalogued provider id is forwarded as itself (a server-issued slug), not collapsed to `none`.
    provider: typeof server?.provider === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(server.provider) ? server.provider : 'none',
    configured_model: typeof server?.configured_model === 'string' ? server.configured_model : null,
    observed_model: typeof server?.observed_model === 'string' ? server.observed_model : null,
    source: server?.source === 'fresh' || server?.source === 'cache' ? server.source : 'unknown',
    provider_attempts: reportedProviderAttempts(server?.provider_attempts),
    retry_count: boundedInt(server?.retry_count, 4) ?? 0,
    provider_duration_ms: boundedInt(server?.provider_duration_ms, 600_000),
    total_duration_ms: boundedInt(server?.total_duration_ms, 600_000) ?? Math.min(600_000, Math.max(0, Math.round(input.totalMs))),
    prompt_sha256: typeof server?.prompt_sha256 === 'string' && /^[0-9a-f]{64}$/i.test(server.prompt_sha256) ? server.prompt_sha256 : null,
    // PR 2: whether the Focus guard kept or replaced the model's pair, and that pair's digest — content-free.
    guard_decision: server?.guard_decision === 'kept' || server?.guard_decision === 'replaced_omission_claim'
      || server?.guard_decision === 'not_applicable' ? server.guard_decision : null,
    pre_guard_sha256: typeof server?.pre_guard_sha256 === 'string' && /^[0-9a-f]{64}$/.test(server.pre_guard_sha256) ? server.pre_guard_sha256 : null,
    product: input.product ?? 'unknown',
    has_session: true,
    client_release_id: typeof release === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(release) ? release : null,
    // #1258 (PO 2026-10-12): the provider's decoded codes and each attempt's outcome, re-validated here.
    ...providerCodeFields(server),
    // R9 #2173: the Auto fallback facts (path, Claude outcome, override), re-validated; absent outside Auto.
    ...coachingFallbackFields(server),
    ...coachingSlowCheckFields(server),
  };
};

