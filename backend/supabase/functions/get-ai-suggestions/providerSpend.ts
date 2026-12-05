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

const RUN = /^[0-9]{1,20}-[0-9]{1,4}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * Sam on #2018 18ed9df1: the pin and the grant are bound to AUTHORIZED SYNTHETIC RUNS. Only an owner whose server-issued claim
 * (app_metadata, written by the service role for a run-owned synthetic account) carries canary + rwt_evidence_run + rwt_claude_grant
 * is eligible; everyone else never reads the pin, never reaches Claude and never reserves.
 */
export type ClaudeJourney = 'J3.b' | 'J1.b';
export function authorizedSyntheticGrant(user: { app_metadata?: unknown } | null | undefined): { grantId: string; runId: string; journey: ClaudeJourney } | null {
  const meta = user?.app_metadata;
  if (!meta || typeof meta !== 'object') return null;
  const { canary, rwt_evidence_run: run, rwt_claude_grant: grant, rwt_claude_journey: journey } = meta as Record<string, unknown>;
  // Sam on #2018 5ab49cf4: the claim also names the verified journey slot (J3.b or J1.b); the grant binds one run per slot.
  return canary === true && typeof run === 'string' && RUN.test(run) && typeof grant === 'string' && UUID.test(grant)
    && (journey === 'J3.b' || journey === 'J1.b')
    ? { grantId: grant.toLowerCase(), runId: run, journey } : null;
}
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
export type SpendRefusal = 'no_grant' | 'exhausted' | 'wrong_model' | 'run_not_authorized' | 'already_reserved' | 'unavailable';
export type SpendReservation = { reserved: true } | { reserved: false; why: SpendRefusal };
const REFUSALS: ReadonlySet<string> = new Set(['no_grant', 'exhausted', 'wrong_model', 'run_not_authorized', 'already_reserved']);

export async function reserveSpend(client: SpendClient, attempt: {
  attemptId: string; grantId: string; runId: string; journey: string; userId: string; provider: string; model: string; requestId: string; reserveNano: number;
}, callerSignal: AbortSignal, ms = SPEND_RPC_MS): Promise<SpendReservation> {
  if (!Number.isSafeInteger(attempt.reserveNano) || attempt.reserveNano <= 0) return { reserved: false, why: 'unavailable' };
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    const { data, error } = await client.rpc('reserve_provider_spend_v1', {
      p_attempt_id: attempt.attemptId, p_grant_id: attempt.grantId, p_run_id: attempt.runId, p_journey: attempt.journey, p_user_id: attempt.userId,
      p_provider: attempt.provider, p_model: attempt.model, p_request_id: attempt.requestId,
      p_reserve_nano_usd: attempt.reserveNano,
    }).abortSignal(signal);
    if (error || !data || typeof data !== 'object') return { reserved: false, why: 'unavailable' };
    const d = data as { reserved?: unknown; reason?: unknown };
    if (d.reserved === true) return { reserved: true };
    return { reserved: false, why: typeof d.reason === 'string' && REFUSALS.has(d.reason) ? d.reason as SpendRefusal : 'unavailable' };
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

// ── COACHING FALLBACK (PO 2026-12-04): Auto mode's monthly Claude cap and its short-lived override ─────────────────────────
// Separate ledger from the synthetic grants above: ordinary traffic never draws on a grant and a grant run never draws on the
// cap. Every call is service-role, bounded (SPEND_RPC_MS, or less when the handler passes what is left of its 45 s) and fails
// closed: an unverifiable reservation is a refusal (Claude is skipped, nothing is sent), an unreadable override is "no override",
// and a failed write never changes the coaching response.
export type FallbackRefusal = 'cap_reached' | 'unavailable';
export type FallbackReservation = { reserved: true; remainingNano: number } | { reserved: false; why: FallbackRefusal };

export async function reserveFallbackSpend(client: SpendClient, attempt: {
  attemptId: string; requestId: string; provider: string; model: string; capNano: number; reserveNano: number;
}, callerSignal: AbortSignal, ms = SPEND_RPC_MS): Promise<FallbackReservation> {
  if (!Number.isSafeInteger(attempt.reserveNano) || attempt.reserveNano <= 0
    || !Number.isSafeInteger(attempt.capNano) || attempt.capNano <= 0) return { reserved: false, why: 'unavailable' };
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    const { data, error } = await client.rpc('reserve_coaching_fallback_spend_v1', {
      p_attempt_id: attempt.attemptId, p_request_id: attempt.requestId, p_provider: attempt.provider, p_model: attempt.model,
      p_cap_nano_usd: attempt.capNano, p_reserve_nano_usd: attempt.reserveNano,
    }).abortSignal(signal);
    if (error || !data || typeof data !== 'object') return { reserved: false, why: 'unavailable' };
    const d = data as { reserved?: unknown; reason?: unknown; remaining_nano_usd?: unknown };
    if (d.reserved === true && Number.isSafeInteger(d.remaining_nano_usd) && Number(d.remaining_nano_usd) >= 0) {
      return { reserved: true, remainingNano: Number(d.remaining_nano_usd) };
    }
    return { reserved: false, why: d.reserved === false && d.reason === 'cap_reached' ? 'cap_reached' : 'unavailable' };
  } catch {
    return { reserved: false, why: 'unavailable' };
  }
}

export async function settleFallbackSpend(client: SpendClient, attempt: {
  attemptId: string; providerRequestId: string | null; cause: string;
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number } | null;
  costNano: number | null;
}, ms = SPEND_RPC_MS): Promise<SettleOutcome> {
  const signal = AbortSignal.timeout(ms);
  const known = attempt.usage !== null && attempt.costNano !== null;
  try {
    const { data, error } = await client.rpc('settle_coaching_fallback_spend_v1', {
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

/**
 * The override (only an approved Claude pair, never longer than its database CHECK allows) and readiness's stored ranking.
 * Sam on #2059: the override carries its id, and a clear names it, so a request or a readiness check can end only the override
 * it saw, never a newer one set meanwhile.
 */
export type FallbackState = {
  override: { id: string; provider: string; model: string; preferredModel: string; expiresAt: string } | null;
  ranking: readonly string[];
  /** This UTC month's Claude use against the cap (settled cost, else the reservation), nano-USD; null when unreadable. */
  monthUsedNano: number | null;
  /** False when the state could not be read (the request then simply starts on its selected Gemini). */
  readable: boolean;
};
const GEMINI_ID = /^gemini-[A-Za-z0-9._-]{1,120}$/;
const EMPTY_STATE: FallbackState = Object.freeze({ override: null, ranking: Object.freeze([]) as readonly string[], monthUsedNano: null,
  readable: false });

/** Bounded; an unreadable or malformed state is "no override, no ranking" — the request simply starts on its selected Gemini. */
export async function readFallbackState(client: SpendClient, callerSignal: AbortSignal, now: () => number = Date.now,
  ms = SPEND_RPC_MS): Promise<FallbackState> {
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    const { data, error } = await client.rpc('read_coaching_fallback_state_v1', {}).abortSignal(signal);
    if (error || !data || typeof data !== 'object') return EMPTY_STATE;
    const d = data as { override?: unknown; ranking?: unknown; month_used_nano_usd?: unknown };
    const ranking = Array.isArray(d.ranking) && d.ranking.length <= 16 && d.ranking.every((id) => typeof id === 'string' && GEMINI_ID.test(id))
      ? Object.freeze([...d.ranking as string[]]) : EMPTY_STATE.ranking;
    const o = d.override as Record<string, unknown> | null | undefined;
    const expires = typeof o?.expires_at === 'string' ? Date.parse(o.expires_at) : NaN;
    // An override without a valid id cannot be bound to a clear, so it is no override (the request starts on its Gemini).
    const override = o && typeof o.id === 'string' && UUID.test(o.id) && typeof o.provider === 'string' && typeof o.model === 'string'
      && typeof o.preferred_model === 'string' && GEMINI_ID.test(o.preferred_model) && Number.isFinite(expires) && expires > now()
      ? { id: o.id.toLowerCase(), provider: o.provider, model: o.model, preferredModel: o.preferred_model, expiresAt: o.expires_at as string }
      : null;
    const used = d.month_used_nano_usd;
    return { override, ranking, monthUsedNano: Number.isSafeInteger(used) && Number(used) >= 0 ? Number(used) : null, readable: true };
  } catch {
    return EMPTY_STATE;
  }
}

export type OverrideWrite = 'written' | 'not_written' | 'failed';
/** Start the override after a request moved to Claude. Never extends a live one (the database refuses): at most 10 minutes. */
export async function setFallbackOverride(client: SpendClient, o: {
  provider: string; model: string; preferredModel: string; reason: string; ttlMs: number;
}, ms = SPEND_RPC_MS): Promise<OverrideWrite> {
  try {
    const { data, error } = await client.rpc('set_coaching_fallback_override_v1', {
      p_provider: o.provider, p_model: o.model, p_preferred_model: o.preferredModel, p_reason: o.reason, p_ttl_ms: o.ttlMs,
    }).abortSignal(AbortSignal.timeout(ms));
    if (error) return 'failed';
    return data === true ? 'written' : 'not_written';
  } catch {
    return 'failed';
  }
}

/**
 * Leave Claude: a Claude failure, a cap that cannot cover another call, or readiness proving the preferred Gemini again.
 * Sam on #2059: bound to the override the caller SAW (its id); the database removes only that row. A readiness clear also names
 * the Gemini that passed, and the database ends the override only when that is the override's own preferred Gemini.
 */
export async function clearFallbackOverride(client: SpendClient, clear: {
  overrideId: string; reason: string; recoveredModel: string | null;
}, ms = SPEND_RPC_MS): Promise<OverrideWrite> {
  try {
    const { data, error } = await client.rpc('clear_coaching_fallback_override_v1', {
      p_override_id: clear.overrideId, p_reason: clear.reason, p_recovered_model: clear.recoveredModel,
    }).abortSignal(AbortSignal.timeout(ms));
    if (error) return 'failed';
    return data === true ? 'written' : 'not_written';
  } catch {
    return 'failed';
  }
}

/** Readiness's own ranked discovery, kept for the third hop. Bounded; never changes the readiness result. */
export async function recordFallbackRanking(client: SpendClient, models: readonly string[], ms = SPEND_RPC_MS): Promise<OverrideWrite> {
  const ranked = models.filter((id) => GEMINI_ID.test(id)).slice(0, 16);
  if (ranked.length === 0) return 'not_written';
  try {
    const { data, error } = await client.rpc('record_coaching_fallback_ranking_v1', { p_models: ranked })
      .abortSignal(AbortSignal.timeout(ms));
    if (error) return 'failed';
    return data === true ? 'written' : 'not_written';
  } catch {
    return 'failed';
  }
}
