import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { ClaimResult, ReadinessStore } from './modelReadiness.ts';
import contract from './contract.json' with { type: 'json' };
import { readinessModelFor } from './providers/registry.ts';

function state(value: unknown): value is { model: string; revision: number } {
  if (!value || typeof value !== 'object') return false;
  const x = value as Record<string, unknown>;
  return typeof x.model === 'string' && Number.isSafeInteger(x.revision) && Number(x.revision) > 0;
}
export function createReadinessStore(client: SupabaseClient, admin = false): ReadinessStore {
  return {
    async claim() {
      const { data, error } = await client.rpc('claim_coaching_model_probe_v2', { p_incumbent: contract.model, p_admin: admin });
      if (error || !data) throw Error('coaching_model_selection_unavailable');
      if (data.kind === 'claimed' && state(data.lease?.state)
        && typeof data.lease.token === 'string' && Number.isSafeInteger(data.lease.deadlineMs)) return data as ClaimResult;
      if ((data.kind === 'busy' || data.kind === 'cooldown') && state(data.state)) return data as ClaimResult;
      throw Error('coaching_model_selection_unavailable');
    },
    async finish(lease, result, outcome) {
      const { data, error } = await client.rpc('finish_coaching_model_probe_v2', {
        p_revision: lease.state.revision,
        p_token: lease.token,
        p_verified: result.verified ?? null,
        p_promote_to: result.promoteTo ?? null,
        p_retry_after_ms: result.retryAfterMs ?? null,
        p_outcome: outcome,
      });
      if (error) throw Error('coaching_model_selection_unavailable');
      return data === true;
    },
  };
}

export const COACHING_MODEL_SELECTION_FIELDS = 'model,revision,checked,verified,verified_until,probe_deadline,next_probe_at';
type Selection = { model?: unknown; revision?: unknown; checked?: unknown; verified?: unknown;
  verified_until?: unknown; probe_deadline?: unknown; next_probe_at?: unknown };

/**
 * What serving uses: the live selection only. A readiness result (unverified, a check's wait, an in-flight or abandoned
 * check) selects WHICH model serves; it never decides WHETHER serving calls Gemini (PO 11-27: coaching must not refuse users
 * because of a check's result). Real requests keep their own bounded provider-error handling. Only an unreadable or invalid
 * selection is unavailable: that is an infrastructure fault, not a check result. Ops Health uses the same selection resolver.
 */
export type CoachingServingModel = { kind: 'ready'; model: string; revision?: number } | { kind: 'unprobed' } | { kind: 'unavailable' };
export function coachingServingModel(data: Selection | null, modelFor: (id: unknown) => unknown = readinessModelFor): CoachingServingModel {
  if (!data) return { kind: 'unprobed' };
  if (typeof data.model !== 'string' || !modelFor(data.model)
    || typeof data.checked !== 'boolean' || typeof data.verified !== 'boolean') return { kind: 'unavailable' };
  // A pre-rollout take keeps the established route only while the reviewed default was never checked.
  if (!data.checked && data.model === contract.model) return { kind: 'unprobed' };
  return { kind: 'ready', model: data.model, ...(Number.isSafeInteger(data.revision) ? { revision: data.revision as number } : {}) };
}

export async function readReadyCoachingModel(client: SupabaseClient, signal: AbortSignal): Promise<CoachingServingModel> {
  // An in-flight check may promote a model, but optional polling must never discard a usable selection.
  const deadline = Date.now() + 1500;
  const unavailable = { kind: 'unavailable' } as const;
  let lastUsable: CoachingServingModel | undefined;
  // A transient first read must not strand an otherwise valid selection. Retry the SAME
  // authorized read once, within the existing deadline. Invalid rows, access refusals, caller
  // cancellation and exhausted budgets still fail closed; never select a different provider.
  let initialReadRetried = false;
  const retryInitialRead = () => {
    if (lastUsable || initialReadRetried || signal.aborted || Date.now() >= deadline) return false;
    initialReadRetried = true;
    return true;
  };
  for (;;) {
    if (signal.aborted) return unavailable;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return lastUsable ?? unavailable;
    try {
      const { data, error, status } = await client.from('coaching_model_selection').select(COACHING_MODEL_SELECTION_FIELDS)
        .eq('single', true).abortSignal(AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(700, remaining)))])).maybeSingle();
      if (signal.aborted) return unavailable;
      if (error) {
        // PostgREST status 0 is a client-side transport failure. Only bounded transient
        // gateway/service failures are retried; authorization/validation errors are not.
        if ((status === 0 || status === 502 || status === 503 || status === 504) && retryInitialRead()) continue;
        return lastUsable ?? unavailable;
      }
      const selection = coachingServingModel(data);
      if (selection.kind === 'unavailable') return lastUsable ?? unavailable;
      if (lastUsable && !data) return lastUsable;
      lastUsable = selection;
      const inFlight = typeof data?.probe_deadline === 'string' && Date.parse(data.probe_deadline) > Date.now();
      if (!inFlight) return selection;
    } catch (error) {
      const transient = error instanceof TypeError
        || (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError'));
      if (transient && retryInitialRead()) continue;
      return signal.aborted ? unavailable : lastUsable ?? unavailable;
    }
    const wait = Math.min(150, Math.max(0, deadline - Date.now()));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** A 503-triggered re-check needs the last check to be at least this old, so one incident cannot re-probe back to back. */
export const RECHECK_MIN_SPACING_MS = 5 * 60_000;
export type RecheckOutcome = 'requested' | 'not_needed' | 'unavailable';

/**
 * PO 2026-11-29 ("a terminal 503 skips the 1-hour wait once … Let's see how it works"): after a real coaching request ends
 * with the SELECTED model's terminal provider 503 / UNAVAILABLE, the next opted-in Start may re-check the selection now
 * instead of after the hourly window. Review of #2011 at 443c46f8 — eligibility is bound and finite:
 *   - only the exact selection that failed: same model AND same revision (a stale request from an older selection does nothing);
 *   - only when the last check FINISHED (`probe_deadline` is null: a finish clears it; a claimed check that is running, or
 *     whose lease expired unfinished, leaves it set — so an abandoned recovery can never re-arm itself; Codex P2 on 3dc00293);
 *   - only while a user-check wait is pending and the last check is at least `RECHECK_MIN_SPACING_MS` old;
 *   - only after a SUCCESSFUL last check (`healthy` / `promoted`): during a sustained outage the recovery check itself ends
 *     unavailable/inconclusive, which stops further recoveries until a normal check succeeds again.
 * A project-wide provider wait (`provider_check_after`) is never touched, and the check still runs through the single claimed
 * lease, whose claim reserves the window again. Bounded (READINESS_RECHECK_MS); never throws; never changes the serving decision.
 */
export const READINESS_RECHECK_MS = 700;
export async function requestReadinessRecheck(client: SupabaseClient, failed: { model: string; revision: number }, signal: AbortSignal, now: () => number = Date.now): Promise<RecheckOutcome> {
  try {
    const at = now();
    const nowIso = new Date(at).toISOString();
    const { data, error } = await client.from('coaching_model_selection')
      .update({ user_next_check_at: nowIso })
      .eq('single', true)
      .eq('model', failed.model)
      .eq('revision', failed.revision)
      .gt('user_next_check_at', nowIso)
      .lt('last_check_at', new Date(at - RECHECK_MIN_SPACING_MS).toISOString())
      .in('last_check_outcome', ['healthy', 'promoted'])
      .is('probe_deadline', null)
      .select('single')
      .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(READINESS_RECHECK_MS)]));
    if (error) return 'unavailable';
    return Array.isArray(data) && data.length === 1 ? 'requested' : 'not_needed';
  } catch {
    return 'unavailable';
  }
}
