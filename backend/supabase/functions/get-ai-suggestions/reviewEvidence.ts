/**
 * PO 2026-11-29 (PR 2): provider-neutral REVIEW EVIDENCE for synthetic journey runs. Part of the shared coaching flow: it
 * never depends on which provider answered.
 *
 * Every fresh answer carries two content-free diagnostic fields: whether the Focus omission guard kept or replaced the
 * model's pair, and the SHA-256 of the pair the model returned (before the guard). The original text itself is written ONLY
 * for an owner whose server-issued claim names an authorized synthetic run (app_metadata.canary + rwt_evidence_run), to
 * the service-role-only, run-bound, short-lived `coaching_review_evidence` table. Nothing here can change the coaching
 * response: every failure is caught, bounded and logged as a closed outcome.
 */
export type GuardDecision = 'kept' | 'replaced_omission_claim' | 'not_applicable';
export type EvidenceOutcome = 'written' | 'failed' | 'timeout';
export type SuggestionPair = { what_worked: string; what_to_try_next: string };

const RUN = /^[0-9]{1,20}-[0-9]{1,4}$/;
export const REVIEW_EVIDENCE_WRITE_MS = 1_500;

/** The authorized synthetic run named by the owner's server-issued claim, or null (ordinary accounts, partial claims). */
export function evidenceRunFor(user: { app_metadata?: unknown } | null | undefined): string | null {
  const meta = user?.app_metadata;
  if (!meta || typeof meta !== 'object') return null;
  const { canary, rwt_evidence_run: run } = meta as { canary?: unknown; rwt_evidence_run?: unknown };
  return canary === true && typeof run === 'string' && RUN.test(run) ? run : null;
}

/** The pair alone (no version), in a fixed key order, so the digest is reproducible by a reviewer. */
export function evidencePair(suggestions: SuggestionPair): SuggestionPair {
  return { what_worked: suggestions.what_worked, what_to_try_next: suggestions.what_to_try_next };
}

export async function pairSha256(pair: SuggestionPair): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(evidencePair(pair)));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function guardDecisionFor(focus: boolean, replaced: number): GuardDecision {
  return !focus ? 'not_applicable' : replaced > 0 ? 'replaced_omission_claim' : 'kept';
}

type EvidenceClient = {
  rpc: (name: 'purge_expired_coaching_review_evidence_v1') => { abortSignal: (s: AbortSignal) => PromiseLike<{ error: unknown }> };
  from: (table: 'coaching_review_evidence') => {
    insert: (row: Record<string, unknown>) => { abortSignal: (s: AbortSignal) => PromiseLike<{ error: unknown }> };
  };
};

/** Purge expired rows, then write this take's evidence. Bounded; never throws. */
export async function recordReviewEvidence(client: EvidenceClient, row: {
  sessionId: string; userId: string; requestId: string; attemptId: string; runId: string; provider: string; model: string;
  guardDecision: GuardDecision; preGuard: SuggestionPair; preGuardSha256: string;
}, callerSignal: AbortSignal, timeoutMs = REVIEW_EVIDENCE_WRITE_MS): Promise<EvidenceOutcome> {
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);
  try {
    await client.rpc('purge_expired_coaching_review_evidence_v1').abortSignal(signal);
    const { error } = await client.from('coaching_review_evidence').insert({
      session_id: row.sessionId, user_id: row.userId, request_id: row.requestId, attempt_id: row.attemptId, run_id: row.runId,
      provider: row.provider, model: row.model, guard_decision: row.guardDecision,
      pre_guard: evidencePair(row.preGuard), pre_guard_sha256: row.preGuardSha256,
    }).abortSignal(signal);
    if (signal.aborted) return 'timeout';
    return error ? 'failed' : 'written';
  } catch {
    return signal.aborted ? 'timeout' : 'failed';
  }
}
