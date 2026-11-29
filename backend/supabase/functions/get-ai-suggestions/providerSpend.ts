/**
 * PO 2026-11-29: the serving PIN read and the metered-provider SPEND guard (Claude). Both are service-role database calls,
 * bounded and fail closed:
 *  - pin: no row → `none` (the reviewed default serves, exactly as before). An unreadable pin (error, stall) → `unavailable`, and
 *    the handler refuses: an explicit choice that cannot be verified never silently becomes the default.
 *    A missing pin TABLE (migration not yet applied) is `none`: no pin can exist without it.
 *  - spend: one reservation per outbound attempt, idempotent by attempt id, against the one-time grant; refused (no grant,
 *    exhausted) or unverifiable (error, stall) → nothing is sent. Settlement records Anthropic's request id, the closed cause and
 *    the reported usage once; it can never change the coaching response.
 */
export const PIN_READ_MS = 1_500;
export const SPEND_RPC_MS = 1_500;

export type CoachingPin = { kind: 'none' } | { kind: 'pinned'; provider: string; model: string } | { kind: 'unavailable' };

// PostgREST / PostgreSQL "the relation does not exist" — the pin table is not installed yet.
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);

type PinClient = { from: (t: 'coaching_model_pin') => { select: (c: 'provider,model') => { abortSignal: (s: AbortSignal) => {
  maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } } } };

export async function readCoachingPin(client: PinClient, callerSignal: AbortSignal, ms = PIN_READ_MS): Promise<CoachingPin> {
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    const { data, error } = await client.from('coaching_model_pin').select('provider,model').abortSignal(signal).maybeSingle();
    if (error) {
      const code = (error as { code?: unknown }).code;
      return typeof code === 'string' && MISSING_TABLE.has(code) ? { kind: 'none' } : { kind: 'unavailable' };
    }
    if (data === null) return { kind: 'none' };
    const row = data as { provider?: unknown; model?: unknown };
    return typeof row.provider === 'string' && typeof row.model === 'string'
      ? { kind: 'pinned', provider: row.provider, model: row.model } : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}

type SpendClient = { rpc: (name: string, args: Record<string, unknown>) => { abortSignal: (s: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }> } };
export type SpendReservation = { reserved: true } | { reserved: false; why: 'no_grant' | 'exhausted' | 'unavailable' };

export async function reserveSpend(client: SpendClient, attempt: {
  attemptId: string; provider: string; model: string; requestId: string; reserveNano: number;
}, callerSignal: AbortSignal, ms = SPEND_RPC_MS): Promise<SpendReservation> {
  if (!Number.isSafeInteger(attempt.reserveNano) || attempt.reserveNano <= 0) return { reserved: false, why: 'unavailable' };
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    const { data, error } = await client.rpc('reserve_provider_spend_v1', {
      p_attempt_id: attempt.attemptId, p_provider: attempt.provider, p_model: attempt.model, p_request_id: attempt.requestId,
      p_reserve_nano_usd: attempt.reserveNano,
    }).abortSignal(signal);
    if (error || !data || typeof data !== 'object') return { reserved: false, why: 'unavailable' };
    const d = data as { reserved?: unknown; reason?: unknown };
    if (d.reserved === true) return { reserved: true };
    return { reserved: false, why: d.reason === 'no_grant' || d.reason === 'exhausted' ? d.reason : 'unavailable' };
  } catch {
    return { reserved: false, why: 'unavailable' };
  }
}

export type SettleOutcome = 'settled' | 'unsettled' | 'failed';
export async function settleSpend(client: SpendClient, attempt: {
  attemptId: string; providerRequestId: string | null; cause: string;
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number } | null;
  costNano: number | null;
}, ms = SPEND_RPC_MS): Promise<SettleOutcome> {
  // Not tied to the caller: a caller who left still owes the record of what was spent.
  const signal = AbortSignal.timeout(ms);
  const known = attempt.usage !== null && attempt.costNano !== null;
  try {
    const { data, error } = await client.rpc('settle_provider_spend_v1', {
      p_attempt_id: attempt.attemptId, p_provider_request_id: attempt.providerRequestId, p_cause: attempt.cause,
      p_input_tokens: known ? attempt.usage!.inputTokens : null, p_output_tokens: known ? attempt.usage!.outputTokens : null,
      p_cache_creation_input_tokens: known ? attempt.usage!.cacheWriteTokens : null,
      p_cache_read_input_tokens: known ? attempt.usage!.cacheReadTokens : null,
      p_settled_nano_usd: known ? attempt.costNano : null,
    }).abortSignal(signal);
    if (error || data !== true) return 'failed';
    return known ? 'settled' : 'unsettled';
  } catch {
    return 'failed';
  }
}
