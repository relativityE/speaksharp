import { GOVERNED_EVENTS, type GovernedEvent } from '../telemetryAllowlist';
import { attemptedEventFamilies } from '../AnalyticsBuffer';
import { EXACTLY_ONCE_RECEIPT_FAMILIES } from './deliveryReceiptGate';
import { correlateFeedbackAttempts, correlatePracticePresses, type CorrelationEvent } from './outcomeCorrelation';

/**
 * #1259 — a readback that finds nothing must say HOLD, not pass.
 *
 * Every other guard in this program asks "is what arrived acceptable?". None asked "did anything arrive
 * at all?" — and absence is the failure mode this instrumentation exists to rule out. A Production
 * readback missing `recording_intent` entirely looks exactly like a readback of a session nobody started,
 * and a run that qualifies on an empty set is worse than no run: it reports confidence it did not earn.
 *
 * So this fails CLOSED. A missing family, an unrecognised name, a non-array input, no input at all — every
 * one of them is a HOLD. Qualification requires an explicit sighting of every required family.
 */

/**
 * The families a real-world qualification run MUST contain.
 *
 * Deliberately not "all governed events": most are conditional on a path the run may not take, and
 * requiring those would make the gate fire on runs that were fine. These are the ones a session that
 * actually happened cannot fail to produce.
 */
export const REQUIRED_EVENT_FAMILIES: readonly GovernedEvent[] = Object.freeze([
    // The tab spoke to PostHog at all. Without this, every other absence is unexplained.
    'telemetry_positive_control',
    // The account the run belongs to. An unattributed run cannot be compared to anything.
    'account_identified',
    // Someone pressed the control, and the runtime answered. F-01's whole subject.
    'recording_intent',
    'recording_state',
    'session_started',
    // The session reached the database.
    'session_saved',
    // The transcript survived to the review, or provably did not.
    'transcript_authority',
    // The user was offered, and shown, a practice loop.
    'practice_loop',
    // The journey the above hang from.
    'journey_step',
    /**
     * A saved session necessarily reaches several completion marks — the user's Stop, runtime
     * termination, the save — and each emits `stage_latency`. Leaving it out meant a readback that lost
     * every latency row could still be marked QUALIFIED, while the post-Stop breakdown this
     * instrumentation exists to produce was wholly missing. A gate that cannot notice the absence of the
     * thing being measured is not a gate.
     */
    'stage_latency',
]);

/**
 * The required families that are NOT part of a product journey, by construction.
 *
 * A controlled user signs in and only then enters `/practice`. `account_identified` and the
 * identity-settled positive control are therefore emitted under the PRE-PRODUCT journey, and
 * `ensureJourneyBoundary()` mints a new `journey_id` on the transition into the product — correctly, and
 * before any recording begins. A single journey-scoped readback can consequently contain the identity
 * receipts or the session receipts, never both, so requiring both inside one journey made an ordinary
 * complete run impossible to qualify.
 *
 * Splitting them is the honest fix rather than moving the boundary: these two receipts genuinely belong
 * to the sign-in, not to the pass through the product. They are still REQUIRED, and still scoped to the
 * release and traffic class — just not to the journey, because they were never in it.
 */
export const PRE_JOURNEY_EVENT_FAMILIES: readonly GovernedEvent[] = Object.freeze([
    'telemetry_positive_control',
    'account_identified',
]);

/** The required families that a single pass through the product must itself produce. */
export const IN_JOURNEY_EVENT_FAMILIES: readonly GovernedEvent[] = Object.freeze(
    REQUIRED_EVENT_FAMILIES.filter((f) => !PRE_JOURNEY_EVENT_FAMILIES.includes(f)),
);

export type CompletenessVerdict = 'QUALIFIED' | 'HOLD';

/**
 * #1258 (#1563, Codex r4197007854) — the received readback's verdict for one journey. An OBSERVED failure (a stage reason
 * marked `FAIL:` — storage_failed, a wrong Practice-again route, a failed linked attempt) is FAIL, and it dominates: rows
 * that were received do not un-happen, so it is never retried into, or reported as, missing evidence. Otherwise anything
 * unproven is HOLD, and only a complete, correlated journey is QUALIFIED.
 */
export type ReadbackVerdict = CompletenessVerdict | 'FAIL';
export const isObservedFailureReason = (reason: string): boolean => /(^|: )FAIL: /.test(reason);
export function readbackVerdict(stageReasons: readonly string[], completeness: CompletenessVerdict, delivery: CompletenessVerdict): ReadbackVerdict {
    if (stageReasons.some(isObservedFailureReason)) return 'FAIL';
    return stageReasons.length > 0 || completeness !== 'QUALIFIED' || delivery !== 'QUALIFIED' ? 'HOLD' : 'QUALIFIED';
}

export interface CompletenessResult {
    verdict: CompletenessVerdict;
    missing: string[];
    unrecognised: string[];
    reasons: string[];
}

/**
 * Decide whether an observed set of event names qualifies a run.
 *
 * PURE, so every rejection path is falsifiable without spending a readback. The caller collects names;
 * this decides. `observed` is whatever the readback saw — duplicates, unknown names and junk included,
 * because a decoder that silently tidies its input cannot report that the input was wrong.
 */
/**
 * A DEBUGGING view for this tab. NOT a release gate.
 *
 * It reports whether this tab ATTEMPTED to send each required family — useful while diagnosing a
 * session, and no more than that. `posthog.capture()` is fire-and-forget, so an attempt establishes
 * nothing about ingestion: a tab whose every request failed in the network would still look complete
 * here. Release completeness is decided only by reading the events back from the server, in
 * `scripts/telemetry-readback-qualification.mts`.
 *
 * The name says `currentRun`, not `qualified`, for that reason. A QUALIFIED verdict from this function
 * means "this tab tried"; it must never be quoted as evidence that a release is instrumented.
 */
export function currentRunCompleteness(
    attempted: readonly string[] = attemptedEventFamilies(),
): CompletenessResult {
    return evaluateTelemetryCompleteness([...attempted]);
}

export function evaluateTelemetryCompleteness(
    observed: unknown,
    required: readonly string[] = REQUIRED_EVENT_FAMILIES,
): CompletenessResult {
    const reasons: string[] = [];

    // A non-array must not coerce into "nothing to check, therefore fine".
    if (!Array.isArray(observed)) {
        return {
            verdict: 'HOLD',
            missing: [...required],
            unrecognised: [],
            reasons: ['observed event set is not an array — nothing was read back, so nothing is proven'],
        };
    }

    const names = observed.filter((n): n is string => typeof n === 'string' && n.length > 0);
    // Junk in the observed set means the decoder is not producing what we believe it produces, which makes
    // every OTHER conclusion from this readback suspect — including the families that appeared to be there.
    // Noting it in a reason while still qualifying would be the lax reading of a fail-closed gate.
    const malformed = observed.length - names.length;
    if (malformed > 0) {
        reasons.push(`observed set contained ${malformed} non-string entr${malformed === 1 ? 'y' : 'ies'}; the readback is not trustworthy`);
    }

    const seen = new Set(names);
    const missing = required.filter((family) => !seen.has(family));
    // A name outside the governed vocabulary means the decoder and the allowlist disagree, which makes
    // every OTHER conclusion from this readback suspect — including the ones that looked fine.
    const unrecognised = [...seen].filter((name) => !GOVERNED_EVENTS.includes(name)).sort();

    if (missing.length > 0) {
        reasons.push(`required event families never observed: ${missing.join(', ')}`);
    }
    if (unrecognised.length > 0) {
        reasons.push(`event names outside the governed allowlist: ${unrecognised.join(', ')}`);
    }

    return {
        verdict: missing.length === 0 && unrecognised.length === 0 && malformed === 0 ? 'QUALIFIED' : 'HOLD',
        missing: [...missing],
        unrecognised,
        reasons,
    };
}

/**
 * #1421 P1 — SCENARIO PROFILES: WHICH FAMILIES EACH UI STAGE MUST PRODUCE.
 *
 * `REQUIRED_EVENT_FAMILIES` is the generic session spine, and a journey could return QUALIFIED with
 * every Share Feedback, During and After family absent — the readback said "the session happened"
 * and nothing about whether the surfaces under test were observable. A test that cannot diagnose the
 * failures it was run to find is not evidence.
 *
 * A TABLE, NOT A FRAMEWORK. Each stage owns its required families and, where a family alone is not
 * enough, a predicate over the decoded rows. Adding a stage is a row here; it needs no new machinery,
 * and the qualifier keeps its single verdict path. Missing stage data is a HOLD, like every other
 * absence in this gate.
 *
 * Predicates read decoded READBACK rows only — never producer objects, DOM state, an HTTP status or a
 * send buffer — and they may only ask closed-set, count, boolean or hash questions. They never see
 * transcript, feedback prose, audio, URLs or tokens, because those never leave the process.
 */
export interface QualificationStage {
    readonly stage: string;
    readonly requiredFamilies: readonly GovernedEvent[];
    /** Extra conditions over the decoded rows for this journey. Each returns a HOLD reason, or null. */
    readonly invariants: readonly {
        readonly name: string;
        readonly check: (rows: readonly DecodedTelemetryRow[], context?: QualificationStageContext) => string | null;
    }[];
}

/**
 * What the run itself declared for this journey, beside its rows. `expectedAttemptIds` are the takes the run pressed
 * (`QUALIFICATION_ATTEMPT_IDS`, one binding's `attemptIds`), so a stage can bind THE declared take rather than guess one
 * from the rows. Absent means undeclared, never a wildcard.
 */
export interface QualificationStageContext {
    readonly expectedAttemptIds?: readonly string[];
}

/** One decoded readback row. Governed properties only — the query selects nothing else. */
export interface DecodedTelemetryRow {
    event: string;
    properties?: Record<string, unknown> | null;
    /** The row's AMBIENT identity, as the envelope stamped it at push. Absent means unknown, never a wildcard. */
    journeyId?: string | null;
    bootId?: string | null;
    timestamp?: string | number | null;
}


const has = (rows: readonly DecodedTelemetryRow[], event: string) => rows.some(r => r?.event === event);

/**
 * #1258 (#1563, Codex r4196394184) — RECEIVED-side outcome correlation, by the SAME rule the RWT receipt applies to what
 * the page sent (`outcomeCorrelation.ts`): same boot, same sequence, outcome after the item, each outcome consumed once.
 * Reasons say `FAIL:` for an OBSERVED failure (wrong route, failed linked attempt, storage_failed) and `HOLD:` for missing
 * evidence, so the readback never reads absence as failure — or either as success (`readbackVerdict`).
 *
 * Codex r4197007868: rows are ordered by PRODUCER time — `$ts`, stamped by `AnalyticsBuffer.push` when the event happened
 * (decoded as `producer_ts`) — never by PostHog's `timestamp`, which is the capture time of the flush: a press and its
 * arrival drained together share it, and their order would be arbitrary. A same-millisecond tie is broken causally (an
 * item before any outcome, since an outcome cannot precede its own press or attempt), then by query position. A
 * correlated row with no producer time makes the order unknowable, and that HOLDs.
 */
const CORRELATED_FAMILIES = new Set(['saved_review_practice_action', 'saved_review_practice_arrived', 'saved_review_linked_attempt', 'feedback_submit']);
const isCorrelationItem = (r: DecodedTelemetryRow): boolean => r.event === 'saved_review_practice_action'
    || (r.event === 'feedback_submit' && r.properties?.outcome === 'attempted');
function producerTime(r: DecodedTelemetryRow): number {
    const v = r.properties?.producer_ts;
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v);
    return NaN;
}
function correlationRows(rows: readonly DecodedTelemetryRow[]): CorrelationEvent[] | string {
    const relevant = rows.filter((r) => CORRELATED_FAMILIES.has(r?.event));
    const keyed = relevant.map((r, i) => ({ r, i, t: producerTime(r), role: isCorrelationItem(r) ? 0 : 1 }));
    if (keyed.some((k) => !Number.isFinite(k.t))) return 'HOLD: some outcome rows have no producer timestamp ($ts), so their order is unknown';
    keyed.sort((a, b) => (a.t - b.t) || (a.role - b.role) || (a.i - b.i));
    return keyed.map(({ r }) => ({ event: r.event, bootId: r.bootId ?? null, props: r.properties ?? {} }));
}
const feedbackCorrelated = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const events = correlationRows(rows);
    if (typeof events === 'string') return events;
    const c = correlateFeedbackAttempts(events);
    if (c.attempts === 0) return 'HOLD: no Share Feedback attempt was received';
    if (c.failed > 0) return `FAIL: a received feedback outcome is storage_failed (${c.errorCategory}) — an observed failure`;
    if (c.unresolved > 0) return `HOLD: ${c.unresolved} feedback attempt(s) have no received outcome with the same boot and submit_seq (${c.first})`;
    return null;
};
const practiceCorrelated = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const events = correlationRows(rows);
    if (typeof events === 'string') return events;
    const c = correlatePracticePresses(events);
    if (c.presses === 0) return 'HOLD: no navigating Practice-again press was received';
    if (c.mismatched > 0 || c.linkedFailed > 0) return `FAIL: a received Practice-again press reached the wrong route or its linked attempt failed (${c.first}) — an observed failure`;
    if (c.missing > 0) return `HOLD: ${c.missing} Practice-again press(es) have no received arrival with the same boot and action_seq (${c.first})`;
    return null;
};
const propsOf = (rows: readonly DecodedTelemetryRow[], event: string) =>
    rows.filter(r => r?.event === event).map(r => r?.properties ?? {});

/**
 * THE THREE-MODEL BINDING.
 *
 * A down-selection is only defensible if the row proves the candidate that was CONFIGURED is the one
 * that was ACQUIRED and the one that RAN. `private_model_acquisition_success` is the only governed
 * family carrying `acquired_candidate_id`, which is why registering it was a prerequisite for this.
 *
 * A mismatch, a missing identity, or more than one identity in a single controlled row all HOLD: two
 * identities in one journey means the row describes two takes, and averaging them is exactly the
 * contamination this exists to refuse.
 */
const idsOf = (rows: readonly DecodedTelemetryRow[], event: string, field: string) =>
    new Set(propsOf(rows, event).map(p => p?.[field]).filter(v => typeof v === 'string' && v.length > 0) as string[]);

const modelIdentityIsCoherent = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const acquired = idsOf(rows, 'private_model_acquisition_success', 'acquired_candidate_id');
    if (acquired.size === 0) return 'no acquired candidate identity was recorded for this journey';
    if (acquired.size > 1) return 'more than one acquired candidate identity in one journey';

    /**
     * #1421 P1 — EQUALITY, NOT MERE PRESENCE.
     *
     * This required one non-blank `acquired_candidate_id` and stopped. A run configured for one model
     * that acquired or ran another therefore satisfied the claimed three-model binding, and the
     * down-selection evidence it produced would attribute one model's results to another. Requiring a
     * value is not requiring the right value.
     *
     * Three identities, all governed and all now fetched by the readback:
     *   expected_candidate_id — what the run was CONFIGURED for, from the candidate expectation;
     *   acquired_candidate_id — what the loader actually ACQUIRED;
     *   candidate_id          — what the envelope verified as RUNNING, on every governed row.
     *
     * All three must agree. Any missing term HOLDs rather than being skipped: an absent identity is
     * exactly the state in which a mismatch cannot be ruled out.
     */
    const expected = idsOf(rows, 'private_model_acquisition_start', 'expected_candidate_id');
    if (expected.size === 0) return 'no configured (expected) candidate identity was recorded';
    if (expected.size > 1) return 'more than one configured candidate identity in one journey';

    const running = new Set(rows.map(r => r?.properties?.candidate_id)
        .filter(v => typeof v === 'string' && v.length > 0) as string[]);
    if (running.size === 0) return 'no running candidate identity was recorded for this journey';
    if (running.size > 1) return 'more than one running candidate identity in one journey';

    /**
     * AN UNIDENTIFIABLE RUNTIME HOLDS. `candidate_id` alone names the model; `engine` and
     * `runtime_version` are what make the running identity attributable to a build. The envelope
     * publishes all three together and sets them to null as a set when attribution is unverified, so a
     * row naming a candidate with no engine or runtime version is exactly the "we cannot say what ran"
     * state — which must not qualify a down-selection row.
     */
    const engines = new Set(rows.map(r => r?.properties?.engine)
        .filter(v => typeof v === 'string' && v.length > 0) as string[]);
    const runtimes = new Set(rows.map(r => r?.properties?.runtime_version)
        .filter(v => typeof v === 'string' && v.length > 0) as string[]);
    if (engines.size === 0 || runtimes.size === 0) {
        return 'the running candidate carries no verified engine or runtime version';
    }
    if (engines.size > 1 || runtimes.size > 1) {
        return 'more than one running engine or runtime version in one journey';
    }

    const [a] = [...acquired]; const [e] = [...expected]; const [r] = [...running];
    if (e !== a) return 'the configured candidate is not the one that was acquired';
    if (a !== r) return 'the acquired candidate is not the one that ran';
    return null;
};

/**
 * #1421 P1 `3984043475` — A SAVED TAKE IS MODEL-SPECIFIC EVIDENCE ONLY WITH ONE VERIFIED RECEIPT NAMING IT.
 *
 * Client equality of the configured, acquired and running candidates says nothing about what the server
 * persisted: attestation can fail or stay pending while all three agree. The terminal
 * `model_attribution_receipt` carries the server verdict and, in `subject_*`, the take it settled.
 *
 * Each saved take (the ambient boot, journey and attempt on its `session_saved` row) needs exactly one
 * receipt whose subject names that take, emitted by the same boot, with verdict `verified`. The match is
 * on the SUBJECT, never the receipt's ambient attempt, because a Retry Save runs under whatever take is
 * current. A receipt from another boot never qualifies, which keeps a reload-recovered take out of the
 * model comparison. Missing, unverified, conflicting, duplicate and unidentifiable all HOLD.
 */
const ATTRIBUTION_RECEIPT = 'model_attribution_receipt';
const nonBlank = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
/**
 * The attempt ordinal by value. The readback may return a numeric property as a string, so a canonical
 * decimal string is the same ordinal. Anything else is not an ordinal and cannot name a take.
 */
const ordinal = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isInteger(v) && v > 0 ? v : null;
    if (typeof v === 'string' && /^[1-9]\d{0,8}$/.test(v)) return Number(v);
    return null;
};

export const savedTakesHaveOneVerifiedReceipt = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const takes: { bootId: string; journeyId: string; attemptId: string; attemptSeq: number }[] = [];
    for (const row of rows) {
        if (row?.event !== 'session_saved') continue;
        const p = row.properties ?? {};
        const attemptId = p.attempt_id;
        const attemptSeq = ordinal(p.attempt_seq);
        if (!nonBlank(row.bootId) || !nonBlank(row.journeyId) || !nonBlank(attemptId) || attemptSeq === null) {
            return 'a saved take carries no complete boot, journey and attempt identity, so no attribution receipt can be bound to it';
        }
        takes.push({ bootId: row.bootId, journeyId: row.journeyId, attemptId, attemptSeq });
    }
    const receipts = rows.filter((r) => r?.event === ATTRIBUTION_RECEIPT);
    for (const take of takes) {
        const naming = receipts.filter((r) => {
            const p = r.properties ?? {};
            return p.subject_boot_id === take.bootId
                && p.subject_journey_id === take.journeyId
                && p.subject_attempt_id === take.attemptId
                && ordinal(p.subject_attempt_seq) === take.attemptSeq;
        });
        if (naming.length === 0) {
            return 'a saved take has no terminal attribution receipt naming it, so the model that produced it is not server-verified';
        }
        if (naming.some((r) => r.bootId !== take.bootId)) {
            return 'an attribution receipt for a saved take was emitted by a different boot, and a reload-recovered take never qualifies as model-specific evidence';
        }
        if (naming.some((r) => r.properties?.attribution_status !== 'verified')) {
            return 'a saved take has an attribution receipt that is not verified';
        }
        if (naming.length > 1) return 'a saved take has more than one attribution receipt, so its verdict is not unique';
    }
    return null;
};

const ATTRIBUTION_BINDING = {
    name: 'saved_take_has_one_verified_attribution_receipt',
    check: savedTakesHaveOneVerifiedReceipt,
} as const;

/**
 * #9 (J4.a, Sam 16 Dec) — THE FAULTED TAKE'S RETRY SAVE IS CORROBORATED BY EXACTLY ONE RECEIPT NAMING THAT TAKE.
 *
 * J4.a drops the take's first completion request; Retry Save then saves it through the full-save path, which emits a
 * `retry_full_save` receipt naming the ORIGINAL take and no Stop `session_saved`. The run declares that one take
 * (`expectedAttemptIds`); its own received `session_started` gives the take's boot, journey and ordinal; and exactly one
 * verified `retry_full_save` receipt from that boot must name it on all four subject fields, as `savedTakesHaveOneVerifiedReceipt`
 * matches a saved take. This is corroboration only: the save itself is proven by the parent's database witness, never here.
 */
export const retryFullSaveReceiptNamesTheDeclaredTake = (
    rows: readonly DecodedTelemetryRow[],
    context: QualificationStageContext = {},
): string | null => {
    const declared = [...new Set((context.expectedAttemptIds ?? []).filter(nonBlank))];
    if (declared.length !== 1) return 'the run did not name exactly one declared take for its Retry Save, so no receipt can be bound to it';
    const attemptId = declared[0];
    const starts = rows.filter((r) => r?.event === 'session_started' && r.properties?.attempt_id === attemptId);
    if (starts.length !== 1) return 'exactly one session_started for the declared take was not received, so the take the receipt must name is unknown';
    const start = starts[0];
    const attemptSeq = ordinal(start.properties?.attempt_seq);
    if (!nonBlank(start.bootId) || !nonBlank(start.journeyId) || attemptSeq === null) {
        return 'the declared take\'s Start carries no complete boot, journey and attempt identity, so no receipt can be bound to it';
    }
    const receipts = rows.filter((r) => r?.event === ATTRIBUTION_RECEIPT);
    const names = (r: DecodedTelemetryRow) => {
        const p = r.properties ?? {};
        return p.subject_boot_id === start.bootId && p.subject_journey_id === start.journeyId
            && p.subject_attempt_id === attemptId && ordinal(p.subject_attempt_seq) === attemptSeq;
    };
    const naming = receipts.filter(names);
    if (receipts.some((r) => r.properties?.receipt_path === 'retry_full_save' && !names(r))) {
        return 'a retry_full_save receipt names another take, so the declared take\'s Retry Save is not uniquely corroborated';
    }
    if (naming.some((r) => r.properties?.receipt_path !== 'retry_full_save')) {
        return 'an attribution receipt for the declared take is not the retry_full_save path, so its Retry Save is not what settled it';
    }
    if (naming.length === 0) return 'no retry_full_save receipt names the declared take';
    if (naming.some((r) => r.bootId !== start.bootId)) {
        return 'the declared take\'s retry_full_save receipt was emitted by a different boot, so it does not corroborate this take';
    }
    if (naming.some((r) => r.properties?.attribution_status !== 'verified')) return 'the declared take\'s retry_full_save receipt is not verified';
    if (naming.length > 1) return 'more than one retry_full_save receipt names the declared take, so its verdict is not unique';
    return null;
};

/** The readback may return a boolean property as the string `'true'`; nothing else is true. */
const isTrue = (v: unknown): boolean => v === true || v === 'true';
/** Only a readable, explicit `false` — never null, missing or garbled — says a take was NOT saved. */
const isExplicitFalse = (v: unknown): boolean => v === false || v === 'false';

/**
 * #1421 P1 `3984043479` — THE REVIEW THE USER SAW MUST HAVE SHOWN THE SAVED TRANSCRIPT.
 *
 * Family presence accepted `transcript_authority` from any stage, so `finalize`, `save` or `teardown` rows —
 * or a `review_rendered` row reporting a blank or different transcript — qualified an After run that
 * reproduced exactly the transcript-loss failure the family exists to catch. The After stages now require a
 * `review_rendered` receipt, and every one recorded must say the transcript was visibly present AND matched
 * the authority. A review that was ever wrong on screen is not qualifying evidence.
 */
export const reviewTranscriptReceiptSucceeded = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const authority = rows.filter((r) => r?.event === 'transcript_authority');
    const review = authority.filter((r) => r?.properties?.stage === 'review_rendered');
    if (review.length === 0) {
        return 'no review_rendered transcript receipt was recorded, so the transcript on the review screen is unverified';
    }
    // #1258 (run 38790238983, PM 6200367845) — judged PER TAKE. Only a SAVED take has a transcript the review must show; a
    // take below the save minimum is truthfully empty. "Saved" is that take's OWN finalize/save receipt (`persisted`),
    // never another take's: a review with no take identity, or whose take has no save outcome, is unverified.
    // PM 6205858358 P1: only an EXPLICIT `persisted: false` exempts a take as unsaved. A null, missing or unreadable
    // outcome is unknown, not unsaved, so it HOLDs; one `true` (a successful retry included) makes the take saved.
    let savedTakeReviewed = false;
    for (const r of review) {
        const attempt = attemptOf(r);
        if (!attempt) return 'a review_rendered transcript receipt names no take, so which transcript it showed is unverified';
        const outcomes = authority.filter((x) => attemptOf(x) === attempt
            && (x?.properties?.stage === 'finalize' || x?.properties?.stage === 'save'));
        if (outcomes.length === 0) {
            return 'a review_rendered transcript receipt has no save outcome for its own take, so whether it had a transcript to show is unverified';
        }
        if (!outcomes.some((x) => isTrue(x?.properties?.persisted))) {
            if (outcomes.some((x) => isExplicitFalse(x?.properties?.persisted))) continue; // explicitly unsaved: nothing to show
            return 'a review_rendered transcript receipt\'s take has no readable save outcome, so whether it had a transcript to show is unverified';
        }
        savedTakeReviewed = true;
        if (!(isTrue(r?.properties?.transcript_visibly_present) && isTrue(r?.properties?.digests_match))) {
            return 'a review_rendered transcript receipt did not show the saved transcript (not visibly present, or not matching)';
        }
    }
    return savedTakeReviewed ? null
        : 'no review_rendered transcript receipt belongs to a saved take, so the transcript on the review screen is unverified';
};

const REVIEW_TRANSCRIPT_RECEIPT = {
    name: 'review_rendered_transcript_receipt_succeeded',
    check: reviewTranscriptReceiptSucceeded,
} as const;

/**
 * #1421 P1 `3984043486` — THE POST-STOP CHAIN, IN ORDER, FOR THE PRODUCT THAT RAN.
 *
 * Any single `stage_latency` row satisfied the family check — a pre-Stop `model_acquisition` included — so
 * an After run that lost every completion stage still qualified, and the readback could not say where the
 * lifecycle stopped. Each After profile now requires its applicable chain (PM decision `5638627982`): Focus
 * Points includes `evaluation_complete`; Open Mic does not, because that stage is Focus Points only. Every
 * stage must be present, and the first occurrence of each must not precede the stage before it. A stage row
 * with no readable timestamp HOLDs rather than being ordered by guesswork.
 */
export const OPEN_MIC_POST_STOP_CHAIN = Object.freeze([
    'recording_terminated', 'final_transcript', 'session_saved', 'practice_loop_ready', 'review_rendered',
] as const);
export const FOCUS_POINTS_POST_STOP_CHAIN = Object.freeze([
    'recording_terminated', 'final_transcript', 'evaluation_complete', 'session_saved', 'practice_loop_ready', 'review_rendered',
] as const);

const rowTime = (v: unknown): number => (typeof v === 'number' ? v : Date.parse(String(v ?? '')));

/**
 * #1421 Codex P1 `3993611256` (PM DECISION `5641061977`, option (a)) — ONE TAKE'S CHAIN, NEVER A SPLICE.
 *
 * The chain took the earliest row per stage and compared only times, so a journey with two recording attempts
 * could assemble an apparently ordered chain out of BOTH: `recording_terminated` and `final_transcript` from
 * take A beside `session_saved` and the review stages from take B. The readback then reported QUALIFIED although
 * no single take ever completed the chain — evidence integrity, not a latency detail.
 *
 * The saved take names the attempt: `session_saved` carries the governed `attempt_id` that the envelope attaches
 * to every event, so each chain row is required to carry that SAME attempt. Missing, blank, conflicting (two
 * saved takes disagreeing) or cross-attempt evidence HOLDs rather than being ordered by guesswork. Pre-change
 * rows carry no attempt and therefore do not qualify — PM's item 6: no transition, no backfill.
 */
const attemptOf = (row: DecodedTelemetryRow | undefined): string | null => {
    const value = row?.properties?.attempt_id;
    return typeof value === 'string' && nonBlank(value) ? value : null;
};

const savedTakeAttempt = (rows: readonly DecodedTelemetryRow[]): { attemptId: string } | { hold: string } => {
    const saved = rows.filter((r) => r?.event === 'session_saved');
    if (saved.length === 0) return { hold: 'the post-Stop chain has no session_saved row to name the saved take' };
    const attempts = new Set(saved.map((r) => attemptOf(r)));
    if (attempts.size !== 1) return { hold: 'the saved takes disagree about which attempt the post-Stop chain belongs to' };
    const [attemptId] = [...attempts];
    if (attemptId === null) return { hold: 'the saved take carries no attempt identity, so its post-Stop chain cannot be bound to it' };
    return { attemptId };
};

export const postStopChainInOrder = (chain: readonly string[]) => (rows: readonly DecodedTelemetryRow[]): string | null => {
    const attempt = savedTakeAttempt(rows);
    if ('hold' in attempt) return attempt.hold;
    let previous = Number.NEGATIVE_INFINITY;
    for (const stage of chain) {
        const staged = rows.filter((r) => r?.event === 'stage_latency' && r?.properties?.stage === stage);
        if (staged.length === 0) return `the post-Stop chain has no ${stage} stage`;
        // A stage row belonging to another take, or carrying no attempt at all, is not this take's evidence.
        const own = staged.filter((r) => attemptOf(r) === attempt.attemptId);
        if (own.length === 0) return `the post-Stop chain has no ${stage} stage for the saved take's attempt`;
        const times = own.map((r) => rowTime(r?.timestamp));
        if (times.some((t) => !Number.isFinite(t))) return `a ${stage} stage row has no readable timestamp`;
        const first = Math.min(...times);
        if (first < previous) return `the post-Stop chain is out of order at ${stage}`;
        previous = first;
    }
    return null;
};

/**
 * #1258 (runbook v12, PM order item 4) — A FOCUS POINTS REVIEW MUST INCLUDE ITS COACHING.
 *
 * The Focus stage's `practice_loop` family was satisfied by the RAIL's receipt, which by design reports its coaching
 * phrases as `not_applicable`. A Focus Points run whose AI coaching never rendered therefore qualified. The coaching
 * card sends its own receipt (`review_surface: coaching_verdict`, `phase: rendered`, `suggestions_present: true`)
 * only once a validated pair is on screen; the Focus stage now requires that receipt too.
 */
export const focusCoachingRendered = (rows: readonly DecodedTelemetryRow[]): string | null => {
    const rendered = rows.filter((r) => r?.event === 'practice_loop' && r?.properties?.review_surface === 'coaching_verdict'
        && r?.properties?.phase === 'rendered' && isTrue(r?.properties?.suggestions_present));
    if (rendered.length === 0) return 'the Focus Points review rendered no AI coaching (only the points rail reported)';
    // #1538 Codex P1 r4117187855 (PM RETURN 5860276061): the receipt must be the SAVED take's — the same attempt binding
    // the post-Stop chain uses. A receipt with no attempt, or another attempt's, cannot qualify this take.
    const attempt = savedTakeAttempt(rows);
    if ('hold' in attempt) return `the Focus Points coaching receipt cannot be bound to the saved take: ${attempt.hold}`;
    return rendered.some((r) => attemptOf(r) === attempt.attemptId)
        ? null
        : 'the Focus Points coaching rendered for no receipt carrying the saved take\'s attempt';
};

const FOCUS_COACHING_RENDERED = {
    name: 'focus_points_coaching_rendered',
    check: focusCoachingRendered,
} as const;

const POST_STOP_CHAIN_OPEN_MIC = {
    name: 'open_mic_post_stop_chain_in_order',
    check: postStopChainInOrder(OPEN_MIC_POST_STOP_CHAIN),
} as const;

/**
 * #1593 (Sam's consolidated disposition, case-1 contract; gate return 16:44:51) — THE INTERRUPTED REPEAT TAKE.
 *
 * The RWT journey presses the review's Repeat action the moment the repeat take saves (rapid-repeat stress). Declaring
 * the full `session_after_open_mic` chain for that take demanded a render it may never reach. This stage asks instead
 * for a PROVEN causal chain A → the review's Repeat press → R → B, and reads R's outcome from R's own observed rows:
 *
 *   A — THE DECLARED take (the binding's one expected attempt that saved), with its post-Stop chain through save in
 *       order. Never "the earliest save": a later next-Start take can never be chosen in its place.
 *   R — exactly one coaching request id requested under ORIGIN attempt A, from this boot (`origin_boot_id`), before
 *       the repeat Start.
 *   Repeat — the review's own Repeat press (`journey_step` option_selected `practice_next` / `retry_points`, emitted
 *       before the press delegates to Start) after A saved, made under A in R's boot; then the FIRST Start intent after
 *       that press is `accepted`. A generic Start with no press, an accepted Start before the press, or a suppressed
 *       first Start proves no repeat.
 *   B — the first RECORDING transition after that intent, under a new attempt (the accepted intent's own attempt, when
 *       it names one), confirmed by B's own `session_started`.
 *   R's observed state at the invalidation is R's own single `ended` row — `endLifecycle` is once-only:
 *     completed_before_repeat: `completed`, emitted in the same tick as R's `rendered`, both BEFORE the Repeat press —
 *       a fast, legitimate review, never a failure.
 *     completed_during_successor_preparation: explicit render-target A evidence, with one ready/render/completed
 *       chain before B's RECORDING. An accepted Start changes ambient attempt before A's review is retired.
 *     open_at_invalidation: `superseded_*`, emitted by R's own lifecycle when the session change is observed, and only
 *       while R is still open, at or after the press. It is the observed terminal REPORT, not the exact invalidation
 *       instant (render invalidates before the deferred cleanup reports), so any R `rendered` at or before it — a lost
 *       pre-repeat completion, or a render between the press and the report — is ambiguous and HOLDs.
 *     No `ended` row HOLDs: neither branch is ever inferred from a missing row.
 *   Wrong-target rendering (FAIL) is proven by an explicit different target, or R rendered under B after B records.
 *   Explicit A rendering after B records also fails. Ambient B before recording alone is ambiguous. Readiness alone, completion before
 *   the invalidation, and a labelled saved-review revisit (its own family) are not that failure; any other late or
 *   unattributable ready/rendered for R is ambiguous and HOLDs. Late transport facts for R (`response_received`,
 *   `persisted`) are separate facts, never a second terminal.
 * Ordering is by producer time (`$ts`), as the outcome correlation does. Release is bound by the readback query.
 */
export const OPEN_MIC_INTERRUPTED_CHAIN = Object.freeze(['recording_terminated', 'final_transcript', 'session_saved'] as const);
const SUPERSEDED_END_REASONS: ReadonlySet<string> = new Set(['superseded_session', 'superseded_request']);
/** The completed review's own Repeat action: Open Mic `verdict-practice-again`, Focus Points `focus-points-retry`. */
const REVIEW_REPEAT_OPTIONS: ReadonlySet<string> = new Set(['practice_next', 'retry_points']);

export type InterruptedRepeatResult =
    | {
        ok: true;
        branch: 'completed_before_repeat' | 'completed_during_successor_preparation' | 'open_at_invalidation';
        requestId: string; takeAttempt: string; successorAttempt: string;
    }
    | { ok: false; reason: string };

export function classifyInterruptedRepeat(
    rows: readonly DecodedTelemetryRow[],
    context: QualificationStageContext = {},
): InterruptedRepeatResult {
    const hold = (reason: string): InterruptedRepeatResult => ({ ok: false, reason });
    const prop = (r: DecodedTelemetryRow, key: string): unknown => r?.properties?.[key];
    const timed = (r: DecodedTelemetryRow) => producerTime(r);
    const earliest = (list: readonly DecodedTelemetryRow[]) => [...list].sort((a, b) => timed(a) - timed(b))[0];

    // A — the declared take, saved.
    const declared = new Set((context.expectedAttemptIds ?? []).filter(nonBlank));
    if (declared.size === 0) return hold('the interrupted take is not declared by the run, so no saved take can be bound to it');
    const saved = rows.filter((r) => r?.event === 'session_saved' && declared.has(attemptOf(r) ?? ''));
    const savedAttempts = new Set(saved.map((r) => attemptOf(r)));
    if (savedAttempts.size === 0) return hold('the declared interrupted take has no session_saved row to name it');
    if (savedAttempts.size > 1) return hold('more than one declared take saved, so the interrupted take is ambiguous');
    if (saved.some((r) => !Number.isFinite(timed(r)))) return hold('the saved take has no producer time, so the transition cannot be ordered');
    const takeAttempt = [...savedAttempts][0] as string;
    const savedAt = timed(earliest(saved));

    // A's post-Stop chain through save, in causal (producer-time) order, all its own. The received `timestamp` is the
    // flush's capture time, shared by events drained together, so it cannot order a chain (Sam, bbc58543 return 1).
    // Its HOLD is kept but DEFERRED: a stale render into B that the rows independently prove must still dominate as FAIL
    // (Codex r4308033817), so the chain is judged after that check.
    const chainHold = ((): string | null => {
        let previous = Number.NEGATIVE_INFINITY;
        for (const name of OPEN_MIC_INTERRUPTED_CHAIN) {
            const own = rows.filter((r) => r?.event === 'stage_latency' && r?.properties?.stage === name && attemptOf(r) === takeAttempt);
            if (own.length === 0) return `the interrupted take has no ${name} stage for its own attempt`;
            if (own.some((r) => !Number.isFinite(timed(r)))) return `a ${name} stage row has no producer time, so the chain cannot be ordered`;
            const first = Math.min(...own.map(timed));
            if (first < previous) return `the interrupted take's post-Stop chain is out of order at ${name}`;
            previous = first;
        }
        return null;
    })();

    // R — one request under origin A, from this boot.
    const lifecycle = rows.filter((r) => r?.event === 'ai_coaching_lifecycle');
    const requested = lifecycle.filter((r) => prop(r, 'stage') === 'requested' && prop(r, 'origin_attempt_id') === takeAttempt);
    if (requested.length === 0) return hold('the interrupted take has no coaching request under its own origin attempt');
    const requestIds = new Set(requested.map((r) => prop(r, 'diagnostic_request_id')));
    const [requestId] = [...requestIds];
    if (requestIds.size !== 1 || !nonBlank(requestId)) return hold('the interrupted take\'s coaching requests do not name exactly one request id');
    if (requested.some((r) => !nonBlank(prop(r, 'origin_boot_id')) || prop(r, 'origin_boot_id') !== r.bootId)) {
        return hold('the interrupted take\'s coaching request did not start in this boot');
    }
    if (requested.some((r) => !Number.isFinite(timed(r)))) return hold('the coaching request has no producer time');
    const requestedAt = Math.min(...requested.map(timed));

    // Repeat — the review's own Repeat press after A saved, then the first Start after it, accepted.
    const presses = rows.filter((r) => r?.event === 'journey_step' && prop(r, 'step') === 'option_selected'
        && REVIEW_REPEAT_OPTIONS.has(String(prop(r, 'option_selected') ?? '')) && Number.isFinite(timed(r)) && timed(r) > savedAt);
    if (presses.length === 0) return hold('no review Repeat press follows the saved take — a generic Start is not the review\'s Repeat action');
    const press = earliest(presses);
    const pressAt = timed(press);
    // Bound to the declared take and this boot (release is bound by the readback query). A press that names no take is
    // not inferred to be A's: it HOLDs.
    if (attemptOf(press) === null) return hold('the review\'s Repeat press names no take, so it cannot be bound to the declared take');
    if (attemptOf(press) !== takeAttempt) return hold('the Repeat press was made under another take');
    if (!nonBlank(press.bootId) || press.bootId !== requested[0].bootId) return hold('the review\'s Repeat press was not made in the coaching request\'s boot');
    const starts = rows.filter((r) => r?.event === 'recording_intent' && prop(r, 'intent_kind') === 'start' && Number.isFinite(timed(r)));
    if (starts.some((r) => prop(r, 'intent_outcome') === 'accepted' && timed(r) > savedAt && timed(r) < pressAt)) {
        return hold('an accepted Start preceded the review\'s Repeat press, so the next take is not the press\'s');
    }
    const following = starts.filter((r) => timed(r) >= pressAt);
    if (following.length === 0) return hold('no Start follows the review\'s Repeat press, so no repeat transition is proven');
    const intent = earliest(following);
    if (prop(intent, 'intent_outcome') !== 'accepted') {
        return hold(`the Repeat press's Start was not accepted (${String(prop(intent, 'intent_outcome') ?? 'no outcome')})`);
    }
    const repeatAt = timed(intent);
    if (requestedAt >= repeatAt) return hold('the coaching request did not start before the repeat Start, so it is not the interrupted take\'s');

    // B — the first recording after the accepted repeat Start, under a new attempt, with its own session_started.
    const recordings = rows.filter((r) => r?.event === 'recording_state' && String(prop(r, 'to_state') ?? '').toUpperCase() === 'RECORDING'
        && Number.isFinite(timed(r)) && timed(r) >= repeatAt);
    if (recordings.length === 0) return hold('no recording follows the accepted repeat Start');
    const successorRecording = earliest(recordings);
    const successor = attemptOf(successorRecording);
    if (successor === null || successor === takeAttempt) return hold('the recording after the accepted repeat Start is not a new take');
    // The accepted intent mints and carries the take it starts; one naming no take is not a wildcard (bbc58543 return 4).
    if (attemptOf(intent) === null) return hold('the accepted repeat Start names no take, so the recording after it cannot be bound to it');
    if (attemptOf(intent) !== successor) return hold('the accepted repeat Start names a different take than the recording that followed it');
    // `session_started` is pushed only after the start resolves, i.e. after the RECORDING transition, so it confirms B only
    // when it follows THAT transition; an earlier B-tagged start row is out of order and confirms nothing (Codex r4308400151).
    const successorStarted = rows.some((r) => r?.event === 'session_started' && attemptOf(r) === successor
        && Number.isFinite(timed(r)) && timed(r) >= timed(successorRecording));
    if (!successorStarted) return hold('the successor take\'s recording has no session_started of its own after that recording');

    // Ambient B starts at accepted intent, while A's review is deliberately retained until B records.
    // A visible wrong target is positive failure evidence. Ambient B alone proves takeover only once
    // B records; before then missing displayed-target evidence is ambiguous, never a qualifying pass.
    const own = lifecycle.filter((r) => prop(r, 'diagnostic_request_id') === requestId);
    const shown = (r: DecodedTelemetryRow) => prop(r, 'stage') === 'ready' || prop(r, 'stage') === 'rendered';
    // Every row of R names the SAME origin take and boot it was requested under (bbc58543 return 3).
    const originBoot = prop(requested[0], 'origin_boot_id');
    if (own.some((r) => prop(r, 'origin_attempt_id') !== takeAttempt || prop(r, 'origin_boot_id') !== originBoot)) {
        return hold('the interrupted take\'s coaching request reports conflicting origin take or boot across its lifecycle');
    }
    if (own.some((r) => prop(r, 'stage') === 'rendered' && nonBlank(prop(r, 'render_target_attempt_id'))
        && prop(r, 'render_target_attempt_id') !== takeAttempt)) {
        return hold('FAIL: the interrupted take\'s coaching was rendered for a different session target');
    }
    if (own.some((r) => prop(r, 'stage') === 'rendered'
        && (attemptOf(r) === successor || prop(r, 'render_target_attempt_id') === takeAttempt)
        && Number.isFinite(timed(r)) && timed(r) >= timed(successorRecording))) {
        return hold('FAIL: the interrupted take\'s coaching was rendered under the next take — an observed stale application into B');
    }
    if (chainHold !== null) return hold(chainHold);

    // R's observed state at the invalidation: its single UI terminal.
    const ended = own.filter((r) => prop(r, 'stage') === 'ended');
    if (ended.length === 0) return hold('the interrupted take\'s coaching request has no observed end — neither branch is inferred from absence');
    if (ended.length > 1) return hold('the interrupted take\'s coaching request reports more than one UI terminal');
    const [end] = ended;
    const endedAt = timed(end);
    if (!Number.isFinite(endedAt) || endedAt < requestedAt) return hold('the coaching request\'s terminal precedes the request itself');
    if (own.some((r) => shown(r) && !Number.isFinite(timed(r)))) return hold('a ready/rendered row for the request has no producer time');
    const reason = String(prop(end, 'end_reason') ?? '');
    const result = (branch: 'completed_before_repeat' | 'completed_during_successor_preparation' | 'open_at_invalidation'): InterruptedRepeatResult =>
        ({ ok: true, branch, requestId: requestId as string, takeAttempt, successorAttempt: successor });
    if (own.some((r) => shown(r) && timed(r) < requestedAt)) return hold('the interrupted take\'s coaching was ready or rendered before it was requested');
    if (reason === 'completed') {
        // request ≤ render ≤ completed < Repeat press (bbc58543 return 2). `rendered` and `completed` are published together,
        // once per session; `ready` is its own once-per-session effect, which may run in the same commit just AFTER a
        // synchronous render (the rendered effect is declared first), so ready is bounded by the request and the press,
        // never ordered against the render.
        const rendered = own.filter((r) => prop(r, 'stage') === 'rendered');
        const ready = own.filter((r) => prop(r, 'stage') === 'ready');
        if (rendered.length !== 1 || timed(rendered[0]) > endedAt) {
            return hold('the interrupted take\'s coaching completed without exactly one render of its own at completion');
        }
        if (ready.length !== 1) return hold('the interrupted take\'s coaching completed without exactly one readiness report');
        // New evidence may establish a legitimate retained-A completion after B's accepted Start.
        // It must positively bind the visible session to A and remain strictly before B takes over.
        // Never manufacture this target from origin or timestamps in a historical/legacy receipt.
        // PO Option 1 (2026-11-10): A's review stays A's from the Repeat press until B records, so the window opens at the
        // PRESS. The ambient take must agree with when it can exist: A from the press until B's accepted Start (which mints
        // B), B from that Start until B records. Any other ambient take, or one out of its time, never qualifies.
        const renderedAt = timed(rendered[0]);
        const renderedUnderNow = attemptOf(rendered[0]);
        const ambientConsistent = (renderedUnderNow === takeAttempt && renderedAt >= pressAt && renderedAt < repeatAt)
            || (renderedUnderNow === successor && renderedAt >= repeatAt);
        if (ambientConsistent && prop(rendered[0], 'render_target_attempt_id') === takeAttempt
            && endedAt < timed(successorRecording) && timed(ready[0]) < timed(successorRecording)) {
            return result('completed_during_successor_preparation');
        }
        // The render is R's (its origin is A and this boot, checked above), and it must not have been shown while ANOTHER
        // take was current (Codex r4308033814). The producer ties `rendered` to the visible, validated review of its own
        // session, independent of an open recording attempt, so an ambient take of A, or no ambient attempt reported, is
        // accepted HERE only — beside the positive origin/boot/readiness/single-render/completed/pre-press bindings. It is no
        // wildcard elsewhere: any other ambient take makes the render unattributable (HOLD). B during preparation
        // requires the positive target branch above; B at/after recording is the observed failure checked above.
        const renderedUnder = attemptOf(rendered[0]);
        if (renderedUnder !== null && renderedUnder !== takeAttempt) {
            return hold('the interrupted take\'s coaching was rendered while another take was current — unattributable');
        }
        // `ended` is the terminal REPORT, emitted after the render: a completion after the press is not certified from silence.
        if (endedAt >= pressAt) return hold('the interrupted take\'s coaching completed only after the Repeat press, so its target is ambiguous');
        if (timed(ready[0]) >= pressAt) return hold('the interrupted take\'s coaching readiness was reported only after the Repeat press — ambiguous target');
        // PO Option 1 (2026-11-10): a completed render qualifies ONLY with the positive displayed target A — here as in the
        // preparation branch above. No target recorded is HOLD (an explicit other target already FAILed, with precedence).
        if (prop(rendered[0], 'render_target_attempt_id') !== takeAttempt) {
            return hold('the interrupted take\'s coaching render names no displayed-review target, so whose review showed it is unproven');
        }
        return result('completed_before_repeat');
    }
    if (SUPERSEDED_END_REASONS.has(reason)) {
        if (endedAt < pressAt) return hold('the interrupted take\'s coaching was superseded before the Repeat press — not this transition');
        if (own.some((r) => prop(r, 'stage') === 'rendered' && timed(r) <= endedAt)) {
            return hold('the interrupted take\'s coaching was rendered yet ended superseded — a completion was lost, so R\'s state at the invalidation is ambiguous');
        }
        if (own.some((r) => shown(r) && timed(r) > endedAt)) {
            return hold('the interrupted take\'s coaching was ready or rendered after its invalidation with no proven render into the next take — ambiguous target');
        }
        return result('open_at_invalidation');
    }
    return hold(`the interrupted take's coaching request ended ${reason || 'without a reason'}, neither completed before the repeat nor superseded by it`);
}

export const interruptedRepeatTake = (
    rows: readonly DecodedTelemetryRow[],
    context: QualificationStageContext = {},
): string | null => {
    const result = classifyInterruptedRepeat(rows, context);
    return result.ok ? null : result.reason;
};

const INTERRUPTED_REPEAT_TAKE = {
    name: 'open_mic_interrupted_repeat_take',
    check: interruptedRepeatTake,
} as const;

const POST_STOP_CHAIN_FOCUS_POINTS = {
    name: 'focus_points_post_stop_chain_in_order',
    check: postStopChainInOrder(FOCUS_POINTS_POST_STOP_CHAIN),
} as const;

export const QUALIFICATION_STAGES: readonly QualificationStage[] = Object.freeze([
    /**
     * #1532 Codex P1 r4121232419 (PO disposition: full loop 4) — the review-surface inventory is PROVEN received, not
     * claimed. Declared with the recording journey's stages (the full suites emit these inside that journey, before the
     * Analytics reload), so the journey's existing profile applies; no new journey class.
     */
    { stage: 'analytics_inventory', requiredFamilies: ['products_menu_opened', 'saved_review_revisited'], invariants: [] },
    { stage: 'session_pdf_export', requiredFamilies: ['session_pdf_downloaded'], invariants: [] },
    /**
     * #9 (J4.a) — the faulted take's Retry Save, corroborated by its one `retry_full_save` receipt. Not a recording stage: the
     * take emits no Stop `session_saved`, so only the pre-journey identity receipts and this receipt are demanded.
     */
    {
        stage: 'retry_full_save_receipt',
        requiredFamilies: ['model_attribution_receipt'],
        invariants: [{ name: 'one_retry_full_save_receipt_for_the_declared_take', check: retryFullSaveReceiptNamesTheDeclaredTake }],
    },
    {
        stage: 'share_feedback',
        // Open -> field state -> submit attempted. The storage RESULT is carried on `feedback_submit`
        // itself, so a submit with no outcome cannot read as a successful one.
        requiredFamilies: ['feedback_dialog_opened', 'feedback_field', 'feedback_submit'],
        invariants: [{
            name: 'submit_has_storage_outcome',
            check: (rows) => (propsOf(rows, 'feedback_submit').some(p => p?.outcome === undefined || p?.outcome === null)
                ? 'a feedback submit was recorded with no storage outcome'
                : null),
        }, {
            // #1258 (Codex r4196394184): each received attempt resolves to ITS OWN received outcome (boot + submit_seq + order).
            name: 'submit_resolves_to_its_received_outcome',
            check: feedbackCorrelated,
        }],
    },
    {
        // #1258 (Codex r4196394184): a Practice-again press is proven only when the SAME press's arrival (or its linked
        // attempt's terminal outcome) was RECEIVED. Declared only for journeys that pressed it (`bindReadbackJourneys`).
        stage: 'practice_again',
        requiredFamilies: ['saved_review_practice_action'],
        invariants: [{ name: 'press_reached_its_intended_route', check: practiceCorrelated }],
    },
    {
        stage: 'session_during',
        requiredFamilies: [
            'recording_intent', 'recording_state', 'session_started',
            'private_model_acquisition_start', 'private_model_acquisition_success',
            'transcript_stability', 'mic_observability',
        ],
        invariants: [
            { name: 'model_identity_coherent', check: modelIdentityIsCoherent },
            {
                // An accepted intent that never reaches RECORDING is the F-01 defect: the click was
                // taken and nothing ran. A journey missing that transition has not proven a take began.
                name: 'accepted_intent_reached_recording',
                // `to_state` is what `emitRecordingState()` publishes and what the governed schema
                // declares. Reading `state` decoded null on every real row, so this invariant could
                // never find RECORDING and every honest During readback would have HELD.
                check: (rows) => (has(rows, 'recording_intent')
                    && !propsOf(rows, 'recording_state').some(p => p?.to_state === 'RECORDING')
                    ? 'an accepted recording intent never reached RECORDING'
                    : null),
            },
        ],
    },
    {
        stage: 'session_after_open_mic',
        requiredFamilies: [
            'session_saved', 'transcript_authority', 'filler_measurement',
            'retention_observation', 'practice_loop', 'stage_latency',
            'model_attribution_receipt',
        ],
        invariants: [{
            // A saved session whose review has no transcript authority is the "saved count with blank
            // review" case: the count says it worked and the user sees nothing.
            name: 'saved_session_has_transcript_authority',
            check: (rows) => (has(rows, 'session_saved') && !has(rows, 'transcript_authority')
                ? 'a saved session produced no transcript authority for its review'
                : null),
        }, ATTRIBUTION_BINDING, REVIEW_TRANSCRIPT_RECEIPT, POST_STOP_CHAIN_OPEN_MIC],
    },
    {
        // #1593 (Sam 15:51) — the Practice-again repeat take (Open Mic and Focus Points) that is deliberately interrupted by
        // the next take. The chain is product-agnostic: only the listed stages are checked, so Focus's evaluation_complete
        // between them is neither required nor a conflict.
        stage: 'session_interrupted_repeat',
        requiredFamilies: ['session_saved', 'transcript_authority', 'stage_latency', 'model_attribution_receipt', 'ai_coaching_lifecycle',
            'recording_intent', 'recording_state', 'session_started', 'journey_step'],
        invariants: [ATTRIBUTION_BINDING, INTERRUPTED_REPEAT_TAKE],
    },
    {
        stage: 'session_after_focus_points',
        requiredFamilies: [
            'session_saved', 'transcript_authority', 'coverage_evaluation', 'coverage_point',
            'filler_measurement', 'retention_observation', 'practice_loop', 'stage_latency',
            'model_attribution_receipt',
        ],
        invariants: [{
            // A coverage verdict with no per-position rows is a headline with nothing behind it.
            name: 'coverage_evaluation_has_points',
            check: (rows) => (has(rows, 'coverage_evaluation') && !has(rows, 'coverage_point')
                ? 'a coverage evaluation published no per-point verdicts'
                : null),
        }, ATTRIBUTION_BINDING, REVIEW_TRANSCRIPT_RECEIPT, POST_STOP_CHAIN_FOCUS_POINTS, FOCUS_COACHING_RENDERED],
    },
]);

/** HOLD reasons for one stage, or an empty list when the stage is fully evidenced. */
export function evaluateQualificationStage(
    stage: QualificationStage,
    rows: readonly DecodedTelemetryRow[],
    context: QualificationStageContext = {},
): string[] {
    const missing = stage.requiredFamilies.filter((family) => !has(rows, family));
    const reasons = missing.map((family) => `${stage.stage}: missing required family ${family}`);
    for (const invariant of stage.invariants) {
        const failure = invariant.check(rows, context);
        if (failure !== null) reasons.push(`${stage.stage}: ${failure}`);
    }
    return reasons;
}

/**
 * #1532 Codex P1 r4120338743 (PM RETURN 5866867380) — THE READBACK'S BASE FAMILIES FOLLOW THE DECLARED STAGES.
 *
 * `evaluateTelemetryCompleteness` defaults to the recording spine, which is right for any journey that recorded. A
 * FEEDBACK-ONLY journey (feedback shared after a reload minted a new journey) never records, so demanding that spine of
 * it held every good run. When the only declared stage is `share_feedback`, the journey must still produce the
 * pre-journey identity receipts and the feedback families. Recording stages keep the full spine except a known
 * interrupted repeat with no declared full review: its explicit lifecycle invariant replaces the generic practice-loop
 * prerequisite. An empty or unknown declaration keeps the full spine (the stage loop separately HOLDs unknown names).
 * The default argument — and so every other caller, including the in-tab record — is unchanged.
 */
const RECORDING_STAGES: ReadonlySet<string> = new Set(['session_during', 'session_after_open_mic', 'session_after_focus_points', 'session_interrupted_repeat']);

/** Whether a declaration keeps the recording spine: any recording stage, or an empty/unknown declaration (fail closed). */
export function declaresRecordingStage(declared: readonly string[]): boolean {
    const known = new Set(QUALIFICATION_STAGES.map((s) => s.stage));
    return declared.length === 0 || declared.some((name) => !known.has(name)) || declared.some((name) => RECORDING_STAGES.has(name));
}

export function requiredFamiliesForStages(declared: readonly string[]): readonly string[] {
    if (declaresRecordingStage(declared)) {
        // #1593 case 1: an interrupted repeat proves its own observed coaching lifecycle terminal, not a completed
        // practice loop. Keep every other recording/identity family. Unknown declarations and ANY stage that requires
        // practice_loop (including either full after-review stage) retain the original strict recording spine.
        const interruptedWithoutFullReview = declared.includes('session_interrupted_repeat') && declared.every((name) => {
            const stage = QUALIFICATION_STAGES.find((s) => s.stage === name);
            return stage !== undefined && !stage.requiredFamilies.includes('practice_loop');
        });
        return interruptedWithoutFullReview
            ? Object.freeze(REQUIRED_EVENT_FAMILIES.filter((family) => family !== 'practice_loop'))
            : REQUIRED_EVENT_FAMILIES;
    }
    const stageFamilies = declared.flatMap((name) => QUALIFICATION_STAGES.find((s) => s.stage === name)!.requiredFamilies);
    return Object.freeze([...new Set<string>([...PRE_JOURNEY_EVENT_FAMILIES, ...stageFamilies])]);
}

/**
 * #1532 Codex P1 r4120724715 (PM RETURN 5870036039) — THE SINGLETON RECEIPTS FOLLOW THE DECLARED STAGES TOO.
 *
 * The PO's manual order shares feedback AFTER the Analytics reload, which mints a new journey. That feedback-only
 * journey never starts or saves a take, so demanding `session_started` / `session_saved` exactly once of it held every
 * good run. It must still receive its own boot's positive control exactly once; any recording (or empty/unknown)
 * declaration keeps the full singleton set unchanged.
 */
export function exactlyOnceFamiliesForStages(declared: readonly string[]): readonly string[] {
    return declaresRecordingStage(declared)
        ? EXACTLY_ONCE_RECEIPT_FAMILIES
        : EXACTLY_ONCE_RECEIPT_FAMILIES.filter((family) => PRE_JOURNEY_EVENT_FAMILIES.includes(family));
}
