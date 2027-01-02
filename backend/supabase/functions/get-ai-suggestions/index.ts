import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { corsGuard, corsHeaders as buildCorsHeaders } from '../_shared/cors.ts';
import { readCoachingConsent, type CoachingConsent } from './practicePrivacy.ts';
import coachingContract from './contract.json' with { type: 'json' };
import {
  coachingErrorDescriptor, get_error_string, type ProviderAnswerCodes, type ProviderErrorCodes,
} from './providerDecode.ts';
import {
  attemptTimeoutMs, canAdmitAttempt, isRetryableProviderStatus, MAX_PROVIDER_ATTEMPTS, MIN_ATTEMPT_MS, parseRetryAfter, planNextAttempt,
  PROVIDER_ATTEMPT_CAP_MS, PROVIDER_BUDGET_MS, realProviderRetryRuntime, type ProviderRetryRuntime, type RetryAfter,
} from './providerRetry.ts';
import {
  alternateServingSelection, configuredSelectionIsAuto, defaultServingSelection, discoverReadinessModels, fallbackServingSelection,
  PERSISTABLE_PROVIDER_IDS, pinnedServingSelection, readinessModelFor, servingSelectionFor, type ServingSelection,
} from './providers/registry.ts';
import { type AutoPlan, type AutoStep, CONFIGURED_AUTO_PLAN } from './providers/approvedSelections.ts';
import {
  authorizedSyntheticGrant, clearFallbackOverride, type FallbackState, readCoachingPin, readFallbackState, recordFallbackRanking,
  reserveFallbackSpend, reserveSpend, settleFallbackSpend, settleSpend, SPEND_RPC_MS,
} from './providerSpend.ts';
import { runMicStartReadiness, type ProbeResult } from './modelReadiness.ts';
import { createReadinessStore, READINESS_RECHECK_MS, readReadyCoachingModel, requestReadinessRecheck } from './modelReadinessStore.ts';
import { asksTranscriptLevels, evaluationPrompt, type EvaluationItem } from './evaluation/prompt.ts';
import { measureGrounding } from './evaluation/evaluator.ts';
import readinessFixtures from './evaluation/transcripts.json' with { type: 'json' };
import { activeCoachingModelReadback, authorizeModelReadback } from './modelReadback.ts';
import { FOCUS_SAFE_TEMPLATES, guardFocusOmission } from './focusOmissionGuard.ts';
import { guardUnsaidDetails } from './transcriptDetailGuard.ts';
import { readTranscriptPoints, saveTranscriptPoints, TRANSCRIPT_PARTS, type TranscriptPoints, withTranscriptQuestions } from './transcriptPoints.ts';
import {
  evidencePair, evidenceRunFor, guardDecisionFor, pairSha256, recordReviewEvidence, REVIEW_EVIDENCE_WRITE_MS, type GuardDecision, type SuggestionPair,
} from './reviewEvidence.ts';

function micStartReadinessEnabled(): boolean {
  // The restricted native coaching proof deliberately has no permission for this rollout flag.
  try { return Deno.env.get('COACHING_MODEL_READINESS_ENABLED') === 'true'; }
  catch { return false; }
}

/**
 * COACHING FALLBACK KILL SWITCH (PO 2026-12-04): Auto mode moves a failed request to Claude and then another Gemini ONLY while
 * this is exactly 'true'. Off (unset, anything else, or unreadable — the restricted native proof has no permission for it), the
 * handler is byte-for-byte today's: one selection, today's retries, no new reads, writes, logs or diagnostic fields.
 * Turning it on is a separate PO approval, after the privacy page names Anthropic.
 */
function coachingFallbackEnabled(): boolean {
  try { return Deno.env.get('COACHING_FALLBACK_ENABLED') === 'true'; }
  catch { return false; }
}

/**
 * Claude's attempt time (plan v2, Elon + Sam; Sam on #2059): an admitted Claude call gets EXACTLY 15 s. It is admitted only when
 * what is left of the one 45 s budget covers its reservation, these 15 s, its settlement, the one override write after it and
 * the after-answer window (AUTO_AFTER_ANSWER_MS), and that is checked again AFTER the reservation answers; with less left then,
 * nothing is sent and the reservation is released.
 */
export const FALLBACK_CLAUDE_MIN_MS = 15_000;
/**
 * PO 2026-12-21 (Option A): in Auto the first, readiness-selected Gemini is still tried first, but its attempt is cut at 8 s,
 * not the shared 15 s cap, so a failing Gemini costs the user at most 8 s before Claude answers. Measured over 45 days of
 * coaching diagnostics, a healthy single Gemini answer took 1.7 s at the median and 7.0 s at p90. Only that step changes:
 * Claude keeps its 15 s, the later Gemini keeps the shared cap, and Off, pinned and Fixed requests are exactly as before.
 */
export const AUTO_SELECTED_GEMINI_CAP_MS = 8_000;
/**
 * Sam on #2059 (second review; Elon agrees): in Auto the 45 s run from the first fallback call to the handler's RESPONSE, so the
 * database calls the answer still waits for are on the same clock, each with its own bound (never more than what is left):
 * the consent read before each provider call and before the save, the entitlement re-check, an authorized run's review
 * evidence (REVIEW_EVIDENCE_WRITE_MS), the save, and the admission's settlement in `finally`. Every provider attempt is
 * admitted and cut so that this whole window still fits after it. A cut read or re-check refuses (fail-closed, never
 * consent or access); a cut save stays UNKNOWN (its write may have landed) and is retired as unknown, never settled refused.
 * Off (kill switch off), pinned and Fixed requests never use these bounds: they are exactly as before.
 */
export const AUTO_CONSENT_READ_MS = 1_000;
export const AUTO_ENTITLEMENT_READ_MS = 1_000;
export const AUTO_SAVE_RPC_MS = 1_500;
// A live save timed out after the provider answered. Keep the original admission reserve; use at most
// another 1.5 s only from time otherwise unused, without taking the settlement or transcript-points window.
export const AUTO_SAVE_SPARE_MS = 1_500;
export const AUTO_ADMISSION_SETTLE_MS = 1_000;
/** The transcript levels are saved after the coaching, only with time to spare: they never delay or refuse it. */
export const TRANSCRIPT_POINTS_SAVE_MS = 1_000;
/** What must still fit after an Auto provider answer: consent, entitlement, evidence, save and the admission's settlement. */
export const AUTO_AFTER_ANSWER_MS = AUTO_CONSENT_READ_MS + AUTO_ENTITLEMENT_READ_MS + REVIEW_EVIDENCE_WRITE_MS + AUTO_SAVE_RPC_MS
  + AUTO_ADMISSION_SETTLE_MS;
/**
 * PO 2026-12-04 (pre-timer bounds): the 45 s budget starts only once a request is admitted, so the calls BEFORE it get their own
 * bound, in every mode:
 * - PRE_CLOCK_READ_MS for a replay's authority read, which no library retries.
 * - PRE_CLOCK_CHECK_MS for the active-instance check and the entitlement check, which with the signed-in user check decide
 *   whether anyone gets coaching at all. One with no answer after 1 s is asked once more beside the first (askedAgainIfSilent),
 *   so an answer that takes 1.3 s still counts. The total is the same 2 s as the two separate 1 s tries this replaces. They only
 *   read, an answer is always final, and no answer still refuses.
 * - PRE_CLOCK_USER_CHECK_MS for the signed-in user check: the same rules, with the profile read's 4 s. The auth server gave no
 *   answer within 2 s in a live run (Dec 31, nightly J3.a), asked twice, so the review was refused before anything was sent.
 * - PRE_CLOCK_RETRIED_READ_MS for a table read (the session, each Focus Points read, the first consent read).
 *   The initial profile read alone has its own bounded 4 s window after the observed live timeout. Each of these reads is
 *   asked a second time inside its bound when the first gives no answer (askedAgainIfSilent).
 *   postgrest-js retries such a GET after a 503, a 520 or a network error, the first time 1 s later; a 1 s bound would always
 *   cut that retry, so a read that recovers today on its retry (a schema-cache reload, for one) would fail instead. Its bound
 *   keeps the first attempt, the 1 s wait and one retry, and still ends any stall.
 * - PRE_CLOCK_CHARGE_MS for the daily charge. It belongs to the admitted operation: the database charges one id once and answers
 *   every repeat with the same receipt, so it may be asked a second time beside a silent first call (nightly J3.a, Dec 31).
 * - PRE_CLOCK_WRITE_MS for a write: the admission and its repeat, a replay's receipt, and the admission's settlement
 *   when the request ends before the budget starts (Auto bounds it by its share of the budget; after the budget starts the
 *   other modes settle exactly as before).
 * A cut read or check fails safe with today's refusal for that step, never as access, consent or coaching; a cut session read
 * is a 503, never "not found". A cut admission or charge is an UNKNOWN outcome, like a cut save: its write may have landed (a
 * charge that arrives after its operation was settled is refused by the database and costs nothing). The
 * admission is claimed again under the same operation id (one row per id, so a landed write is found, a lost one is written
 * now and a late one adds nothing) and settled refused, since nothing reached a provider. With nothing stalled, nothing else
 * differs, Off included: the same calls, in the same order, with the same answers.
 */
export const PRE_CLOCK_READ_MS = 1_000;
export const PRE_CLOCK_CHECK_MS = 2 * PRE_CLOCK_READ_MS;
/** The page waits 60 s. Checks that take longer than this in all shorten the 45 s budget by the excess, so both always fit. */
export const PRE_CLOCK_TOTAL_MS = 12_000;
export const PRE_CLOCK_RETRIED_READ_MS = 2_500;
// The live account-profile read has separately timed out. Give this read more recovery headroom only;
// all other pre-admission reads keep their bounds, and a missing or expired answer still refuses access.
export const PRE_CLOCK_PROFILE_READ_MS = 4_000;
export const PRE_CLOCK_USER_CHECK_MS = 4_000;
export const PRE_CLOCK_WRITE_MS = 1_500;
export const PRE_CLOCK_CHARGE_MS = 4_000;
/** Ops' "cap reached" estimate prices one typical call (the transcript ceiling plus the prompt frame), never a real prompt. */
const CLAUDE_READBACK_PROMPT_BYTES = 12_000;


// Provider-adapter groundwork: the provider call now lives behind `providers/` (types, the Gemini adapter, the reviewed registry).
// Gemini stays the selected default; its URL, key placement, request body and decoding are unchanged and re-exported here.

// #1416 — the original `gemini-3-flash-preview` endpoint was a PREVIEW channel and could disappear
// inside a sprint. The selected stable model is pinned in contract.json; runtime URL construction uses
// that single reviewed value rather than accepting a caller-supplied model ID (providers/gemini.ts).
//
// Provider responses contain only the two phrases. Format/provenance is stamped by our code.
/**
 * #1424 A2 / #1258 - the two-phrase coaching format, as ONE definition.
 *
 * The product format is the #1548 1 + 1 rule: ONE "what worked" phrase and ONE "what to try next" phrase.
 *
 * PO DECISION (2026-10-02, recorded 5952285329): length is a SOFT TARGET, not a validity rule. The prompt asks
 * for about 8-10 words, one idea per phrase. The server enforces only what correctness needs - exact shape,
 * non-empty fields and a generous CHARACTER ceiling (the schema's own `maxLength`) - and
 * records each served answer's word counts, whether it met the target, and whether it reads as a metric recital,
 * content-free. A phrase of 13 or 18 words is valid coaching and is served; it is never a 502 and never truncated.
 *
 * History: a six-word PARSER gate turned schema-valid answers of seven short words into a non-retryable 502
 * ("review unavailable", run 36955422629; real sessions 2026-09-14/15). Word count is a quality to measure and
 * improve through the prompt, not a reason to withhold coaching.
 */
export const COACHING_WORD_TARGET = Object.freeze(coachingContract.wordTarget);
/**
 * #1258 (Codex r4188372867) — the PO's soft target is ABOUT 8-10 words per phrase (the prompt says so). `within_target`
 * measures the whole band: a 1-7-word phrase is NOT within target. Measured content-free, never a validity rule.
 */
export const COACHING_WORD_TARGET_MIN = Object.freeze({ what_worked: 8, what_to_try_next: 8 });
/** The generous operational ceiling, one number: the provider schema's `maxLength`, also enforced here. */
export const COACHING_CHARACTER_CEILING = Object.freeze({
  what_worked: coachingContract.generationConfig.responseSchema.properties.what_worked.maxLength,
  what_to_try_next: coachingContract.generationConfig.responseSchema.properties.what_to_try_next.maxLength,
});

/** Words, counted the way a reader would: runs of non-whitespace. */
export const countWords = (value: string): number => value.trim().split(/\s+/).filter(Boolean).length;

/**
 * #1486 — THE PROVIDER RETRY LIVES HERE, BEHIND THE ONE QUOTA CONSUMPTION.
 *
 * Quota is consumed once, above, before the provider is ever called. A retry that re-enters this function
 * therefore charges the user a second time for a single generation action, and if the first attempt spent
 * their last slot the retry answers 429 — reporting a limit they never reached for what was a provider
 * outage. Retrying INSIDE the one consumption is the only place a second provider attempt costs nothing.
 *
 * Only for a failure another attempt could actually change. #1258 option A (PM 6156942445): up to three attempts
 * inside one 45 s budget, with jittered backoff and the provider's own `Retry-After` — the whole policy, and the retry
 * set (408, 429, 5xx, transport, timeout), lives in `providerRetry.ts`. A 200 whose body fails `parseSuggestions` is a
 * contract violation, not a blip, and is answered rather than re-asked.
 */
export const AI_PROVIDER_ATTEMPTS = MAX_PROVIDER_ATTEMPTS;
/**
 * PO 2026-12-18: in Auto, a decoded answer rejected by the contract checks moves to the next hop instead of ending the request.
 * `missing_text` (which includes a safety block) and every 4xx other than 408/429 stay terminal pending the PO's decision.
 */
export const AUTO_MOVABLE_REJECTIONS: ReadonlySet<string> = new Set(['invalid_shape', 'over_character_ceiling', 'missing_model_version']);

/** The retry policy's clock, randomness and sleep. Tests replace `runtime`; production uses the real one. */
export const providerRetryHooks: { runtime: ProviderRetryRuntime } = { runtime: realProviderRetryRuntime };
/**
 * Sam on #2059 (second review): the timer that cuts Auto's database calls at their bound on the one 45 s clock. Real time in
 * production; tests replace it so a call can be cut on the injected clock, with no real timers.
 */
export const deadlineHooks: {
  timeout: (ms: number) => AbortSignal;
  pause: (ms: number) => { over: Promise<void>; cancel: () => void };
  now: () => number;
} = {
  timeout: (ms) => AbortSignal.timeout(ms),
  now: () => performance.now(),
  pause: (ms) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return { over: new Promise((resolve) => { timer = setTimeout(resolve, ms); }), cancel: () => clearTimeout(timer) };
  },
};
/**
 * Live, Dec 29 and Dec 31: one table read before the 45 s budget never answered and used up its whole bound (2.5 s, then 4 s), so
 * a longer bound did not help. A read with no answer after READ_AGAIN_AFTER_MS is asked a second time beside the first, and the
 * first answer of either is final and stops the other at once. Both run under the caller's one bound, so no bound grows.
 * Reads, and the one write the database keys by its operation (consume_ai_suggestion_quota_once_v1): never use it for another write.
 */
export const READ_AGAIN_AFTER_MS = 1_000;
export async function askedAgainIfSilent<T>(bound: AbortSignal, read: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const answered = new AbortController();
  const ask = () => Promise.resolve(read(AbortSignal.any([bound, answered.signal])));
  const first = ask();
  const pause = deadlineHooks.pause(READ_AGAIN_AFTER_MS);
  try {
    const prompt = await Promise.race([first.then(() => true), pause.over.then(() => false)]);
    return await (prompt ? first : Promise.race([first, ask()]));
  } finally {
    pause.cancel();
    answered.abort();
  }
}
/**
 * The signed-in user, asked of the auth server with the caller's own token. auth-js runs `getUser()` WITHOUT a token one at a time,
 * under its lock: while a first call is silent, a second is queued and never sent, so asking again did nothing (live, Dec 31).
 * With the token each call is its own request, with the same answer and the same refusals. No well-formed token: nobody is signed in,
 * and nothing is asked, because a call without one would fall back to the client's own session. At most two requests are sent; one
 * that is still silent is ignored, not cancelled (auth-js takes no signal). It only reads.
 */
export const readSignedInUser = async (client: Pick<SupabaseClient, 'auth'>, authHeader: string | null):
  Promise<{ data: { user: { id: string; app_metadata?: unknown } | null }; error: unknown }> => {
  const token = /^Bearer\s+(\S+)$/i.exec(authHeader ?? '')?.[1];
  return token ? await client.auth.getUser(token) : { data: { user: null }, error: null };
};
/** The checks made before the 45 s budget, as named in the diagnostic (closed list; the client keeps the same one). */
export const COACHING_CHECKS = ['profile', 'user', 'app_instance', 'session', 'focus', 'consent', 'entitlement'] as const;
/**
 * PO 2026-12-04 (pre-timer bounds): a call that takes no abort signal (auth-js `getUser`) is bounded by racing it against its
 * deadline. Null once the deadline fires; the late answer, or a late failure, is ignored.
 */
async function withinBound<T>(call: Promise<T>, deadline: AbortSignal): Promise<T | null> {
  if (deadline.aborted) {
    call.catch(() => {});
    return null;
  }
  let onAbort = () => {};
  const cut = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    deadline.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([call, cut]);
  } finally {
    deadline.removeEventListener('abort', onAbort);
  }
}
/** A query given `signal` (when there is one) as its abort signal: a cut query answers as an error, as postgrest-js does. */
function boundQuery<Q extends { abortSignal(signal: AbortSignal): Q }>(query: Q, signal: AbortSignal | undefined): Q {
  return signal ? query.abortSignal(signal) : query;
}

const MAX_TRANSCRIPT_CHARS = 8000;
// #1424 A1. Lowered from 20 with #1422's P2-4 in view: the review now fires automatically at post-save
// readiness rather than on a click, so the ceiling is reached by ordinary use rather than by deliberate
// retries. Note this is a DAILY cap and the binding provider constraint is per-MINUTE (see the operating
// note in the PR body) - a daily number cannot prevent a burst.
export const AI_SUGGESTION_DAILY_LIMIT = coachingContract.uncachedGenerationCapPerUtcDay;

type SupabaseClientFactory = (authHeader: string | null) => SupabaseClient;
type ServiceRoleClientFactory = () => SupabaseClient;

/**
 * #1538 (Codex P1 r4117321439) — the stored version is the pair's PROVENANCE. `gemini_coaching_focus_v1` is written only
 * for a pair generated from a Focus Points take's saved results; Open Mic (and every pair written before this change)
 * is `gemini_coaching_v1`. Exactly these two are accepted — no arbitrary version widening, no extra key.
 */
export type CoachingVersion = 'gemini_coaching_v1' | 'gemini_coaching_focus_v1';
const COACHING_VERSIONS: ReadonlySet<string> = new Set<CoachingVersion>(['gemini_coaching_v1', 'gemini_coaching_focus_v1']);

interface AISuggestions {
  version: CoachingVersion;
  what_worked: string;
  what_to_try_next: string;
}

interface QuotaResult {
  allowed?: boolean;
  remaining?: number;
  limit?: number;
  used?: number;
  /** CR-3: the UTC day the database charged this unit to. */
  usage_date?: string;
  error?: string;
}
const isUtcDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

/**
 * A daily charge that lets a review be paid for: the decision, this service's own limit, whole counts that add up, and a real UTC day. The
 * database applies the same rule (consume_ai_suggestion_quota_once_v1); a receipt that breaks it anywhere pays no provider.
 */
const isAffirmativeQuotaReceipt = (value: QuotaResult | null): value is Required<Omit<QuotaResult, 'error'>> => value?.allowed === true
  && value.limit === AI_SUGGESTION_DAILY_LIMIT && Number.isInteger(value.used) && value.used! >= 1 && value.used! <= AI_SUGGESTION_DAILY_LIMIT
  && value.remaining === AI_SUGGESTION_DAILY_LIMIT - value.used! && isUtcDay(value.usage_date);

interface SessionEvidence {
  transcript: string | null;
  transcript_state: string | null;
  duration: number | null;
  total_words: number | null;
  filler_words: unknown;
  /** #1258: the per-word counts saves now write; `filler_words` is stripped on save and kept only for legacy rows. */
  filler_counts: unknown;
  clarity_score: number | null;
  wpm: number | null;
  pause_metrics: unknown;
  /** The product's own saved next action for this take (`{ metric, ... }`); selects Focus Points' one delivery signal. */
  next_action_signal?: unknown;
  ai_suggestions: unknown;
  /** #1537: the durable product marker written at session creation; absent/NULL on rows created before it. */
  product?: unknown;
}

type SessionProduct = 'open_mic' | 'focus_points';
/**
 * #1538 Codex P1 r4118176188 (PM RETURN 5862477628) — DEPLOY-SKEW COMPATIBILITY, RESPONSE ONLY.
 *
 * Merging deploys this function independently of the frontend, and an open tab keeps its old bundle. That bundle's
 * parser accepts only `gemini_coaching_v1` and its request declares nothing, so a Focus pair labelled
 * `gemini_coaching_focus_v1` became a terminal "review unavailable" in a tab that had done nothing wrong.
 *
 * A client that reads Focus provenance says so with a CLOSED capability: `accepted_coaching_versions` must be an
 * array containing exactly `gemini_coaching_focus_v1`. It is separate from `product`, which stays a consistency
 * assertion and never becomes the protocol. Any other value (absent, a string, other casing, an unknown version) is a
 * legacy request, which receives a copy of the pair labelled `gemini_coaching_v1` with the same two phrases.
 *
 * Only the RESPONSE changes. The persisted row, the authority RPC value, the cache provenance and the trusted
 * readback keep `gemini_coaching_focus_v1`; nothing here is ever written back.
 */
const acceptsFocusCoaching = (value: unknown): boolean =>
  Array.isArray(value) && value.includes('gemini_coaching_focus_v1');

const forClient = (suggestions: AISuggestions, focusCapable: boolean): AISuggestions =>
  suggestions.version === 'gemini_coaching_focus_v1' && !focusCapable
    ? { ...suggestions, version: 'gemini_coaching_v1' }
    : suggestions;

const asProduct = (value: unknown): SessionProduct | null =>
  value === 'open_mic' || value === 'focus_points' ? value : null;
const SESSION_EVIDENCE_COLUMNS =
  'transcript, transcript_state, duration, total_words, filler_words, filler_counts, clarity_score, wpm, pause_metrics, next_action_signal, ai_suggestions';
/** Before migration 20260926190000 is applied the marker column does not exist; the row is then read as legacy. */
const isMissingProductColumn = (error: { code?: string; message?: string } | null | undefined): boolean =>
  Boolean(error && (error.code === '42703' || error.code === 'PGRST204') && /product/.test(error.message ?? ''));

/**
 * `enforceCharacterCeiling` separates two jobs this parser does, which are not the same contract (Codex P1).
 *
 * GENERATING: a fresh answer above the operational character ceiling is refused (a pathological answer, not a
 * long phrase - the ceiling is generous). Word count is never a validity rule (PO 2026-10-02).
 *
 * READING WHAT IS ALREADY STORED: reviews generated under earlier prompts can be long (22-36 words). A rule
 * introduced today must not retroactively make coaching a user already received unreadable, so stored reads
 * apply shape and version only.
 */
export function parseSuggestions(rawText: string, { enforceCharacterCeiling = false } = {}): AISuggestions | null {
  try {
    const parsed = JSON.parse(rawText.trim()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const candidate = parsed as Record<string, unknown>;
    if (JSON.stringify(Object.keys(candidate).sort()) !== JSON.stringify(['version', 'what_to_try_next', 'what_worked'])) return null;
    if (typeof candidate.version !== 'string' || !COACHING_VERSIONS.has(candidate.version)) return null;
    if (typeof candidate.what_worked !== 'string' || !candidate.what_worked.trim()) return null;
    if (typeof candidate.what_to_try_next !== 'string' || !candidate.what_to_try_next.trim()) return null;
    // Refused, never truncated: cutting advice changes what the coach said.
    if (enforceCharacterCeiling) {
      if (candidate.what_worked.trim().length > COACHING_CHARACTER_CEILING.what_worked) return null;
      if (candidate.what_to_try_next.trim().length > COACHING_CHARACTER_CEILING.what_to_try_next) return null;
    }

    return {
      version: candidate.version as CoachingVersion,
      what_worked: candidate.what_worked.trim(),
      what_to_try_next: candidate.what_to_try_next.trim(),
    };
  } catch (error) {
    // #1258 (PM 5953504835): the error NAME only. A JSON SyntaxError message quotes the text it failed on — model output.
    console.error('Failed to parse AI suggestions JSON.', JSON.stringify({ error: error instanceof Error ? error.name : 'unknown' }));
    return null;
  }
}

/**
 * #1258 (run 36955422629, PM 5945472679) — WHY a generation failed, as a closed, content-free reason.
 *
 * Every provider-side failure used to end in one generic 502 line, so an Edge log could not say whether the provider
 * refused, the answer had no text, the JSON was the wrong shape, a phrase was over the word budget, or the provider
 * reported no model version. Only the reason and the provider's numeric status are recorded — never a body, a phrase
 * or the transcript.
 */
export type CoachingFailureReason =
  | 'provider_http_4xx'
  | 'provider_http_5xx'
  | 'provider_transport'
  | 'provider_timeout'
  | 'missing_text'
  | 'invalid_shape'
  | 'over_character_ceiling'
  | 'missing_model_version'
  /** #1258 option A: the caller went away during an attempt or a wait. No further attempt, nothing persisted. */
  | 'request_cancelled'
  /** #1258 (PM 6203482045): an answer ARRIVED (its status is recorded) but its body could not be parsed. Retryable. */
  | 'provider_malformed_response';

const DIAGNOSTIC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_MODEL_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const CLIENT_RELEASE_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const DIAGNOSTIC_REASONS = new Set([
  'none', 'invalid_request', 'auth_failed', 'profile_unavailable', 'session_not_found', 'product_mismatch',
  'focus_context_unavailable', 'focus_results_pending', 'coaching_model_pending', 'coaching_model_backoff', 'transcript_unavailable', 'product_unknown', 'service_configuration', 'app_instance_not_admitted',
  'entitlement_unavailable', 'access_denied', 'quota_unavailable', 'quota_exceeded', 'provider_http_4xx',
  'provider_http_5xx', 'provider_transport', 'provider_timeout', 'missing_text', 'invalid_shape',
  'over_character_ceiling', 'missing_model_version', 'authority_unverified', 'persist_failed', 'internal_error',
  'consent_unavailable', 'consent_required',
  'request_cancelled', 'provider_malformed_response',
]);

type DiagnosticSource = 'fresh' | 'cache' | 'unknown';
type DiagnosticPhase = 'request' | 'auth' | 'session' | 'focus' | 'cache' | 'entitlement' | 'quota' | 'provider' | 'persist' | 'complete';

function closedDiagnosticReason(body: Record<string, unknown>, status: number, phase: DiagnosticPhase): string {
  const candidate = typeof body.reason === 'string' ? body.reason : typeof body.code === 'string' ? body.code : '';
  if (DIAGNOSTIC_REASONS.has(candidate)) return candidate;
  if (status >= 200 && status < 300) return 'none';
  if (status === 401) return 'auth_failed';
  if (status === 400) return 'invalid_request';
  if (status === 403) return 'access_denied';
  if (status === 404) return 'session_not_found';
  if (status === 409) return 'transcript_unavailable';
  if (status === 429) return 'quota_exceeded';
  if (status === 503) {
    if (phase === 'auth') return 'profile_unavailable';
    if (phase === 'focus') return 'focus_context_unavailable';
    if (phase === 'entitlement') return 'entitlement_unavailable';
    if (phase === 'quota') return 'quota_unavailable';
    if (phase === 'persist') return 'persist_failed';
  }
  return 'internal_error';
}

/** Fresh model output is a separate wire contract from the legacy stored/read client contract. */
type GeneratedCoaching = Omit<AISuggestions, 'version'>;

export function classifyGeneratedSuggestions(rawText: unknown, transcriptAsked = false): { suggestions: GeneratedCoaching; transcriptPoints: TranscriptPoints | null } | { reason: CoachingFailureReason } {
  if (typeof rawText !== 'string' || !rawText.trim()) return { reason: 'missing_text' };
  let parsed: unknown;
  try { parsed = JSON.parse(rawText); } catch { return { reason: 'invalid_shape' }; }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { reason: 'invalid_shape' };
  const row = { ...parsed as Record<string, unknown> };
  // The transcript levels are extra: whatever they hold, they never refuse the coaching beside them.
  const transcriptPoints = transcriptAsked ? readTranscriptPoints(row) : null;
  if (transcriptAsked) for (const part of TRANSCRIPT_PARTS) delete row[part];
  if (Object.keys(row).sort().join(',') !== 'what_to_try_next,what_worked'
    || typeof row.what_worked !== 'string' || !row.what_worked.trim()
    || typeof row.what_to_try_next !== 'string' || !row.what_to_try_next.trim()) return { reason: 'invalid_shape' };
  const what_worked = row.what_worked.trim();
  const what_to_try_next = row.what_to_try_next.trim();
  if (what_worked.length > COACHING_CHARACTER_CEILING.what_worked
    || what_to_try_next.length > COACHING_CHARACTER_CEILING.what_to_try_next) return { reason: 'over_character_ceiling' };
  return { suggestions: { what_worked, what_to_try_next }, transcriptPoints };
}

/** The server assigns the neutral format using verified take context. Stored RPC and browser compatibility
 * keep legacy aliases; neither alias reaches the model or supplies provider attribution. Actual provider/model
 * come from the verified adapter answer and are stored in the authority receipt.
 */
type CoachingFormat = 'coaching_v1' | 'coaching_focus_v1';
function storedCoachingPair(phrases: GeneratedCoaching, format: CoachingFormat): AISuggestions {
  return {
    version: format === 'coaching_focus_v1' ? 'gemini_coaching_focus_v1' : 'gemini_coaching_v1',
    ...phrases,
  };
}

/**
 * #1258 (PO 2026-10-02) — a phrase that only restates a measured number ("Your pace was 148 words per minute",
 * "You used 4 fillers") instead of saying what to do. A QUALITY flag, recorded; never a reason to withhold coaching.
 * A recital is a metric statement with almost nothing else in the phrase.
 */
const METRIC_STATEMENT = new RegExp(
  [
    String.raw`\b(?:your\s+)?(?:wpm|words per minute|pace|speaking rate|speed|clarity(?:\s+score)?)\s+(?:was|is|were|of|at|hit)\s+(?:about\s+)?\d+(?:\.\d+)?\s*(?:wpm|words per minute|%|percent)?`,
    String.raw`\byou\s+(?:used|said|had)\s+\d+\s+(?:filler\s+words?|fillers?|ums?|uhs?|ahs?)\b`,
    String.raw`\b\d+\s+(?:filler\s+words?|fillers?|ums?|uhs?|ahs?)\b`,
  ].join('|'),
  'i',
);
export function isMetricRecital(phrase: string): boolean {
  const match = METRIC_STATEMENT.exec(phrase);
  if (!match) return false;
  const rest = (phrase.slice(0, match.index) + ' ' + phrase.slice(match.index + match[0].length)).replace(/[^A-Za-z']+/g, ' ');
  return countWords(rest) <= 2;
}

/** Content-free quality measurement of a served pair: counts and flags only, never the phrases. */
export function measureCoachingQuality(s: AISuggestions): {
  what_worked_words: number; next_step_words: number; within_target: boolean; metric_recital: boolean;
} {
  const what_worked_words = countWords(s.what_worked);
  const next_step_words = countWords(s.what_to_try_next);
  return {
    what_worked_words,
    next_step_words,
    within_target: what_worked_words >= COACHING_WORD_TARGET_MIN.what_worked && what_worked_words <= COACHING_WORD_TARGET.what_worked
      && next_step_words >= COACHING_WORD_TARGET_MIN.what_to_try_next && next_step_words <= COACHING_WORD_TARGET.what_to_try_next,
    metric_recital: isMetricRecital(s.what_worked) || isMetricRecital(s.what_to_try_next),
  };
}

/**
 * Build the exact prompt sent to Gemini from the same inert contract used by the trusted proof harness.
 * Replacements happen before caller content is inserted, so transcript text that happens to contain a
 * placeholder cannot alter the metrics boundary.
 */
/**
 * #1258 — FOCUS POINTS CONTEXT FOR COACHING (runbook v12, PM order item 4).
 *
 * A Focus Points session's coaching must help the person cover THEIR chosen points. The saved results live in the
 * objective tables linked to this session (`objective_session.source_session_id`), read here under the caller's RLS.
 * `none` means the session is not a Focus Points take (no objective session is linked to it); `pending` means it IS
 * one but its point results are not saved yet; `error` means the read failed. Neither `pending` nor `error` may ever
 * become generic coaching.
 */
export interface FocusPointEvidence {
  label: string;
  /**
   * `partial` (Nat deep review F1, PO 2026-11-30): a detection the app saved with `coverage = 'partial'` (#1991, shown
   * yellow). It is neither fully made nor missing, and must never reach the coach as plainly "detected".
   */
  verdict: 'detected' | 'partial' | 'not_detected' | 'unavailable';
  detectedAtSeconds: number | null;
}
export type FocusContext =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'focus'; topic: string | null; points: FocusPointEvidence[] }
  | { kind: 'error' };

const FOCUS_VERDICTS = new Set(['detected', 'not_detected', 'unavailable']);
const MAX_FOCUS_LABEL_CHARS = 200;

/**
 * PO 2026-12-04 (pre-timer bounds): `deadline` gives the objective read one bound and the three reads after it, which run
 * together, one shared bound. A cut read is an error, so the context is `error`: today's 503. Without it, exactly as before.
 */
export async function loadFocusContext(client: SupabaseClient, sessionId: string, deadline?: () => AbortSignal): Promise<FocusContext> {
  const ask = <T>(bound: AbortSignal | undefined, read: (signal?: AbortSignal) => PromiseLike<T>): PromiseLike<T> =>
    bound ? askedAgainIfSilent(bound, read) : read();
  const alone = deadline?.();
  const { data: objective, error: objectiveError } = await ask(alone, (signal) => boundQuery(client
    .from('objective_session')
    .select('id, brief_id')
    .eq('source_session_id', sessionId)
    .order('created_at', { ascending: false })
    .limit(1), signal)
    .maybeSingle());
  if (objectiveError) return { kind: 'error' };
  if (!objective) return { kind: 'none' };
  const { id: objectiveId, brief_id: briefId } = objective as { id: string; brief_id: string };
  const together = deadline?.();
  const [brief, points, evidence] = await Promise.all([
    ask(together, (signal) => boundQuery(client.from('objective_brief').select('event_goal').eq('id', briefId), signal).maybeSingle()),
    ask(together, (signal) => boundQuery(client.from('objective_brief_point').select('id, label, sort_order').eq('brief_id', briefId).order('sort_order', { ascending: true }), signal)),
    ask(together, (signal) => boundQuery(client.from('objective_evidence').select('brief_point_id, verdict, detected_at_seconds, coverage, decided_by').eq('session_id', objectiveId), signal)),
  ]);
  if (brief.error || points.error || evidence.error) return { kind: 'error' };
  const pointRows = (points.data ?? []) as Array<{ id: string; label: string }>;
  const evidenceRows = (evidence.data ?? []) as Array<{ brief_point_id: string; verdict: string; detected_at_seconds: number | null; coverage?: string | null; decided_by?: string | null }>;
  // A linked Focus take with no points or no evidence yet has no result: it is pending, never an Open Mic take.
  if (pointRows.length === 0 || evidenceRows.length === 0) return { kind: 'pending' };
  const byPoint = new Map(evidenceRows.map((row) => [row.brief_point_id, row]));
  const topic = typeof (brief.data as { event_goal?: unknown } | null)?.event_goal === 'string'
    ? (brief.data as { event_goal: string }).event_goal
    : null;
  return {
    kind: 'focus',
    topic,
    points: pointRows.map((point) => {
      const row = byPoint.get(point.id);
      // Only the meaning check decides a point. When it could not finish, the saved row holds a keyword match, which the app
      // shows as unverified: the coach is told it was not checked, never that it was detected or not detected.
      const saved = row?.decided_by === 'nli' && FOCUS_VERDICTS.has(row.verdict) ? row.verdict as 'detected' | 'not_detected' | 'unavailable' : 'unavailable';
      // The saved coverage refines a detection: `partial` was shown to the person as partly made, so it is told as such.
      const verdict: FocusPointEvidence['verdict'] = saved === 'detected' && row?.coverage === 'partial' ? 'partial' : saved;
      const at = (verdict === 'detected' || verdict === 'partial') && typeof row?.detected_at_seconds === 'number' ? row.detected_at_seconds : null;
      return { label: point.label, verdict, detectedAtSeconds: at };
    }),
  };
}

// The person's own point text, bounded and flattened so it cannot restructure the prompt around it.
const quoteLabel = (text: string): string => `"${text.replace(/[\r\n"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_FOCUS_LABEL_CHARS)}"`;

/**
 * The Focus Points section appended to the metrics block. It states each chosen point, in order, with what the
 * app's point checker found (the keyword matcher or, when enabled, the on-device meaning model; Nat F2, PO option N), and the rules that make the two phrases about COVERING THESE POINTS: supported pace and
 * placement advice, no invented misses, and "not yet clearly detected" never presented as proof a point was skipped.
 * Live J3.b run 46097290741: the earlier wording ("cover THESE chosen points", "not detected", and a ban on only three
 * verbs) still produced an omission claim, so the rule now names every omission family the acceptance classifier flags,
 * frames an undetected point as a clarity/prominence target, and a fresh Focus answer is checked server-side
 * (`focusOmissionGuard.ts`) before it is saved. `tests/live/helpers/rwtCoachingEvidence.ts` reconstructs this text
 * byte for byte for the prompt binding; change both together.
 */
/**
 * The same three measured delivery signals used in session improvement: effective WPM, detected fillers/minute,
 * and observed pause rhythm. Focus still answers from the saved point evidence first. Unavailable is never zero.
 */
export const FILLER_LOWER_BOUND_RULE = 'Detected filler words are a lower bound, not an exact count. You may mention filler words neutrally, but never state an exact filler count, never praise a low filler count, and never make filler words the next step or a target, numeric or otherwise (for example, do not recommend "pause instead of um").';
const FILLER_UNAVAILABLE_SIGNAL = '- Filler measurements are unavailable for this take. Do not make filler claims or suggest a filler-based next step.';
const FILLER_KEYS = new Set(['um', 'uh', 'ah', 'like', 'you_know', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
// #38: the primary rate uses the four persisted counted keys, not discourse or local-only custom words.
const COUNTED_FILLER_KEYS = new Set(['um', 'uh', 'ah', 'you_know']);
const metricIn = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const integerMetricIn = (value: unknown, low: number, high: number): value is number =>
  metricIn(value, low, high) && Number.isSafeInteger(value);
const asMetricRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

function observedFillersPerMinute(counts: unknown, legacy: unknown, duration: unknown): number | null {
  if (!metricIn(duration, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)) return null;
  const entries = asMetricRecord(counts === null ? legacy : counts);
  if (!entries) return null;
  const intMax = 2_147_483_647;
  let comprehensiveTotal = 0;
  let countedTotal = 0;
  const seen = new Set<string>();
  for (const [rawKey, rawValue] of Object.entries(entries)) {
    // A current flat map is authoritative, even if empty or malformed. Legacy only carries per-key evidence
    // in nested counts; normalize its names to the same canonical saved key set, never infer a counted tier
    // from the old aggregate alone.
    if (counts === null && rawKey === 'total') continue;
    const key = counts === null ? rawKey.trim().toLowerCase().replace(/\s+/g, '_') : rawKey;
    const value = counts === null ? asMetricRecord(rawValue)?.count : rawValue;
    if (!FILLER_KEYS.has(key) || seen.has(key) || !integerMetricIn(value, 0, counts === null ? intMax : 1_000_000)) return null;
    seen.add(key);
    comprehensiveTotal += value;
    if (comprehensiveTotal > intMax) return null;
    if (COUNTED_FILLER_KEYS.has(key)) countedTotal += value;
  }
  // A legacy total must corroborate the per-key breakdown when present. It is never evidence of tier membership.
  if (counts === null && Object.prototype.hasOwnProperty.call(entries, 'total')) {
    const aggregate = asMetricRecord(entries.total);
    if (!aggregate || !integerMetricIn(aggregate.count, 0, intMax) || aggregate.count !== comprehensiveTotal) return null;
  }
  // No claim of measured zero without completeness, on either path; excluded discourse alone establishes none.
  if (!integerMetricIn(countedTotal, 1, intMax)) return null;
  const rate = 60 * countedTotal / duration;
  return Number.isFinite(rate) ? rate : null;
}

/** What the app calls on track: 130 to 150, and 5 either side. A copy of paceOnTrack in frontend/src/contracts/pacePractice.ts. */
const PACE_ON_TRACK = { min: 125, max: 155 };

/** Only the current saved, corroborated closed pace action informs the provider. No stored prose or historic data. */
function verifiedCurrentPaceAction(session: SessionEvidence): string {
  const action = asMetricRecord(session.next_action_signal);
  if (!action || Object.keys(action).sort().join(',') !== 'actionCode,comparator,metric,reasonCode,templateVersion,value'
      || action.templateVersion !== 'rec_v1' || !metricIn(session.wpm, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)
      || !integerMetricIn(session.total_words, 3, Number.MAX_SAFE_INTEGER)) return '';
  // Match the current product pace band and its persisted rounded action value. Legacy filler/clarity actions and
  // uncertain or mismatched records are omitted, not converted into advice. Do not forward the object or its value.
  if (action.metric === 'wpm' && action.value === Math.round(session.wpm)) {
    if (session.wpm > PACE_ON_TRACK.max && action.reasonCode === 'PACE_TOO_FAST' && action.actionCode === 'SLOW_DOWN'
        && action.comparator === 'above_target') return '- Verified current practice action: slow the pace toward the target range.';
    if (session.wpm < PACE_ON_TRACK.min && action.reasonCode === 'PACE_TOO_SLOW' && action.actionCode === 'SPEED_UP'
        && action.comparator === 'below_target') return '- Verified current practice action: lift the pace toward the target range.';
  }
  if (session.wpm >= PACE_ON_TRACK.min && session.wpm <= PACE_ON_TRACK.max && action.metric === 'none' && action.value === 0
      && action.reasonCode === 'ON_TRACK' && action.actionCode === 'MAINTAIN' && action.comparator === 'within_target') {
    return '- Verified current practice action: keep the measured pace in range; this does not establish overall delivery quality.';
  }
  return '';
}

export function buildDeliverySignals(session: SessionEvidence, focusContext: FocusContext): string {
  const rate = observedFillersPerMinute(session.filler_counts, session.filler_words, session.duration);
  const fillers = rate === null ? FILLER_UNAVAILABLE_SIGNAL
    : `- Detected filler rate (lower bound, fillers/min): ${rate.toFixed(2)}
      ${FILLER_LOWER_BOUND_RULE}`;
  const pace = metricIn(session.wpm, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)
    ? `- Words Per Minute (WPM): ${session.wpm}` : '- Words Per Minute (WPM): unavailable.';
  const pause = asMetricRecord(session.pause_metrics);
  const measuredPause = pause && metricIn(session.duration, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)
    && metricIn(pause.silencePercentage, 0, 100)
    && integerMetricIn(pause.transitionPauses, 0, Number.MAX_SAFE_INTEGER)
    && integerMetricIn(pause.extendedPauses, 0, Number.MAX_SAFE_INTEGER)
    && pause.transitionPauses + pause.extendedPauses > 0
    && metricIn(pause.longestPause, Number.MIN_VALUE, session.duration);
  const rhythm = measuredPause
    ? `- Pause rhythm: ${pause.silencePercentage}% measured silence; ${pause.extendedPauses} extended pauses; longest ${pause.longestPause}s.`
    : '- Pause rhythm: unavailable; do not infer a pause pattern.';
  const markers = typeof session.transcript === 'string'
    ? (session.transcript.match(/\[(inaudible|blank_audio|music|applause|laughter|noise|mumbles)\]/gi) ?? []).length
    : 0;
  const diagnostic = markers > 0
    ? '- Some transcript sections were flagged by transcription. Treat those sections as uncertain; this is not a speaking-clarity assessment.'
    : '';
  const currentAction = verifiedCurrentPaceAction(session);
  const deliveryPriority = focusContext.kind === 'focus'
    ? '\n      Focus on the saved point evidence; use delivery measurements only where they support the point advice.'
    : '';
  return `
      Delivery signals:
      ${pace}
      ${rhythm}
      ${fillers}${diagnostic ? '\n      ' + diagnostic : ''}${currentAction ? '\n      ' + currentAction : ''}${deliveryPriority}
    `;
}

export function buildFocusCoachingText(context: FocusContext): string {
  if (context.kind !== 'focus') return '';
  const lines = context.points.map((point, index) => {
    // No time is given: the saved one is where the matching text began, often the start of the take, not when the point was made (12-27).
    const result = point.verdict === 'detected'
      ? 'detected'
      : point.verdict === 'partial'
        ? 'partly made (some of the point came through, but not all of it)'
      : point.verdict === 'not_detected'
        ? 'not yet clearly detected by the app\'s point checker (the speaker may have said it in other words)'
        : 'not checked';
    return `      ${index + 1}. ${quoteLabel(point.label)}: ${result}`;
  });
  const allDetected = context.points.every((point) => point.verdict === 'detected');
  const anyPartial = context.points.some((point) => point.verdict === 'partial');
  return `
      Focus Points session. The speaker chose these points to cover, in this order${context.topic ? `, for the topic ${quoteLabel(context.topic)}` : ''}. The app's point checker checked the transcript for each:
${lines.join('\n')}

      Focus Points coaching rules:
      - Both phrases must help the speaker make THESE chosen points clear in the next run: which point to open with, introduce or signpost, where it belongs, or pacing between points, when this transcript and these results support it.
      - "Not yet clearly detected" is only what the point checker found; it is not evidence the speaker left the point out. Never say a point was missed, skipped, forgotten, omitted, overlooked, left out, not mentioned, not covered or never reached, and never call a point missing. For such a point, suggest how to make it clearer or more prominent next time: name it plainly, signpost it, place it earlier, or give it its own pause.
${anyPartial ? '      - A "partly made" point is neither fully made nor missing. Never praise it as fully made or complete; suggest how to make all of it come through next time.\n' : ''}${allDetected ? '      - Every point was detected. Do not suggest covering a point as if it were missing; coach placement, transitions or pace between points.\n' : ''}`;
}

export function buildCoachingPrompt(transcriptForPrompt: string, metricsText: string): string {
  return coachingContract.promptTemplate.replace(
    /\{\{(TRANSCRIPT|METRICS)\}\}/g,
    (_marker, name: string) => name === 'TRANSCRIPT' ? transcriptForPrompt : metricsText,
  );
}

// Define the handler with dependency injection for testability
export async function handler(
  req: Request,
  createSupabase: SupabaseClientFactory,
  createServiceRoleSupabase: ServiceRoleClientFactory = () => createSupabase(null),
  readinessEnabled: () => boolean = micStartReadinessEnabled,
  readinessSecrets: { readbackKey: () => string | undefined; adminKey?: () => string | undefined; providerKey: (name: string) => string | undefined } = {
    readbackKey: () => Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    adminKey: () => Deno.env.get('OPS_COACHING_CHECK_TOKEN'),
    providerKey: (name) => Deno.env.get(name),
  },
  // The ordinary-traffic default (the one selection line, resolved through the approved record) and whether the line is Auto.
  // Injected only so tests can exercise a FIXED pair in every run; production always uses the configured line.
  servingDefault: { selection: () => ServingSelection | null; auto: () => boolean } = {
    selection: () => defaultServingSelection(),
    auto: () => configuredSelectionIsAuto(),
  },
  // Coaching fallback (PO 2026-12-04): the kill switch and the Auto plan (Claude model, order, monthly cap, override length).
  // Injected only so tests can turn it on; production reads COACHING_FALLBACK_ENABLED and coaching-selection.json.
  fallback: { enabled: () => boolean; plan: () => AutoPlan | null } = {
    enabled: coachingFallbackEnabled,
    plan: () => CONFIGURED_AUTO_PLAN,
  },
) {
  // Turn-key (PO 2026-12-01): readiness may probe, choose or report a Gemini model ONLY in Auto (`"selection": "auto"`). A Fixed
  // pair is never probed around, auto-replaced or reported as anything but itself (coordinator review of f857340e; Sam, plan v2).
  const readinessActive = () => readinessEnabled() && servingDefault.auto();
  // Auto with the kill switch on. Read only where it can matter, so a Fixed or pinned request never consults the switch.
  const fallbackActive = () => servingDefault.auto() && fallback.enabled();
  const configuredDefaultModel = () => servingDefault.selection()?.model ?? coachingContract.model;
  // Exact-origin CORS guard: reject hostile/unapproved origins and answer preflight BEFORE any
  // auth or Supabase/AI provider access.
  const corsRejection = corsGuard(req);
  if (corsRejection) return corsRejection;

  const responseHeaders = buildCorsHeaders(req);
  const startedAt = performance.now();
  let requestInput: Record<string, unknown> = {};
  try {
    const value: unknown = await req.clone().json();
    if (value && typeof value === 'object' && !Array.isArray(value)) requestInput = value as Record<string, unknown>;
  } catch {
    // The request is still handled below as invalid; diagnostics never include parse error text/body.
  }
  async function runReadiness(allowed: () => Promise<boolean>, admin = false,
    onJoin?: (id: string) => void) {
    const privilegedStore = createReadinessStore(createServiceRoleSupabase(), admin);
    // Coaching fallback: readiness keeps its own last ranking for Auto's third hop, and a passing check of an override's own
    // preferred Gemini ends that Claude override early. Neither ever changes the readiness result. Off: nothing here runs.
    // Sam on #2059: the override this check may end is the one that exists when its claim is granted, before any probe (so its
    // proof comes after the override was set), and only the Gemini this check itself proved can end it. The database repeats
    // both conditions: it removes only that override (by id), and only when the Gemini named is its preferred one. Second
    // review: when readiness has leased ANOTHER Gemini, the check probes the override's Gemini first (`recoverTo`), so a healthy
    // leased Gemini can no longer end every check without it.
    const fallbackOn = fallbackActive();
    let observedOverride: FallbackState['override'] = null;
    let provedModel: string | null = null;
    const outcome = await runMicStartReadiness({ recordingConfirmed: true, coachingSelected: true }, {
      modelFor: readinessModelFor,
      discover: async (signal) => {
        if (req.signal.aborted || signal.aborted || !await allowed()) return null;
        const ranked = await discoverReadinessModels(readinessSecrets.providerKey, AbortSignal.any([signal, req.signal]));
        if (fallbackOn && ranked && ranked.length > 0) {
          const recorded = await recordFallbackRanking(createServiceRoleSupabase() as never, ranked.map((m) => m.id));
          console.info('AI_COACHING_FALLBACK_RANKING', JSON.stringify({ outcome: recorded, models: Math.min(ranked.length, 16) }));
        }
        return ranked;
      },
      now: Date.now,
      callerSignal: req.signal,
      // Sam on #2059 (second review): a check that leased another Gemini (readiness promoted it meanwhile) probes the one the
      // override waits for first, so its recovery can end the override and switch the selection back to it. Off: nothing.
      recoverTo: () => {
        const seen = observedOverride as FallbackState['override'];
        return fallbackOn && seen ? readinessModelFor(seen.preferredModel) : null;
      },
      store: {
        claim: async () => {
          const claim = await privilegedStore.claim();
          if (claim.kind === 'busy' && claim.checkId) onJoin?.(claim.checkId);
          if (fallbackOn && claim.kind === 'claimed') {
            observedOverride = (await readFallbackState(createServiceRoleSupabase() as never, req.signal)).override;
          }
          return claim;
        },
        finish: async (lease, result, outcome) => {
          const canFinish = !req.signal.aborted && await allowed();
          const committed = await privilegedStore.finish(lease, canFinish ? result : {}, canFinish ? outcome : 'cancelled');
          // What this check itself proved: the leased model passed (healthy), or the discovered model it promoted passed.
          if (canFinish && committed) provedModel = outcome === 'healthy' ? lease.state.model : outcome === 'promoted' ? result.promoteTo ?? null : null;
          return canFinish && committed;
        },
      },
      probe: async (model, product, signal): Promise<ProbeResult> => {
        if (req.signal.aborted || signal.aborted || !await allowed()) return { status: 'failed' };
        const adapter = servingSelectionFor(model.id);
        const apiKey = adapter && readinessSecrets.providerKey(adapter.keyVariable);
        const fixture = readinessFixtures.items.find((item) => item.product === product);
        if (!adapter || !apiKey || !fixture) return { status: 'failed' };
        let retryAfter: string | null = null;
        const result = await adapter.attempt({
          prompt: evaluationPrompt(fixture as EvaluationItem),
          transcriptPoints: asksTranscriptLevels(fixture as EvaluationItem),
          apiKey, signal: AbortSignal.any([signal, req.signal]), readinessProbe: true,
          onResponse: (_status, hint) => { retryAfter = hint ?? null; },
        });
        if (result.status === 200) {
          const parsed = classifyGeneratedSuggestions(result.answer?.text, asksTranscriptLevels(fixture as EvaluationItem));
          const grounding = 'suggestions' in parsed
            ? measureGrounding([parsed.suggestions.what_worked, parsed.suggestions.what_to_try_next], fixture as EvaluationItem)
            : null;
          return {
            status: 200,
            observedVersion: result.answer?.modelVersion ?? null,
            coachingValid: 'suggestions' in parsed
              && result.answer?.codes.finish_reason === 'STOP' && !result.answer.codes.block_reason
              && grounding?.anchored === true && grounding.ungroundedQuotes === 0 && !grounding.unsupportedClaim,
          };
        }
        if (result.status === 429 || result.status === 503) {
          const hint = parseRetryAfter(retryAfter, Date.now());
          // A bare 503 or its Retry-After does not identify a model quota.
          const scope = result.status === 429 && hint.kind !== 'malformed'
            ? result.readinessQuota?.scope ?? 'unknown' : 'unknown';
          const delay = Math.max(hint.kind === 'valid' ? hint.ms : 0, result.readinessQuota?.retryAfterMs ?? 0);
          console.info('AI_COACHING_READINESS_LIMIT', JSON.stringify({
            status: result.status, scope, retry_after_ms: Math.min(delay, 86_400_000),
          }));
          return { status: result.status, scope, retryAfterMs: delay || undefined };
        }
        return { status: result.status === 404 ? 'model_unavailable' : 'failed' };
      },
    });
    // (Read through casts: both are assigned inside the run's callbacks, which control-flow narrowing does not follow.)
    const seen = observedOverride as FallbackState['override'];
    const proved = provedModel as string | null;
    if (fallbackOn && (outcome === 'healthy' || outcome === 'promoted') && seen && proved !== null && proved === seen.preferredModel) {
      const cleared = await clearFallbackOverride(createServiceRoleSupabase() as never,
        { overrideId: seen.id, reason: `readiness_${outcome}`, recoveredModel: proved });
      console.info('AI_COACHING_FALLBACK_OVERRIDE', JSON.stringify({ action: 'clear', reason: `readiness_${outcome}`, outcome: cleared }));
    }
    return outcome;
  }
  // Ops (plan v2 "what shows who served"): with the kill switch on, the readbacks add Auto's state — the Claude model, the cap and
  // this month's use, whether the cap is reached, and any override. Off: undefined, and the readbacks are exactly as before.
  const fallbackReadback = (): (() => Promise<Record<string, unknown>>) | undefined => {
    const plan = fallbackActive() ? fallback.plan() : null;
    if (!plan) return undefined;
    return async () => {
      const state = await readFallbackState(createServiceRoleSupabase() as never, req.signal);
      const claude = fallbackServingSelection(plan);
      const nextCall = claude?.metered ? claude.metered.reservationNano(CLAUDE_READBACK_PROMPT_BYTES) : null;
      return {
        mode: 'auto', claude: plan.claude.model, order: plan.order.join('>'), capNanoUsd: plan.capNanoUsd,
        overrideMaxMinutes: plan.overrideMs / 60_000, stateReadable: state.readable, monthUsedNanoUsd: state.monthUsedNano,
        capReached: state.monthUsedNano !== null && nextCall !== null ? state.monthUsedNano + nextCall > plan.capNanoUsd : null,
        override: state.override ? { provider: state.override.provider, model: state.override.model,
          preferredModel: state.override.preferredModel, expiresAt: state.override.expiresAt } : null,
      };
    };
  };
  if (requestInput.operation === 'admin_model_check' || requestInput.operation === 'admin_model_readback') {
    const headers = { ...responseHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    const key = readinessSecrets.adminKey?.();
    if (!key || key.length < 32 || !authorizeModelReadback(req, key, 'x-ops-coaching-check-token')) {
      return new Response(null, { status: 403, headers });
    }
    try {
      const enabled = readinessActive();
      let joinId: string | undefined;
      let outcome: string = requestInput.operation === 'admin_model_check' && enabled
        ? await runReadiness(() => Promise.resolve(!req.signal.aborted), true, (id) => { joinId = id; }) : 'not_requested';
      // Retain the joined claim identity: a successor check must never supply the joined outcome.
      let joinedOutcome: string | null = null;
      if (outcome === 'shared') {
        outcome = 'joined_unavailable';
        const until = Date.now() + 30_000;
        if (joinId) {
          const client = createServiceRoleSupabase();
          while (!req.signal.aborted && Date.now() < until) {
            const { data, error } = await client.from('coaching_model_selection')
              .select('probe_token,last_check_id,last_check_outcome').eq('single', true)
              .abortSignal(AbortSignal.any([req.signal, AbortSignal.timeout(700)])).maybeSingle();
            if (error || !data) break;
            if (data.last_check_id === joinId) {
              outcome = 'shared';
              joinedOutcome = data.last_check_outcome;
              break;
            }
            if (data.probe_token !== joinId) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }
      }
      const state = await activeCoachingModelReadback(createServiceRoleSupabase, enabled, req.signal, undefined, configuredDefaultModel,
        fallbackReadback());
      return new Response(JSON.stringify({ outcome, joinedOutcome, state }), { status: state ? 200 : 503, headers });
    } catch {
      return new Response(JSON.stringify({ outcome: 'check_error', state: null }), { status: 503, headers });
    }
  }
  if (requestInput.operation === 'active_model_readback') {
    const headers = { ...responseHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    if (!authorizeModelReadback(req, readinessSecrets.readbackKey())) return new Response(null, { status: 403, headers });
    try {
      const state = await activeCoachingModelReadback(createServiceRoleSupabase, readinessActive(), req.signal, undefined,
        configuredDefaultModel, fallbackReadback());
      return new Response(JSON.stringify(state ?? { readiness: 'unavailable' }), { status: state ? 200 : 503, headers });
    } catch {
      return new Response(JSON.stringify({ readiness: 'unavailable' }), { status: 503, headers });
    }
  }
  const diagnosticRequestId = typeof requestInput.diagnostic_request_id === 'string'
    && DIAGNOSTIC_UUID.test(requestInput.diagnostic_request_id)
    ? requestInput.diagnostic_request_id : crypto.randomUUID();
  const diagnosticAttemptId = typeof requestInput.diagnostic_attempt_id === 'string'
    && DIAGNOSTIC_UUID.test(requestInput.diagnostic_attempt_id)
    ? requestInput.diagnostic_attempt_id : crypto.randomUUID();
  const clientAttempt = Number.isInteger(requestInput.client_attempt)
    && Number(requestInput.client_attempt) >= 1 && Number(requestInput.client_attempt) <= 2
    ? Number(requestInput.client_attempt) : null;
  const clientReleaseId = typeof requestInput.client_release_id === 'string'
    && CLIENT_RELEASE_ID.test(requestInput.client_release_id) ? requestInput.client_release_id : null;
  let diagnosticPhase: DiagnosticPhase = 'request';
  let diagnosticSource: DiagnosticSource = 'unknown';
  let diagnosticProduct: SessionProduct | 'unknown' = asProduct(requestInput.product) ?? 'unknown';
  let hasSession = typeof requestInput.sessionId === 'string' && DIAGNOSTIC_UUID.test(requestInput.sessionId);
  let observedProviderModel: string | null = null;
  // The configured ordinary-traffic model (the one selection line), not the incumbent contract model (turn-key, PO 2026-12-01).
  let configuredProviderModel: string | null = servingDefault.selection()?.model ?? null;
  // The provider that generated (or, for a cache replay, originally generated) this answer — never a literal.
  let diagnosticProvider: string | null = null;
  let providerAttempts = 0;
  let providerDurationMs = 0;
  let providerStatus: number | null = null;
  // #1258 (PO 2026-10-12): the provider's own closed codes for the last attempt, and every attempt's outcome.
  let providerErrorCodes: ProviderErrorCodes | null = null;
  let providerAnswerCodes: ProviderAnswerCodes | null = null;
  const providerAttemptLog: Array<{ reason: string; status: number | null; ms: number }> = [];
  // #1258 option A: content-free retry facts — never the header's raw value.
  let providerWaitMs = 0;
  let retryAfterPresent = false;
  let retryAfterMalformed = false;
  let retryAfterS: number | null = null;
  let stoppedOverBudget = false;
  // Coaching fallback (Auto with the kill switch on ONLY; null otherwise, so today's diagnostic is unchanged): the hops tried in
  // order, Claude's cap/eligibility outcome and what happened to the override. Closed vocabularies, content-free.
  let fallbackDiagnostic: { path: AutoStep[]; claude: string; override: string } | null = null;
  // The slowest check before the budget, reported only once it has taken long enough to be asked again: which one it was and for
  // how long, so a slow request names its cause. A `profile_unavailable` refusal, which three checks share, names the check that
  // refused (`last`) instead. Content-free.
  type CheckTime = { check: typeof COACHING_CHECKS[number]; ms: number };
  const checkTimes: { slowest: CheckTime | null; last: CheckTime | null } = { slowest: null, last: null };
  const checksFrom = deadlineHooks.now();
  const timed = async <T>(check: typeof COACHING_CHECKS[number], call: () => PromiseLike<T>): Promise<T> => {
    const from = deadlineHooks.now();
    try {
      return await call();
    } finally {
      const ms = Math.round(deadlineHooks.now() - from);
      checkTimes.last = { check, ms };
      if (ms >= READ_AGAIN_AFTER_MS && ms > (checkTimes.slowest?.ms ?? 0)) checkTimes.slowest = checkTimes.last;
    }
  };
  let promptSha256: string | null = null;
  // PR 2 (PO 2026-11-29): the guard's decision and the digest of the model's own pair, for any provider. Content-free.
  let guardDecision: GuardDecision | null = null;
  let preGuardSha256: string | null = null;
  let preGuardPair: SuggestionPair | null = null;
  // Response-only binding for the private evidence collector. Do not include this in the content-free
  // diagnostic log or any telemetry: it is a stable pseudonymous link to the selected authenticated row.
  let sessionBindingSha256: string | null = null;
  // A durable account admission precedes quota/provider work. Unknown external or commit
  // outcomes remain unknown. Once this handler has awaited all its work, the local
  // retirement RPC can revoke future writes without claiming remote settlement.
  let coachingAdmission: { p_user_id: string; p_session_id: string; p_operation_id: string } | null = null;
  let coachingPersisted = false;
  let coachingOutcomeUnknown = false;
  // Sam on #2059 (second review): Auto only — the admission settlement's bound in `finally` (1 s, or what is left of the 45 s).
  // Null (Off, pinned, Fixed, or before Auto's budget starts): see `budgetStarted`.
  let autoSettleMs: (() => number) | null = null;
  // PO 2026-12-04 (pre-timer bounds): false until the 45 s budget starts. A request that ends before it settles its admission
  // within PRE_CLOCK_WRITE_MS; after it, Off, pinned and Fixed settle exactly as before.
  let budgetStarted = false;
  const finish = (payload: Record<string, unknown>, status: number): Response => {
    const rawReason = closedDiagnosticReason(payload, status, diagnosticPhase);
    const errorDescriptor = status >= 200 && status < 300 ? null
      : coachingErrorDescriptor(rawReason, providerStatus, providerErrorCodes);
    const namedCheck = rawReason === 'profile_unavailable' ? checkTimes.last : checkTimes.slowest;
    const diagnostic = {
      schema_version: 'coaching_diagnostic_v1',
      request_id: diagnosticRequestId,
      attempt_id: diagnosticAttemptId,
      client_attempt: clientAttempt,
      phase: diagnosticPhase,
      outcome: status === 425 ? 'retrying' : status >= 200 && status < 300 ? 'success' : 'failure',
      reason: rawReason,
      status,
      provider_status: providerStatus,
      provider: (providerAttempts > 0 || (diagnosticSource === 'cache' && observedProviderModel)) && diagnosticProvider ? diagnosticProvider : 'none',
      configured_model: configuredProviderModel,
      observed_model: observedProviderModel,
      // A consent refusal before the first provider call has no fresh answer to claim; after one, the call it followed stays on record.
      source: providerAttempts === 0 && diagnosticSource === 'fresh' && (rawReason === 'consent_unavailable' || rawReason === 'consent_required')
        ? 'unknown' : diagnosticSource,
      provider_attempts: providerAttempts,
      retry_count: Math.max(0, providerAttempts - 1),
      provider_duration_ms: Math.min(600_000, Math.max(0, Math.round(providerDurationMs))),
      total_duration_ms: Math.min(600_000, Math.max(0, Math.round(performance.now() - startedAt))),
      prompt_sha256: promptSha256,
      guard_decision: guardDecision,
      pre_guard_sha256: preGuardSha256,
      product: diagnosticProduct,
      has_session: hasSession,
      client_release_id: clientReleaseId,
      // #1258 (PO 2026-10-12): the provider's own closed codes (last attempt) and each attempt's outcome. Flat scalars,
      // so the client's telemetry allowlist can carry every field (nested values are dropped there).
      provider_error_status: providerErrorCodes?.error_status ?? null,
      provider_error_reason: providerErrorCodes?.error_reason ?? null,
      provider_finish_reason: providerAnswerCodes?.finish_reason ?? null,
      provider_block_reason: providerAnswerCodes?.block_reason ?? null,
      provider_prompt_tokens: providerAnswerCodes?.prompt_tokens ?? null,
      provider_output_tokens: providerAnswerCodes?.output_tokens ?? null,
      provider_thinking_tokens: providerAnswerCodes?.thinking_tokens ?? null,
      provider_total_tokens: providerAnswerCodes?.total_tokens ?? null,
      attempt_1_reason: providerAttemptLog[0]?.reason ?? null,
      attempt_1_status: providerAttemptLog[0]?.status ?? null,
      attempt_1_ms: providerAttemptLog[0]?.ms ?? null,
      attempt_2_reason: providerAttemptLog[1]?.reason ?? null,
      attempt_2_status: providerAttemptLog[1]?.status ?? null,
      attempt_2_ms: providerAttemptLog[1]?.ms ?? null,
      attempt_3_reason: providerAttemptLog[2]?.reason ?? null,
      attempt_3_status: providerAttemptLog[2]?.status ?? null,
      attempt_3_ms: providerAttemptLog[2]?.ms ?? null,
      provider_wait_ms_total: Math.min(600_000, Math.max(0, Math.round(providerWaitMs))),
      retry_after_present: retryAfterPresent,
      retry_after_malformed: retryAfterMalformed,
      retry_after_s: retryAfterS,
      stopped_over_budget: stoppedOverBudget,
      ...(namedCheck ? { slow_check: namedCheck.check, slow_check_ms: Math.min(600_000, namedCheck.ms) } : {}),
      ...(fallbackDiagnostic ? {
        fallback_mode: 'auto',
        fallback_path: fallbackDiagnostic.path.join('>') || null,
        fallback_moved: fallbackDiagnostic.path.length > 1,
        fallback_claude: fallbackDiagnostic.claude,
        fallback_override: fallbackDiagnostic.override,
      } : {}),
    };
    // Structured, content-free log line is the fallback diagnostic path when Sentry is absent.
    console.info('AI_COACHING_DIAGNOSTIC', JSON.stringify(diagnostic));
    const boundDiagnostic = sessionBindingSha256
      ? { ...diagnostic, session_binding_sha256: sessionBindingSha256 }
      : diagnostic;
    const responseDiagnostic = errorDescriptor
      ? { ...boundDiagnostic, error_descriptor: errorDescriptor } : boundDiagnostic;
    // Preserve existing closed wire codes; the display string is always catalog-owned.
    const responsePayload = errorDescriptor ? { ...payload,
      code: typeof payload.code === 'string' ? payload.code : rawReason,
      error: get_error_string(errorDescriptor) } : payload;
    return new Response(JSON.stringify({ ...responsePayload, diagnostics: responseDiagnostic }), {
      headers: { ...responseHeaders, 'Content-Type': 'application/json' },
      status,
    });
  };

  try {
    diagnosticPhase = 'auth';
    // Production mode: Use RLS to enforce auth - no need for separate getUser() call
    const authHeader = req.headers.get('Authorization');
    const supabaseClient = createSupabase(authHeader);

    // RLS policy on user_profiles enforces that users can only access their own profile
    // This eliminates the redundant getUser() + eq('id', user.id) pattern
    // PO 2026-12-04 (pre-timer bounds): every call before the 45 s budget is bounded; see PRE_CLOCK_READ_MS.
    const preClockRead = () => deadlineHooks.timeout(PRE_CLOCK_READ_MS);
    const preClockCheck = () => deadlineHooks.timeout(PRE_CLOCK_CHECK_MS);
    const preClockTableRead = () => deadlineHooks.timeout(PRE_CLOCK_RETRIED_READ_MS);
    const profileDeadline = deadlineHooks.timeout(PRE_CLOCK_PROFILE_READ_MS);
    const { error: profileError } = await timed('profile', () => askedAgainIfSilent(profileDeadline, (signal) => supabaseClient
      .from('user_profiles')
      .select('id')
      .abortSignal(signal)
      .single()));

    if (profileError) {
      // PGRST116 = "No rows returned" which means no authenticated user (RLS blocked)
      if (profileError.code === 'PGRST116') {
        return finish({ error: 'Authentication failed' }, 401);
      }
      // #1473 — 42501: the caller's role lacks the privilege to read its own profile. That is a SERVICE CONFIGURATION
      // failure, not the user's account and not a transient outage, so it gets one closed, allowlisted code the client
      // can act on. The body names no table, role or database detail, and nothing past this point (quota, provider,
      // persistence) runs. Only this code maps here: PGRST116 stays authentication, and anything else — including a
      // forged-token PGRST301 — stays the generic fail-closed 500.
      if (profileError.code === '42501') {
        console.error('Profile read refused: service configuration (42501).');
        return finish({
          error: 'AI coaching is unavailable right now.',
          code: 'service_configuration',
        }, 503);
      }
      // A read cut at its bound proves nothing about the account: a 503 the client may retry (profile_unavailable).
      if (profileDeadline.aborted) {
        console.error('Profile read did not answer within its bound.');
        return finish({ error: 'Unable to verify account access. Please try again.' }, 503);
      }
      console.error('Profile fetch error:', profileError);
      return finish({ error: 'Failed to fetch user profile' }, 500);
    }

    // Refuse a second instance before reading a take, spending quota or calling a provider.
    const appInstance = req.headers.get('x-speaksharp-app-instance');
    const checkAppAdmission = async (): Promise<'allowed' | 'refused' | 'unavailable'> => {
      // The database owns rollout state. A timeout or read error is not evidence of a different active instance.
      const instance = appInstance && DIAGNOSTIC_UUID.test(appInstance) ? appInstance : null;
      const deadline = preClockCheck();
      try {
        const result = await withinBound(askedAgainIfSilent(deadline, (signal) => {
          const query = supabaseClient.rpc('check_app_instance', { p_instance_id: instance });
          return typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
        }), deadline);
        if (result && !deadline.aborted && !result.error) {
          return result.data === true ? 'allowed' : result.data === false ? 'refused' : 'unavailable';
        }
      } catch {
        // Refused below, as a read error is.
      }
      if (deadline.aborted) console.error('The active-instance check did not answer within its bound.');
      return 'unavailable';
    };
    // The entitlement read before the 45 s budget: new coaching and a saved pair's replay ask it the same way.
    const readEntitlementBeforeBudget = () => {
      const deadline = preClockCheck();
      return timed('entitlement', () => askedAgainIfSilent(deadline, (signal) => supabaseClient.rpc('check_usage_limit').abortSignal(signal)));
    };

    // A synthetic readiness probe has separate admission: it never enters the session/usage/write path.
    if (requestInput.operation === 'mic_start_readiness') {
      const done = (outcome: string, status: 204 | 503 = 204) => {
        // Closed readiness result only. No transcripts, identities, token, or
        // vendor body, and no distinction exposed to the caller.
        console.info('AI_COACHING_READINESS', JSON.stringify({ outcome }));
        return new Response(null, { status, headers: responseHeaders });
      };
      if (!readinessActive()) return done('disabled');
      const instanceAdmission = await checkAppAdmission();
      if (instanceAdmission === 'unavailable') return done('app_instance_unavailable', 503);
      if (instanceAdmission === 'refused') return done('app_instance_not_admitted');
      if (typeof requestInput.leaseId !== 'string'
        || !DIAGNOSTIC_UUID.test(requestInput.leaseId) || !Number.isSafeInteger(requestInput.consentRevision)) return done('invalid_input');
      const { data: auth, error: authError } = await supabaseClient.auth.getUser();
      const owner = auth?.user?.id;
      if (authError || !owner) return done('no_authenticated_owner');
      const consentStillHolds = async () => {
        const choice = await readCoachingConsent(supabaseClient, owner);
        return choice.kind === 'granted' && choice.revision === requestInput.consentRevision;
      };
      if (!await consentStillHolds()) return done('consent_not_current');
      const { data: lease, error: leaseError } = await supabaseClient.from('active_recording_lease')
        .select('heartbeat_at').eq('user_id', owner).eq('lease_id', requestInput.leaseId).eq('state', 'recording').maybeSingle();
      const age = Date.now() - Date.parse(lease?.heartbeat_at ?? '');
      if (leaseError || !Number.isFinite(age) || age < 0 || age >= 15_000) return done('recording_lease_unverified');
      const { data: entitlement, error: entitlementError } = await supabaseClient.rpc('check_usage_limit');
      if (entitlementError || entitlement?.is_pro !== true) return done('access_unverified');
      if (!await consentStillHolds()) return done('consent_not_current');

      try {
        const outcome = await runReadiness(consentStillHolds);
        return done(outcome);
      } catch {
        // Never expose provider or database errors in a synthetic readiness response.
        return done('check_error');
      }
    }

    const body = requestInput as { sessionId?: unknown; product?: unknown; accepted_coaching_versions?: unknown };
    const sessionId = body.sessionId;
    hasSession = typeof sessionId === 'string' && DIAGNOSTIC_UUID.test(sessionId);
    // #1258 / #1538 (PM RETURN 5849473254): the page's product is only a CONSISTENCY ASSERTION. The server-owned
    // `sessions.product` marker decides; the request can never downgrade or supply it.
    const requestedProduct = asProduct(body.product);
    const focusCapable = acceptsFocusCoaching(body.accepted_coaching_versions);
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return finish({ error: 'Session ID is required' }, 400);
    }

    // auth-js takes no abort signal: the check is raced against its bound, and a cut one is a 503 (profile_unavailable), never
    // "not signed in".
    const userDeadline = deadlineHooks.timeout(PRE_CLOCK_USER_CHECK_MS);
    const userAnswer = await timed('user', () =>
      withinBound(askedAgainIfSilent(userDeadline, () => readSignedInUser(supabaseClient, authHeader)), userDeadline));
    if (!userAnswer) {
      console.error('The signed-in user check did not answer within its bound.');
      return finish({ error: 'Unable to verify account access. Please try again.' }, 503);
    }
    const { data: userData, error: userError } = userAnswer;
    const userId = userData?.user?.id ?? null;
    if (userError || !userId) {
      return finish({ error: 'Authentication failed' }, 401);
    }

    const instanceAdmission = await timed('app_instance', checkAppAdmission);
    if (instanceAdmission === 'unavailable') {
      return finish({ error: 'Unable to verify account access. Please try again.' }, 503);
    }
    if (instanceAdmission === 'refused') {
      return finish({ error: 'Open SpeakSharp in your active instance.', code: 'app_instance_not_admitted' }, 409);
    }

    // The saved, RLS-owned session is the only coaching evidence authority. Caller-supplied
    // transcript/metrics are deliberately ignored so one session cannot be relabelled as another.
    const readSession = async (columns: string) => {
      const deadline = preClockTableRead();
      const answer = await timed('session', () => askedAgainIfSilent(deadline, (signal) => supabaseClient
        .from('sessions')
        .select(columns)
        .eq('id', sessionId)
        .eq('user_id', userId)
        .abortSignal(signal)
        .single()));
      return { data: answer.data, error: answer.error, cut: answer.error !== null && deadline.aborted };
    };
    let { data: sessionData, error: sessionError, cut: sessionCut } = await readSession(`${SESSION_EVIDENCE_COLUMNS}, product`);
    if (isMissingProductColumn(sessionError as { code?: string; message?: string } | null)) {
      ({ data: sessionData, error: sessionError, cut: sessionCut } = await readSession(SESSION_EVIDENCE_COLUMNS));
    }
    // A read cut at its bound is not "not found": a 503 the client may retry. The phase stays as before (Off diagnostics).
    if (sessionCut) {
      console.error('Session read did not answer within its bound.');
      return finish({ error: 'The coaching request could not be completed. Please try again.', reason: 'internal_error' }, 503);
    }

    if (sessionError || !sessionData) {
      return finish({ error: 'Session was not found' }, 404);
    }

    // Bind the response digest to the authenticated owner and the exact selected session. This remains
    // response-only: the raw IDs and their stable digest are excluded from logs and telemetry.
    sessionBindingSha256 = [...new Uint8Array(await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(JSON.stringify({ user_id: userId, session_id: sessionId })),
    ))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

    const session = sessionData as unknown as SessionEvidence;
    diagnosticProduct = asProduct(session.product) ?? requestedProduct ?? 'unknown';

    // #1538 — THE STORED MARKER IS THE PRODUCT AUTHORITY.
    //  - open_mic: never reads the objective tables, so an objective-table failure cannot break Open Mic coaching;
    //  - focus_points: saved Focus results are required before any cache replay or generation (425/503 otherwise);
    //  - NULL (a row created before the marker): decided only by durable Focus evidence, never by the caller's hint or
    //    by an absence, and no generic pair is ever generated and cached for it.
    // A request naming a different product than the stored one fails closed before any cache, quota or provider work.
    // Product refusals are 422, never 409: the client reads 409 as "this saved session has no transcript" (#1538
    // Codex P2 r4117187862), which would be false here; 422 is its truthful, terminal "unavailable".
    const marker = asProduct(session.product);
    if (marker && requestedProduct && marker !== requestedProduct) {
      return finish({ error: 'This session was saved as a different product.', code: 'product_mismatch' }, 422);
    }
    // Legacy rows keep the strictness the page's statement already had: it can only make the request stricter.
    const expectsFocusPoints = marker ? marker === 'focus_points' : requestedProduct === 'focus_points';

    // #1258 (PM 2026-09-26) — FOCUS RESULTS ARE CHECKED BEFORE ANY CACHED PAIR IS RETURNED AS FOCUS COACHING. A pair
    // cached for this session is replayed to a Focus Points request only once its saved point results exist; until
    // then the request is refused 425 (nothing spent, nothing replayed), exactly as a first request would be.
    const focusResultsUnready = (context: FocusContext) =>
      context.kind === 'pending' || (expectsFocusPoints && context.kind !== 'focus');
    const refuseFocusRead = (context: FocusContext): Response | null => {
      if (context.kind === 'error') {
        return finish({ error: 'AI coaching is unavailable right now. Please try again.' }, 503);
      }
      if (focusResultsUnready(context)) {
        return finish({ error: 'Focus Points results are not ready yet. Please try again.', code: 'focus_results_pending' }, 425);
      }
      return null;
    };
    let focusContext: FocusContext | null = marker === 'open_mic' ? { kind: 'none' } : null;
    // An unmarked row asserted as Open Mic is checked against its durable Focus evidence BEFORE any cache replay:
    // evidence that it was a Focus take makes the assertion a mismatch (PM RETURN 5850253992), never Focus coaching
    // handed to an Open Mic caller.
    if (expectsFocusPoints || (!marker && requestedProduct === 'open_mic')) {
      focusContext = await timed('focus', () => loadFocusContext(supabaseClient, sessionId, preClockTableRead));
      const refused = refuseFocusRead(focusContext);
      if (refused) return refused;
      if (!marker && requestedProduct === 'open_mic' && focusContext.kind === 'focus') {
        return finish({ error: 'This session was saved as a different product.', code: 'product_mismatch' }, 422);
      }
    }

    let cachedSuggestions = session.ai_suggestions
      ? parseSuggestions(JSON.stringify(session.ai_suggestions))
      : null;
    // #1538 (Codex P1 r4117321439, PM RETURN 5860537369): a cached pair replays as Focus coaching only when its version
    // proves it was generated from the saved Focus results. A generic v1 pair on a Focus take (written before this
    // change) is unproven: it is regenerated once below and overwritten through the existing authority RPC. An unmarked
    // legacy row's Focus identity comes only from its durable evidence, read here before any replay.
    if (cachedSuggestions && cachedSuggestions.version === 'gemini_coaching_v1' && marker !== 'open_mic') {
      if (!focusContext) {
        diagnosticPhase = 'focus';
        focusContext = await timed('focus', () => loadFocusContext(supabaseClient, sessionId, preClockTableRead));
        const refused = refuseFocusRead(focusContext);
        if (refused) return refused;
      }
      if (focusContext.kind === 'focus') cachedSuggestions = null;
    }
    if (cachedSuggestions) {
      // PO 2026-11-14 payment wall: an expired, unpaid account has no access to saved work, so a saved coaching pair
      // is replayed only through the same server entitlement seam as new analysis. Refused before any cache receipt.
      diagnosticPhase = 'entitlement';
      const { data: replayEntitlement, error: replayEntitlementError } = await readEntitlementBeforeBudget();
      if (replayEntitlementError) {
        console.error('Entitlement check failed:', replayEntitlementError);
        return finish({ error: 'Unable to verify analysis access' }, 503);
      }
      if (replayEntitlement?.can_start !== true || replayEntitlement?.is_pro !== true) {
        return finish({ error: 'Trial has ended', code: 'payment_required' }, 403);
      }
      diagnosticPhase = 'cache';
      diagnosticSource = 'cache';
      // A cache replay is evidence only when the server-owned receipt records that the request really
      // returned before quota/provider work. The browser packet cannot assert this fact for itself.
      const { data: cacheRecorded, error: cacheReceiptError } = await createServiceRoleSupabase().rpc(
        'record_ai_suggestion_cache_read_v1',
        { p_session_id: sessionId, p_user_id: userId },
      ).abortSignal(deadlineHooks.timeout(PRE_CLOCK_WRITE_MS));
      if (cacheReceiptError || cacheRecorded !== true) {
        // Legacy cached coaching predates the authority receipt. Keep the already-saved product result
        // readable; the trusted evidence collector still HOLDs because no receipt/cache count exists.
        console.error('AI coaching cache authority was not recorded:', cacheReceiptError);
      }
      // Best-effort read of the existing immutable authority receipt. Cache replay makes no provider call, so its
      // original model is named only when the server-owned saved value still matches that receipt.
      try {
        const { data: rows, error } = await createServiceRoleSupabase().rpc('read_ai_suggestion_authority_v1', {
          p_session_ids: [sessionId],
        }).abortSignal(preClockRead());
        const row = Array.isArray(rows) ? rows[0] as Record<string, unknown> | undefined : undefined;
        if (!error && row?.session_id === sessionId && row?.user_id === userId
          && typeof row?.provider === 'string' && PERSISTABLE_PROVIDER_IDS.has(row.provider) && row?.provider_request_made === true
          && typeof row?.receipt_suggestion_sha256 === 'string' && SHA256_HEX.test(row.receipt_suggestion_sha256)
          && typeof row?.current_suggestion_sha256 === 'string' && SHA256_HEX.test(row.current_suggestion_sha256)
          && row?.current_suggestion_sha256 === row?.receipt_suggestion_sha256
          && typeof row?.model === 'string' && SAFE_MODEL_ID.test(row.model)) {
          observedProviderModel = row.model;
          diagnosticProvider = row.provider;
        }
      } catch {
        // Keep cached coaching readable; missing authority is represented as null model provenance.
      }
      return finish({ suggestions: forClient(cachedSuggestions, focusCapable) }, 200);
    }

    diagnosticPhase = 'session';

    if (session.transcript_state !== 'available' || typeof session.transcript !== 'string' || !session.transcript.trim()) {
      return finish({ error: 'AI coaching requires an available saved transcript' }, 409);
    }

    // #1258 — the session's saved Focus Points results, read BEFORE entitlement and quota so a refusal spends nothing.
    // A failed read, or a Focus Points take whose results are not saved yet, must never become generic coaching:
    // the answer would be cached on the row and the person could never get coaching about their points. `pending` is
    // refused even when the request names no product (a tab loaded before this deploy), so no generic pair can be
    // cached for a Focus take and later replayed as its Focus coaching.
    if (!focusContext) {
      diagnosticPhase = 'focus';
      focusContext = await timed('focus', () => loadFocusContext(supabaseClient, sessionId, preClockTableRead));
      const refused = refuseFocusRead(focusContext);
      if (refused) return refused;
    }
    // A legacy (unmarked) row with no durable Focus evidence is of UNKNOWN product: generating would guess Open Mic
    // from an absence and cache that guess on the row. Refused before entitlement, quota and provider work.
    if (!marker && focusContext.kind === 'none') {
      return finish({ error: 'Coaching isn’t available for this older session.', code: 'product_unknown' }, 422);
    }

    const privacyRefusal = (state: CoachingConsent, revision?: number): Response | null => {
      if (state.kind === 'unavailable') {
        return finish({ error: 'Unable to verify your practice privacy choices.', code: 'consent_unavailable' }, 503);
      }
      if (state.kind !== 'granted' || (revision !== undefined && state.revision !== revision)) {
        return finish({ error: 'Turn on transcript saving and AI coaching to request a new review.', code: 'consent_required' }, 403);
      }
      return null;
    };
    const consentBound = preClockTableRead();
    const consent = await timed('consent', () => askedAgainIfSilent(consentBound, (signal) => readCoachingConsent(supabaseClient, userId, signal)));
    if (consent.kind !== 'granted') return privacyRefusal(consent)!;

    diagnosticPhase = 'entitlement';
    // Generating new coaching is an analysis operation, so it uses the same server-authoritative
    // commercial entitlement seam as recording. A marked active trial and a paid subscription both
    // pass; an expired/unpaid account fails closed, as it does for the cached replay above.
    const { data: entitlement, error: entitlementError } = await readEntitlementBeforeBudget();
    if (entitlementError) {
      console.error('Entitlement check failed:', entitlementError);
      return finish({ error: 'Unable to verify analysis access' }, 503);
    }
    if (entitlement?.can_start !== true || entitlement?.is_pro !== true) {
      return finish({ error: 'Trial has ended' }, 403);
    }

    const transcriptForPrompt = session.transcript.length > MAX_TRANSCRIPT_CHARS
      ? `${session.transcript.slice(0, MAX_TRANSCRIPT_CHARS)}\n\n[Transcript truncated for coaching request length.]`
      : session.transcript;

    // The reviewed selection (providers/registry.ts), resolved before admission, quota and any provider call. A missing, unknown or
    // not-yet-persistable provider is the same configuration failure as a missing key: nothing is admitted, consumed or sent.
    // PO 2026-11-29 + Sam: an explicit pin beats every automatic selection. No pin → exactly the previous path. A pin that cannot
    // be read or used FAILS CLOSED below — never the default provider in its place.
    // Sam on #2018: ONLY an authorized synthetic run (server-issued claim naming the run and its grant) consults the pin; every
    // other request never reads it and serves exactly as before.
    const syntheticGrant = authorizedSyntheticGrant(userData?.user);
    const pin = syntheticGrant ? await readCoachingPin(createServiceRoleSupabase() as never, req.signal) : { kind: 'none' as const };
    const pinned = pin.kind === 'pinned';
    if (pin.kind === 'unavailable') {
      console.error('The coaching provider pin could not be verified.');
      return finish({ error: 'AI coaching is unavailable right now. Please try again.', code: 'service_configuration' }, 503);
    }
    // Readiness never overrides an adopted (non-incumbent) selection (turn-key, PO directive 2026-12-01).
    const liveReadiness = !pinned && readinessActive();
    const readiness = liveReadiness
      ? await readReadyCoachingModel(createServiceRoleSupabase(), req.signal)
      : { kind: 'ready', model: pin.kind === 'pinned' ? pin.model : (servingDefault.selection()?.model ?? coachingContract.model) } as const;
    // A readiness check never refuses coaching (PO 11-27): its wait, an unverified result or an in-flight check only
    // choose the model below. The request keeps its own bounded provider-error handling.
    // A pre-rollout take can request its first review before any opted-in Start has probed.
    // Keep the established route only when no live selection has been established.
    const useReadinessModel = liveReadiness && readiness.kind !== 'unprobed';
    const activeModel = readiness.kind === 'ready' ? readiness.model : readiness.kind === 'unprobed' ? coachingContract.model : null;
    configuredProviderModel = activeModel;
    // ONE serving selection for this request and every retry of it (PO 2026-11-29): provider, model, accepted observed versions,
    // key NAME and attempt function, frozen here and never re-resolved below.
    const selection = pin.kind === 'pinned'
      ? pinnedServingSelection(pin)
      : useReadinessModel
        ? (activeModel ? servingSelectionFor(activeModel) : null)
        : servingDefault.selection();
    // A pinned or readiness-selected model must report one of ITS accepted versions; the reviewed default keeps no alias check.
    // An adopted (non-incumbent) default also carries observedVersions, so its answer must name the selected model.
    const expectedModelVersions = selection?.observedVersions;
    // The key is read by NAME through the handler's injected secret reader (default: the environment), never from data.
    const apiKey = selection ? readinessSecrets.providerKey(selection.keyVariable) : undefined;
    if (!selection || !apiKey) {
      console.error(selection ? `${selection.keyVariable} is not set.` : 'The configured coaching provider is not available.');
      return finish({ error: 'AI coaching is unavailable right now. Please try again.', code: 'service_configuration' }, 503);
    }
    diagnosticProvider = selection.providerId;

    const checksOverran = () => Math.max(0, deadlineHooks.now() - checksFrom - PRE_CLOCK_TOTAL_MS);
    // Asked before the admission and again before the daily unit is spent: a request the page has left, or whose checks leave no room
    // for one AI attempt after the writes still to come, ends here. An admission that already landed is settled in `finally`.
    const endBeforeSending = (writesToComeMs: number): Response | null => {
      if (req.signal.aborted) return finish({ error: 'AI coaching request was cancelled.', reason: 'request_cancelled' }, 499);
      const afterAnswer = !pinned && fallbackActive() ? AUTO_AFTER_ANSWER_MS : 0;
      if (canAdmitAttempt(checksOverran() + writesToComeMs + afterAnswer)) return null;
      stoppedOverBudget = true;
      return finish({ error: 'AI coaching could not be generated. Please try again.', reason: 'provider_timeout' }, 502);
    };
    const endedBeforeAdmission = endBeforeSending(PRE_CLOCK_WRITE_MS + PRE_CLOCK_CHARGE_MS);
    if (endedBeforeAdmission) return endedBeforeAdmission;

    const operationIdentity = { p_user_id: userId, p_session_id: sessionId, p_operation_id: crypto.randomUUID() };
    const claimAdmission = async () => {
      const deadline = deadlineHooks.timeout(PRE_CLOCK_WRITE_MS);
      const answer = await createServiceRoleSupabase().rpc('begin_account_coaching_v1', operationIdentity).abortSignal(deadline);
      return { data: answer.data, error: answer.error, cut: answer.error !== null && deadline.aborted };
    };
    const { data: admission, error: admissionError, cut: admissionCut } = await claimAdmission();
    if (admissionCut) {
      // PO 2026-12-04 (pre-timer bounds): the reply was cut, so the write may have landed (or may land late) and would leave an
      // unsettled row. Claim the SAME id again, bounded: one row per operation id, so this finds a landed row, writes a lost one
      // now, and a late one then adds nothing. Whatever it answers, `finally` settles that id as refused: nothing was sent.
      const again = await claimAdmission();
      if (again.cut) console.error('Account coaching admission did not answer within its bound, twice.');
      coachingAdmission = operationIdentity;
      return finish({ error: 'Unable to verify account access for new coaching. Please try again.', code: 'account_admission_unverified', reason: 'authority_unverified' }, 503);
    }
    if (admissionError || admission?.admitted !== true || admission.operationId !== operationIdentity.p_operation_id) {
      if (!admissionError && admission?.admitted === false && admission.reason === 'account_closure_pending') {
        return finish({ error: 'Account closure is pending. New coaching is unavailable.', code: 'account_closure_pending', reason: 'access_denied' }, 423);
      }
      return finish({ error: 'Unable to verify account access for new coaching. Please try again.', code: 'account_admission_unverified', reason: 'authority_unverified' }, 503);
    }
    coachingAdmission = operationIdentity;

    const endedBeforeQuota = endBeforeSending(PRE_CLOCK_CHARGE_MS);
    if (endedBeforeQuota) return endedBeforeQuota;

    diagnosticPhase = 'quota';
    const quotaDeadline = deadlineHooks.timeout(PRE_CLOCK_CHARGE_MS);
    const { data: quota, error: quotaError } = await askedAgainIfSilent(quotaDeadline, (signal) =>
      supabaseClient.rpc('consume_ai_suggestion_quota_once_v1', {
        p_operation_id: operationIdentity.p_operation_id, p_session_id: sessionId, p_limit: AI_SUGGESTION_DAILY_LIMIT,
      }).abortSignal(signal));

    if (quotaError) {
      // A cut quota call is an unknown outcome: today's unit may have been spent. Nothing is sent, so the admission is settled
      // refused in `finally`, exactly as for a failed quota call.
      if (quotaDeadline.aborted) console.error('AI suggestion quota did not answer within its bound; a daily unit may have been spent.');
      else console.error('AI suggestion quota check failed:', quotaError);
      return finish({ error: 'Unable to verify AI coaching quota. Please try again.' }, 503);
    }

    const quotaResult = quota as QuotaResult | null;
    if (quotaResult && quotaResult.allowed === false) {
      return finish({
        error: 'Daily AI coaching limit reached. Try again tomorrow.',
        remaining: quotaResult.remaining ?? 0,
        limit: quotaResult.limit ?? AI_SUGGESTION_DAILY_LIMIT,
      }, 429);
    }
    // CR-3: the save must name the day that was charged, even when the answer comes after 00:00 UTC. Only the database knows it
    // (migration 20261225100000); this clock can differ. Without its receipt, refuse before paying a model.
    if (!isAffirmativeQuotaReceipt(quotaResult)) {
      console.error('AI suggestion quota receipt was not valid.');
      return finish({ error: 'AI coaching authority could not be verified. Please try again.', code: 'authority_unverified' }, 503);
    }
    const chargedDay = quotaResult.usage_date;

    const metricsText = buildDeliverySignals(session, focusContext) + buildFocusCoachingText(focusContext);

    // Only an Open Mic take whose whole transcript is sent: an ending that was cut off was not read, so it is never graded.
    const asksTranscriptPoints = focusContext.kind === 'none' && session.transcript.length <= MAX_TRANSCRIPT_CHARS;
    const coachingPrompt = buildCoachingPrompt(transcriptForPrompt, metricsText);
    const prompt = asksTranscriptPoints ? withTranscriptQuestions(coachingPrompt) : coachingPrompt;

    promptSha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt)))]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    diagnosticPhase = 'provider';
    diagnosticSource = 'fresh';

    let suggestions: AISuggestions | null = null;
    let transcriptPoints: TranscriptPoints | null = null;
    let failureReason: CoachingFailureReason | null = null;

    const retryRuntime = providerRetryHooks.runtime;
    const callerSignal = req.signal;
    let callerAborted = false;

    // COACHING FALLBACK (PO 2026-12-04, plan v2): Auto with the kill switch on — never a pin, never a Fixed pair. The request's
    // ORDER is resolved once, here: the selected Gemini (one try, cut at 15 s), Claude (inside the monthly cap, exactly 15 s) and
    // another Gemini (if at least 10 s are left), per the `auto` block. Each model is tried at most once, with no backoff.
    // PO 2026-12-18 (replaces #2059's 429/503/timeout-only rule): ANY recoverable failure of the selected Gemini moves the request
    // to Claude next — a 408 or 429, any 5xx, a transport error, any timeout, an unreadable body, or an answer the contract refuses
    // (AUTO_MOVABLE_REJECTIONS; the refused advice is never saved). The other Gemini is asked only if Claude also fails. Terminal:
    // another 4xx, a safety block or no answer text (missing_text), caller cancellation, withdrawn consent. An unexpired Claude
    // override (set after an earlier move) starts on Claude. The one 45 s budget covers Auto from here to the response — the state read, every reservation,
    // settlement and override write, and the readiness re-check request — not only the provider calls (see
    // FALLBACK_CLAUDE_MIN_MS). The calls before it have their own pre-timer bounds (PRE_CLOCK_READ_MS, PO 2026-12-04).
    // Off (null), nothing below differs from before: one locked selection and today's retries.
    // #1258 option A: ONE budget, started immediately before attempt 1 (Auto: before its state read), covering every attempt and
    // every wait. Off, nothing is awaited between here and attempt 1, exactly as before.
    const budgetStartedAt = retryRuntime.now() - checksOverran();
    budgetStarted = true;
    const budgetLeft = () => PROVIDER_BUDGET_MS - (retryRuntime.now() - budgetStartedAt);
    // Auto's bookkeeping calls each get their own bound or what is left of the budget, whichever is less; none starts with none.
    const bookkeepingMs = (bound: number) => Math.max(0, Math.floor(Math.min(bound, budgetLeft())));
    const autoPlan = !pinned && fallbackActive() ? fallback.plan() : null;
    // Sam on #2059 (second review): from here to the response, Auto's admission settlement keeps 1 s of the budget.
    if (autoPlan) autoSettleMs = () => Math.max(0, Math.floor(Math.min(AUTO_ADMISSION_SETTLE_MS, budgetLeft())));
    const readKey = (variable: string) => {
      try { return readinessSecrets.providerKey(variable); } catch { return undefined; }
    };
    const auto = autoPlan ? await (async () => {
      const state: FallbackState = await readFallbackState(createServiceRoleSupabase() as never, callerSignal);
      const claude = fallbackServingSelection(autoPlan);
      // PO 2026-12-18: the top (readiness-selected) Gemini ALWAYS goes first. A stored Claude override (from before this rule) is
      // never applied: Claude is reached only after this request's own Gemini failure.
      const overrideOn = false;
      const order: AutoStep[] = [...autoPlan.order];
      return { plan: autoPlan, state, claude, overrideOn, overrideCleared: false, order, next: 0 };
    })() : null;
    if (auto) fallbackDiagnostic = { path: [], claude: 'not_needed', override: auto.overrideOn ? 'applied' : 'none' };
    // Sam on #2059 (second review; Elon agrees): an Auto database call the answer waits for is cut at its own bound, never later
    // than the admission settlement's share of what is left. Off, pinned or Fixed: no bound (undefined), so each call is as before.
    const autoDeadline = (bound: number): AbortSignal | undefined => auto
      ? deadlineHooks.timeout(Math.max(0, Math.floor(Math.min(bound, budgetLeft() - AUTO_ADMISSION_SETTLE_MS))))
      : undefined;
    // Auto: a provider attempt needs its usual 10 s AND the whole after-answer window still ahead of it (it is cut where that
    // window starts), so an answer that arrives in time can still be checked, saved and settled inside the 45 s.
    const autoAdmitsAttempt = () => budgetLeft() - AUTO_AFTER_ANSWER_MS >= MIN_ATTEMPT_MS;
    // The user's choice, re-read before each provider call and before the save. J1.b (nightly 52052101790, inferred by
    // elimination, its reason was not recorded): one read that did not answer ended a request before Claude was asked. In Auto that read is repeated once, only while a full second
    // read and everything after it still fit. No answer is never a yes: a second failure, "off" or a changed choice refuses.
    const recheckConsent = async (stillFits: () => boolean): Promise<Response | null> => {
      const read = () => readCoachingConsent(supabaseClient, userId, autoDeadline(AUTO_CONSENT_READ_MS));
      let state = await read();
      if (auto && state.kind === 'unavailable' && !callerSignal.aborted && stillFits()) {
        console.error('Coaching consent re-read did not answer once; reading it again.');
        state = await read();
      }
      return privacyRefusal(state, consent.revision);
    };
    // Leave Claude at once (Sam): a Claude failure, a cap that cannot cover a call, or no usable Claude ends the live override this
    // request SAW (Sam on #2059: by its id, so a newer override set meanwhile is never ended by this request).
    const leaveClaude = async (reason: string) => {
      const seen = auto?.overrideOn && !auto.overrideCleared ? auto.state.override : null;
      if (!auto || !seen) return;
      auto.overrideCleared = true;
      const ms = bookkeepingMs(SPEND_RPC_MS);
      const cleared = ms > 0
        ? await clearFallbackOverride(createServiceRoleSupabase() as never, { overrideId: seen.id, reason, recoveredModel: null }, ms)
        : 'no_time';
      fallbackDiagnostic!.override = cleared === 'no_time' ? 'clear_skipped' : 'cleared';
      console.info('AI_COACHING_FALLBACK_OVERRIDE', JSON.stringify({ action: 'clear', reason, outcome: cleared }));
    };
    // The hop this attempt serves, and its key. Off, pinned or Fixed: always the one locked selection, exactly as before.
    let current: ServingSelection = selection;
    let currentKey: string = apiKey;
    let currentStep: AutoStep | null = null;
    // Auto only: why the selected Gemini moved the request.
    let selectedGeminiMoved: { reason: string; status: number | null; limited: boolean } | null = null;
    // Whether the Gemini that just failed may move the request to Claude (PO 2026-12-18: any recoverable Gemini failure).
    let geminiFailureReachesClaude = false;
    // What must still fit after an admitted Claude call's 15 s: its settlement, the one override write that may follow it (the
    // clear after a failure or a low cap under an override, or the set after a move), and the after-answer window (Sam on #2059,
    // second review: consent, entitlement, evidence, save and the admission's settlement).
    const claudeTailMs = SPEND_RPC_MS + SPEND_RPC_MS + AUTO_AFTER_ANSWER_MS;
    // Auto: the next usable hop in order. Claude is skipped — never sent — unless the request starts on it under an override or
    // the Gemini before it failed recoverably (PO 2026-12-18); with no qualified model or key; with too little of the
    // budget left (before AND after its reservation); or with a refused or unverifiable cap reservation. The other Gemini needs
    // the usual 10 s. Null: none left.
    // Sam on #2059, second review: set when nextHop skipped a Gemini hop because its answer could no longer be checked and saved
    // inside the budget (it needs 10 s plus the after-answer window). A request that then has no hop left stopped over budget.
    let geminiHopOutOfTime = false;
    const nextHop = async (): Promise<{ step: AutoStep; selection: ServingSelection; key: string; spendAttemptId?: string } | null> => {
      geminiHopOutOfTime = false;
      while (auto && auto.next < auto.order.length) {
        const index = auto.next++;
        const step = auto.order[index];
        if (step === 'selected_gemini') {
          if (autoAdmitsAttempt()) return { step, selection, key: apiKey };
          geminiHopOutOfTime = true;
          continue;
        }
        if (step === 'other_gemini') {
          const other = alternateServingSelection(selection.model, auto.state.ranking);
          const key = other ? readKey(other.keyVariable) : undefined;
          if (other && key && other.model !== selection.model) {
            if (autoAdmitsAttempt()) return { step, selection: other, key };
            geminiHopOutOfTime = true;
          }
          continue;
        }
        // PO 2026-12-18: the paid hop after any movable Gemini failure (or first, under a live override).
        if (index > 0 && !geminiFailureReachesClaude) {
          fallbackDiagnostic!.claude = 'not_eligible';
          continue;
        }
        const claude = auto.claude;
        const key = claude ? readKey(claude.keyVariable) : undefined;
        if (!claude?.metered || !key) {
          fallbackDiagnostic!.claude = 'unavailable';
          await leaveClaude('claude_unavailable');
          continue;
        }
        if (budgetLeft() < SPEND_RPC_MS + FALLBACK_CLAUDE_MIN_MS + claudeTailMs) {
          fallbackDiagnostic!.claude = 'no_time';
          continue;
        }
        // One more try when the first reservation could not be read (nightly 52816912474: a single unread reservation skipped Claude and
        // the person got no coaching). Each try has its own id, so a first one that did land is only counted as used, never sent on; a
        // reached cap is an answer and is never asked again. The second try needs the same room in the budget as the first.
        let spendAttemptId = '';
        let reservation: Awaited<ReturnType<typeof reserveFallbackSpend>> = { reserved: false, why: 'unavailable' };
        for (let reserveTry = 1; reserveTry <= 2; reserveTry += 1) {
          spendAttemptId = crypto.randomUUID();
          reservation = await reserveFallbackSpend(createServiceRoleSupabase() as never, {
            attemptId: spendAttemptId, requestId: diagnosticRequestId, provider: claude.providerId, model: claude.model,
            capNano: auto.plan.capNanoUsd, reserveNano: claude.metered.reservationNano(claude.metered.bodyBytes(prompt, asksTranscriptPoints)),
          }, callerSignal, bookkeepingMs(SPEND_RPC_MS));
          console.info('AI_COACHING_FALLBACK_SPEND_RESERVE', JSON.stringify({ outcome: reservation.reserved ? 'reserved' : reservation.why }));
          if (reservation.reserved || reservation.why !== 'unavailable' || callerSignal.aborted
            || budgetLeft() < SPEND_RPC_MS + FALLBACK_CLAUDE_MIN_MS + claudeTailMs) break;
        }
        if (!reservation.reserved) {
          fallbackDiagnostic!.claude = reservation.why === 'cap_reached' ? 'cap_reached' : 'cap_unavailable';
          await leaveClaude(reservation.why);
          continue;
        }
        // Sam on #2059: checked again AFTER the reservation answered — Claude is sent only with its full 15 s and its tail still
        // inside the budget. Otherwise nothing is sent and the reservation is released at zero (its room is free again at once).
        if (budgetLeft() < FALLBACK_CLAUDE_MIN_MS + claudeTailMs) {
          const ms = bookkeepingMs(SPEND_RPC_MS);
          const released = ms > 0 ? await settleFallbackSpend(createServiceRoleSupabase() as never, {
            attemptId: spendAttemptId, providerRequestId: null, cause: 'not_sent',
            usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }, costNano: 0,
          }, ms) : 'no_time';
          console.info('AI_COACHING_FALLBACK_SPEND_SETTLE', JSON.stringify({ outcome: released, cause: 'not_sent' }));
          fallbackDiagnostic!.claude = 'no_time';
          continue;
        }
        fallbackDiagnostic!.claude = 'reserved';
        return { step, selection: claude, key, spendAttemptId };
      }
      return null;
    };

    for (let providerAttempt = 1; providerAttempt <= AI_PROVIDER_ATTEMPTS; providerAttempt += 1) {
      const refusal = await recheckConsent(() => budgetLeft() - AUTO_CONSENT_READ_MS - AUTO_AFTER_ANSWER_MS >= MIN_ATTEMPT_MS);
      if (refusal) return refusal;
      if (callerSignal.aborted) {
        callerAborted = true;
        failureReason = 'request_cancelled';
        break;
      }
      // Auto adds each hop's own admission in nextHop (a Gemini needs 10 s plus the after-answer window; Claude its 15 s and tail),
      // so Claude's skip is still recorded as no_time rather than ended here first.
      if (!canAdmitAttempt(retryRuntime.now() - budgetStartedAt)) {
        stoppedOverBudget = true;
        break;
      }
      let hopSpendAttemptId: string | null = null;
      if (auto) {
        const hop = await nextHop();
        // No usable hop left: stop, keeping the last attempt's failure.
        if (!hop) {
          if (geminiHopOutOfTime) stoppedOverBudget = true;
          break;
        }
        current = hop.selection;
        currentKey = hop.key;
        currentStep = hop.step;
        hopSpendAttemptId = hop.spendAttemptId ?? null;
        diagnosticProvider = current.providerId;
        fallbackDiagnostic!.path.push(hop.step);
      }
      providerAttempts = providerAttempt;
      // Only a failure in the retry set earns another attempt (`providerRetry.ts`). Set where the failure is known.
      let providerFailureIsRetryable = false;
      // Typed as the whole union: the adapter's onResponse hook may set it, which flow analysis cannot see.
      let retryAfter = { kind: 'absent' } as RetryAfter;
      // This attempt's own timeout, kept so its abort can be told apart from the caller's and from a malformed body. An admitted
      // Claude call gets exactly its 15 s (its admission above guaranteed them, and its tail, inside the budget). An Auto Gemini
      // is cut where the after-answer window starts (Sam on #2059, second review). Off: today's timeout.
      const attemptTimeout = retryRuntime.timeout(!auto ? attemptTimeoutMs(retryRuntime.now() - budgetStartedAt)
        : currentStep === 'claude' ? FALLBACK_CLAUDE_MIN_MS
        : Math.max(0, Math.min(currentStep === 'selected_gemini' ? AUTO_SELECTED_GEMINI_CAP_MS : PROVIDER_ATTEMPT_CAP_MS,
          budgetLeft() - AUTO_AFTER_ANSWER_MS)));
      // Each attempt states its own outcome; the reason reported is the last attempt's.
      suggestions = null;
      failureReason = null;
      providerStatus = null;
      providerErrorCodes = null;
      providerAnswerCodes = null;
      // PO 2026-11-29: a METERED provider (Claude) reserves this attempt's worst case BEFORE it is sent. Refused or unverifiable →
      // nothing is sent and the request ends now (no other provider, no further attempt). Auto's Claude hop reserved against the
      // monthly cap in nextHop() instead, and a refusal there skipped Claude rather than ending the request.
      let spendAttemptId: string | null = hopSpendAttemptId;
      let providerRequestId: string | null = null;
      let metering: { cause: string; usage: Parameters<typeof settleSpend>[1]['usage'] } | null = null;
      if (!auto && current.metered) {
        spendAttemptId = crypto.randomUUID();
        // A metered selection exists only through the pin, which only an authorized synthetic run reaches; refuse otherwise.
        const reservation = !syntheticGrant ? { reserved: false as const, why: 'no_grant' as const } : await reserveSpend(createServiceRoleSupabase() as never, {
          attemptId: spendAttemptId, grantId: syntheticGrant.grantId, runId: syntheticGrant.runId, journey: syntheticGrant.journey, userId,
          provider: current.providerId, model: current.model, requestId: diagnosticRequestId,
          reserveNano: current.metered.reservationNano(current.metered.bodyBytes(prompt, asksTranscriptPoints)),
        }, callerSignal);
        console.info('AI_COACHING_SPEND_RESERVE', JSON.stringify({ attempt: providerAttempt, outcome: reservation.reserved ? 'reserved' : reservation.why }));
        if (!reservation.reserved) {
          diagnosticPhase = 'quota';
          return reservation.why === 'unavailable'
            ? finish({ error: 'The coaching allowance could not be verified.', reason: 'quota_unavailable' }, 503)
            : finish({ error: 'The coaching request allowance has been reached.', reason: 'quota_exceeded' }, 429);
        }
      }
      const providerStartedAt = performance.now();
      try {
        const result = await current.attempt({
          prompt,
          transcriptPoints: asksTranscriptPoints,
          apiKey: currentKey,
          // The caller's own abort and this attempt's timeout, composed — and told apart below by which one fired.
          signal: AbortSignal.any([callerSignal, attemptTimeout]),
          // #1258 (Codex P2 r4288823216): a received answer's status is known the moment it arrives, before either
          // body is read, so a malformed or truncated body still reports the status that actually arrived. A failure's
          // Retry-After header is read for the wait decision at the same moment and never logged or returned in raw form.
          onResponse: (status, retryAfterHeader, requestId) => {
            providerStatus = status;
            if (requestId !== undefined) providerRequestId = requestId;
            if (retryAfterHeader !== undefined) retryAfter = parseRetryAfter(retryAfterHeader, retryRuntime.wallNow());
          },
        });

        metering = result.metering ?? null;
        if (!result.ok) {
          // #1258 (PM 5953504835): the provider's error body can echo anything, so it is never logged or returned.
          // PO 2026-10-12: it is DECODED instead — only `error.status` and the ErrorInfo `reason`, each kept only when
          // it belongs to its closed vocabulary (providerDecode.ts); the message and every other field are not read.
          providerErrorCodes = result.errorCodes;
          console.error('Gemini API request failed.', JSON.stringify({
            status: result.status, attempt: providerAttempt,
            error_status: providerErrorCodes?.error_status ?? null, error_reason: providerErrorCodes?.error_reason ?? null,
          }));
          // A spend-cap refusal (Claude) can never succeed on retry: stop now — no extra charged attempt, no other provider. In Auto it
          // is a Claude failure like any other, so the request moves on to the (free) other Gemini; Claude is never re-asked.
          providerFailureIsRetryable = result.stopRetrying ? auto !== null : isRetryableProviderStatus(result.status);
          failureReason = result.status >= 500 ? 'provider_http_5xx' : 'provider_http_4xx';
        } else {
          // #1258 (PM 6203482045): a received answer whose body is malformed or truncated is NOT a transport failure — its
          // status already arrived. Named for what it is; still retryable (a truncated body is typically transient).
          if (result.bodyUnreadable) {
            coachingOutcomeUnknown = true;
            if (callerSignal.aborted) {
              // PM 6206983551: the CALLER left while the received answer was being read — a cancellation, never a
              // retryable malformed answer. The received status stays in the attempt evidence.
              callerAborted = true;
              failureReason = 'request_cancelled';
            } else if (attemptTimeout.aborted) {
              // Codex P2 r4290479629: headers arrived, then the BODY stalled past this attempt's timeout — a provider
              // timeout, not a malformed answer. Retryable; the received status stays in the attempt evidence.
              providerFailureIsRetryable = true;
              failureReason = 'provider_timeout';
            } else {
              providerFailureIsRetryable = true;
              failureReason = 'provider_malformed_response';
            }
          }
          if (result.answer !== null) {
            providerAnswerCodes = result.answer.codes;
            // The adapter keeps only a safe model id (providers/types.ts SAFE_MODEL_ID, the rule that was inline here).
            observedProviderModel = result.answer.modelVersion;
            // The model's FRESH answer — the one place the budget is enforced.
            const classified = classifyGeneratedSuggestions(result.answer.text, asksTranscriptPoints);
            if ('suggestions' in classified) {
              const format: CoachingFormat = focusContext.kind === 'focus' ? 'coaching_focus_v1' : 'coaching_v1';
              suggestions = storedCoachingPair(classified.suggestions, format);
              transcriptPoints = classified.transcriptPoints;
            }
            else failureReason = classified.reason;
            // Auto: each hop names its own accepted versions (Claude and the other Gemini always do), so a moved answer that reports
            // any other model is refused, never saved. Off: exactly the one selection's versions, as before.
            const acceptedVersions = auto ? current.observedVersions : expectedModelVersions;
            if (suggestions && (!observedProviderModel
              || (acceptedVersions !== undefined && !acceptedVersions.includes(observedProviderModel)))) {
              // Refused whenever the selection names its accepted versions: a pinned, readiness-selected or ADOPTED model.
              // Only the reviewed incumbent default keeps no alias check (coordinator finding 1 on the turn-key PR).
              if (liveReadiness || pinned || acceptedVersions !== undefined) suggestions = null;
              failureReason = 'missing_model_version';
            }
          }
        }
      } catch (error) {
        coachingOutcomeUnknown = true;
        // #1258: the error NAME only. A fetch error's message can carry the request URL, and this URL carries the API key.
        const errorName = error instanceof Error ? error.name : 'unknown';
        console.error('Gemini API request failed.', JSON.stringify({ error: errorName, attempt: providerAttempt }));
        if (callerSignal.aborted) {
          // The CALLER went away — not a provider timeout, and not retryable: no one is waiting for the answer.
          callerAborted = true;
          failureReason = 'request_cancelled';
        } else {
          const timedOut = errorName === 'TimeoutError' || errorName === 'AbortError';
          providerFailureIsRetryable = true;
          failureReason = timedOut ? 'provider_timeout' : 'provider_transport';
        }
      } finally {
        const attemptMs = Math.max(0, performance.now() - providerStartedAt);
        providerDurationMs += attemptMs;
        if (spendAttemptId && current.metered) {
          // What this attempt actually cost, or `unsettled` (its reservation keeps counting) when usage is unknown. Never changes
          // the response. A thrown attempt (timeout, transport, cancellation) has no usage. Auto settles against the monthly cap.
          const cause = metering?.cause ?? (callerSignal.aborted ? 'cancelled' : failureReason === 'provider_timeout' ? 'timeout' : 'transport');
          const usage = metering?.usage ?? null;
          const record = { attemptId: spendAttemptId, providerRequestId, cause, usage, costNano: usage ? current.metered.costNano(usage) : null };
          // Auto: inside what is left of the budget (Claude's admission kept its full bound); an unsettled reservation keeps counting.
          const settleMs = auto ? bookkeepingMs(SPEND_RPC_MS) : SPEND_RPC_MS;
          const settled = !auto ? await settleSpend(createServiceRoleSupabase() as never, record)
            : settleMs > 0 ? await settleFallbackSpend(createServiceRoleSupabase() as never, record, settleMs) : 'no_time';
          console.info(auto ? 'AI_COACHING_FALLBACK_SPEND_SETTLE' : 'AI_COACHING_SPEND_SETTLE',
            JSON.stringify({ attempt: providerAttempt, outcome: settled, cause }));
        }
        providerAttemptLog.push({
          reason: failureReason ?? (suggestions ? 'none' : 'invalid_shape'),
          status: providerStatus,
          ms: Math.min(600_000, Math.round(attemptMs)),
        });
      }

      // PO 2026-12-18 (policy change): in Auto a contract-rejected answer is a provider failure the NEXT hop can change, so the
      // request moves on. The rejected advice is never saved (`suggestions` stays null). Off, pinned and Fixed: still terminal.
      // A suggestion without a model version is not an answer either (the incumbent default keeps no alias check).
      if (auto && !(suggestions && observedProviderModel) && !callerAborted && failureReason !== null
        && AUTO_MOVABLE_REJECTIONS.has(failureReason)) {
        suggestions = null;
        providerFailureIsRetryable = true;
      }
      // A complete answer ends the loop. So does a failure a second ask cannot change.
      if (suggestions && observedProviderModel) break;
      // Auto: any Claude failure leaves Claude at once (Sam), whether or not the request moves on.
      if (currentStep === 'claude') await leaveClaude('claude_failed');
      if (!providerFailureIsRetryable) break;

      if (retryAfter.kind !== 'absent') {
        retryAfterPresent = true;
        retryAfterMalformed = retryAfter.kind === 'malformed';
        retryAfterS = retryAfter.kind === 'valid' ? Math.min(60, Math.round(retryAfter.ms / 1000)) : null;
      }
      if (auto) {
        // PO 2026-12-18 (policy change from #2059's 429/503/timeout-only rule): ANY failure that may move on reaches Claude next,
        // and the lower Gemini is asked only if Claude also fails.
        geminiFailureReachesClaude = currentStep !== 'claude';
        if (currentStep === 'selected_gemini') {
          const status: number | null = providerStatus;
          const codes: ProviderErrorCodes | null = providerErrorCodes;
          selectedGeminiMoved = {
            reason: status === 429 ? 'provider_429' : failureReason ?? 'provider_transport',
            status,
            limited: status === 429 || status === 503 || codes?.error_status === 'UNAVAILABLE' || codes?.error_status === 'RESOURCE_EXHAUSTED',
          };
          // The selected Gemini was limited (429) or unavailable (503): readiness may re-check it now, whatever this request's
          // outcome — the same bounded, revision-bound eligibility as #2011, now after a 429 too (plan v2). Asked HERE, as soon as
          // the failure is known (Sam on #2059: inside the 45 s, before the next hop's admission is decided). Never changes the response.
          const servedRevision = readiness.kind === 'ready' && 'revision' in readiness && typeof readiness.revision === 'number' ? readiness.revision : null;
          if (selectedGeminiMoved.limited && useReadinessModel && activeModel && servedRevision !== null && budgetLeft() >= READINESS_RECHECK_MS) {
            const recheck = await requestReadinessRecheck(createServiceRoleSupabase(), { model: activeModel, revision: servedRevision }, req.signal);
            console.info('AI_COACHING_READINESS_RECHECK', JSON.stringify({ outcome: recheck, provider_status: selectedGeminiMoved.status }));
          }
        }
        // The next hop is a DIFFERENT model: no same-model retry and no backoff. It is re-admitted at the top with the fresh budget.
        continue;
      }
      const step = planNextAttempt({
        attemptsDone: providerAttempt,
        elapsedMs: retryRuntime.now() - budgetStartedAt,
        retryAfter,
        random: retryRuntime.random(),
      });
      // Out of attempts or budget: stop WITHOUT sleeping, keeping the last attempt's failure.
      if (step.kind === 'stop') {
        stoppedOverBudget = step.why !== 'attempt_cap';
        break;
      }
      if (step.ms > 0) {
        // Codex P2 r4290479635: the wait actually spent (a late wake included), not the wait requested.
        const sleepStartedAt = retryRuntime.now();
        const slept = await retryRuntime.sleep(step.ms, callerSignal);
        providerWaitMs += Math.max(0, retryRuntime.now() - sleepStartedAt);
        if (!slept) {
          callerAborted = true;
          failureReason = 'request_cancelled';
          break;
        }
      }
      // PM 6206983551: re-admit with the FRESH remaining time — a late wake can leave less than an attempt needs, or none.
      // Stop without fetching, keeping the prior failure. A caller who left during the wait is checked here too.
      if (callerSignal.aborted) {
        callerAborted = true;
        failureReason = 'request_cancelled';
        break;
      }
      if (!canAdmitAttempt(retryRuntime.now() - budgetStartedAt)) {
        stoppedOverBudget = true;
        break;
      }
    }

    // Do not start more provider work after cancellation. A fully received valid answer,
    // however, completes its already-admitted save even if the browser has since left.
    if ((callerAborted || callerSignal.aborted) && (!suggestions || !observedProviderModel)) {
      return finish({ error: 'AI coaching request was cancelled.', reason: 'request_cancelled' }, 499);
    }

    if (auto) {
      // PO 2026-12-18: a request that moved to Claude starts NO override; the next request again starts on the top Gemini.
    }

    if (!suggestions || !observedProviderModel) {
      const reason: CoachingFailureReason = failureReason ?? (suggestions ? 'missing_model_version' : 'invalid_shape');
      // Content-free: the closed reason and the provider's numeric status only (#1258).
      console.error('Gemini response did not contain valid suggestions JSON.', JSON.stringify({
        reason, providerStatus,
        error_status: providerErrorCodes?.error_status ?? null, error_reason: providerErrorCodes?.error_reason ?? null,
        finish_reason: providerAnswerCodes?.finish_reason ?? null, block_reason: providerAnswerCodes?.block_reason ?? null,
        attempts: providerAttemptLog.map((a) => `${a.reason}:${a.status ?? 'none'}:${a.ms}`).join(','),
      }));
      // PO 2026-11-29: the request failed with the selected model's terminal 503 / UNAVAILABLE, so the next opted-in Start may re-check the
      // selection now (once per spacing) instead of after the hourly window. Bounded; never changes this response.
      // Review of #2011: only a TERMINAL upstream 503 / UNAVAILABLE (the agreed rule), for the exact selection revision served.
      const terminalUnavailable = providerStatus === 503 || providerErrorCodes?.error_status === 'UNAVAILABLE';
      const servedRevision = readiness.kind === 'ready' && 'revision' in readiness && typeof readiness.revision === 'number' ? readiness.revision : null;
      // Auto with the kill switch on asked for its re-check above (after the SELECTED Gemini's failure, not the last hop's).
      if (!auto && useReadinessModel && activeModel && terminalUnavailable && servedRevision !== null) {
        const recheck = await requestReadinessRecheck(createServiceRoleSupabase(), { model: activeModel, revision: servedRevision }, req.signal);
        console.info('AI_COACHING_READINESS_RECHECK', JSON.stringify({ outcome: recheck, provider_status: providerStatus }));
      }
      return finish({ error: 'AI coaching could not be generated. Please try again.', reason }, 502);
    }

    // Live J3.b run 46097290741: the matcher cannot know a Focus point was missed, so a FRESH Focus answer that claims an
    // omission never reaches the save or the caller. Only the offending phrase is replaced; no provider attempt is added
    // (a schema-valid 200 is answered, not re-asked). Stored pairs are never rewritten on read. Content-free record only.
    preGuardPair = evidencePair(suggestions);
    preGuardSha256 = await pairSha256(preGuardPair);
    guardDecision = guardDecisionFor(focusContext?.kind === 'focus', 0);
    if (focusContext?.kind === 'focus') {
      const guarded = guardFocusOmission(suggestions, focusContext.points);
      guardDecision = guardDecisionFor(true, guarded.replaced.length);
      if (guarded.replaced.length > 0) {
        suggestions = guarded.suggestions;
        console.info('AI_COACHING_FOCUS_OMISSION_GUARD', JSON.stringify({
          replaced: guarded.replaced.join(','),
          what_worked_form: guarded.forms.what_worked,
          what_to_try_next_form: guarded.forms.what_to_try_next,
        }));
      }
    }
    // PO 2026-12-26: coaching never states a detail that is not in this talk. Judged against the whole saved transcript and everything
    // the model was given. Like the guard above: the phrase is replaced, never re-asked, and only closed kinds are recorded.
    const detailed = guardUnsaidDetails(suggestions, focusContext?.kind === 'focus' ? 'focus' : 'open_mic', { transcript: session.transcript, given: metricsText });
    if (detailed.replaced.length > 0) {
      suggestions = detailed.suggestions;
      console.info('AI_COACHING_UNSAID_DETAIL_GUARD', JSON.stringify({
        replaced: detailed.replaced.join(','),
        what_worked: detailed.kinds.what_worked.join(','),
        what_to_try_next: detailed.kinds.what_to_try_next.join(','),
      }));
    }
    // U15: with a point the meaning check did not decide, no one knows what was made, and no word rule can tell a phrase that
    // credits it from one that does not ("You covered all your points clearly"). So neither phrase is the model's: both are the
    // neutral ones above. Decided by the saved rows alone; never re-asked.
    const unverified = focusContext?.kind === 'focus' ? focusContext.points.filter((point) => point.verdict === 'unavailable').length : 0;
    if (unverified > 0) {
      suggestions = { ...suggestions, ...FOCUS_SAFE_TEMPLATES };
      console.info('AI_COACHING_UNVERIFIED_POINTS_GUARD', JSON.stringify({ replaced: 'what_worked,what_to_try_next', unverified }));
    }

    const quotaLimit = quotaResult?.limit;
    const quotaRequestNumber = quotaResult?.used;
    if (!Number.isInteger(quotaLimit) || !Number.isInteger(quotaRequestNumber)
      || Number(quotaLimit) <= 0 || Number(quotaRequestNumber) <= 0
      || Number(quotaRequestNumber) > Number(quotaLimit)) {
      console.error('AI suggestion quota receipt was incomplete.');
      return finish({ error: 'AI coaching authority could not be verified. Please try again.', code: 'authority_unverified' }, 503);
    }

    diagnosticPhase = 'persist';
    // Sam on #2059 (second review): in Auto each call below is cut at its bound on the one 45 s clock (see AUTO_AFTER_ANSWER_MS).
    // A cut consent read or entitlement re-check refuses; a cut save stays unknown. Off: each is awaited exactly as before.
    const changedConsent = await recheckConsent(() => budgetLeft() >= AUTO_AFTER_ANSWER_MS);
    if (changedConsent) return changedConsent;
    // #1899 (Codex Security P3 r4622877344): the provider loop can outlast a trial. Recheck product access immediately
    // before persistence with the same server-authoritative seam as admission, so an answer that finishes after the account
    // lost access is neither stored nor returned. This narrows the window to the recheck-to-commit interval; the
    // in-transaction check that closes it is #1900.
    const readEntitlement = async () => {
      const entitlementDeadline = autoDeadline(AUTO_ENTITLEMENT_READ_MS);
      const entitlementRecheck = supabaseClient.rpc('check_usage_limit');
      return await (entitlementDeadline ? entitlementRecheck.abortSignal(entitlementDeadline) : entitlementRecheck);
    };
    let { data: persistEntitlement, error: persistEntitlementError } = await readEntitlement();
    // The answer is already paid for, so one failed READ is repeated once before it is thrown away. Only the read repeats:
    // no provider call, and the gate is the same (a definite "no access" is final at once; two failures refuse). In Auto it
    // repeats only while this read and everything after it still fit the 45 s.
    if (persistEntitlementError && (!auto || budgetLeft() >= AUTO_AFTER_ANSWER_MS - AUTO_CONSENT_READ_MS)) {
      console.error('Entitlement recheck before save failed once; reading it again.');
      ({ data: persistEntitlement, error: persistEntitlementError } = await readEntitlement());
    }
    if (persistEntitlementError) {
      console.error('Entitlement recheck before save failed:', persistEntitlementError);
      return finish({ error: 'Unable to verify analysis access' }, 503);
    }
    if (persistEntitlement?.can_start !== true || persistEntitlement?.is_pro !== true) {
      return finish({ error: 'Trial has ended' }, 403);
    }
    // PR 2: the model's own pair, for an authorized synthetic run's own take only (service role, run-bound, short-lived).
    // Review of #2015: written BEFORE the save, so a provider answer that then fails to save still leaves its evidence.
    // Bounded and caught: it can never change this response.
    const evidenceRun = evidenceRunFor(userData?.user);
    if (evidenceRun && preGuardPair && preGuardSha256 && guardDecision && observedProviderModel) {
      const evidenceDeadline = autoDeadline(REVIEW_EVIDENCE_WRITE_MS);
      const outcome = await recordReviewEvidence(createServiceRoleSupabase() as never, {
        sessionId, userId, requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, runId: evidenceRun, provider: current.providerId,
        model: observedProviderModel, guardDecision, preGuard: preGuardPair, preGuardSha256,
      }, evidenceDeadline ? AbortSignal.any([req.signal, evidenceDeadline]) : req.signal);
      console.info('AI_COACHING_REVIEW_EVIDENCE', JSON.stringify({ outcome }));
    }
    // Persist the coaching value and its provider/quota authority in one service-role transaction.
    // The browser's authenticated client cannot execute this RPC or write the receipt table.
    // A lost commit reply is unknown until the atomic database operation can be reconciled.
    const providerSettled = !coachingOutcomeUnknown;
    coachingOutcomeUnknown = true;
    // Auto: a save cut at its bound answers as an error with no data, so it stays unknown below — its write may still land.
    const saveExtraMs = auto ? Math.max(0, Math.min(AUTO_SAVE_SPARE_MS,
      Math.floor(budgetLeft() - AUTO_ADMISSION_SETTLE_MS - AUTO_SAVE_RPC_MS - (asksTranscriptPoints ? TRANSCRIPT_POINTS_SAVE_MS : 0)))) : 0;
    const saveDeadline = autoDeadline(AUTO_SAVE_RPC_MS + saveExtraMs);
    const save = createServiceRoleSupabase().rpc(
      'persist_account_coaching_with_consent_v1',
      {
        p_operation_id: coachingAdmission.p_operation_id,
        p_provider_settled: providerSettled,
        p_choice_revision: consent.revision,
        p_session_id: sessionId,
        p_user_id: userId,
        p_suggestions: suggestions,
        // The provider that ANSWERED (Auto may have moved; off, pinned or Fixed it is always the one selection).
        p_provider: current.providerId,
        p_model: observedProviderModel,
        p_quota_scope: 'user_utc_day',
        p_quota_utc_date: chargedDay,
        p_quota_limit: quotaLimit,
        p_quota_request_number: quotaRequestNumber,
      },
    );
    const { data: savedValue, error: updateError } = await (saveDeadline ? save.abortSignal(saveDeadline) : save);

    // #1684 Codex P1 r4354653671: a returned check violation (SQLSTATE 23514) with no data is the atomic RPC's own
    // definitive rejection before any write (e.g. the quota-ledger check), so the admission's uncertainty reverts to the
    // provider's: a certain provider attempt settles `refused`. Any other code, a thrown error or returned data stays
    // unknown, because an `unknown` admission can never settle again.
    if (updateError?.code === '23514' && savedValue === null) coachingOutcomeUnknown = !providerSettled;
    if (updateError?.code === '42501' && updateError.message === 'coaching_consent_required' && savedValue === null) {
      coachingOutcomeUnknown = !providerSettled;
      return privacyRefusal({ kind: 'denied' })!;
    }
    const savedSuggestions = !updateError && savedValue
      ? parseSuggestions(JSON.stringify(savedValue))
      : null;
    if (!savedSuggestions || JSON.stringify(savedSuggestions) !== JSON.stringify(suggestions)) {
      console.error('Failed to save and verify AI suggestions:', updateError);
      return finish({ error: 'AI coaching could not be saved. Please try again.', code: 'persist_failed' }, 503);
    }
    coachingPersisted = true;
    // The durable save is verified, but an earlier remote timeout can still be unknown.
    coachingOutcomeUnknown = !providerSettled;

    if (asksTranscriptPoints) {
      const spareMs = Math.max(0, Math.floor(Math.min(TRANSCRIPT_POINTS_SAVE_MS, budgetLeft() - AUTO_ADMISSION_SETTLE_MS)));
      const outcome = !transcriptPoints ? 'not_judged' : spareMs === 0 ? 'no_time'
        : await saveTranscriptPoints(createServiceRoleSupabase(), { sessionId, userId, points: transcriptPoints, revision: consent.revision, suggestions: savedSuggestions },
          AbortSignal.any([req.signal, deadlineHooks.timeout(spareMs)]));
      console.info('AI_COACHING_TRANSCRIPT_POINTS', JSON.stringify({ outcome }));
    }

    // #1258 (PO 2026-10-02): every SERVED generation is measured, content-free — counts and flags, never phrases.
    // Emitted only here, after save verification (Codex r4189408877): a generation that ends in 503 was never served,
    // so it must not enter the served-answer quality measurement.
    console.log('AI coaching quality', JSON.stringify(measureCoachingQuality(savedSuggestions)));
    diagnosticPhase = 'complete';
    return finish({ suggestions: forClient(savedSuggestions, focusCapable) }, 200);

  } catch (error) {
    console.error('Error getting AI suggestions:', error);
    return finish({ error: 'Failed to get AI suggestions. Please try again.' }, 500);
  } finally {
    if (coachingAdmission && (!coachingPersisted || coachingOutcomeUnknown)) {
      try {
        // No provider retry or persistence follows this awaited finally. If a database
        // reply was lost, its transaction and this retirement serialize on the same
        // operation locks: retain an already committed result, or block a late write.
        // The remote provider outcome remains unknown in the durable fence audit.
        const settlement = coachingOutcomeUnknown
          ? createServiceRoleSupabase().rpc('finish_account_coaching_local_v1', coachingAdmission)
          : createServiceRoleSupabase().rpc('finish_account_coaching_failure_v1', {
            ...coachingAdmission,
            p_outcome: 'refused',
          });
        // Sam on #2059 (second review): Auto cuts this wait at its share of the 45 s. A cut settlement stays unverified, exactly
        // as a failed one does: the admission stays durable for the existing recovery, never permission to delete.
        // PO 2026-12-04 (pre-timer bounds): a request that ended before the budget started is settled within PRE_CLOCK_WRITE_MS,
        // so a stalled settlement never holds that response either. Otherwise (Off, pinned, Fixed): as before.
        const settleMs = autoSettleMs ? autoSettleMs() : budgetStarted ? null : PRE_CLOCK_WRITE_MS;
        const { data, error } = await (settleMs === null ? settlement : settlement.abortSignal(deadlineHooks.timeout(settleMs)));
        if (error || data !== true) console.error('Account coaching settlement remains unverified.');
      } catch {
        // The durable admission remains unsettled. Never turn a failed settlement write into permission to delete.
        console.error('Account coaching settlement remains unverified.');
      }
    }
  }
}

// Start the server with the real dependencies.
if (import.meta.main) {
  serve((req: Request) => {
    const supabaseClientFactory: SupabaseClientFactory = (authHeader) =>
      createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_ANON_KEY') ?? '',
        { global: { headers: { Authorization: authHeader! } } }
      );
    const serviceRoleClientFactory: ServiceRoleClientFactory = () =>
      createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
        { auth: { persistSession: false, autoRefreshToken: false } },
      );

    return handler(req, supabaseClientFactory, serviceRoleClientFactory);
  });
}
