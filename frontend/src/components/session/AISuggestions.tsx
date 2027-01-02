import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, CloudOff, Sparkles, WifiOff, type LucideIcon } from 'lucide-react';
import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '../../lib/logger';
import { emitPracticeLoop } from '@/services/telemetry/practiceLoopTelemetry';
import { markCompletionStage } from '@/services/telemetry/completionStages';
import {
  trackPracticeLoopReviewCompleted,
  trackPracticeLoopReviewFailed,
  trackPracticeLoopReviewPersisted,
  trackPracticeLoopReviewRendered,
  trackPracticeLoopReviewRequested,
  type PracticeLoopReviewFailureReason,
} from '@/services/practiceLoopTelemetry';
import { OpenMicOnTrackBlock, PracticeLoopReviewPair, SavedNextActionBlock } from '@/components/review/PracticeLoopReviewPair';
import { loadSavedSessionReview } from '@/services/review/savedSessionReview';
import type { SavedNextAction } from '@/services/review/savedNextAction';
import { focusMeaningReview, noFocusActionReason, strengthFor } from '@/services/review/focusMeaningReview';
import { FOCUS_MEANING_UNVERIFIED } from '@/services/review/sessionEvidence';
import type { TakeMeaning } from '@/hooks/useTakeMeaning';
import { deriveReviewState } from './reviewState';
import { COACHING_ERROR_SESSION_ASSURANCE, COACHING_UNAVAILABLE_MESSAGE, UNAVAILABLE_MESSAGE } from './reviewCopy';
import { CoachingDisclosure } from './CoachingDisclosure';
import { createCoachingDiagnosticId, rememberCoachingDiagnostic } from '@/services/coachingDiagnosticLink';
import { savedTakeAttempt } from '@/services/telemetry/savedTakeTarget';
import { noteCoachingShown } from '@/services/conversionOutcome';
import {
  snapshotCoachingOrigin, trackAiCoachingDiagnostic, trackAiCoachingLifecycle,
  type CoachingLifecycleEndReason, type CoachingLifecycleOrigin, type CoachingLifecycleStage,
} from '@/services/practiceLoopTelemetry';
import { coachingErrorMessage } from '@/services/telemetry/providerCodes';
import { diagnosticEvent } from '@/services/coachingDiagnosticEvent';
import {
  captureCoachingConsent, coachingAllowed, coachingConsentStillHolds, loadPracticePrivacy, transcriptSaveAllowed,
  usePracticePrivacyStore,
} from '@/services/practicePrivacy';

/**
 * #1538 (Codex P1 r4117321439): exactly two accepted versions — `gemini_coaching_focus_v1` marks a pair generated from
 * a Focus Points take's saved results; everything else is `gemini_coaching_v1`.
 */
type CoachingVersion = 'gemini_coaching_v1' | 'gemini_coaching_focus_v1';
const COACHING_VERSIONS: ReadonlySet<string> = new Set<CoachingVersion>(['gemini_coaching_v1', 'gemini_coaching_focus_v1']);

interface AISuggestionsData {
  version: CoachingVersion;
  what_worked: string;
  what_to_try_next: string;
}

interface AISuggestionsProps {
  /** Legacy callers may still provide text only to indicate availability. It is never sent to the edge function. */
  transcript?: string;
  /** Completed-session authority from SessionPage: persistence is terminal and the final snapshot had words. */
  canReview?: boolean;
  /**
   * #2187 (Codex P2): the take is SAVED (and, for Focus Points, its point results are written), whatever happened to its
   * transcript. The saved next action follows this, not `canReview`: a take saved with transcript saving off still has one.
   */
  savedSessionReady?: boolean;
  /** PO 2026-12-27: this take's coaching is on screen, so it is saved, and with it any transcript points for its score. Must be stable. */
  onReviewShown?: (sessionId: string) => void;
  /** U17: this take's coaching ended without an answer for a reason that was not the person's choice; null otherwise. Must be stable. */
  onReviewUnavailable?: (sessionId: string | null) => void;
  /** PO 2026-12-26: this take is longer than coaching reads, so its coaching used only the first part. */
  firstPartOnly?: boolean;
  sessionId?: string;
  initialSuggestions?: AISuggestionsData;
  /** #1473 — delay before the single automatic retry of a recoverable failure. Product uses the default. */
  retryBackoffMs?: number;
  /**
   * S-14 on-device counts. #1258 punch list D3: no longer rendered in the review band (THIS RUN shows them);
   * still accepted so existing callers compile until they stop passing it.
   */
  onDeviceCounts?: { fillers: number | null; wordsPerMinute: number | null };
  /** S-12 — `Session 6 · Open Mic`, shown opposite the eyebrow when the review is not still coming. */
  sessionLabel?: string | null;
  /**
   * #1258 — which product this take was. Sent with the request so the coaching function refuses to write generic
   * coaching for a Focus Points take whose saved point results are not there yet. It never supplies evidence.
   */
  product?: 'open_mic' | 'focus_points';
  /**
   * #1258 — why this take's review will NOT be requested (e.g. its Focus Points check ended without results).
   * Shown in place of the generic not-ready line; nothing is requested or retried while it is set.
   */
  blockedReason?: string | null;
  /** Item 7: this Focus take's meaning result on this device. The action, evidence and "What went well" read only this. */
  takeMeaning?: TakeMeaning;
}

interface SafeSuggestionError {
  message: string;
  reason: PracticeLoopReviewFailureReason;
}

/**
 * #1538 Codex P2 r4117513455 (PM RETURN 5861000210): the version is bound to the requested product. A Focus Points take
 * accepts only `gemini_coaching_focus_v1` and an Open Mic take only `gemini_coaching_v1`, so a generic pair returned for
 * a Focus take (e.g. by a not-yet-deployed Edge function) is never rendered or receipted as Focus coaching. With no
 * product, either accepted version is read.
 */
/** #1538 Codex P1 r4118176188 — the versions this client reads, declared on every coaching request. */
const ACCEPTED_COACHING_VERSIONS: readonly CoachingVersion[] = ['gemini_coaching_v1', 'gemini_coaching_focus_v1'];

const VERSION_FOR_PRODUCT: Record<'open_mic' | 'focus_points', CoachingVersion> = {
  open_mic: 'gemini_coaching_v1',
  focus_points: 'gemini_coaching_focus_v1',
};

const parseAISuggestions = (value: unknown, product?: 'open_mic' | 'focus_points'): AISuggestionsData | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (JSON.stringify(Object.keys(candidate).sort()) !== JSON.stringify(['version', 'what_to_try_next', 'what_worked'])) return null;
  if (typeof candidate.version !== 'string' || !COACHING_VERSIONS.has(candidate.version)) return null;
  if (product && candidate.version !== VERSION_FOR_PRODUCT[product]) return null;
  if (typeof candidate.what_worked !== 'string' || !candidate.what_worked.trim()) return null;
  if (typeof candidate.what_to_try_next !== 'string' || !candidate.what_to_try_next.trim()) return null;
  return {
    version: candidate.version as CoachingVersion,
    what_worked: candidate.what_worked.trim(),
    what_to_try_next: candidate.what_to_try_next.trim(),
  };
};

/**
 * The HTTP status the edge function actually returned, or null when there is none to read.
 *
 * `supabase.functions.invoke` rejects with a `FunctionsHttpError` carrying the `Response` on `context`;
 * a transport failure rejects with `FunctionsFetchError`, which has no status at all. Reading the status
 * is the only way to learn what the server decided — the message is prose written for a human.
 */
const errorStatus = (err: unknown): number | null => {
  const ctx = (err as { context?: unknown } | null)?.context;
  const fromContext = (ctx as { status?: unknown } | null)?.status;
  if (typeof fromContext === 'number') return fromContext;
  const direct = (err as { status?: unknown } | null)?.status;
  return typeof direct === 'number' ? direct : null;
};

/** A rejection with no status is a transport failure — the request never reached a verdict. */
const isTransportFailure = (err: unknown): boolean => {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'FunctionsFetchError' || name === 'TypeError' || name === 'AbortError';
};

const readServerDiagnostic = async (value: unknown): Promise<Record<string, unknown> | null> => {
  const direct = (value as { diagnostics?: unknown } | null)?.diagnostics;
  if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct as Record<string, unknown>;
  const context = (value as { context?: unknown } | null)?.context;
  if (context instanceof Response) {
    try {
      const payload: unknown = await context.clone().json();
      const diagnostic = (payload as { diagnostics?: unknown } | null)?.diagnostics;
      return diagnostic && typeof diagnostic === 'object' && !Array.isArray(diagnostic)
        ? diagnostic as Record<string, unknown> : null;
    } catch { return null; }
  }
  return null;
};

/**
 * Classify a failed review request FROM THE SERVER'S STATUS, never from its prose.
 *
 * This matched substrings — `'403'`, `'quota'`, `'transcript'`, `'not found'` — against the error
 * message. Three things were wrong with that, and only the first is obvious:
 *
 *   1. It is guesswork. A message reworded upstream silently reclassifies every one of these outcomes,
 *      and the user is then told the wrong thing about their own session — "your account cannot do this"
 *      when the truth was a temporary outage.
 *   2. It matched the WRONG failures. A transcript that genuinely could not be fetched produced a
 *      network error whose message contains "transcript", which reported `transcript_unavailable` — a
 *      statement about their saved data — for what was actually a connectivity blip.
 *   3. The message is the field most likely to carry echoed request material, so pattern-matching it
 *      couples product behaviour to a string we deliberately never look at anywhere else.
 *
 * The status is what the server decided. The mapping below is taken from the function's own responses.
 */
/** #1473 — the ONLY closed code the edge function may send, and the only one this client acts on. */
const COACHING_MODEL_BACKOFF_CODE = 'coaching_model_backoff';
const SERVICE_CONFIGURATION_CODE = 'service_configuration';
/**
 * #1835 — the coaching function's consent refusals: `consent_required` (403) when the owner's own choice does not allow
 * a new review, `consent_unavailable` (503) when the choice could not be read. Both are sent before any provider call.
 */
const CONSENT_REQUIRED_CODE = 'consent_required';
const CONSENT_UNAVAILABLE_CODE = 'consent_unavailable';
type ClosedFailureCode = typeof COACHING_MODEL_BACKOFF_CODE | typeof SERVICE_CONFIGURATION_CODE | typeof CONSENT_REQUIRED_CODE | typeof CONSENT_UNAVAILABLE_CODE;
const CLOSED_FAILURE_CODES: ReadonlySet<string> = new Set<ClosedFailureCode>([
  COACHING_MODEL_BACKOFF_CODE, SERVICE_CONFIGURATION_CODE, CONSENT_REQUIRED_CODE, CONSENT_UNAVAILABLE_CODE,
]);

/** #1835 — the S4/S5 band copy, and the band shown when a review is dropped because coaching was turned off. */
export const COACHING_OFF_SAVE_OFF = 'AI coaching is off because transcripts aren\u2019t being saved.';
export const COACHING_OFF_SAVE_ON = 'AI coaching is off. Your session and transcript are saved.';
export const COACHING_STOPPED = 'Coaching stopped. This review isn\u2019t shown because AI coaching was turned off.';
export const CONSENT_REQUIRED_MESSAGE = 'AI coaching is off, so no review was requested. Your session is saved.';
export const CONSENT_UNAVAILABLE_MESSAGE = 'Your privacy choices couldn\u2019t be checked, so no review was requested. Your session is saved.';

/**
 * Read the allowlisted closed code and validated catalog verdict from one defensive body clone.
 *
 * `FunctionsHttpError.context` is the `Response`. It is CLONED before reading, so nothing else that inspects the
 * response finds a consumed body. Missing/malformed/unknown fields fall back to the existing status classification.
 * The provider body/error prose is never returned, and catalog display adds no extra body read.
 */
const readClosedFailure = async (err: unknown): Promise<{
  code: ClosedFailureCode | null; coachingMessage: string | null;
}> => {
  const empty = { code: null, coachingMessage: null };
  const ctx = (err as { context?: unknown } | null)?.context as { clone?: unknown } | undefined;
  if (!ctx || typeof ctx.clone !== 'function') return empty;
  try {
    const body: unknown = await (ctx.clone as () => { json: () => Promise<unknown> })().json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return empty;
    const payload = body as Record<string, unknown>;
    const diagnostic = payload.diagnostics;
    return {
      code: typeof payload.code === 'string' && CLOSED_FAILURE_CODES.has(payload.code) ? payload.code as ClosedFailureCode : null,
      coachingMessage: diagnostic && typeof diagnostic === 'object' && !Array.isArray(diagnostic)
        ? coachingErrorMessage(diagnostic as Record<string, unknown>, payload.code, errorStatus(err)) : null,
    };
  } catch { return empty; }
};

/**
 * #1473 — failures another automatic attempt cannot change. They are terminal: the user sees the saved-session
 * assurance and one manual action.
 *
 * #1486 — `unavailable` IS TERMINAL, AND THAT IS A QUOTA RULE, NOT A PESSIMISM.
 *
 * `unavailable` is the provider/5xx answer, and the edge function consumes a quota slot BEFORE it calls the
 * provider. Re-entering the whole function therefore spends a second slot on one generation action, and if the
 * first attempt took the user's last slot the retry comes back 429, hiding what actually happened.
 * Provider retry and fallback stay inside one Edge request and one quota admission. An absent browser
 * response is not evidence that no work was accepted. Only the explicit pre-provider 425 below is
 * safe to try again automatically.
 */
const NO_MANUAL_RETRY_REASONS: ReadonlySet<PracticeLoopReviewFailureReason> = new Set<PracticeLoopReviewFailureReason>([
  'service_configuration', 'rate_limited', 'access_denied', 'not_found', 'transcript_unavailable',
]);

/** Coaching was asked for and no answer came: an outage, a lost connection or the daily limit. Not a choice, account or transcript reason. */
const COACHING_UNAVAILABLE_REASONS: ReadonlySet<PracticeLoopReviewFailureReason> = new Set<PracticeLoopReviewFailureReason>([
  'service_configuration', 'unavailable', 'network', 'rate_limited', 'invalid_response',
]);

/** PO 2026-12-30: a picture and a color before the words. Down is red; the daily limit is no fault, so it stays neutral. */
const FAILURE_ICONS: Partial<Record<PracticeLoopReviewFailureReason, LucideIcon>> = {
  service_configuration: CloudOff, unavailable: CloudOff, invalid_response: CloudOff, network: WifiOff, rate_limited: Clock,
};

/** Focus results and model readiness can return 425 before any quota or provider call. */
export const FOCUS_RESULTS_PENDING_WAITS = 3;

/** #1473 — the bounded backoff before the single automatic retry of a recoverable failure. */
export const AI_REVIEW_AUTO_RETRY_BACKOFF_MS = 2500;

const getSafeAiSuggestionError = (
  err: unknown,
  closedCode: ClosedFailureCode | null = null,
  coachingMessage: string | null = null,
): SafeSuggestionError => {
  if (isTransportFailure(err) && errorStatus(err) === null) {
    return { reason: 'network', message: 'The review could not connect. Check your connection and try again.' };
  }

  // #1473 — the server's closed code, honoured only on the status the edge function sends it with.
  if (closedCode === COACHING_MODEL_BACKOFF_CODE && errorStatus(err) === 503) {
    return { reason: 'unavailable', message: 'Coaching is busy. Your session is saved; please try again later.' };
  }
  if (closedCode === SERVICE_CONFIGURATION_CODE && errorStatus(err) === 503) {
    return {
      reason: 'service_configuration',
      message: COACHING_UNAVAILABLE_MESSAGE,
    };
  }

  // #1835 — consent refusals, each honoured only on the status the edge function sends it with. `consent_required` is
  // terminal (a press cannot change the owner's choice); `consent_unavailable` keeps the manual Try again.
  if (closedCode === CONSENT_REQUIRED_CODE && errorStatus(err) === 403) {
    return { reason: 'access_denied', message: CONSENT_REQUIRED_MESSAGE };
  }
  if (closedCode === CONSENT_UNAVAILABLE_CODE && errorStatus(err) === 503) {
    return { reason: 'unavailable', message: CONSENT_UNAVAILABLE_MESSAGE };
  }

  switch (errorStatus(err)) {
    // 401 authentication failed · 403 trial has ended — both are "this account may not, right now".
    case 401:
    case 403:
      return { reason: 'access_denied', message: 'Your account cannot request a new review right now. Your saved session is unchanged.' };
    // 429 daily coaching limit reached.
    case 429:
      return { reason: 'rate_limited', message: 'Review requests are temporarily limited. Your session is saved; please try again later.' };
    // 409 the saved session has no available transcript. The ONLY status that licenses a claim about
    // their stored data, which is why it must never be inferred from prose.
    case 409:
      return { reason: 'transcript_unavailable', message: 'This saved session does not have a transcript available for review.' };
    // 404 the session was not found.
    case 404:
      return { reason: 'not_found', message: 'This saved session could not be found. Your other sessions are unchanged.' };
    // 400 bad request, 500/502/503 upstream or provider trouble, and anything unrecognised. All of them
    // mean "not now", and none of them licenses a claim about the user's account or their data.
    default:
      return { reason: 'unavailable', message: coachingMessage
        ? `${coachingMessage} ${COACHING_ERROR_SESSION_ASSURANCE}`
        : (errorStatus(err) ?? 0) >= 500 ? COACHING_UNAVAILABLE_MESSAGE : UNAVAILABLE_MESSAGE };
  }
};

/**
 * #1593 (PO via Sam, case-1 diagnosis) — ONE COACHING REQUEST LIFECYCLE, observable end to end. The server logged three
 * successful generations while the browser record showed one unanswered exchange and no rendered review for the second
 * take, and nothing in PostHog could say which request the user's screen was waiting on, whether its answer arrived or
 * why it was not shown. Each request now reports content-free stages under its own diagnostic ids and the ORIGIN
 * journey/boot/recording attempt captured when it started, plus exactly one terminal `ended` with a closed reason.
 */
const COACHING_LIFECYCLE_TIMEOUT_MS = 60_000; // the Edge provider budget (45 s) plus a transport allowance
const SAVED_REVIEW_CHECK_TIMEOUT_MS = 8_000;
// Only the Edge function's structured, terminal decisions may unlock an explicit retry after a 5xx.
// A gateway error, or a write/authority outcome that the Edge could not confirm, is not one of those decisions.
const EDGE_TERMINAL_REVIEW_REASONS = new Set([
  'profile_unavailable', 'focus_context_unavailable', 'entitlement_unavailable', 'service_configuration',
  'coaching_model_backoff', 'consent_unavailable',
  'provider_http_4xx', 'provider_http_5xx', 'provider_transport', 'provider_timeout',
  'provider_malformed_response', 'missing_text', 'invalid_shape', 'over_character_ceiling', 'missing_model_version',
]);
/**
 * The coaching quota check failed BEFORE anything was sent, so an explicit retry cannot pay twice or lose an answer. The same
 * reason can also end a request after a provider attempt (the spend meter), so the Edge must state that it made none.
 */
const quotaCheckFailedBeforeSending = (diagnostic: Record<string, unknown>): boolean =>
  diagnostic.reason === 'quota_unavailable' && diagnostic.provider_attempts === 0;
/**
 * Live, Dec 31 (nightly J3.a): a review was refused because our own account check gave no answer in time, and the page left it as a
 * failure. The Edge answers this refusal before it writes anything: no admission, no daily unit, no provider. So the page asks once
 * more by itself. A failed allowance check is NOT asked again: its write may have landed, and a new request would count twice.
 */
const accountCheckRefusedBeforeSending = (status: number | null, diagnostic: Record<string, unknown> | null): boolean =>
  status === 503 && diagnostic?.status === 503 && diagnostic.reason === 'profile_unavailable' && diagnostic.provider_attempts === 0;
const AMBIGUOUS_REVIEW_MESSAGE = "Your session is saved. We couldn’t confirm whether the review finished. Check for it without starting another review.";
const pendingInMemory = new Map<string, string | null>();
const pendingKey = (ownerId: string, takeId: string): string => `coaching-pending:${ownerId}:${takeId}`;
const writeCoachingMarker = (key: string, marker: string | null): void => {
  try {
    if (marker === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, marker);
    pendingInMemory.delete(key);
  } catch {
    pendingInMemory.set(key, marker);
  }
};
const RATE_LIMIT_REFUSAL = 'refused:rate_limited';
const utcQuotaDay = (): string => new Date().toISOString().slice(0, 10);
const serializeCoachingRefusal = (reason: PracticeLoopReviewFailureReason): string =>
  reason === 'rate_limited' ? `${RATE_LIMIT_REFUSAL}:${utcQuotaDay()}` : `refused:${reason}`;

const readCoachingMarker = (key: string): string | null => {
  let marker: string | null = null;
  if (pendingInMemory.has(key)) marker = pendingInMemory.get(key) ?? null;
  else { try { marker = sessionStorage.getItem(key); } catch { return null; } }

  const quotaDay = /^refused:rate_limited:(\d{4}-\d{2}-\d{2})$/.exec(marker ?? '')?.[1];
  if (quotaDay && quotaDay >= utcQuotaDay()) return RATE_LIMIT_REFUSAL;
  // A stale or undated rate-limit marker is a known refusal, not an unanswered request. Only the server
  // decides whether the quota is now available. Never expire an unknown outcome or another refusal here.
  if (quotaDay || marker === RATE_LIMIT_REFUSAL) {
    writeCoachingMarker(key, null);
    return null;
  }
  return marker;
};
const settleCoachingMarker = (key: string, attempt: string, marker: string | null): boolean => {
  if (readCoachingMarker(key) !== attempt) return false;
  writeCoachingMarker(key, marker);
  return true;
};
// Store only a closed status code, not raw errors or coaching content, across card remounts.
const rememberedCoachingRefusal = (marker: string | null): SafeSuggestionError | null => {
  switch (marker) {
    case 'refused:rate_limited': return getSafeAiSuggestionError({ context: { status: 429 } });
    case 'refused:access_denied': return getSafeAiSuggestionError({ context: { status: 403 } });
    case 'refused:transcript_unavailable': return getSafeAiSuggestionError({ context: { status: 409 } });
    case 'refused:not_found': return getSafeAiSuggestionError({ context: { status: 404 } });
    case 'refused:service_configuration': return getSafeAiSuggestionError({ context: { status: 503 } }, SERVICE_CONFIGURATION_CODE);
    case 'refused:unavailable': return { reason: 'unavailable', message: UNAVAILABLE_MESSAGE };
    default: return null;
  }
};
interface CoachingLifecycle {
  requestId: string | null;
  attemptId: string | null;
  clientAttempt: number | null;
  origin: CoachingLifecycleOrigin;
  startedAt: number;
  sessionId: string;
  product: 'open_mic' | 'focus_points' | 'unknown';
  ended: boolean;
  waitingRetry: boolean;
  watchdog: ReturnType<typeof setTimeout> | null;
  /**
   * #1593 (PO route-exit requirement, 15:29) — the in-flight invoke's abort. Fired ONLY when the review leaves the page
   * (unmount), never on a session change: a rapid repeat must let take A's already-accepted request finish and persist.
   * Aborting stops the browser waiting; it does not prove the server stopped, so settlement stays unknown.
   */
  abort: AbortController | null;
  clientAborted: boolean;
  /**
   * #1593 (Browser PM settlement-order controls on 889d7b21) — HOW THIS LIFECYCLE WAS RETIRED, decided once at the
   * review's teardown: `unmounted` when the person left the page, `superseded_session` when the review was replaced on
   * the same page. Every path that ends a lifecycle because nothing is mounted reads it, so a response or an error that
   * settles before the deferred tick ends with the same reason the tick would have chosen. Null while mounted.
   */
  retiredAs: 'unmounted' | 'superseded_session' | null;
}
const lifecycleStage = (
  lc: CoachingLifecycle, stage: CoachingLifecycleStage, extra: { endReason?: CoachingLifecycleEndReason; parseValid?: boolean; renderTargetAttemptId?: string | null } = {},
): void => trackAiCoachingLifecycle({
  stage, requestId: lc.requestId, attemptId: lc.attemptId, clientAttempt: lc.clientAttempt, origin: lc.origin,
  elapsedMs: performance.now() - lc.startedAt, product: lc.product, ...extra,
  ...(stage === 'ended' && extra.endReason === 'unmounted' ? { clientAborted: lc.clientAborted } : {}),
});
/** Exactly one terminal record per lifecycle, however many paths reach the end. */
const endLifecycle = (lc: CoachingLifecycle | null, reason: CoachingLifecycleEndReason): void => {
  if (!lc || lc.ended) return;
  lc.ended = true;
  if (lc.watchdog) { clearTimeout(lc.watchdog); lc.watchdog = null; }
  lifecycleStage(lc, 'ended', { endReason: reason });
};

const AISuggestions: React.FC<AISuggestionsProps> = ({
  transcript = '', canReview, savedSessionReady, onReviewShown, onReviewUnavailable, firstPartOnly = false, sessionId, initialSuggestions, retryBackoffMs = AI_REVIEW_AUTO_RETRY_BACKOFF_MS,
  sessionLabel, product, blockedReason, takeMeaning,
}) => {
  const activeSessionRef = useRef(sessionId);
  const requestGenerationRef = useRef(0);
  if (activeSessionRef.current !== sessionId) {
    activeSessionRef.current = sessionId;
    requestGenerationRef.current += 1;
  }
  const [view, setView] = useState(() => ({
    sessionId,
    suggestions: parseAISuggestions(initialSuggestions, product),
    isLoading: false,
    error: null as string | null,
    /** #1473 — a recoverable failure is showing and ONE automatic retry is scheduled; no attempt is in flight. */
    retrying: false,
  }));
  /** #1258 D3: the closed reason behind the failure on screen, so a terminal reason renders without Try again. */
  const [failureReasonFor, setFailureReasonFor] = useState<{ sessionId: string; reason: PracticeLoopReviewFailureReason } | null>(null);
  const [verifySavedFor, setVerifySavedFor] = useState<string | null>(null);
  const savedCheckRef = useRef<{ take: string; generation: number; source: CoachingLifecycle | null; pending: boolean } | null>(null);

  // A route change can reuse this component instance. Render the new session's persisted value
  // immediately and invalidate every request captured for the previous session.
  const currentView = view.sessionId === sessionId
    ? view
    : { sessionId, suggestions: parseAISuggestions(initialSuggestions, product), isLoading: false, error: null, retrying: false };
  const { suggestions, isLoading, error, retrying } = currentView;
  // An observer callback may already be queued when its effect disconnects. Its captured review must
  // still be the mounted card's current value before it can report visibility or displayed ownership.
  const visibleReviewRef = useRef({ sessionId, suggestions });
  visibleReviewRef.current = { sessionId, suggestions };
  const reviewReady = Boolean(sessionId && (canReview ?? Boolean(transcript.trim())));
  // #1835 — the owner's own practice privacy choice. Until it is read nothing is requested (the band stays "on its way");
  // once read, a choice that does not allow coaching shows the S4/S5 band and never requests. A review already saved for
  // this session (`initialSuggestions`) is still shown: turning coaching off stops future use, it does not hide the past.
  const privacy = usePracticePrivacyStore();
  const privacySettled = privacy.status !== 'loading';
  const coachingOn = coachingAllowed(privacy);
  const coachingOff = privacySettled && !coachingOn;
  const saveOn = transcriptSaveAllowed(privacy);
  // A request this component made whose answer arrived after coaching was turned off (or the choice changed): not shown.
  const [revokedFor, setRevokedFor] = useState<string | null>(null);
  const reviewCardRef = useRef<HTMLDivElement>(null);
  const renderedReceiptRef = useRef<string | null>(null);
  /** #1593 — the request lifecycle in flight, and the one whose review is the one on screen (for ready/rendered). */
  const lifecycleRef = useRef<CoachingLifecycle | null>(null);
  const shownLifecycleRef = useRef<{ sessionId: string; lifecycle: CoachingLifecycle } | null>(null);

  /**
   * #1258 G20 — "From this session", read from what the session SAVED (the same reader Analytics uses), once the
   * review is showing. A read only: it never requests coaching. Keyed on the session so a superseded session's
   * evidence can never appear under the current one.
   */
  const [evidenceFor, setEvidenceFor] = useState<{ sessionId: string; lines: string[]; nextAction: SavedNextAction | null; openMic: { onTrack: boolean } | null } | null>(null);
  const hasSuggestions = Boolean(suggestions);
  // R3 #2176 (#2187 review): the saved read also carries the take's one saved next action, which never depends on an AI
  // answer, so it runs once the saved session is reviewable (coaching off included), not only after a review arrives, and
  // once the take is saved even when its transcript was not (#2187 Codex P2: the action never needed the transcript).
  const savedReadable = Boolean(sessionId && (hasSuggestions || reviewReady || savedSessionReady));
  useEffect(() => {
    if (!sessionId || !savedReadable) return;
    let active = true;
    void loadSavedSessionReview(sessionId).then((saved) => {
      // R3 #2176: the take's ONE saved next action, carried only when the loader proved the row is this take's.
      if (active) setEvidenceFor({ sessionId, lines: saved.neutralEvidence ?? saved.evidence, nextAction: saved.loadedSessionId === sessionId ? saved.nextAction ?? null : null,
        openMic: saved.loadedSessionId === sessionId ? saved.openMic ?? null : null });
    });
    return () => { active = false; };
  }, [sessionId, savedReadable]);
  const savedLines = evidenceFor && evidenceFor.sessionId === sessionId ? evidenceFor.lines : [];
  // Item 7: a Focus take's points are judged by one result, the meaning check that finished here for exactly this take. The
  // saved rows never stand in for it here: this page may have checked the words it shows again, so it reads only its own check.
  const focusReview = product === 'focus_points' && takeMeaning?.evaluation && takeMeaning.evaluation.sessionId === sessionId
    ? focusMeaningReview(takeMeaning.evaluation) : null;
  const evidence = focusReview ? [...focusReview.evidence, ...savedLines.filter((line) => line !== FOCUS_MEANING_UNVERIFIED)] : savedLines;
  const nextAction = product === 'focus_points' ? focusReview?.action ?? null
    : evidenceFor && evidenceFor.sessionId === sessionId ? evidenceFor.nextAction : null;
  const savedNextAction = sessionId && nextAction ? { sessionId, action: nextAction } : null;
  // PO 2027-01-02: only a saved row that proves this is this Open Mic take lets its own AI tip stand in for a measured step.
  const openMic = sessionId && product !== 'focus_points' && evidenceFor?.sessionId === sessionId && evidenceFor.openMic
    ? { sessionId, ...evidenceFor.openMic } : null;
  // #2187: until THIS take's saved read settles, whether it has a saved action is unknown, so the AI's own step waits too.
  const nextActionPending = Boolean(sessionId) && !(evidenceFor && evidenceFor.sessionId === sessionId);

  useEffect(() => {
    setView({
      sessionId,
      suggestions: parseAISuggestions(initialSuggestions, product),
      isLoading: false,
      error: null,
      retrying: false,
    });
  }, [sessionId, initialSuggestions, product]);

  /**
   * #1422 Codex P1 `3994409733` (PM RETURN `5642224586`, option (b)) — THE RECEIPT IS EMITTED WHERE THE
   * REVIEW IS OWNED.
   *
   * `SessionOverhaulView` used to emit the Open Mic generated-review receipt and mark
   * `practice_loop_ready` / `review_rendered` as soon as the after-state settled, reading a prop
   * (`aiSuggestions`) that production leaves undefined — `SessionPage` passes `undefined` and the real
   * result lives here. So every completion published a zero-takeaway `no_suggestions` receipt and marked
   * both completion stages BEFORE generation finished, and even when it failed: release evidence claiming
   * a state the user never reached.
   *
   * This component owns the validated result and the rendered card, so it owns the claim. The guard below
   * is the whole contract:
   *
   *   - `suggestions` is non-null only for a result that passed `parseAISuggestions` — exactly one
   *     `what_worked` and one `what_to_try_next`, both non-blank. Loading, empty, invalid and failed
   *     requests leave it null, so none of them reaches this line.
   *   - `suggestions` is read from `currentView`, which is discarded when `sessionId` changes, so a
   *     superseded session cannot publish for the current one.
   *   - the card must intersect the viewport before the rendered receipt or `review_rendered` is published.
   *     A result below the fold is available — `practice_loop_ready` is marked by its own effect below — but
   *     it is not rendered to the user yet.
   *   - `renderedReceiptRef` keys on the session, so a visible valid review publishes exactly once per
   *     session however often the screen re-renders or the observer fires.
   *
   * Content-free, as before: two counts, booleans and closed enums. No session id, no prose, no provider
   * error text.
   */
  useEffect(() => {
    if (!sessionId || !suggestions || renderedReceiptRef.current === sessionId) return;
    const card = reviewCardRef.current;
    if (!card) return;

    let observer: IntersectionObserver | null = null;
    const publishVisibleReview = () => {
      if (!mountedRef.current || activeSessionRef.current !== sessionId || reviewCardRef.current !== card
        || !card.isConnected || visibleReviewRef.current.sessionId !== sessionId
        || visibleReviewRef.current.suggestions !== suggestions || renderedReceiptRef.current === sessionId) return;
      renderedReceiptRef.current = sessionId;
      trackPracticeLoopReviewRendered();
      noteCoachingShown(sessionId);
      const shown = shownLifecycleRef.current;
      if (shown && shown.sessionId === sessionId && shown.lifecycle.sessionId === sessionId) {
        // The visible card and this lifecycle name the same saved session, checked at the callback,
        // not inferred from ambient attempt. A remains readable while accepted Start B prepares.
        // The target is the take that SAVED the visible session (its frozen recording subject, published with the
        // session id), not the request's origin or the ambient attempt: a request made after B's Start was accepted
        // (a manual Try again) still shows A's review. Exported as that opaque attempt id only, never the session id.
        lifecycleStage(shown.lifecycle, 'rendered', { renderTargetAttemptId: savedTakeAttempt(sessionId) });
        endLifecycle(shown.lifecycle, 'completed');
      }
      emitPracticeLoop({
        // The validated card has intersected the viewport. This is the only phase that can claim that.
        phase: 'rendered',
        reviewSurface: 'coaching_verdict',
        // The contract is exactly one of each, and `parseAISuggestions` has already refused anything else.
        whatWentWellCount: 1,
        whatToImproveCount: 1,
        suggestionsPresent: true,
        whatWentWellSource: 'generated',
        whatToImproveSource: 'generated',
        rendered: true,
        // Unchanged from the previous emitter's observed value: it computed `Boolean(onRetryPoints || onNewSet)`
        // and `SessionPage` passes both unconditionally (`:735`, `:744`), so this was always true. The Open Mic
        // next action is the verdict card's own always-rendered `Practice this again` control.
        nextActionPersisted: true,
        suppressionReason: 'none',
      });
      // #1259 F16 — rendering may not be claimed for a review the user has not reached. Readiness is marked
      // separately below, when the validated review becomes available.
      markCompletionStage('review_rendered');
      observer?.disconnect();
    };

    if (typeof IntersectionObserver === 'undefined') {
      const rect = card.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) publishVisibleReview();
      return;
    }

    observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.target === card && entry.isIntersecting && entry.intersectionRatio > 0)) {
        publishVisibleReview();
      }
    }, { threshold: 0.01 });
    observer.observe(card);
    return () => observer?.disconnect();
  }, [sessionId, suggestions]);

  /**
   * #1466 Codex P1 (PM RETURN) — READINESS IS NOT RENDERING.
   *
   * `practice_loop_ready` rode inside the intersection callback, so a valid review that arrived below the fold
   * was not "ready" until the user scrolled to it — the scroll time was charged to generation, and the render
   * interval (`practice_loop_ready` → `review_rendered`) collapsed to zero. The completion chain exists to keep
   * those two latencies apart. A validated 1+1 review is ready the moment `suggestions` holds it; only the
   * rendered receipt and `review_rendered` wait for the user to see it. Same guard as the receipt: loading,
   * empty, invalid, failed and superseded states leave `suggestions` null and never reach this line.
   */
  const readyMarkedRef = useRef<string | null>(null);
  useEffect(() => { if (sessionId && suggestions) onReviewShown?.(sessionId); }, [sessionId, suggestions, onReviewShown]);

  useEffect(() => {
    if (!sessionId || !suggestions || readyMarkedRef.current === sessionId) return;
    readyMarkedRef.current = sessionId;
    markCompletionStage('practice_loop_ready');
    const shown = shownLifecycleRef.current;
    if (shown && shown.sessionId === sessionId) lifecycleStage(shown.lifecycle, 'ready');
  }, [sessionId, suggestions]);

  // #1466 — no forced scroll. The review is visible because `SessionOverhaulView` places it first, above the
  // session shell, in every state. Scrolling to it only ever helped the success case and could push the
  // page's saved confirmation out of view.

  // #1416 P2-4 — THE FIRST REQUEST FIRES ITSELF.
  //
  // PO ruling: a click is friction and no contract requires one. `LegalPage` conditions provider
  // processing on a coaching feature being USED, not on a press, and the Gemini line beside the
  // button is a disclosure rather than a consent gate.
  //
  // Gated on `reviewReady`, which is P2-2's authority — retained/finalized transcript truth, not
  // render readiness. That composition is the whole point: an auto-fire on render would send the
  // doomed request P2-2 forbids, automatically, with no click left to stop it. Automating a request
  // that was already wrong makes it worse, not faster.
  //
  // Scoped by `sessionId` exactly as the rendered receipt below already is, so re-renders cannot
  // fire a second time. Nothing re-fires after a failure either — that is what the button is for
  // now, and a self-retrying request against a failing provider is a loop the user cannot escape.
  const autoRequestedRef = useRef<string | null>(null);

  /** #1473 — the single scheduled automatic retry, so leaving the page or starting a new lifecycle can cancel it. */
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * #1486 Codex P1 — LEAVING IS A MOUNT FACT, NOT A GENERATION BUMP.
   *
   * This cleanup used to do `requestGenerationRef.current += 1`, and that is wrong under the `StrictMode`
   * wrapper `main.tsx` applies in development and test builds. StrictMode replays effects as
   * setup -> cleanup -> setup, so the cleanup ran immediately after the first mount. The bump marked the
   * one automatic request stale, while `autoRequestedRef` still recorded the session — so the replayed
   * setup returned early instead of starting a replacement, and the successful response was discarded
   * against a generation that no longer matched. The review card stayed empty for every developer and
   * every test that renders this component the way the app does.
   *
   * A mounted flag is the honest expression of what the guard actually needs to know. StrictMode's replay
   * sets it back to true, so the in-flight request survives a replay it was never meant to be cancelled by.
   * A real unmount leaves it false forever, which is what #1473 wanted: nothing fires, reports or renders
   * after the user has moved on. Session transitions keep invalidating by generation, above, where a
   * transition genuinely is a new lifecycle.
   */
  const mountedRef = useRef(true);
  // #1593 — the page this review was mounted on. Only leaving it is a route exit (see the unmount effect below).
  const mountedPathRef = useRef(typeof window === 'undefined' ? '' : window.location.pathname);
  useEffect(() => {
    mountedRef.current = true;
    // StrictMode's replay mounts again: a teardown classification from the replayed cleanup no longer applies.
    if (lifecycleRef.current) lifecycleRef.current.retiredAs = null;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  /**
   * #1593 — THE LIFECYCLE ENDS WHEN THE USER LEAVES IT, not when a late answer happens to arrive. On a session change or
   * an unmount the in-flight request is closed at once (`superseded_session` / `unmounted` — a local abandonment, not a
   * network abort). Deferred one tick and re-checked, so StrictMode's setup → cleanup → setup replay (same session,
   * mounted again) never reports a false end.
   */
  /*
   * WHAT A ROUTE EXIT CANCELS, stated exactly (Sam, #1657 review): only the CURRENT lifecycle's live invoke is aborted —
   * including one the watchdog already reported as `timeout`. A request superseded earlier by a session change (a rapid
   * repeat) is deliberately NOT aborted: the PO allows accepted work to settle, and its lifecycle already ended
   * `superseded_*` with no abort claim. `client_aborted` is reported only on the `unmounted` end of a request whose wait
   * was actually aborted; nothing ever claims the server stopped.
   */
  useEffect(() => () => {
    const lc = lifecycleRef.current;
    if (!lc) return;
    // #1593 (Sam RETURN on 7b76c257, Browser PM counterexamples): the route is read HERE, at the teardown boundary, not at
    // the deferred tick. Sampling it later could not preserve event order: an exit followed by an immediate return looked
    // like an in-page unmount (the live request was never aborted), and a Practice-again unmount followed by an immediate
    // exit looked like a route exit (the superseded take was aborted). Whatever happens to the URL after this teardown
    // belongs to the next lifecycle, not this one.
    const leftRoute = typeof window === 'undefined' || window.location.pathname !== mountedPathRef.current;
    // The mount effect's cleanup ran first, so an unmount reads `mountedRef` false here; a session change leaves it true.
    if (!mountedRef.current) lc.retiredAs = leftRoute ? 'unmounted' : 'superseded_session';
    setTimeout(() => {
      // #1593 (live RWT case 1, run 39166041750): an UNMOUNT is not a route exit. Practice again replaces the after-state
      // review with the recording state on the SAME page, which unmounts this component — and aborting there cancelled the
      // interrupted take's accepted request (Edge `request_cancelled`, its coaching never persisted), the opposite of the PO
      // rule. Only leaving the page this review was mounted on aborts. Any teardown that keeps the person on that page —
      // Practice again, or a loading/error/profile boundary re-rendering it — ends this lifecycle `superseded_session`
      // without an abort: the accepted request may settle (the PO's superseded-A policy), and its late answer is discarded
      // here because nothing is mounted to show it.
      if (!mountedRef.current && !leftRoute) {
        endLifecycle(lc, 'superseded_session');
      } else if (!mountedRef.current) {
        // Route exit: cancel the browser's wait for this request (supported abort propagation). Nothing new starts:
        // the retry timer was cleared by the mount cleanup, and `isCurrentRequest` is false from here on.
        // Codex r4307758219: the ABORT is not gated on `ended` — a request the watchdog already reported as `timeout` is
        // still hung and must still be cancelled. Only the terminal telemetry is once-only (endLifecycle is idempotent).
        if (lc.abort && !lc.abort.signal.aborted) { lc.clientAborted = true; lc.abort.abort(); }
        endLifecycle(lc, 'unmounted');
      } else if (activeSessionRef.current !== lc.sessionId) endLifecycle(lc, 'superseded_session');
    }, 0);
  }, [sessionId]);

  const showAmbiguousReview = useCallback((takeId: string) => {
    setView({ sessionId: takeId, suggestions: null, isLoading: false, error: AMBIGUOUS_REVIEW_MESSAGE, retrying: false });
    setFailureReasonFor({ sessionId: takeId, reason: 'unavailable' });
    setVerifySavedFor(takeId);
  }, []);

  const showKnownRefusal = useCallback((take: string, refusal: SafeSuggestionError) => {
    setVerifySavedFor(null);
    setFailureReasonFor({ sessionId: take, reason: refusal.reason });
    setView({ sessionId: take, suggestions: null, isLoading: false, error: refusal.message, retrying: false });
  }, []);

  const checkSavedReview = useCallback(async () => {
    if (!reviewReady || !sessionId || (savedCheckRef.current?.pending && savedCheckRef.current.generation === requestGenerationRef.current)) return;
    const consent = captureCoachingConsent();
    if (!consent) return;
    const take = sessionId;
    const key = pendingKey(consent.ownerId, take);
    const refusal = rememberedCoachingRefusal(readCoachingMarker(key));
    if (refusal) { showKnownRefusal(take, refusal); return; }
    const generation = ++requestGenerationRef.current;
    const check = { take, generation, source: lifecycleRef.current, pending: true };
    savedCheckRef.current = check;
    const current = () => mountedRef.current && activeSessionRef.current === take && requestGenerationRef.current === generation
      && usePracticePrivacyStore.getState().ownerId === consent.ownerId;
    setView({ sessionId: take, suggestions: null, isLoading: true, error: null, retrying: false });
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // This authenticated RLS read selects only the bound take id and its saved review. Absence cannot prove
      // the earlier generation or quota operation did not start; this path never calls the generation endpoint.
      const read = getSupabaseClient().from('sessions').select('id, ai_suggestions')
        .eq('id', take).abortSignal(abort.signal).maybeSingle();
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => { resolve(null); abort.abort(); }, SAVED_REVIEW_CHECK_TIMEOUT_MS);
      });
      const reply = await Promise.race([read, deadline]);
      if (!current()) return;
      if (!coachingConsentStillHolds(consent)) {
        setView({ sessionId: take, suggestions: null, isLoading: false, error: null, retrying: false });
        setRevokedFor(take);
        return;
      }
      const saved = reply && !reply.error && reply.data?.id === take ? parseAISuggestions(reply.data.ai_suggestions, product) : null;
      if (!saved) {
        const known = rememberedCoachingRefusal(readCoachingMarker(key));
        if (known) showKnownRefusal(take, known);
        else showAmbiguousReview(take);
        return;
      }
      writeCoachingMarker(key, null);
      setView({ sessionId: take, suggestions: saved, isLoading: false, error: null, retrying: false });
      setVerifySavedFor(null);
      setFailureReasonFor(null);
    } catch {
      if (current()) {
        if (coachingConsentStillHolds(consent)) {
          const known = rememberedCoachingRefusal(readCoachingMarker(key));
          if (known) showKnownRefusal(take, known);
          else showAmbiguousReview(take);
        } else {
          setView({ sessionId: take, suggestions: null, isLoading: false, error: null, retrying: false });
          setRevokedFor(take);
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (savedCheckRef.current === check) check.pending = false;
    }
  }, [reviewReady, sessionId, product, showAmbiguousReview, showKnownRefusal]);

  const fetchSuggestions = useCallback(async (explicitRetry = false) => {
    if (!reviewReady || !sessionId) return;
    // #1835 — no fresh request unless THIS owner's recorded choice allows coaching now. The token is checked again before
    // every attempt and before a result is shown, so a turn-off while the request runs drops its answer.
    const consent = captureCoachingConsent();
    if (!consent) return;
    const requestSessionId = sessionId;
    const key = pendingKey(consent.ownerId, requestSessionId);
    const marker = readCoachingMarker(key);
    const refusal = rememberedCoachingRefusal(marker);
    if (refusal && (!explicitRetry || NO_MANUAL_RETRY_REASONS.has(refusal.reason))) {
      showKnownRefusal(requestSessionId, refusal);
      return;
    }
    if (marker !== null && !refusal) { showAmbiguousReview(requestSessionId); return; }
    setVerifySavedFor(null);
    setRevokedFor(null);
    const requestGeneration = requestGenerationRef.current + 1;
    requestGenerationRef.current = requestGeneration;
    if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
    const isCurrentRequest = () =>
      mountedRef.current
      && activeSessionRef.current === requestSessionId
      && requestGenerationRef.current === requestGeneration
      && usePracticePrivacyStore.getState().ownerId === consent.ownerId;

    const diagnosticRequestId = createCoachingDiagnosticId();
    if (diagnosticRequestId) rememberCoachingDiagnostic(requestSessionId, diagnosticRequestId);

    trackPracticeLoopReviewRequested();
    // #1593 — a newer request replaces any lifecycle still open: a cancelled scheduled retry, another session, or a
    // replaced request for this one. Then this request's origin is captured once, here, at its start.
    const previous = lifecycleRef.current;
    if (previous && !previous.ended) {
      endLifecycle(previous, previous.sessionId !== requestSessionId ? 'superseded_session'
        : previous.waitingRetry ? 'retry_cancelled' : 'superseded_request');
    }
    const lifecycle: CoachingLifecycle = {
      requestId: diagnosticRequestId, attemptId: null, clientAttempt: null, origin: snapshotCoachingOrigin(),
      startedAt: performance.now(), sessionId: requestSessionId, product: product ?? 'unknown',
      ended: false, waitingRetry: false, watchdog: null, abort: null, clientAborted: false, retiredAs: null,
    };
    lifecycleRef.current = lifecycle;
    const notCurrentReason = (): CoachingLifecycleEndReason => (!mountedRef.current ? (lifecycle.retiredAs ?? 'unmounted')
      : activeSessionRef.current !== requestSessionId ? 'superseded_session' : 'superseded_request');

    /**
     * #1473 — ONE BOUNDED LIFECYCLE PER REQUEST (the automatic first request, or one manual press).
     *
     * There are two automatic re-entries, both before any generation or quota admission: an explicit 425 (a bounded wait), and
     * one retry of an account check that gave no answer (accountCheckRefusedBeforeSending). That retry shares the first ask's
     * deadline, so the two together never outlast one request. An answer with unknown delivery is not a new generation
     * opportunity. Every visible outcome belongs to this exact session and request generation.
     */
    let pendingWaits = 0;
    let attempt = 1;
    let deadline = 0;
    for (;;) {
      const diagnosticAttemptId = createCoachingDiagnosticId();
      const attemptStartedAt = performance.now();
      if (attempt === 1) deadline = attemptStartedAt + COACHING_LIFECYCLE_TIMEOUT_MS;
      lifecycle.attemptId = diagnosticAttemptId;
      lifecycle.clientAttempt = attempt;
      lifecycle.waitingRetry = false;
      // A route exit before this attempt starts sends nothing new.
      if (!mountedRef.current) { endLifecycle(lifecycle, lifecycle.retiredAs ?? 'unmounted'); return; }
      // #1835 — a turn-off (or another owner) before this attempt starts sends nothing new.
      if (!coachingConsentStillHolds(consent)) {
        endLifecycle(lifecycle, 'superseded_request');
        if (isCurrentRequest()) {
          setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: false });
          setRevokedFor(requestSessionId);
        }
        return;
      }
      lifecycle.abort = typeof AbortController === 'undefined' ? null : new AbortController();
      lifecycleStage(lifecycle, 'requested');
      // The browser may reload or leave before learning what the Edge accepted. Keep this take blocked in
      // this tab until a known response (or an exact persisted review) proves how to proceed.
      const pendingAttempt = `pending:${diagnosticAttemptId ?? `${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`}`;
      writeCoachingMarker(key, pendingAttempt);
      let timedOut = false;
      // A read-only check cannot supersede the invocation's final decision. A newer invocation,
      // another take/owner, expired consent, or a completed saved-review read can.
      const lateDecisionShows = () => {
        const check = savedCheckRef.current;
        const onlyReadIntervened = check?.source === lifecycle && check.take === requestSessionId
          && check.generation === requestGenerationRef.current;
        return (isCurrentRequest() || onlyReadIntervened) && mountedRef.current
          && activeSessionRef.current === requestSessionId && coachingConsentStillHolds(consent);
      };
      if (lifecycle.watchdog) clearTimeout(lifecycle.watchdog);
      lifecycle.watchdog = setTimeout(() => {
        timedOut = true;
        endLifecycle(lifecycle, 'timeout');
        // Do not abort accepted work just because the user needs an honest, actionable UI deadline.
        if (!isCurrentRequest()) return;
        if (coachingConsentStillHolds(consent)) showAmbiguousReview(requestSessionId);
        else {
          setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: false });
          setRevokedFor(requestSessionId);
        }
      }, deadline - attemptStartedAt);
      let serverDiagnostic: Record<string, unknown> | null = null;
      setView({ sessionId: requestSessionId, suggestions: null, isLoading: true, error: null, retrying: false });
      setFailureReasonFor(null);
      let failure: SafeSuggestionError;
      let invoked = false;
      try {
        const supabase = getSupabaseClient();
        if (!supabase) throw new Error("Supabase client not available");
        invoked = true;
        const { data, error: invokeError } = await supabase.functions.invoke('get-ai-suggestions', {
          ...(lifecycle.abort ? { signal: lifecycle.abort.signal } : {}),
          // The edge function loads transcript and measurements from this authenticated saved session.
          // Never send caller-owned evidence that could be swapped between session ids.
          // #1538 Codex P1 r4118176188: `accepted_coaching_versions` is the closed capability that tells the server this
          // client reads Focus provenance. Without it (a tab on an older bundle) the server answers a v1-labelled copy.
          body: {
            sessionId: requestSessionId,
            ...(product ? { product } : {}),
            accepted_coaching_versions: ACCEPTED_COACHING_VERSIONS,
            ...(diagnosticRequestId ? { diagnostic_request_id: diagnosticRequestId } : {}),
            ...(diagnosticAttemptId ? { diagnostic_attempt_id: diagnosticAttemptId } : {}),
            client_attempt: attempt,
            ...(typeof window !== 'undefined' && typeof window.__APP_RUNTIME_CONFIG__?.release === 'string'
              ? { client_release_id: window.__APP_RUNTIME_CONFIG__.release } : {}),
          },
        });

        lifecycle.abort = null; // settled: nothing is in flight any more, so a later route exit aborts nothing
        // Sam (#1657 review): a response is RECEIVED only when one arrived. An HTTP error response (FunctionsHttpError /
        // FunctionsRelayError) is a received response; a FunctionsFetchError means the browser got no response at all.
        // Same definition the failure copy uses: a transport failure with no HTTP status reached no verdict at all.
        const noResponse = Boolean(invokeError) && isTransportFailure(invokeError) && errorStatus(invokeError) === null;
        lifecycleStage(lifecycle, noResponse ? 'transport_failed' : 'response_received');
        serverDiagnostic = await readServerDiagnostic(data);
        if (timedOut && !invokeError) {
          // CR-5: the answer was only late. It is saved, so show it on its own take. The timeout stays this request's one end.
          const lateReview = data?.error ? null : parseAISuggestions(data?.suggestions, product);
          if (lateReview && settleCoachingMarker(key, pendingAttempt, null) && lateDecisionShows()) {
            ++requestGenerationRef.current; // Discard an in-flight read's older 'not found' answer.
            setVerifySavedFor(null);
            setFailureReasonFor(null);
            setView({ sessionId: requestSessionId, suggestions: lateReview, isLoading: false, error: null, retrying: false });
          }
          return;
        }
        if (lifecycle.watchdog) { clearTimeout(lifecycle.watchdog); lifecycle.watchdog = null; }
        if (invokeError) {
          throw invokeError;
        }

        const persistedSuggestions = data?.error ? null : parseAISuggestions(data?.suggestions, product);
        if (persistedSuggestions) settleCoachingMarker(key, pendingAttempt, null);
        lifecycleStage(lifecycle, 'response_parsed', { parseValid: Boolean(persistedSuggestions) });
        // #1835 — a late answer after a turn-off (or a re-recorded choice, or another owner) is dropped, not shown.
        if (persistedSuggestions && !coachingConsentStillHolds(consent)) {
          trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
            requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
            outcome: 'superseded', reason: 'unavailable', totalMs: performance.now() - attemptStartedAt, product,
          }));
          endLifecycle(lifecycle, isCurrentRequest() ? 'superseded_request' : notCurrentReason());
          if (isCurrentRequest()) {
            setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: false });
            setRevokedFor(requestSessionId);
          }
          return;
        }
        if (persistedSuggestions) {
          trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
            requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
            outcome: isCurrentRequest() ? 'success' : 'superseded', reason: isCurrentRequest() ? 'none' : 'unavailable',
            totalMs: performance.now() - attemptStartedAt, product,
          }));
          if (isCurrentRequest()) {
            // Success from this endpoint means the exact result was persisted and read back server-side.
            trackPracticeLoopReviewCompleted();
            trackPracticeLoopReviewPersisted();
            lifecycleStage(lifecycle, 'persisted');
            // Ready and rendered are claimed only for THIS request's review, under its own ids and origin.
            shownLifecycleRef.current = { sessionId: requestSessionId, lifecycle };
            setView({ sessionId: requestSessionId, suggestions: persistedSuggestions, isLoading: false, error: null, retrying: false });
          } else {
            endLifecycle(lifecycle, notCurrentReason());
          }
          return;
        }
        failure = { reason: 'invalid_response', message: UNAVAILABLE_MESSAGE };
      } catch (err: unknown) {
        lifecycle.abort = null;
        const [diagnostic, closedFailure] = await Promise.all([readServerDiagnostic(err), readClosedFailure(err)]);
        serverDiagnostic = diagnostic;
        if (lifecycle.watchdog) { clearTimeout(lifecycle.watchdog); lifecycle.watchdog = null; }
        const status = errorStatus(err);
        const knownPreProviderWait = status === 425 && serverDiagnostic?.status === 425
          && (serverDiagnostic.reason === 'focus_results_pending' || serverDiagnostic.reason === 'coaching_model_pending');
        const trustedEdgeFailure = status !== null && serverDiagnostic?.status === status
          && ((typeof serverDiagnostic.reason === 'string' && EDGE_TERMINAL_REVIEW_REASONS.has(serverDiagnostic.reason))
            || quotaCheckFailedBeforeSending(serverDiagnostic)
            || (status === 503 && closedFailure.code === CONSENT_UNAVAILABLE_CODE));
        // A missing or untrusted response may arrive after the server accepted the request. A proxy status
        // alone is not an authoritative refusal. A local failure before invocation did not send anything.
        const noVerdict = invoked && (status === null || status === 408 || status === 504
          || (err as { name?: unknown } | null)?.name === 'FunctionsRelayError'
          || (status === 425 && !knownPreProviderWait) || (status >= 500 && !trustedEdgeFailure));
        const definitiveRefusal = !invoked || status === 401 || status === 403 || status === 404
          || status === 409 || status === 429 || trustedEdgeFailure || knownPreProviderWait;
        if (timedOut) {
          // A relay failure or missing verdict cannot prove what the original invocation did.
          if (!noVerdict && definitiveRefusal) {
            const finalFailure = getSafeAiSuggestionError(err, closedFailure.code, closedFailure.coachingMessage);
            // Settle this take's exact request even if its old card unmounted. The next mount
            // shows the known refusal rather than automatically sending another generation.
            const settled = settleCoachingMarker(key, pendingAttempt, serializeCoachingRefusal(finalFailure.reason));
            if (settled && lateDecisionShows()) {
              ++requestGenerationRef.current; // Discard an in-flight read's older 'not found' answer.
              showKnownRefusal(requestSessionId, finalFailure);
              if (status === 403 && closedFailure.code === CONSENT_REQUIRED_CODE) void loadPracticePrivacy(consent.ownerId);
            }
          }
          return; // No automatic resend and no second terminal telemetry result.
        }
        if (noVerdict) {
          const reason = status === null ? 'network' : 'unavailable';
          trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
            requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
            outcome: isCurrentRequest() ? (status === null ? 'network_failure' : 'failure') : 'superseded', reason,
            totalMs: performance.now() - attemptStartedAt, product,
          }));
          endLifecycle(lifecycle, isCurrentRequest() ? 'failed' : notCurrentReason());
          if (isCurrentRequest()) {
            if (coachingConsentStillHolds(consent)) {
              trackPracticeLoopReviewFailed(reason);
              showAmbiguousReview(requestSessionId);
            } else {
              setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: false });
              setRevokedFor(requestSessionId);
            }
          }
          return;
        }
        // Focus results or model readiness can be briefly pending before any quota or provider call.
        // Only the still-current card can continue its bounded wait. For a replaced card, remember
        // that this attempt never started generation so an explicit retry can be offered.
        const retryRefusal = attempt === 1 && accountCheckRefusedBeforeSending(status, serverDiagnostic);
        const waitAgain = knownPreProviderWait && pendingWaits < FOCUS_RESULTS_PENDING_WAITS;
        // A wait of the first ask starts its own deadline, as before. The retry, and anything after it, has only what is left.
        const ownDeadline = waitAgain && attempt === 1;
        if ((retryRefusal || waitAgain) && (ownDeadline || performance.now() + retryBackoffMs < deadline)) {
          if (!isCurrentRequest()) {
            settleCoachingMarker(key, pendingAttempt, serializeCoachingRefusal('unavailable'));
            endLifecycle(lifecycle, notCurrentReason());
            return;
          }
          settleCoachingMarker(key, pendingAttempt, null);
          trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
            requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
            outcome: 'retrying', reason: typeof serverDiagnostic?.reason === 'string' ? serverDiagnostic.reason : 'unavailable',
            totalMs: performance.now() - attemptStartedAt, product,
          }));
          if (waitAgain) pendingWaits += 1;
          lifecycle.waitingRetry = true;
          setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: true });
          const proceed = await new Promise<boolean>((resolve) => {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              resolve(isCurrentRequest());
            }, retryBackoffMs);
          });
          if (!proceed) { endLifecycle(lifecycle, notCurrentReason()); return; }
          // A sleeping tab can stretch the pause past the deadline: then nothing more is sent, and the refusal is shown.
          if (ownDeadline || performance.now() < deadline) {
            if (retryRefusal) attempt = 2;
            continue;
          }
          lifecycle.waitingRetry = false;
        }
        logger.error({ err }, "Error fetching AI suggestions:");
        failure = getSafeAiSuggestionError(err, closedFailure.code, closedFailure.coachingMessage);
        if (isCurrentRequest()) settleCoachingMarker(key, pendingAttempt, null);
        else if (definitiveRefusal) {
          // A remounted card cannot see this invocation's state. Carry only its exact refusal
          // forward so a read-only check can offer an explicit retry without automatically resending.
          settleCoachingMarker(key, pendingAttempt, serializeCoachingRefusal(failure.reason));
        }
        // Decoding can outlive this request or account. Only the current request's still-current
        // consent may trigger a refresh; loadPracticePrivacy also switches owners for AuthProvider.
        if (closedFailure.code === CONSENT_REQUIRED_CODE && errorStatus(err) === 403
          && isCurrentRequest() && coachingConsentStillHolds(consent)) {
          void loadPracticePrivacy(consent.ownerId);
        }
      }

      if (!isCurrentRequest()) {
        trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
          requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
          outcome: 'superseded', reason: 'unavailable', totalMs: performance.now() - attemptStartedAt, product,
        }));
        endLifecycle(lifecycle, notCurrentReason());
        return;
      }

      trackAiCoachingDiagnostic(diagnosticEvent(serverDiagnostic, {
        requestId: diagnosticRequestId, attemptId: diagnosticAttemptId, clientAttempt: attempt,
        outcome: 'failure', reason: failure.reason, totalMs: performance.now() - attemptStartedAt, product,
      }));

      trackPracticeLoopReviewFailed(failure.reason);
      endLifecycle(lifecycle, failure.reason === 'invalid_response' ? 'invalid_response' : 'failed');
      if (failure.reason === 'invalid_response') {
        // The endpoint may already have persisted a review even though the client cannot decode the reply.
        if (coachingConsentStillHolds(consent)) showAmbiguousReview(requestSessionId);
        else {
          setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: null, retrying: false });
          setRevokedFor(requestSessionId);
        }
        return;
      }
      setView({ sessionId: requestSessionId, suggestions: null, isLoading: false, error: failure.message, retrying: false });
      setFailureReasonFor({ sessionId: requestSessionId, reason: failure.reason });
      return;
    }
  }, [reviewReady, sessionId, retryBackoffMs, product, showAmbiguousReview, showKnownRefusal]);

  useEffect(() => {
    if (!reviewReady || !sessionId) return;
    if (autoRequestedRef.current === sessionId) return;
    // A session that already carries a stored review needs no request at all.
    if (suggestions) { autoRequestedRef.current = sessionId; return; }
    if (isLoading || error) return;
    // #1835 — automatic coaching waits for this owner's choice to be read, and is paused when it does not allow coaching.
    // A take reviewed with coaching off is not requested later on its own if coaching is turned on afterwards.
    if (!privacySettled) return;
    autoRequestedRef.current = sessionId;
    if (!coachingOn) return;
    void fetchSuggestions();
  }, [reviewReady, sessionId, suggestions, isLoading, error, fetchSuggestions, privacySettled, coachingOn]);

  /**
   * #1422 — ONE SETTLED/UNSETTLED SIGNAL, published where the journey can read it.
   *
   * `loading` and `pending` are still in motion. `ready`, `error` and `blocked` are answers the user can act
   * on, including `error`: a malformed review response is a real outcome, and the card says so rather
   * than spinning. The E2E lane needs this because "the review settled honestly" and "the review is
   * still loading" are otherwise indistinguishable from outside, and the previous test worked around
   * that by asserting fabricated verdict prose that was always present.
   */
  // #1473 — a scheduled automatic retry is still in motion, so it reads as `loading` to the journey lane.
  // #1258 (RWT run 37514078995, F4) — "no review yet" is NOT a settled answer. The card used to publish `empty` while the
  // session was still saving (`!reviewReady`) and in the instant between review eligibility and the automatic request,
  // and the journey read that as terminal: it recorded "coaching did not render" ~20 ms before the request started and
  // navigated away, superseding a request that had in fact been made. Every settled lifecycle outcome ends in
  // `ready` or `error`, so anything else is `pending` (still coming) — or `blocked` when a stated reason means no review
  // can be requested for this take. `empty` is no longer published: no settled eligible outcome leaves the card empty.
  const shownStrength = !suggestions ? { text: '', source: undefined }
    : product === 'focus_points' ? strengthFor(focusReview, suggestions.what_worked) : { text: suggestions.what_worked, source: 'ai' as const };
  const reviewState = deriveReviewState({ isLoading, retrying, error: Boolean(error), hasSuggestions: Boolean(suggestions), reviewReady, blocked: Boolean(blockedReason) });

  /**
   * S-12 / S-14 — slot B's content, on the ink ground the shell owns. It carries no card chrome of its
   * own: a white card inside an ink band is the "everything blends" failure the palette change fixed.
   *
   * **The slot is built to grow (S-12b).** The verdict — one 24–26px observation with its consequence —
   * belongs ABOVE the coaching pair, and it does not exist yet: the persisted contract carries
   * `what_worked` and `what_to_try_next` and no verdict, no quotes and no offsets. So the verdict slot is
   * deliberately empty today and the pair is NOT the card's headline element. When the coaching contract
   * gains a verdict plus quote offsets, S-12 is a content addition here, not a re-layout.
   *
   * **The guard is verdict ⇒ quotes, not quotes ⇒ card** (Designer correction, 17 Sep). A synthesised
   * claim about someone's speech needs their words attached, so a verdict may never render without its
   * evidence. The shipped pair is a different kind of statement — qualitative, per-session, asserting no
   * pattern — so it needs no quote-level proof, and gating it behind quotes would delete working coaching
   * to satisfy a rule about something it is not. With no verdict, the guard is vacuously satisfied.
   *
   * **There is no dead end and no spinner where the verdict goes (S-14).** The old card showed
   * `Review unavailable` over an empty box with a Retry button, which made a recoverable network blip
   * look like a lost session. #1258 punch list D3: the on-device counts now live only in the THIS RUN card, so
   * this band states the review's own status in one line, with the chip as the only progress indicator.
   * `Practice again?` lives directly beneath this card and stays primary and enabled throughout: the loop runs
   * without the review.
   */
  /**
   * TWO failure shapes, because only one of them is still coming (#1422 / #1473).
   *
   * `inFlight` — a request is running, or a RECOVERABLE failure is showing with its one automatic retry
   * scheduled. "Coaching is still coming" is true here, and the chip is the only progress indicator.
   *
   * `terminal` — the lifecycle has ENDED (service configuration, access, quota, not found, no transcript,
   * an invalid response, or exhaustion). Another attempt cannot change it, so claiming coaching is on its
   * way would be a false promise, and a RETRYING chip would be a lie. The server-classified copy carries
   * what actually happened, in product language — the raw provider prose never reaches the user — and a
   * manual Try again is offered only where a press could change the answer (NO_MANUAL_RETRY_REASONS).
   */
  // #1835 — a turn-off makes this the coaching-off band at once, even mid-request; the request's answer is dropped.
  const revoked = revokedFor === sessionId || (coachingOff && (isLoading || retrying));
  const inFlight = (isLoading || retrying) && !revoked;
  const terminal = Boolean(error) && !retrying && !isLoading;
  const stillComing = inFlight || terminal;
  const failureReason = failureReasonFor && failureReasonFor.sessionId === sessionId ? failureReasonFor.reason : null;
  // Turning coaching off after a failure makes the score the person's choice again, not the service's failure.
  const coachingUnavailable = terminal && !revoked && !coachingOff && failureReason !== null && COACHING_UNAVAILABLE_REASONS.has(failureReason);
  useEffect(() => { onReviewUnavailable?.(coachingUnavailable && sessionId ? sessionId : null); }, [coachingUnavailable, sessionId, onReviewUnavailable]);
  const FailureIcon = failureReason ? FAILURE_ICONS[failureReason] : undefined;
  const manualRetryOffered = terminal && reviewReady && coachingOn && failureReason !== null
    && !NO_MANUAL_RETRY_REASONS.has(failureReason);
  // #1835 — the S4/S5 band replaces the "on its way" and not-ready lines when the owner's choice does not allow coaching.
  const offBand = !suggestions && (revoked || (coachingOff && !terminal));

  return (
    <div
      ref={reviewCardRef}
      data-testid="ai-suggestions-card"
      data-review-state={reviewState}
      /*
       * STRUCTURAL observables for the lifecycle rules, so the suite never has to assert on a log line or a
       * button label. `data-retry-scheduled` is the single automatic retry of a recoverable failure waiting
       * out its backoff; `data-lifecycle` distinguishes a pending lifecycle from one that has ENDED, which
       * is the branch that decides whether the RETRYING chip may appear at all.
       */
      data-retry-scheduled={retrying ? 'true' : 'false'}
      data-lifecycle={inFlight ? 'pending' : terminal ? 'terminal' : suggestions ? 'complete' : 'idle'}
      className="min-w-0"
    >
      <div className="mb-4 flex items-center justify-between gap-3.5">
        {/* A real heading at the eyebrow's visual size: it names the review section for screen-reader
            navigation and parents the "What went well" / "What to improve" h4s. */}
        <h3 className="inline-flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-[0.09em] text-signature">
          <Sparkles className="h-[15px] w-[15px]" aria-hidden="true" />
          Practice Loop review
        </h3>
        {inFlight ? (
          /* The chip replaces the session meta — the one progress indicator the user needs. It appears ONLY while
             something really is in flight or scheduled, and says RETRYING only for a real automatic retry: a first
             wait has not failed. */
          <span
            className="inline-flex shrink-0 items-center gap-[7px] text-[12px] font-extrabold text-signature"
            data-testid={retrying ? 'ai-suggestions-retrying' : 'ai-suggestions-in-progress'}
          >
            <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-signature" />
            {retrying ? 'RETRYING' : 'IN PROGRESS'}
          </span>
        ) : (
          sessionLabel && (
            <span className="shrink-0 text-[12px] font-bold text-ink-muted" data-testid="ai-suggestions-session-label">
              {sessionLabel}
            </span>
          )
        )}
      </div>

      {/* ── verdict slot (S-12, awaiting the contract that carries a verdict + quote offsets) ── */}

      {/* #1258 punch list D3 (PM disposition 6045315752): the in-flight band uses existing approved copy and no counts
          panel — the THIS RUN card already shows them. "Session saved." is stated only once the saved session is
          reviewable; nothing here promises that a result will necessarily arrive. */}
      {/* R3 #2176 (#2187 review): the take's one saved action when no AI review is shown (coaching off, a failed or pending
          request). With a review it sits inside the shared pair instead, so it is never shown twice. */}
      {savedNextAction && !(suggestions && !stillComing) && (
        <div className="mb-4"><SavedNextActionBlock nextAction={savedNextAction} /></div>
      )}

      {/* The same take with no review to come: a tip may still arrive while one is in flight, so this waits for that. */}
      {!savedNextAction && openMic?.onTrack && !suggestions && (offBand || terminal) && (
        <div className="mb-4"><OpenMicOnTrackBlock /></div>
      )}

      {offBand && (
        <div data-testid="ai-suggestions-coaching-off" data-coaching-off={revoked ? 'stopped' : saveOn ? 'ai_off' : 'save_off'}>
          <p className="max-w-[560px] text-[17px] font-bold leading-snug text-ink-text" data-testid="ai-suggestions-headline">
            {revoked ? COACHING_STOPPED : saveOn ? COACHING_OFF_SAVE_ON : COACHING_OFF_SAVE_OFF}
          </p>
          {!revoked && (
            <a
              href="/account#privacy-data"
              className="mt-3.5 inline-flex min-h-[44px] items-center rounded-lg border border-ink-hairline px-4 text-[14px] font-extrabold text-ink-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signature focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
              data-testid="ai-suggestions-privacy-link"
            >
              {saveOn ? 'Turn on AI coaching' : 'Change in Privacy & data'}
            </a>
          )}
        </div>
      )}

      {!offBand && stillComing && inFlight && (
        <div data-testid="ai-suggestions-still-coming">
          <p className="max-w-[560px] text-[17px] font-bold leading-snug text-ink-text" data-testid="ai-suggestions-headline">
            {verifySavedFor === sessionId ? 'Checking for your saved review…' : 'Your review is on its way.'}
          </p>
          {reviewReady && (
            <p className="mt-2 text-[14px] font-semibold text-ink-muted" data-testid="ai-suggestions-saved-assurance">
              Session saved.
            </p>
          )}
          {retrying && (
            <button
              type="button"
              disabled
              className="mt-3.5 inline-flex h-10 items-center rounded-lg border border-ink-muted px-4 text-[14px] font-extrabold text-ink-text disabled:opacity-60"
              data-testid="ai-suggestions-retry"
            >
              {'Trying again\u2026'}
            </button>
          )}
        </div>
      )}

      {/* #1258 punch list D3 (Rev 2 §2.2): one message, a real Try again, the disclosure directly under it, and no
          counts panel (the THIS RUN card already shows them). A terminal reason gets the message alone. */}
      {!offBand && stillComing && !inFlight && (
        <div data-testid="ai-suggestions-still-coming">
          <p className="max-w-[560px] text-[17px] font-bold leading-snug text-ink-text" data-testid="ai-suggestions-headline">
            {FailureIcon && <FailureIcon className={`mr-2.5 inline-block h-5 w-5 align-[-3px] ${FailureIcon === Clock ? 'text-ink-muted' : 'text-state-error-border'}`} aria-hidden="true" />}{error}
          </p>
          {manualRetryOffered && (
            <button
              type="button"
              onClick={() => { void (verifySavedFor === sessionId ? checkSavedReview() : fetchSuggestions(true)); }}
              disabled={isLoading || retrying || !reviewReady}
              className="mt-3.5 inline-flex h-10 items-center rounded-lg border border-ink-muted px-4 text-[14px] font-extrabold text-ink-text disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signature focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
              data-testid="ai-suggestions-retry"
            >
              {verifySavedFor === sessionId ? 'Check for review' : 'Try again'}
            </button>
          )}
          <p className="mt-2 text-[12px] font-semibold text-ink-muted" data-testid="ai-suggestions-disclosure">
            <CoachingDisclosure product={product} />
          </p>
        </div>
      )}

      {!stillComing && suggestions && (
        /* #1258 G20 — the same shared pair the Analytics detail renders, with this session's saved evidence. */
        <PracticeLoopReviewPair
          testId="ai-suggestions-pair"
          whatWorked={shownStrength.text}
          // Only a parseAISuggestions-validated model response is labelled AI (see the contract above).
          whatWorkedSource={shownStrength.source}
          noActionReason={product === 'focus_points' ? noFocusActionReason(focusReview, takeMeaning) : null}
          whatToTryNext={suggestions.what_to_try_next}
          evidence={evidence}
          nextAction={savedNextAction}
          nextActionPending={nextActionPending}
          openMic={openMic}
          firstPartOnly={firstPartOnly}
        />
      )}

      {!offBand && !stillComing && !suggestions && !reviewReady && (
        <p className="text-[15px] font-semibold text-ink-muted" data-testid={blockedReason ? 'practice-loop-review-blocked' : 'practice-loop-review-not-ready'}>
          {blockedReason ? blockedReason : sessionId
            ? 'A review needs a completed session with a saved transcript.'
            : 'Your review will be available after this session finishes saving.'}
        </p>
      )}

      {!offBand && !stillComing && !suggestions && reviewReady && (
        <p className="text-[15px] font-semibold text-ink-muted" data-testid="ai-suggestions-idle">
          Your review is on its way.
        </p>
      )}

      {/*
        Persistent provider disclosure: visible before AND after generation (including when suggestions
        are prefilled), so the user can see which saved session inputs go to the provider.

        #1416 P2-4 — THIS MATTERS MORE NOW THAT THE SEND IS AUTOMATIC. A user must not learn their
        session inputs went to the AI service from text attached to a button they never touched, so it sits in the card
        body, in the same region as the review and its progress state. It is a statement, not a gate.
      */}
      {/* #1835 — the disclosure says the transcript IS sent, so it never renders while coaching is off. */}
      {!offBand && !(stillComing && !inFlight) && (coachingOn || Boolean(suggestions)) && (
        <p className="mt-4 text-[12px] font-medium text-ink-muted" data-testid="ai-suggestions-disclosure">
          <CoachingDisclosure product={product} />
        </p>
      )}
    </div>
  );
};

export default AISuggestions;
