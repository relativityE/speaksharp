/**
 * #1259 T1 — per-event content-free allowlist for outcome-loop telemetry.
 *
 * WHY THIS REPLACES THE DENYLIST. `AnalyticsBuffer` applied two different policies: `private_*` events were
 * re-projected through an allowlist, and everything else went through a DENYLIST on key NAMES —
 * `/(transcript|audio|wav|blob|base64)/i`. That regex matches the key's name, not the value's nature, so a
 * field called `message`, `reason` or `error_message` reached PostHog verbatim.
 *
 * That was not hypothetical. Three live producers carried arbitrary runtime text:
 *
 *   COMPONENT_CRASH.message            <- error.message
 *   GLOBAL_UNHANDLED_REJECTION.reason  <- rejection message
 *   recording_start_failed.error_message <- err.message
 *
 * Error text is the worst possible carrier, because PostgREST and Postgres echo request material back in
 * `message`/`details`/`hint` — `lib/storage.ts` already refuses to log raw errors for exactly this reason,
 * noting that a completion request "carries the full transcript". The same error object reaching telemetry
 * undoes that care.
 *
 * Widening the denylist is not the fix: it re-opens on the next field anyone invents. An allowlist fails
 * CLOSED — an unknown key is dropped whether or not anyone anticipated it.
 *
 * SCOPE. This governs analytics property projection only. It adds no new analytics purpose, collects no
 * content, and does not activate telemetry anywhere.
 */

/**
 * ── VOCABULARIES ───────────────────────────────────────────────────────────────────────────────────────
 *
 * Every vocabulary below is DERIVED from the product type that produces it, not invented here. An earlier
 * revision declared its own values and silently dropped real ones: `session_coaching_variant` was declared
 * ['control','guided','unknown'] when the only variant assigned is 'treatment'.
 */

/** Transcription engine modes. NOT the Focus Points practice modes — see PRACTICE_MODES. */
import {
    CONVERSION_SOURCES, UTM_SOURCES, UTM_MEDIUMS, UTM_CAMPAIGNS, closedWith,
} from './conversionVocabulary';
import { ACQUISITION_CHANNELS } from './acquisition';
import { PROGRESS_DEBT_PHASES, PROGRESS_DEBT_REASONS, PROGRESS_DEBT_TRIGGERS } from './progress/progressDebtVocabulary';
import {
    PROVIDER_ATTEMPT_REASONS, PROVIDER_BLOCK_REASONS, PROVIDER_ERROR_INFO_REASONS, PROVIDER_ERROR_STATUSES, PROVIDER_FINISH_REASONS,
    PROVIDER_TOKEN_MAX, PROVIDER_WAIT_MS_MAX, RETRY_AFTER_S_MAX,
} from './telemetry/providerCodes';
import { FALLBACK_CLAUDE_OUTCOMES, FALLBACK_OVERRIDE_OUTCOMES, FALLBACK_PATHS } from './telemetry/coachingFallbackCodes';
import { COACHING_CHECKS, SLOW_CHECK_MS_MAX } from './telemetry/coachingSlowCheck';
import { RECORDING_FAILURE_CODES } from './recordingFailureCode';

/** The checked-in Report Issue vocabularies — the same slugs the database stores. */
const ISSUE_CATEGORIES = [
    'recording_transcription', 'analytics_sessions', 'billing_subscription', 'account_signin',
    'privacy_data', 'speed_performance', 'something_else',
] as const;
const ISSUE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

const STT_MODES = ['private', 'browser', 'cloud', 'native', 'unknown'] as const;
/** `PracticeMode` in practiceTelemetry.ts. The SAME property name `mode` with a DIFFERENT closed set. */
const PRACTICE_MODES = ['quick', 'objective'] as const;
/** `PracticeEntrySource` — closed at the producer, and closed again here. */
const ENTRY_SOURCES = ['landing_card', 'freeform_overview'] as const;
const PRACTICE_LOOP_REVIEW_FAILURE_REASONS = [
    'access_denied', 'invalid_response', 'network', 'not_found', 'rate_limited',
    'service_configuration', 'transcript_unavailable', 'unavailable',
] as const;
/** `RuntimeState` in SpeechRuntimeController.ts — UPPERCASE. A lowercase set dropped every real value. */
const RUNTIME_STATES = [
    'IDLE', 'INITIATING', 'ENGINE_INITIALIZING', 'DOWNLOAD_REQUIRED', 'READY',
    'RECORDING', 'STOPPING', 'FAILED', 'FAILED_VISIBLE', 'TERMINATED',
] as const;
/** `ClientFreshness` in staleClientGuard.ts. 'unverified' and 'local' are real and were being dropped. */
const FRESHNESS = ['fresh', 'stale', 'unverified', 'local'] as const;
const SESSION_START_OUTCOMES = ['recording_started', 'failed', 'refused'] as const;
const SESSION_SAVE_OUTCOMES = ['saved', 'discarded', 'failed'] as const;
const SESSION_REVIEW_OUTCOMES = ['available', 'unavailable'] as const;
const MODEL_CACHE_STATES = ['cold', 'cached', 'not_applicable'] as const;

/**
 * The post-session destinations. CLOSED, because F08 asks which options were OFFERED — and a free
 * string would let a producer invent an option that no user could have seen.
 */
const NAVIGATION_OPTIONS = [
    'practice_next', 'view_analytics', 'try_another_mode', 'home', 'products', 'none',
    // #1259 P1 — the Focus Points review does NOT offer the two above. Its rail offers "Retry this set"
    // and "Start a new set", and reporting those as `practice_next`/`view_analytics` described a menu
    // that product never rendered. A closed vocabulary is only worth having if it names what is on the
    // screen, so the two real options are named rather than approximated.
    'retry_points', 'new_set',
] as const;

const TIERS = ['free', 'pro', 'trial', 'unknown', 'anonymous'] as const;
const TRIAL_STATES = ['active', 'expired', 'none', 'unknown'] as const;

export const SESSION_COACHING_VARIANTS = ['treatment'] as const;
export const SESSION_COACHING_ASSIGNMENT_SOURCES = ['default'] as const;
const SCORE_BANDS = [
    'Polished Presenter', 'Confident Speaker', 'Clear Communicator', 'Building Control', 'Getting Started',
] as const;
const SCORE_CONFIDENCE = ['warming-up', 'directional', 'usable'] as const;
const TRANSCRIPTION_CONFIDENCE = ['low', 'medium', 'high'] as const;
const SCORE_CATEGORIES = [
    'messageStructure', 'deliveryControl', 'languageClarity', 'audienceImpact',
] as const;

export type FieldRule =
    | { kind: 'enum'; values: readonly string[] }
    | { kind: 'int'; min: number; max: number }
    | { kind: 'number'; min: number; max: number }
    | { kind: 'bool' }
    /** Constrained token: no spaces, no query strings, no control characters, no prose. */
    | { kind: 'slug'; maxLength: number }
    | { kind: 'uuid' }
    | { kind: 'sha256' }
    /** In-app path such as `/analytics`. Rejects query strings and fragments, which carry data. */
    | { kind: 'route'; maxLength: number }
    /**
     * A bounded LIST of enum members. The only non-primitive shape allowed, and only because every element
     * must itself be drawn from a closed set — an array of free strings stays rejected.
     */
    | { kind: 'enum[]'; values: readonly string[]; maxLength: number };

const enumOf = (values: readonly string[]): FieldRule => ({ kind: 'enum', values });

/** #14 — the meaning model's own failure codes (meaningWorkerProtocol / MeaningMatcher). Closed: error text never leaves. */
export const MEANING_SETUP_FAILURES = Object.freeze([
    'MEANING_CONSENT_NOT_PERSISTED', 'MEANING_MODEL_CACHE_UNAVAILABLE', 'MEANING_MODEL_DOWNLOAD_FAILED',
    'MEANING_MODEL_INTEGRITY_FAILED', 'MEANING_MODEL_LABELS_MISSING', 'MEANING_MODEL_LOAD_FAILED', 'MEANING_MODEL_LOAD_STALLED',
    'MEANING_MODEL_UNPINNED_REQUEST', 'MEANING_WORKER_ERROR', 'MEANING_WORKER_PROTOCOL', 'OTHER',
] as const);

/** #1593 — the coaching request lifecycle's closed vocabularies (practiceLoopTelemetry's producer types mirror them). */
export const COACHING_LIFECYCLE_STAGES = Object.freeze([
    // `response_received` only when a response actually arrived (an HTTP error response counts); `transport_failed` when
    // the attempt got no response at all (Sam, #1657 review: a FunctionsFetchError is not a received response).
    'requested', 'response_received', 'transport_failed', 'response_parsed', 'persisted', 'ready', 'rendered', 'ended',
] as const);
/**
 * Why a lifecycle ended. `superseded_session`: the user moved to another session; `superseded_request`: a newer request
 * for the same session replaced it; `unmounted`: the review left the page (a LOCAL abandonment — not a network abort);
 * `retry_cancelled`: a scheduled automatic retry was cancelled; `timeout`: the invoke had not settled within the client
 * allowance (it is not aborted, and a late answer is still reported); `completed`: the review was shown to the user.
 */
export const COACHING_LIFECYCLE_END_REASONS = Object.freeze([
    'completed', 'superseded_session', 'superseded_request', 'unmounted', 'retry_cancelled', 'timeout',
    'invalid_response', 'failed',
] as const);
const slug = (maxLength = 64): FieldRule => ({ kind: 'slug', maxLength });
const uuid: FieldRule = { kind: 'uuid' };

/** Shared fragments. Composed per event — never a global name→rule map. */
const EXPERIMENT_FIELDS = {
    session_coaching_experiment: slug(),
    session_coaching_variant: enumOf(SESSION_COACHING_VARIANTS),
    session_coaching_assignment_source: enumOf(SESSION_COACHING_ASSIGNMENT_SOURCES),
} as const;

const CONVERSION_FIELDS = {
    source: slug(),
    plan: enumOf(['pro', 'free', 'unknown']),
    route: { kind: 'route', maxLength: 96 } as FieldRule,
    tier: enumOf(TIERS),
    trial_state: enumOf(TRIAL_STATES),
    test_visit: { kind: 'bool' } as FieldRule,
    ...EXPERIMENT_FIELDS,
} as const;

/**
 * Checkout return attribution is read from the visitor-controlled URL query, so these are CLOSED
 * vocabularies rather than `slug()`. A slug rule constrains shape, not origin — it accepted any
 * slug-shaped string a visitor put in `?conversion_source=`. The producer collapses anything we did
 * not emit to `unknown`, and this rule is what makes that collapse enforceable at the seam.
 */
const CHECKOUT_RETURN_FIELDS = {
    conversion_source: enumOf(closedWith(CONVERSION_SOURCES)),
    utm_source: enumOf(closedWith(UTM_SOURCES)),
    utm_medium: enumOf(closedWith(UTM_MEDIUMS)),
    utm_campaign: enumOf(closedWith(UTM_CAMPAIGNS)),
} as const;

/**
 * Report Issue. Governed rather than free-form because this is the ONE surface where a user types
 * prose: the title and description are real user content and belong in the database row, never in an
 * analytics payload. Only the closed classification and a LINK BOOLEAN ride the wire.
 *
 * `report_linked_to_session` replaces the raw session UUID that used to travel here. The database keeps
 * the relationship; the browser only needs to answer whether one exists.
 */
const REPORT_ISSUE_FIELDS = {
    issue_category: enumOf(ISSUE_CATEGORIES),
    issue_severity: enumOf(ISSUE_SEVERITIES),
    report_linked_to_session: { kind: 'bool' } as FieldRule,
    // Whether the arm below belongs to the session this report is LINKED to, rather than to whatever
    // engine last resolved in the tab. A null arm and a borrowed arm are otherwise indistinguishable.
    model_attribution_verified: { kind: 'bool' } as FieldRule,
    // `private_moonshine`, matching the EngineVariant union. This read `moonshine_streaming` — a value
    // the app never produces — so a Moonshine report's arm failed the enum and was DROPPED, leaving
    // exactly the Moonshine reports unattributed while every other arm carried its label.
    engine_variant: enumOf(['private_v2', 'private_v4', 'private_moonshine']),
    release_sha: slug(64),
} as const;

const COACHING_CORE = {
    experiment: slug(),
    variant: enumOf(SESSION_COACHING_VARIANTS),
    assignment_source: enumOf(SESSION_COACHING_ASSIGNMENT_SOURCES),
    model_version: slug(),
    confidence: enumOf(SCORE_CONFIDENCE),
    score_band: enumOf(SCORE_BANDS),
    action_count: { kind: 'int', min: 0, max: 1_000 } as FieldRule,
    weakest_categories: { kind: 'enum[]', values: SCORE_CATEGORIES, maxLength: 8 } as FieldRule,
} as const;

/**
 * ── PER-EVENT SCHEMAS ──────────────────────────────────────────────────────────────────────────────────
 *
 * Each event owns its own field→rule map. This is the fix for a global name→rule table: `mode` means
 * `PracticeMode` on the Practice events and `STT mode` on the session events, and a single global rule for
 * `mode` silently DROPPED the Focus Points values from every Practice event.
 *
 * An event absent from this object is UNGOVERNED and ships no properties at all.
 */
export const EVENT_SCHEMAS = Object.freeze({
    /**
     * #1421 P1 — MODEL ACQUISITION IS GOVERNED, so a readback can REQUIRE it.
     *
     * These two families were instrumented and deliberately kept OUT of this registry:
     * `evaluateTelemetryCompleteness()` HOLDs on any name it does not recognise, so recording them as
     * attempted made a normal, complete Private session fail to qualify. The exclusion was the correct
     * local fix for that, and it had a consequence nobody had to accept: a journey could return
     * QUALIFIED with no evidence that any model was ever acquired.
     *
     * That is precisely the diagnostic blindness the next real-world test cannot afford. It is also the
     * only place `acquired_candidate_id` is published, so without these the readback cannot prove
     * configured = acquired = running for a three-model down-selection — it can only prove that
     * something ran.
     *
     * Registering them here makes completeness RECOGNISE them rather than hold on them, which is what
     * the exclusion was working around. Content-free throughout: closed sets, counts, booleans and
     * bounded reason codes, never a URL, a host, a filename or a free-form error.
     */
    private_model_acquisition_start: {
        acquired_candidate_id: slug(), model_identity: slug(), asset_pin_digest: slug(128),
        // #1421 P1 — the CONFIGURED identity, so the readback can require configured = acquired = running.
        expected_candidate_id: slug(),
        release_id: slug(), trigger: enumOf(['warmup', 'explicit-setup']),
        cache_result: enumOf(['hit', 'miss', 'partial', 'unobservable']),
        init_sequence: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        ms_since_previous_ready: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        previous_teardown_cause: slug(),
    },
    private_model_acquisition_success: {
        acquired_candidate_id: slug(), model_identity: slug(), asset_pin_digest: slug(128),
        release_id: slug(), trigger: enumOf(['warmup', 'explicit-setup']),
        cache_result: enumOf(['hit', 'miss', 'partial', 'unobservable']),
        measurement_completeness: enumOf(['complete', 'partial', 'unobservable']),
        measurement_reason_code: enumOf([
            'timing_unavailable', 'no_scope_declared', 'no_entries_recorded',
            'scope_matched_nothing', 'sizes_opaque', 'requests_outside_scope',
            'requests_redirected', 'component_shortfall', 'coverage_unprovable',
        ]),
        out_of_scope_count: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        asset_count: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        network_used: { kind: 'bool' } as FieldRule,
        // Complete-measurement fields. Null under a partial observation by construction — a real number
        // over an unknown fraction is not the same claim, and publishing it under these names is how an
        // unmeasured load looked measured.
        network_bytes: { kind: 'int', min: 0, max: 10_000_000_000 } as FieldRule,
        download_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        init_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        partial_network_bytes: { kind: 'int', min: 0, max: 10_000_000_000 } as FieldRule,
        partial_download_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        total_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        outcome: enumOf(['success']),
    },

    /**
     * #1421 P1 Option A — ONE RECEIPT PER TERMINAL ATTRIBUTION VERDICT, NAMING THE TAKE IT SETTLED.
     *
     * The envelope's `boot_id`/`journey_id`/`attempt_id` describe the moment an event is pushed. A Retry
     * Save can settle take A while take B is current, so the envelope alone attributed A's verdict to B.
     * The `subject_*` fields are A's own identity, snapshotted when A was recording and carried through
     * every retry and reload path. Emitted only on a verdict the server made terminal; a transient failure
     * emits nothing and its eventual retry emits instead.
     */
    model_attribution_receipt: {
        subject_boot_id: slug(64), subject_journey_id: slug(64), subject_attempt_id: slug(64),
        subject_attempt_seq: { kind: 'int', min: 1, max: 1_000_000 } as FieldRule,
        attribution_status: enumOf(['verified', 'unverified']),
        receipt_path: enumOf(['first_try', 'retry_attribution', 'retry_full_save']),
    },

    // ── conversion outcomes (conversionOutcome.ts) ──────────────────────────
    // The paid outcome, `membership_payment_settled`, is sent by the Stripe webhook and never by a browser.
    // `test_account` is a server-issued claim or a reserved address. `test_visit` is a labelled link or an automated browser,
    // and says nothing about the account.
    acquisition_landed: { acquisition_channel: enumOf(ACQUISITION_CHANNELS), test_visit: { kind: 'bool' } as FieldRule },
    signup_verified: {
        acquisition_channel: enumOf(ACQUISITION_CHANNELS),
        confirmation: enumOf(['email_link', 'automatic']),
        // ISO times of the account itself: the cohort day, whenever and wherever the first sign-in happens.
        signed_up_at: slug(24), confirmed_at: slug(24),
        test_account: { kind: 'bool' } as FieldRule, test_visit: { kind: 'bool' } as FieldRule,
    },
    assessed_take: {
        // Opaque digests of the saved take and of the one it repeated: count distinct values, never rows.
        take_key: slug(32), repeats_take_key: slug(32),
        // `comparison` is the score's own reference (earlier takes of the same setup). Only `repeat` proves a linked pair.
        comparison: enumOf(['baseline', 'earlier_takes']), change: enumOf(['none', 'up', 'down', 'same']),
        repeat: enumOf(['comparable', 'not_comparable', 'none', 'unknown']),
        test_account: { kind: 'bool' } as FieldRule, test_visit: { kind: 'bool' } as FieldRule,
    },

    // ── session outcome loop ────────────────────────────────────────────────
    session_started: {
        mode: enumOf(STT_MODES), requested_mode: enumOf(STT_MODES), user_tier: enumOf(TIERS),
        comparison_nonce: slug(),
        comparison_evidence_document_id: slug(),
        ...EXPERIMENT_FIELDS,
    },
    session_saved: {
        mode: enumOf(STT_MODES), user_tier: enumOf(TIERS),
        // A labelled test link or an automated browser (acquisition.ts). Says nothing about the account.
        test_visit: { kind: 'bool' } as FieldRule,
        comparison_nonce: slug(),
        comparison_evidence_document_id: slug(),
        comparison_session_binding_sha256: { kind: 'sha256' } as FieldRule,
        duration_seconds: { kind: 'int', min: 0, max: 86_400 } as FieldRule,
        word_count: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        filler_count: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        wpm: { kind: 'number', min: 0, max: 1_000 } as FieldRule,
        clarity_score: { kind: 'number', min: 0, max: 100 } as FieldRule,
        streak_count: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        is_new_streak_day: { kind: 'bool' } as FieldRule,
        ...EXPERIMENT_FIELDS,
    },
    // #1428 F-15/F-16: observations only. `duration_ms` has a representational ceiling, not a product
    // threshold; neither event can declare pass/fail. Event names fix the two lifecycle boundaries.
    session_start_latency_measured: {
        duration_ms: { kind: 'int', min: 0, max: Number.MAX_SAFE_INTEGER } as FieldRule,
        mode: enumOf(STT_MODES),
        outcome: enumOf(SESSION_START_OUTCOMES),
        model_cache_state: enumOf(MODEL_CACHE_STATES),
    },
    session_save_latency_measured: {
        duration_ms: { kind: 'int', min: 0, max: Number.MAX_SAFE_INTEGER } as FieldRule,
        mode: enumOf(STT_MODES),
        outcome: enumOf(SESSION_SAVE_OUTCOMES),
    },
    session_review_latency_measured: {
        duration_ms: { kind: 'int', min: 0, max: Number.MAX_SAFE_INTEGER } as FieldRule,
        mode: enumOf(STT_MODES),
        outcome: enumOf(SESSION_REVIEW_OUTCOMES),
    },
    recording_start_failed: {
        mode: enumOf(STT_MODES),
        // UPPERCASE, from RuntimeState. The lowercase set dropped every real value this event carries.
        runtime_state: enumOf(RUNTIME_STATES),
        error_name: slug(), start_leaf_name: slug(),
    },
    /**
     * RWT-20 — durable Progress debt lifecycle: enqueued on a failed save, each retry attempt, and the one
     * terminal release after the retry bound. Closed reasons, counts and durations only — never a session id,
     * an owner, or error text (the RPC error body can echo request material).
     */
    progress_debt: {
        phase: enumOf(PROGRESS_DEBT_PHASES),
        trigger: enumOf(PROGRESS_DEBT_TRIGGERS),
        reason: enumOf(PROGRESS_DEBT_REASONS),
        attempt: { kind: 'int', min: 0, max: 10_000 } as FieldRule,
        age_ms: { kind: 'int', min: 0, max: Number.MAX_SAFE_INTEGER } as FieldRule,
        latency_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
    },
    recording_blocked_stale_client: {
        status: enumOf(FRESHNESS),
        running_release: slug(), deployed_release: slug(),
        attempts: { kind: 'int', min: 0, max: 10_000 } as FieldRule,
    },

    // ── F01 / F16: recording intent, state, and per-stage latency ───────────
    /**
     * THE CLICK, not the success. `session_started` is pushed only after `startRecording()` resolves,
     * so a refused click emits nothing and is indistinguishable from a click never made. Every path in
     * `handleStartStop` that returns early now reports its reason here.
     */
    recording_intent: {
        intent_kind: enumOf(['start', 'stop']),
        intent_outcome: enumOf([
            'accepted', 'suppressed_in_flight', 'suppressed_finalizing',
            'blocked_usage_limit', 'blocked_stale_client', 'blocked_lock_held',
            'blocked_privacy_unread', 'blocked_focus_models', 'failed',
        ]),
        runtime_state_at_intent: enumOf(RUNTIME_STATES),
        model_ready: { kind: 'bool' } as FieldRule,
        ms_since_ready: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
    },
    /** Transitions only. A poll of unchanged state is the noise this deliberately does not emit. */
    recording_state: {
        from_state: enumOf(RUNTIME_STATES),
        to_state: enumOf(RUNTIME_STATES),
        transition_cause: slug(),
        ms_since_intent: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        // #1258 (PO 2026-10-12): which failure, as a closed code — never the error message.
        failure_code: enumOf(RECORDING_FAILURE_CODES),
    },
    /** One stage per row. A single stop-to-review total answers none of F16's six questions. */
    stage_latency: {
        stage: enumOf([
            'model_acquisition', 'ready_to_intent', 'intent_to_recording', 'recording_to_stop_intent',
            // The completion chain. Seven stages, never one total — see LatencyStage.
            'stop_intent', 'recording_terminated', 'final_transcript', 'evaluation_complete',
            'session_saved', 'practice_loop_ready', 'review_rendered',
            // The split inside recording_terminated (Private Whisper only). See finalizeBreakdown.
            'stop_finalize_wait', 'stop_finalize_prep', 'stop_finalize_decode',
        ]),
        duration_ms: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
    },

    /**
     * F05 — a word count and a rendered surface are DIFFERENT FACTS. Production already carries
     * `session_saved.word_count`; nothing records whether the user could see those words. This pairs
     * them at each stage that can lose the transcript. No text and no content digest, ever — two counts
     * and booleans, one of which is the locally computed equality verdict.
     */
    transcript_authority: {
        stage: enumOf(['finalize', 'save', 'teardown', 'review_rendered']),
        // `transcript_digest` is deliberately ABSENT. It was a 32-bit unsalted content digest — enumerable
        // for a short utterance and stable across accounts, so a fingerprint of what someone said. The
        // allowlist fails closed, so removing it here means a caller that re-adds the field has it DROPPED
        // rather than exported: the governance layer refuses the leak even if the emitter regresses.
        authoritative_word_count: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        rendered_word_count: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        transcript_visibly_present: { kind: 'bool' } as FieldRule,
        digests_match: { kind: 'bool' } as FieldRule,
        persisted: { kind: 'bool' } as FieldRule,
        session_id_present: { kind: 'bool' } as FieldRule,
        teardown_state: enumOf(RUNTIME_STATES),
    },

    /**
     * F03 / F08 — the control's IDENTITY beside what it actually did, and the options a finished
     * session offered. `options_shown` is a bounded closed list so an empty offering is a recorded
     * measurement rather than a missing event.
     */
    journey_step: {
        step: enumOf(['route_change', 'cta_click', 'setup_submitted', 'post_session_options', 'option_selected']),
        from_route: { kind: 'route', maxLength: 96 } as FieldRule,
        to_route: { kind: 'route', maxLength: 96 } as FieldRule,
        product_mode: enumOf([...PRACTICE_MODES, 'none']),
        cta_id: slug(),
        cta_action: enumOf(['navigate', 'start_recording', 'submit', 'none']),
        runtime_state_on_arrival: enumOf(RUNTIME_STATES),
        options_shown: { kind: 'enum[]', values: NAVIGATION_OPTIONS, maxLength: 8 } as FieldRule,
        option_selected: enumOf(NAVIGATION_OPTIONS),
        points_entered: { kind: 'int', min: 0, max: 100 } as FieldRule,
    },

    /**
     * F06 / F14 / F18 — the evaluator's verdict beside the numbers that produced it. `session_saved`
     * carries no coverage at all today, so the product's judgement and the transcript that
     * contradicts it have never been comparable. No label, topic, or matched quote — positions only.
     */
    coverage_evaluation: {
        evaluator_version: slug(),
        points_supplied: { kind: 'int', min: 0, max: 100 } as FieldRule,
        points_evaluated: { kind: 'int', min: 0, max: 100 } as FieldRule,
        covered_threshold: { kind: 'number', min: 0, max: 1 } as FieldRule,
        partial_threshold: { kind: 'number', min: 0, max: 1 } as FieldRule,
        covered_count: { kind: 'int', min: 0, max: 100 } as FieldRule,
        partial_count: { kind: 'int', min: 0, max: 100 } as FieldRule,
        retry_target_count: { kind: 'int', min: 0, max: 100 } as FieldRule,
        transcript_word_count: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
    },
    /** One row per point, identified by POSITION. A label here would be user content. */
    coverage_point: {
        evaluator_version: slug(),
        point_position: { kind: 'int', min: 0, max: 100 } as FieldRule,
        match_ratio: { kind: 'number', min: 0, max: 1 } as FieldRule,
        keyword_count: { kind: 'int', min: 0, max: 1_000 } as FieldRule,
        verdict: enumOf(['covered', 'partial', 'missing']),
        latched: { kind: 'bool' } as FieldRule,
        meaning_verified: { kind: 'bool' } as FieldRule,
    },
    /** #14 — each time the Focus Points meaning model is loaded: when it started, from where, and how it ended. */
    focus_meaning_setup: {
        setup_stage: enumOf(['started', 'ready', 'not_cached', 'failed']),
        setup_source: enumOf(['cache', 'download']),
        failure_code: enumOf(MEANING_SETUP_FAILURES),
        elapsed_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
    },
    /** PO 2026-12-25 — each step for one point that turned green while recording (focusMarkTiming.ts says what each time means). */
    focus_mark_timing: {
        point_position: { kind: 'int', min: 0, max: 100 } as FieldRule,
        text_to_ask_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        ask_to_answer_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        answer_to_commit_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        speech_passes: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        speech_pass_last_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        speech_pass_max_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        extra_passes: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        extra_pass_max_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
    },
    /** PO 2026-12-25 — one per take when recording ends, also with no green point: counts and the slowest check and speech pass. */
    focus_take_timing: {
        ended: { kind: 'enum', values: ['stopped', 'abandoned'] } as FieldRule,
        points_total: { kind: 'int', min: 0, max: 100 } as FieldRule,
        points_green: { kind: 'int', min: 0, max: 100 } as FieldRule,
        meaning_checks: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        meaning_check_max_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        meaning_check_unfinished_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        speech_passes: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        speech_pass_last_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        speech_pass_max_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        extra_passes: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        extra_pass_max_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
        speech_pass_unfinished_ms: { kind: 'int', min: 0, max: 3_600_000 } as FieldRule,
    },
    /** #14 — what decided the take's SAVED points, why if it was not the meaning model, and every point's result in order. */
    focus_points_decided: {
        decided_by: enumOf(['meaning', 'keyword', 'none']),
        fallback_reason: enumOf(['none', 'feature_off', 'not_ready', 'timeout', 'error', 'no_result', 'no_words', 'unknown']),
        points_decided: { kind: 'int', min: 0, max: 100 } as FieldRule,
        point_verdicts: { kind: 'enum[]', values: ['covered', 'partial', 'missing'], maxLength: 100 } as FieldRule,
    },

    /**
     * F07 — GENERATED vs FALLBACK, which the rendered screen cannot distinguish.
     *
     * `verdictFromSuggestions` ALWAYS returns a verdict: with no AI suggestions it substitutes
     * "Session saved — nice work." and a generic fix. So a session with no practice loop renders
     * copy that looks like one, and "I did not see the practice loop" and "the loop said something
     * bland" are the same screen. Recording the SOURCE of each half separates them.
     */
    practice_loop: {
        // #1259 item 5 — WHICH PHASE this receipt describes. `rendered: bool` alone could not distinguish
        // "the review was never requested" from "it was requested and failed" from "it succeeded and the
        // user never saw it", and those have completely different fixes.
        phase: enumOf(['requested', 'completed', 'failed', 'persisted', 'rendered']),
        // Counts, not text. The product contract is exactly one What went well and one What to improve;
        // a count proves the shape without carrying a single coaching word. -1 means "not applicable to
        // this phase" (nothing has been produced yet at `requested`).
        what_went_well_count: { kind: 'int', min: -1, max: 32 } as FieldRule,
        what_to_improve_count: { kind: 'int', min: -1, max: 32 } as FieldRule,
        suggestions_present: { kind: 'bool' } as FieldRule,
        // `not_applicable` is a THIRD state, distinct from `fallback`. The Focus Points review replaces
        // the coaching verdict with the points rail and is never given suggestions, so calling its
        // source `fallback` asserted that substitute coaching copy was shown to someone. It was not
        // shown at all — a different fact, and the one that matters when asking whether the loop ran.
        what_went_well_source: enumOf(['generated', 'fallback', 'not_applicable']),
        what_to_improve_source: enumOf(['generated', 'fallback', 'not_applicable']),
        rendered: { kind: 'bool' } as FieldRule,
        next_action_persisted: { kind: 'bool' } as FieldRule,
        // WHICH review surface this receipt describes. Without it the two products' reviews decode
        // identically, and the Focus Points rail — which has no coaching phrases by design — is
        // indistinguishable from a Raw Takes review whose generation failed.
        review_surface: enumOf(['coaching_verdict', 'focus_points_rail']),
        suppression_reason: enumOf(['none', 'no_suggestions', 'not_in_review_state', 'objective_rail']),
    },

    /**
     * F09 — WHICH condition kept Send grey. The dialog surfaces none of the four, so the user cannot
     * tell and neither could we. `report_issue_submitted` fires only after a successful insert, so a
     * blocked submit is invisible by construction. Length BANDS only; the prose stays in the row.
     */
    feedback_dialog_opened: {},
    // #1259 item 5: these named the fields of a form #1416 replaced. `title` and `description` do not
    // exist on the shipped dialog, so `title_too_short` was unreachable and the allowlist was governing
    // a vocabulary the product had stopped speaking.
    feedback_field: {
        field: enumOf(['type', 'body', 'severity', 'session']),
        transition: enumOf(['entered', 'cleared', 'unexpected_clear']),
        length_band: enumOf(['0', '1-3', '4-9', '10-39', '40-199', '200+']),
        submit_blockers: {
            kind: 'enum[]',
            values: ['type_missing', 'body_empty', 'already_submitting'],
            maxLength: 3,
        } as FieldRule,
        submit_enabled: { kind: 'bool' } as FieldRule,
        // The chosen answer, from the product's own four labels, plus an explicit 'none' for "not yet
        // chosen". A sentinel rather than null because FieldRule has no nullable enum, and inventing one
        // would widen a validator whose whole value is that every permitted value is in a closed set.
        feedback_type: enumOf(['broke', 'confused', 'idea', 'praise', 'none']),
    },
    feedback_submit: {
        outcome: enumOf(['attempted', 'refused_by_gate', 'storage_ok', 'storage_failed']),
        submit_blockers: {
            kind: 'enum[]',
            values: ['type_missing', 'body_empty', 'already_submitting'],
            maxLength: 3,
        } as FieldRule,
        acknowledgement_visible: { kind: 'bool' } as FieldRule,
        // FEEDBACK_SESSION_SELECTOR_SPEC §9: whether the stored report was linked to a session. Never the id, number or label.
        has_session: { kind: 'bool' } as FieldRule,
        // #1258: the closed reason a write failed, the attempt→outcome time, and which Send it answers.
        error_category: enumOf(['rls_denied', 'privilege_denied', 'auth_missing', 'constraint_violation', 'conflict_target', 'schema_mismatch',
            'network', 'timeout', 'server_error', 'unknown']),
        elapsed_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        submit_seq: { kind: 'int', min: 1, max: 100 } as FieldRule,
        feedback_trace_ref: { kind: 'sha256' } as FieldRule,
        coaching_diagnostic_id: uuid,
    },

    /**
     * F13 — the DETECTOR'S INPUT, not just its output. Production already carries `filler_count: 0`
     * against 82 spoken words; what it cannot say is whether the transcript could have evidenced a
     * filler at all. `completeness` is that distinction, and it is deliberately not derived from the
     * two counters agreeing — both read the same transcript and agree perfectly when it is stripped.
     */
    filler_measurement: {
        candidate_id_observed: slug(),
        detector_input_words: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        detector_input_fillers: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        reported_fillers: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        clarity_score: { kind: 'number', min: 0, max: 100 } as FieldRule,
        duration_seconds: { kind: 'int', min: 0, max: 86_400 } as FieldRule,
        completeness: enumOf(['complete', 'unobservable', 'no_speech']),
        // #1421 P1 — bounded, and NOT optional: a filler row never qualifies candidate attribution on
        // its own, so the reader must always be told whether attribution was confirmed.
        attribution_state: enumOf(['pending', 'verified']),
        unavailable_reason: enumOf(['no_filler_tokens_in_transcript', 'no_transcribed_speech']),
    },

    /**
     * F10 — the policy the database is believed to run, the claim the copy makes, and the count the
     * client can actually SEE, all in one row. A mismatch between the first two is precisely the
     * failure the PO hit: text promising one transcript beside a list holding two.
     */
    retention_observation: {
        policy_version: slug(),
        copy_version: slug(),
        transcript_bearing_before: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        transcript_bearing_after: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        expired_count: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        content_free_history_count: { kind: 'int', min: 0, max: 100_000 } as FieldRule,
        saved_transcript_state: enumOf(['available', 'expired', 'not_captured']),
    },

    /**
     * F04 — churn is MOTION, and a finished transcript cannot show it. Counted per update, reported
     * once at finalization: an event per update would be the per-frame stream this contract forbids.
     * `revisions` counts changes to text the user had ALREADY READ, not provisional words being
     * replaced — which is what provisional means and is not what anyone complained about.
     */
    transcript_stability: {
        provisional_updates: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        final_updates: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        revisions: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        max_rewritten_prefix_words: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        ms_to_stable: { kind: 'int', min: 0, max: 86_400_000 } as FieldRule,
        visible_final_words: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
        visible_provisional_words: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
    },

    /**
     * F02 — was the waveform real? Summarised once from the envelope the view already keeps, never
     * streamed: per-frame waveform telemetry is forbidden and would be the loudest noise in the data.
     * `partial` is the state that matters — samples that never rose above the noise floor cannot
     * distinguish a quiet room from a meter that was never connected, and both render as a flat line.
     */
    mic_observability: {
        samples_observed: { kind: 'int', min: 0, max: 10_000_000 } as FieldRule,
        signal_available: { kind: 'bool' } as FieldRule,
        speech_activity_ratio_band: enumOf(['0', '0-10', '10-30', '30-60', '60-90', '90-100']),
        peak_level_band: enumOf(['0', 'below_floor', 'low', 'medium', 'high']),
        waveform_observability: enumOf(['complete', 'partial', 'unobservable']),
        stop_control_rendered: { kind: 'bool' } as FieldRule,
    },

    // ── conversion funnel ───────────────────────────────────────────────────
    conversion_cta_viewed: CONVERSION_FIELDS,
    conversion_cta_clicked: CONVERSION_FIELDS,
    checkout_started: CONVERSION_FIELDS,
    // Report Issue. The DIALOG's title and description are real user prose and stay in the database
    // row; only the closed classification and a link boolean travel here.
    report_issue_submitted: REPORT_ISSUE_FIELDS,
    checkout_returned_success: CHECKOUT_RETURN_FIELDS,
    checkout_returned_cancelled: CHECKOUT_RETURN_FIELDS,
    landing_preview_clicked: CONVERSION_FIELDS,

    // ── Focus Points / practice entry ───────────────────────────────────────
    // `mode` here is PracticeMode ('quick' | 'objective'), NOT an STT mode.
    practice_entry_viewed: { returning_user: { kind: 'bool' } as FieldRule, release_sha: slug() },
    practice_mode_selected: {
        mode: enumOf(PRACTICE_MODES), entry_source: enumOf(ENTRY_SOURCES), release_sha: slug(),
        // #1432 — the signed take join. Journey/attempt identity is the envelope's, never the producer's.
        comparison_nonce: slug(), comparison_evidence_document_id: slug(),
    },
    practice_overview_expanded: { mode: enumOf(PRACTICE_MODES), release_sha: slug() },
    // #1258 (PM 2026-09-25) — runbook controls that had no event. Closed enums/booleans only. A saved review shown on
    // Analytics is a REVISIT (its own event), never a generation: it cannot inflate the practice_loop_review_* counts.
    session_pdf_downloaded: { surface: enumOf(['history_list', 'history_list_mobile', 'session_detail']) },
    saved_review_revisited: {
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
        review_state: enumOf(['review', 'none', 'expired', 'error']),
        evidence_present: { kind: 'bool' } as FieldRule,
    },
    saved_review_practice_selected: {
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
        linked_repeat: { kind: 'bool' } as FieldRule,
    },
    // #1258 — EVERY press of the saved review's practice action, with what the page knew and what it did. RWT run
    // 36955422629 saw an enabled action that never opened the session page, and nothing recorded which branch ran.
    // The opened page itself is `journey_step` route_change; `action_seq` links this press to its linked attempt.
    saved_review_practice_action: {
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
        link_state: enumOf(['pending', 'error', 'blocked', 'linked', 'direct']),
        review_state: enumOf(['loading', 'loaded', 'read_failed', 'focus_read_failed']),
        progress_status: enumOf(['loading', 'read_error', 'insufficient', 'ineligible', 'unavailable', 'error', 'eligible', 'unknown']),
        action: enumOf(['ignored', 'reread_review', 'refetch_progress', 'accept_linked', 'open_session', 'open_focus_setup', 'open_practice']),
        action_seq: { kind: 'int', min: 1, max: 100 } as FieldRule,
        // Where this press is meant to land; success is THIS press reaching it (journey_step route_change), not any route.
        intended_route: enumOf(['session', 'focus_setup', 'practice', 'none']),
    },
    // #1258 — the practice action's availability as it CHANGES, so a disabled or blocked action (which cannot be
    // pressed, and so emits no press) is still observable. De-duplicated: one event per distinct state.
    saved_review_practice_state: {
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
        link_state: enumOf(['pending', 'error', 'blocked', 'linked', 'direct']),
        review_state: enumOf(['loading', 'loaded', 'read_failed', 'focus_read_failed']),
        enabled: { kind: 'bool' } as FieldRule,
        blocked_reason: enumOf(['none', 'review_loading', 'progress_pending', 'previous_attempt_pending', 'linking', 'retry_blocked', 'progress_refetching']),
    },
    saved_review_linked_attempt: {
        outcome: enumOf(['ok', 'not_started', 'readback_blocked', 'server_failed', 'handoff_failed_abandoned', 'handoff_failed_unclosed', 'threw']),
        elapsed_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        action_seq: { kind: 'int', min: 1, max: 100 } as FieldRule,
        intended_route: enumOf(['session', 'focus_setup', 'practice', 'none']),
    },
    // #1258 (Codex r4191751371): the terminal ARRIVAL of a practice press, carrying the same `action_seq`, so received
    // telemetry proves which press caused which landing. `other` = landed somewhere unexpected (a redirect).
    saved_review_practice_arrived: {
        action_seq: { kind: 'int', min: 1, max: 100 } as FieldRule,
        route_class: enumOf(['session', 'focus_setup', 'practice', 'other']),
    },
    products_menu_opened: { surface: enumOf(['desktop', 'mobile']) },
    // Was entirely UNGOVERNED: a real producer whose properties were all dropped.
    freeform_practice_started: {
        mode: enumOf(PRACTICE_MODES), entry_source: enumOf(ENTRY_SOURCES), release_sha: slug(),
    },
    // Practice Loop review. No session id, transcript, generated prose or provider error crosses the
    // analytics boundary: success is represented only by field-presence booleans and failure by a
    // closed reason code.
    practice_loop_review_requested: { review_ready: { kind: 'bool' } as FieldRule },
    practice_loop_review_completed: {
        has_what_went_well: { kind: 'bool' } as FieldRule,
        has_what_to_improve: { kind: 'bool' } as FieldRule,
    },
    practice_loop_review_persisted: {
        has_what_went_well: { kind: 'bool' } as FieldRule,
        has_what_to_improve: { kind: 'bool' } as FieldRule,
    },
    practice_loop_review_rendered: {
        has_what_went_well: { kind: 'bool' } as FieldRule,
        has_what_to_improve: { kind: 'bool' } as FieldRule,
    },
    practice_loop_review_failed: {
        reason: enumOf(PRACTICE_LOOP_REVIEW_FAILURE_REASONS),
    },
    // #1593 (PO via Sam, case-1 diagnosis) — THE COACHING REQUEST LIFECYCLE, one event per stage, so a feedback report can
    // reconstruct what the user's request did and what they saw: requested → response_received → response_parsed →
    // persisted → ready → rendered, and exactly one terminal `ended` with a closed reason. `origin_*` is the journey/boot/
    // recording attempt SNAPSHOTTED AT REQUEST START: the ambient envelope is read at push time, so a late callback for
    // take A would otherwise carry take B's identity. The opaque diagnostic ids join this chain to the server's
    // AI_COACHING_DIAGNOSTIC log and to feedback's coaching_diagnostic_ref. No session id, transcript, coaching text,
    // email or token; an unsent or lost stage stays absent (unknown), never inferred.
    ai_coaching_lifecycle: {
        diagnostic_request_id: uuid,
        diagnostic_attempt_id: uuid,
        client_attempt: { kind: 'int', min: 1, max: 2 } as FieldRule,
        stage: enumOf(COACHING_LIFECYCLE_STAGES),
        end_reason: enumOf(COACHING_LIFECYCLE_END_REASONS),
        parse_valid: { kind: 'bool' } as FieldRule,
        // `ended: unmounted` only: the browser's wait was aborted on route exit. It never claims the server stopped.
        client_aborted: { kind: 'bool' } as FieldRule,
        elapsed_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        // Bounded tokens, not `uuid`: journeyIdentity mints a UUID, or `j-<base36>-<base36>` where crypto is absent
        // (Sam, #1657 review) — a uuid rule silently dropped all three origin fields in that fallback.
        origin_journey_id: slug(48),
        origin_boot_id: slug(48),
        origin_attempt_id: slug(48),
        // The rendered card's session owner, independently checked at visibility; ambient Start may be newer.
        render_target_attempt_id: slug(48),
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
    },
    // #1258 — a content-free request/attempt record. The opaque ids join the server diagnostic to the feedback row;
    // transcripts, phrases, session UUIDs, provider error text and credentials stay out.
    ai_coaching_diagnostic: {
        diagnostic_request_id: uuid,
        diagnostic_attempt_id: uuid,
        client_attempt: { kind: 'int', min: 1, max: 2 } as FieldRule,
        outcome: enumOf(['success', 'retrying', 'failure', 'superseded', 'network_failure']),
        phase: enumOf(['request', 'auth', 'session', 'focus', 'cache', 'entitlement', 'quota', 'provider', 'persist', 'complete', 'client']),
        reason: enumOf([
            'none', 'invalid_request', 'auth_failed', 'profile_unavailable', 'session_not_found', 'product_mismatch',
            'focus_context_unavailable', 'focus_results_pending', 'coaching_model_pending', 'coaching_model_backoff', 'transcript_unavailable', 'product_unknown',
            'service_configuration', 'entitlement_unavailable', 'access_denied', 'quota_unavailable', 'quota_exceeded',
            'provider_http_4xx', 'provider_http_5xx', 'provider_transport', 'provider_timeout', 'missing_text',
            'invalid_shape', 'over_character_ceiling', 'missing_model_version', 'authority_unverified', 'persist_failed',
            'internal_error', 'network', 'invalid_response', 'unavailable', 'provider_malformed_response',
            'consent_unavailable', 'consent_required',
        ]),
        status: { kind: 'int', min: 0, max: 599 } as FieldRule,
        provider_status: { kind: 'int', min: 100, max: 599 } as FieldRule,
        // PR 2: a catalogued provider id (server-issued slug) or `none`; never free text.
        provider: slug(64),
        configured_model: slug(128),
        observed_model: slug(128),
        source: enumOf(['fresh', 'cache', 'unknown']),
        // #1258 option A: up to three provider attempts inside the one quota charge (MAX_REPORTED_PROVIDER_ATTEMPTS).
        provider_attempts: { kind: 'int', min: 0, max: 3 } as FieldRule,
        retry_count: { kind: 'int', min: 0, max: 4 } as FieldRule,
        provider_duration_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        total_duration_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        prompt_sha256: { kind: 'sha256' } as FieldRule,
        guard_decision: enumOf(['kept', 'replaced_omission_claim', 'not_applicable']),
        pre_guard_sha256: { kind: 'sha256' } as FieldRule,
        product: enumOf(['open_mic', 'focus_points', 'unknown']),
        has_session: { kind: 'bool' } as FieldRule,
        client_release_id: slug(64),
        // #1258 (PO 2026-10-12): the provider's own closed codes and each attempt's outcome — never its message text.
        provider_error_status: enumOf(PROVIDER_ERROR_STATUSES),
        provider_error_reason: enumOf(PROVIDER_ERROR_INFO_REASONS),
        provider_finish_reason: enumOf(PROVIDER_FINISH_REASONS),
        provider_block_reason: enumOf(PROVIDER_BLOCK_REASONS),
        provider_prompt_tokens: { kind: 'int', min: 0, max: PROVIDER_TOKEN_MAX } as FieldRule,
        provider_output_tokens: { kind: 'int', min: 0, max: PROVIDER_TOKEN_MAX } as FieldRule,
        provider_thinking_tokens: { kind: 'int', min: 0, max: PROVIDER_TOKEN_MAX } as FieldRule,
        provider_total_tokens: { kind: 'int', min: 0, max: PROVIDER_TOKEN_MAX } as FieldRule,
        attempt_1_reason: enumOf(PROVIDER_ATTEMPT_REASONS),
        attempt_1_status: { kind: 'int', min: 100, max: 599 } as FieldRule,
        attempt_1_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        attempt_2_reason: enumOf(PROVIDER_ATTEMPT_REASONS),
        attempt_2_status: { kind: 'int', min: 100, max: 599 } as FieldRule,
        attempt_2_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        // #1258 option A: the third attempt and content-free retry facts — never the Retry-After header's raw value.
        attempt_3_reason: enumOf(PROVIDER_ATTEMPT_REASONS),
        attempt_3_status: { kind: 'int', min: 100, max: 599 } as FieldRule,
        attempt_3_ms: { kind: 'int', min: 0, max: 600_000 } as FieldRule,
        provider_wait_ms_total: { kind: 'int', min: 0, max: PROVIDER_WAIT_MS_MAX } as FieldRule,
        retry_after_present: { kind: 'bool' } as FieldRule,
        retry_after_malformed: { kind: 'bool' } as FieldRule,
        retry_after_s: { kind: 'int', min: 0, max: RETRY_AFTER_S_MAX } as FieldRule,
        stopped_over_budget: { kind: 'bool' } as FieldRule,
        // R9 #2173: the Auto fallback facts — closed codes only (coachingFallbackCodes.ts), never provider text.
        fallback_mode: enumOf(['auto']),
        fallback_path: enumOf(FALLBACK_PATHS),
        fallback_moved: { kind: 'bool' } as FieldRule,
        fallback_claude: enumOf(FALLBACK_CLAUDE_OUTCOMES),
        fallback_override: enumOf(FALLBACK_OVERRIDE_OUTCOMES),
        // Which check before the AI budget was slow, and for how long (coachingSlowCheck.ts).
        slow_check: enumOf(COACHING_CHECKS),
        slow_check_ms: { kind: 'int', min: 0, max: SLOW_CHECK_MS_MAX } as FieldRule,
    },

    // ── live-coaching experiment ────────────────────────────────────────────
    // `target_label` is deliberately ABSENT: generated copy ("Next target 7.5"), not a dimension.
    session_live_coaching_card_viewed: {
        ...COACHING_CORE,
        numeric_score_visible: { kind: 'bool' } as FieldRule,
        transcription_engine: slug(),
        transcription_confidence: enumOf(TRANSCRIPTION_CONFIDENCE),
    },
    session_live_coaching_numeric_score_shown: { ...COACHING_CORE },

    // ── error surfaces: bounded identifiers only, never messages ────────────
    COMPONENT_CRASH: { component: slug(), isolationKey: slug() },
    /**
     * #1259 F12 — this schema was `{}`. Every unhandled rejection in Production shipped with NO
     * properties at all: the event could say something failed and nothing else. The producer was still
     * passing the raw `reason` message and a comment claimed analytics kept it; the allowlist had been
     * dropping it silently. Restoring the message is not the fix — error text is the worst carrier,
     * since PostgREST and Postgres echo request material back through message/details/hint. These are
     * DERIVED instead: class name, a digest that groups identical failures, and a length band.
     */
    GLOBAL_UNHANDLED_REJECTION: {
        reason_kind: enumOf(['error', 'string', 'object', 'nullish', 'unknown']),
        error_name: slug(),
        error_fingerprint: slug(16),
        message_length_band: enumOf(['0', '1-64', '65-256', '257-1024', '1024+']),
    },

    account_identified: { source: slug() },

    // ── F12: telemetry about telemetry ──────────────────────────────────────
    /**
     * The event that is DECODED AT THE WIRE. There is deliberately no `boundary_accepted` field:
     * `posthog.capture` is fire-and-forget, so any client-side acceptance flag would be a guess
     * wearing a measurement's clothes. The nonce is what makes external verification possible.
     */
    telemetry_positive_control: {
        control_nonce: slug(48),
        instrumentation_version: slug(),
        transport_initialized: { kind: 'bool' } as FieldRule,
        // #1432 — the model-comparison control is DOCUMENT-scoped: `control_nonce` is the signed evidence
        // document id and this field repeats it for the trusted readback. It never carries a take nonce.
        comparison_evidence_document_id: slug(),
    },
    /** What the client genuinely knows about its own boundary. Never reports on a health event. */
    telemetry_health: {
        instrumentation_version: slug(),
        source_event: slug(),
        schema_validation_result: enumOf(['ok', 'dropped_fields', 'ungoverned']),
        dropped_count: { kind: 'int', min: 0, max: 10_000 } as FieldRule,
        flush_outcome: enumOf(['drained', 'backpressure_dropped', 'pagehide_drained']),
        queue_depth_band: enumOf(['0', '1-10', '11-100', '101-500', '500+']),
        suppressed_health_events: { kind: 'int', min: 0, max: 1_000_000 } as FieldRule,
    },
} as const satisfies Record<string, Record<string, FieldRule>>);

/**
 * The set of event names telemetry will carry properties for.
 *
 * Producers type their event parameter as `GovernedEvent`, so a dynamically-computed name that is not in
 * `EVENT_SCHEMAS` fails COMPILATION. A regex over `analyticsBuffer.push('literal')` could never do this:
 * the Practice producers call `emit(event, …)` through a wrapper, so every one of them was invisible to
 * that scan — which is exactly how `freeform_practice_started` shipped ungoverned.
 */
export type GovernedEvent = keyof typeof EVENT_SCHEMAS;

/** Runtime view of the same registry, for tests and for the drop counter. */
export const GOVERNED_EVENTS: readonly string[] = Object.freeze(Object.keys(EVENT_SCHEMAS));

/** Back-compat view: event → approved field NAMES. Shape validation is the authority. */
export const EVENT_ALLOWLIST: Readonly<Record<string, readonly string[]>> = Object.freeze(
    Object.fromEntries(Object.entries(EVENT_SCHEMAS).map(([e, f]) => [e, Object.freeze(Object.keys(f))])),
);

/** No spaces, no punctuation that carries prose, no control characters, no query material. */
const SLUG = /^[A-Za-z0-9._:-]+$/;
const ROUTE = /^\/[A-Za-z0-9/_-]*$/;

function matchesRule(rule: FieldRule, value: unknown): boolean {
    if (value === null || value === undefined) return true;   // absence is content-free
    switch (rule.kind) {
        case 'enum':
            return typeof value === 'string' && rule.values.includes(value);
        case 'int':
            return typeof value === 'number' && Number.isInteger(value)
                && value >= rule.min && value <= rule.max;
        case 'number':
            return typeof value === 'number' && Number.isFinite(value)
                && value >= rule.min && value <= rule.max;
        case 'bool':
            return typeof value === 'boolean';
        case 'slug':
            return typeof value === 'string' && value.length > 0
                && value.length <= rule.maxLength && SLUG.test(value);
        case 'uuid':
            return typeof value === 'string'
                && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
        case 'sha256':
            return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
        case 'route':
            return typeof value === 'string' && value.length > 0
                && value.length <= rule.maxLength && ROUTE.test(value);
        case 'enum[]':
            return Array.isArray(value) && value.length <= rule.maxLength
                && value.every((v) => typeof v === 'string' && rule.values.includes(v));
    }
}

/** Is `value` acceptable for `field` ON THIS EVENT? Field shape is always event-scoped. */
export function isValidForEventField(event: string, field: string, value: unknown): boolean {
    const schema = (EVENT_SCHEMAS as Record<string, Record<string, FieldRule>>)[event];
    if (!schema) return false;
    const rule = schema[field];
    if (!rule) return false;                     // no declared shape on this event -> never emitted
    return matchesRule(rule, value);
}

/** Retained for callers that only need the coarse check; per-field validation is the authority. */
export function isContentFreeValue(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'boolean') return true;
    return false;                                 // strings must go through isValidForEventField
}

export interface ProjectionResult {
    props: Record<string, unknown>;
    /** Keys removed, for tests and for the drop counter. Never the VALUES — that would re-leak them. */
    dropped: string[];
}

/**
 * Project an event's properties onto its approved schema.
 *
 * An event with NO entry in the allowlist yields NO properties. That is deliberate: a new event ships with
 * an empty payload until its schema is reviewed, rather than shipping whatever its author happened to pass.
 */
export function projectEventProps(
    event: string,
    props: Record<string, unknown> | undefined,
): ProjectionResult {
    const allowed = EVENT_ALLOWLIST[event];
    if (!props) return { props: {}, dropped: [] };

    const out: Record<string, unknown> = {};
    const dropped: string[] = [];
    for (const key of Object.keys(props)) {
        // BOTH gates: the key must be approved FOR THIS EVENT, and the value must match the shape that
        // field may carry. Either alone is insufficient — an approved key with prose is the leak.
        if (!allowed || !allowed.includes(key) || !isValidForEventField(event, key, props[key])) {
            dropped.push(key);
            continue;
        }
        out[key] = props[key];
    }
    return { props: out, dropped };
}

/** Is this event schema-governed? Used to report unknown events without shipping their payload. */
export function isGovernedEvent(event: string): boolean {
    return Object.prototype.hasOwnProperty.call(EVENT_ALLOWLIST, event);
}
