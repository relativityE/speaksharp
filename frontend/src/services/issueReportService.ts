import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';
import type { TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import { emitPrivateTelemetry, getLastPrivateIdentity, PRIVATE_TELEMETRY_EVENTS } from '@/services/transcription/privateTelemetry';
import { issueAreasForContext, type PageContext } from '@/services/pageContext';
import { pickPersistedRuntimeConfig, type PersistedRuntimeConfig } from '@/config/appRuntimeConfig';

// Stable slugs stored in the DB (never the display labels). The visible, user-facing labels
// are mapped in IssueReportDialog. Kept in sync with the user_issue_reports_category_safe
// DB CHECK constraint (see migration 20260710000000_user_issue_reports_category_slugs.sql).
export type IssueReportCategory =
  | 'recording_transcription'
  | 'analytics_sessions'
  | 'billing_subscription'
  | 'account_signin'
  | 'privacy_data'
  | 'speed_performance'
  | 'something_else';
export type IssueReportSeverity = 'low' | 'medium' | 'high' | 'critical' | 'not_applicable';

/** #1404 — Issue means something is broken; Comment is everything else a user wants to tell us. */
export type FeedbackKind = 'issue' | 'comment';
export type FeedbackType = 'broke' | 'confused' | 'idea' | 'praise';
export type FeedbackSeverity = 'minor' | 'slowed' | 'blocked';

/**
 * #1408 — the severity a COMMENT carries.
 *
 * A Comment has no impact rating. Storing 'low' or 'medium' would be a placeholder the database then
 * vouches for, and every consumer that ranks by severity would rank praise beside defects. This value
 * has no position in the defect ordering, so accidental ranking is impossible rather than merely
 * discouraged.
 */
export const COMMENT_SEVERITY = 'not_applicable' as const;
export const FEEDBACK_KINDS: FeedbackKind[] = ['issue', 'comment'];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { issue: 'Issue', comment: 'Comment' };

export interface IssueReportMetadata {
  /** Sanitized route TEMPLATE (== canonicalRoute); never a full URL, query string, or hash. */
  route: string;
  // ── Allowlisted page context (page-aware reporting) — content-free, snapshotted at dialog-open ──
  pageKey?: string;
  pageLabel?: string;
  productMode?: string;
  journeyStep?: string;
  canonicalRoute?: string;
  /** Which of the three closed /practice surfaces the report came from (null off /practice). */
  practiceSurface?: string | null;
  issueArea?: string | null;
  /**
   * #1404 — which KIND of message this is. The form now serves feedback that is not a defect, and a
   * comment filed as an issue is noise in the support queue. Stored in the existing metadata
   * deliberately: no schema change, no new table, and `report_issue` stays the backend name.
   *
   * The STORED key is snake_case by explicit instruction, unlike its camelCase siblings — support
   * tooling reads `feedback_kind`. The local variable stays `feedbackKind`.
   */
  feedback_kind?: FeedbackKind | null;
  feedback_type?: FeedbackType | null;
  feedback_severity?: FeedbackSeverity | null;
  /** Opaque exact coaching attempt reference; never a session id or generated content. */
  coaching_diagnostic_ref?: string | null;
  feedback_trace_ref?: string | null;
  failed_start_subject?: import('./telemetry/recordingFailureContext').RecordingFailureContext | null;
  /** Build/release id (git SHA in production) so a report pins to a build, when available. */
  releaseId?: string | null;
  releaseProofEligible?: boolean;
  /**
   * Allowlisted runtime facts ONLY (see pickPersistedRuntimeConfig). Never the raw runtime config —
   * that carries `url` (the full location.href with dynamic ids / query / fragment).
   */
  appRuntimeConfig?: PersistedRuntimeConfig;
  browser?: string;
  browserVersion?: string;
  os?: string;
  viewport?: { width: number; height: number };
  timezone?: string;
  plan?: string | null;
  sttMode?: TranscriptionMode | null;
  runtimeState?: string | null;
  sentryLastEventId?: string | null;
}

export interface SubmitIssueReportInput {
  /**
   * The submitter's account id (Option B): attached for ALL authenticated reports so support can
   * follow up. It is an opaque auth UUID — no email/name is stored in the row unless the sender types a reply address. Nullable only as a
   * defensive fallback (e.g. no active session); callers on authenticated surfaces always pass it.
   * The insert runs under an authenticated session (RLS `TO authenticated`), so reports are not
   * internet-spammable.
   */
  userId?: string | null;
  sessionId?: string | null;
  category: IssueReportCategory;
  severity: IssueReportSeverity;
  title: string;
  description: string;
  pageUrl: string;
  metadata: IssueReportMetadata;
  // #1306 metrics-only: a report NEVER carries a transcript excerpt or any session speech. Only the user's
  // own typed title/description + an optional audio-debug note cross the boundary.
  includeAudio: boolean;
  audioAttachmentNote?: string | null;
  /** Optional address the sender typed for our reply. Stored with the report only; never in metadata, logs or analytics. */
  replyEmail?: string | null;
  /** Stable per-draft key. The database deduplicates repeated delivery of the same draft. */
  idempotencyKey?: string | null;
}

/**
 * The version token that belongs to each classified browser, in the order it should be trusted.
 *
 * #1416 — WHY CLASSIFICATION MUST COME FIRST. This used to run one alternation
 * `/(?:Edg|Chrome|CriOS|Firefox|FxiOS|Version)\/(\d+)/` over the whole string and take the FIRST
 * match, independently of which browser was identified. Chromium-family user agents deliberately
 * carry several such tokens for compatibility, and the browser's OWN token comes LAST:
 *
 *   ...AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/121.0.0.0
 *
 * So every Edge report was labelled Edge and stamped with Chrome's version. Nothing looks wrong in
 * the row — it is a plausible browser and a plausible version — which is what makes it dangerous:
 * a support query for "Edge 121" finds nothing, and a version-specific defect looks like it spans
 * browsers it never touched.
 *
 * Safari reads `Version/`, not `Safari/`: the latter is the WebKit build number, not the browser's.
 */
const BROWSER_VERSION_TOKENS: Readonly<Record<string, readonly RegExp[]>> = Object.freeze({
  // Edge ships three names for the same browser: `Edg/` on desktop, `EdgA/` on Android, `EdgiOS/`
  // on iOS. All three must be recognised, and all three must be tried BEFORE the compatibility
  // tokens beside them — see EDGE_TOKEN below.
  Edge: [/\bEdg(?:A|iOS)?\/(\d+)/],
  Firefox: [/\bFirefox\/(\d+)/, /\bFxiOS\/(\d+)/],
  Chrome: [/\bCriOS\/(\d+)/, /\bChrome\/(\d+)/],
  Safari: [/\bVersion\/(\d+)/],
});

/**
 * Edge announces itself LAST and only after the engine it is compatible with, on every platform:
 *
 *   desktop  ...Chrome/120.0.0.0 Safari/537.36 Edg/121.0.2277.83
 *   Android  ...Chrome/120.0.0.0 Mobile Safari/537.36 EdgA/121.0.2277.83
 *   iOS      ...CriOS/120.0.0.0 Version/17.0 ... EdgiOS/121.0.2277.83 ... Safari/605.1.15
 *
 * So Edge has to be tested first in the classification chain as well as in version extraction. Only
 * `Edg/` was recognised, which meant mobile Edge was reported as Chrome — with Chrome's version —
 * and the two platforms where a browser-specific defect is most likely to differ were the two the
 * data could not distinguish.
 */
const EDGE_TOKEN = /\bEdg(?:A|iOS)?\//;

const parseCoarseClientInfo = (): Pick<IssueReportMetadata, 'browser' | 'browserVersion' | 'os'> => {
  if (typeof navigator === 'undefined') return {};
  const ua = navigator.userAgent;
  const browser = EDGE_TOKEN.test(ua) ? 'Edge'
    : ua.includes('Firefox/') || ua.includes('FxiOS/') ? 'Firefox'
      : ua.includes('Chrome/') || ua.includes('CriOS/') ? 'Chrome'
        : ua.includes('Safari/') ? 'Safari'
          : 'Other';
  // An unclassified browser reports NO version. A number lifted from whichever token happened to
  // appear first would be indistinguishable from a real one.
  const browserVersion = (BROWSER_VERSION_TOKENS[browser] ?? [])
    .map((token) => ua.match(token)?.[1])
    .find((version) => version !== undefined);
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Android/.test(ua) ? 'Android'
      : /Windows/.test(ua) ? 'Windows'
        : /Mac OS X/.test(ua) ? 'macOS'
          : /Linux/.test(ua) ? 'Linux'
            : 'Other';
  return { browser, browserVersion, os };
};

const sanitizeOptionalText = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
};

export const buildIssueReportMetadata = (input: {
  /** Allowlisted page context captured at dialog-open time. Its canonicalRoute becomes `route`. */
  context: PageContext;
  issueArea?: string | null;
  feedbackKind?: FeedbackKind | null;
  feedbackType?: FeedbackType | null;
  feedbackSeverity?: FeedbackSeverity | null;
  plan?: string | null;
  sttMode?: TranscriptionMode | null;
  runtimeState?: string | null;
  coachingDiagnosticRef?: string | null;
  feedbackTrace?: string | null;
  startFailure?: import('./telemetry/recordingFailureContext').RecordingFailureContext | null;
}): IssueReportMetadata => {
  const runtimeConfig = typeof window !== 'undefined' ? window.__APP_RUNTIME_CONFIG__ : undefined;
  const sentry = typeof window !== 'undefined'
    ? (window as unknown as { Sentry?: { lastEventId?: () => string | null } }).Sentry
    : undefined;
  const { context } = input;
  // Allowlist rule: issueArea is stored ONLY if it is a valid slug for THIS resolved context — which on
  // /practice is the ACTIVE SURFACE's allowlist (Quick vs Objective vs home), not the whole page. Any
  // invalid, stale, cross-surface, injected, or empty value is coerced to null — the UI select is not
  // trusted as the sole gate.
  const validAreas = issueAreasForContext(context).map((a) => a.value);
  const issueArea = input.issueArea && validAreas.includes(input.issueArea) ? input.issueArea : null;
  const clientInfo = parseCoarseClientInfo();

  return {
    // The stored route is the sanitized template — no full URL, query string, or hash.
    route: context.canonicalRoute,
    pageKey: context.pageKey,
    pageLabel: context.pageLabel,
    productMode: context.productMode,
    journeyStep: context.journeyStep,
    canonicalRoute: context.canonicalRoute,
    practiceSurface: context.practiceSurface ?? null,
    issueArea,
    // Same allowlist rule as issueArea: the select is not trusted as the sole gate. An unrecognised or
    // absent value stores NULL rather than guessing 'issue' — the form now requires an explicit choice,
    // so a missing kind means something bypassed the form, and inventing one would hide that.
    feedback_kind: input.feedbackKind && FEEDBACK_KINDS.includes(input.feedbackKind) ? input.feedbackKind : null,
    feedback_type: input.feedbackType ?? null,
    feedback_severity: input.feedbackType === 'broke' ? (input.feedbackSeverity ?? null) : null,
    coaching_diagnostic_ref: input.coachingDiagnosticRef
      && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.coachingDiagnosticRef)
      ? input.coachingDiagnosticRef : null,
    ...(input.feedbackTrace && /^[0-9a-f]{64}$/.test(input.feedbackTrace)
      ? { feedback_trace_ref: input.feedbackTrace } : {}),
    ...(input.startFailure?.attempt_id ? { failed_start_subject: input.startFailure } : {}),
    releaseId: runtimeConfig?.release ?? null,
    plan: input.plan ?? null,
    sttMode: input.sttMode ?? null,
    runtimeState: input.runtimeState ?? null,
    releaseProofEligible: runtimeConfig?.releaseProofEligible,
    // Allowlist ONLY — strips `url` (raw location.href), `port`, and `supabaseUrl` so no dynamic route
    // id / query / fragment (session UUIDs, emails, invite/reset tokens) is ever persisted here.
    appRuntimeConfig: pickPersistedRuntimeConfig(runtimeConfig),
    // Raw userAgent is a fingerprinting surface and never crosses this boundary. Support receives
    // only coarse, parsed values that are useful for reproduction.
    ...clientInfo,
    viewport: typeof window !== 'undefined' ? { width: window.innerWidth, height: window.innerHeight } : undefined,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sentryLastEventId: sentry?.lastEventId?.() ?? null,
  };
};

/** The unique index that makes a retried draft one row (`20260904150000_share_feedback_redesign.sql`). */
export const FEEDBACK_IDEMPOTENCY_CONSTRAINT = 'user_issue_reports_idempotency_key_unique';

/**
 * #1258 — is this insert error the database saying THIS DRAFT IS ALREADY STORED?
 *
 * Only a unique violation (23505) on the idempotency index qualifies. That happens when an earlier Send of the same
 * draft committed but its response was lost, or when two deliveries race. A collision on that index is necessarily
 * with the key this insert carried, so it IS this draft. The index name is the verifiable signal: Postgres omits the
 * key values from the error detail when the role cannot SELECT them, and `authenticated` cannot. Any other 23505
 * (another unique constraint), and every other error, is a real failure the user must be told about. If a detail
 * does name a key, it must be THIS key.
 */
export function isIdempotentReplay(
  error: { code?: unknown; message?: unknown; details?: unknown } | null | undefined,
  idempotencyKey: string | null | undefined,
): boolean {
  if (!error || !idempotencyKey || error.code !== '23505') return false;
  const message = typeof error.message === 'string' ? error.message : '';
  if (!message.includes(`"${FEEDBACK_IDEMPOTENCY_CONSTRAINT}"`)) return false;
  const details = typeof error.details === 'string' ? error.details : '';
  return details === '' || details.includes(`(idempotency_key)=(${idempotencyKey})`);
}

export const issueReportService = {
  async submit(input: SubmitIssueReportInput): Promise<{ id: string | null }> {
    const supabase = getSupabaseClient();
    const audioAttachmentNote = input.includeAudio ? sanitizeOptionalText(input.audioAttachmentNote) : null;

    // #1306 metrics-only: the insert is transcript-free — no include_transcript / transcript_excerpt columns
    // are written (the column is dropped by the Stage B enforcement migration). Only the user's typed fields +
    // sanitized operational metadata + an optional audio-debug note are persisted.
    // THE ONE VALUE, used for both the row and the telemetry boolean. Computing them separately is
    // what let them disagree.
    const persistedSessionId = input.sessionId ?? null;

    const replyEmail = sanitizeOptionalText(input.replyEmail);
    const row = {
        user_id: input.userId ?? null,
        session_id: persistedSessionId,
        category: input.category,
        severity: input.severity,
        title: input.title.trim(),
        description: input.description.trim(),
        page_url: input.pageUrl,
        metadata: input.metadata,
        include_audio: input.includeAudio,
        audio_attachment_note: audioAttachmentNote,
        idempotency_key: input.idempotencyKey ?? null,
        ...(replyEmail ? { reply_email: replyEmail } : {}),
      };
    // #1258 — A PLAIN INSERT, NOT AN UPSERT. `upsert(..., { onConflict: 'idempotency_key' })` executes
    // `INSERT … ON CONFLICT (idempotency_key)`, and Postgres requires SELECT privilege on a conflict-target column.
    // `authenticated` is deliberately granted INSERT only on this table (20260607023000, "without granting broad
    // read access"), so that write is refused with 42501 before any row is stored: reproduced locally under the real
    // migrations (#1258 5999397125). The unique index still makes a retried draft ONE row; its collision on this
    // draft's own key is the database confirming the earlier delivery, so it is success, not a new failure.
    const { error } = await supabase.from('user_issue_reports').insert(row);

    if (error && !isIdempotentReplay(error, input.idempotencyKey)) {
      logger.error({ error, category: input.category, severity: input.severity }, '[issueReportService.submit]');
      // #1259 F09 / #1258 (Codex r4195165652): the failure reaches analytics ONCE, from the dialog — the only caller,
      // which owns the submit_seq that links it to its attempt and can see what the user was told. Emitting here too
      // doubled every outcome and left an orphan no attempt could claim. This layer throws; the dialog records it.
      throw error;
    }

    // Non-PII analytics breadcrumb so a Report Issue can be correlated to the user's journey (whether
    // it is linked to a session, plus the most recent content-free Private engine identity). The strict
    // allowlist guarantees no title/description/transcript/audio rides along.
    //
    // THE LINK, NOT THE IDENTIFIER. This sent a raw session UUID to the analytics vendor, so every
    // report carried a stable per-session identifier — enough to re-identify a session from analytics
    // alone. The wire only needs to answer whether the report is linked to a session at all.
    //
    // DERIVED FROM WHAT WAS INSERTED, not from a wider fallback. The first version computed this from
    // `input.sessionId ?? arm.session_id`, so a report with no session on its ROW could still emit
    // `report_linked_to_session: true` on the strength of the last engine identity seen in this tab.
    // That is a claim about the database made from something the database never saw — the same
    // intention-over-evidence error as reporting a requested model instead of the one that ran, and it
    // would have made the funnel's linkage rate quietly wrong in the optimistic direction.
    //
    // The fallback also never reached the row: it existed in the analytics vendor and nowhere else.
    // ATTRIBUTION FOLLOWS THE LINK, NOT THE TAB.
    //
    // `getLastPrivateIdentity()` is process-global: it holds whatever engine most recently resolved in
    // this tab, which is not necessarily the engine that produced the session this report is about. A
    // report filed with no linked session — or filed after switching models — was attributed to the
    // current arm anyway, so a complaint about Moonshine could be filed under v2 and counted against it.
    //
    // With no persisted session there is nothing to attribute the report TO, and the honest answer is
    // explicit: `null` with `model_attribution_verified: false`. Naming the most recent engine would be
    // a guess that reads downstream exactly like a measurement.
    const arm = getLastPrivateIdentity();
    const linked = persistedSessionId !== null;
    // Verified only when the report is linked AND the identity we hold belongs to that same session.
    const attributionVerified = linked && arm.session_id === persistedSessionId;
    // The `feedback_submit` storage_ok is the DIALOG's (Codex r4195165652): it rendered the acknowledgement and owns
    // the submit_seq. This layer reports only the content-free submission breadcrumb below.
    emitPrivateTelemetry(PRIVATE_TELEMETRY_EVENTS.REPORT_ISSUE_SUBMITTED, {
      issue_category: input.category,
      issue_severity: input.severity,
      report_linked_to_session: linked,
      model_attribution_verified: attributionVerified,
      engine_variant: attributionVerified ? (arm.engine_variant ?? null) : null,
      release_sha: attributionVerified ? (arm.release_sha ?? null) : null,
    });

    return { id: null };
  },
};
