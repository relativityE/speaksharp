import type { ProviderAnswerCodes, ProviderErrorCodes } from '../providerDecode.ts';

/**
 * PROVIDER-ADAPTER GROUNDWORK (not completed cross-provider drop-in support).
 *
 * One provider attempt, normalized. The handler owns everything around an attempt — quota-once, the retry budget and
 * waits, cancellation, classification of the answer text, model provenance rules and persistence — so swapping the
 * adapter cannot change those contracts. An adapter only turns (prompt, key, signal) into this closed result.
 *
 * Persisting a second provider still needs the follow-on SQL/frontend scope (the authority receipt CHECK allows
 * `google_gemini` only); the registry refuses any provider the database cannot persist.
 */
export interface ProviderAttemptResult {
  /** The HTTP status that actually arrived. */
  status: number;
  /** True for a 2xx answer. */
  ok: boolean;
  /** A non-2xx answer's closed error codes (decoded, never the body). */
  errorCodes: ProviderErrorCodes | null;
  /** A 2xx answer whose body could not be read as JSON (malformed, truncated or stalled). */
  bodyUnreadable: boolean;
  /** Bounded closed quota classification; readiness probes only, never a customer coaching receipt. */
  readinessQuota?: { scope: 'model' | 'unknown'; retryAfterMs?: number };
  /** A readable 2xx answer: the candidate text (unvalidated — the handler classifies it), the safe model id, closed codes. */
  answer: { text: unknown; modelVersion: string | null; codes: ProviderAnswerCodes } | null;
  /**
   * The adapter knows no retry can succeed (Claude: a spend-cap 429), so the handler stops NOW: no further charged attempt of this
   * provider. Outside Auto that also means no other provider. In Auto (coaching fallback, PO 2026-12-04) it is a Claude failure like
   * any other: Claude is never re-asked and the request moves on to the free other Gemini if the budget allows. Absent for every
   * other result: the handler's own retry rules apply unchanged.
   */
  stopRetrying?: true;
  /** A metered provider's server-side evidence for this attempt: closed cause and the reported usage (null when unknown). */
  metering?: { cause: string; usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number } | null };
}

/** A metered attempt's reported usage, in provider-neutral names (each adapter maps its own wire fields). */
export type MeteredUsage = { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number };

export interface ProviderAttemptInput {
  prompt: string;
  apiKey: string;
  /** The caller's abort composed with this attempt's timeout. */
  signal: AbortSignal;
  /** The prompt also asks for the three transcript levels, so the answer schema must allow them (../transcriptPoints.ts). */
  transcriptPoints?: boolean;
  /** Synthetic readiness call; asks the adapter for closed quota scope only. */
  readinessProbe?: true;
  /**
   * Called the moment an answer arrives, BEFORE any body is read, so a body that later fails still leaves the status and the wait
   * hint the handler already saw. `retryAfterHeader` is the raw Retry-After of a non-2xx answer (null when absent) — for the wait
   * decision only, never logged or returned — and `undefined` for a 2xx answer.
   */
  onResponse: (status: number, retryAfterHeader: string | null | undefined, providerRequestId?: string | null) => void;
}

export interface CoachingProvider {
  /** The persisted provider id (authority receipt, diagnostics). */
  readonly id: string;
  /**
   * Metered providers (Claude) reserve spend before EVERY outbound attempt and settle it afterwards; the handler refuses to send
   * when no reservation is granted. `reservationNano(bodyBytes)` is the worst case for one billed attempt; `bodyBytes(prompt, transcriptPoints)` is
   * the exact request body size the adapter will send; `costNano(usage)` prices reported usage.
   */
  readonly metered?: {
    bodyBytes(prompt: string, transcriptPoints?: boolean): number;
    reservationNano(bodyBytes: number): number;
    costNano(usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number }): number;
  };
  /** The NAME of the environment variable holding this provider's key; the value is read only by the handler. */
  readonly keyVariable: string;
  /** Throws exactly what the transport throws (an abort, a timeout, a network failure) — never a body or a key. */
  attempt(input: ProviderAttemptInput): Promise<ProviderAttemptResult>;
}

/** A model id safe to log and persist (unchanged from the handler's previous inline rule). */
export const SAFE_MODEL_ID = /^[A-Za-z0-9._:-]{1,128}$/;
