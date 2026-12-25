/**
 * #1421 P1 — pre-journey receipts must belong to the BOOT that produced the selected journey.
 *
 * `account_identified` and `telemetry_positive_control` are emitted at sign-in, before the product
 * journey exists, so they cannot be journey-scoped. Scoping them only by identity, release, traffic
 * class and a 24-hour window let the SELECTED journey be missing both of its own receipts and still
 * qualify on another boot's.
 *
 * TWO EARLIER ATTEMPTS INFERRED THE BOOT FROM POSITION, AND BOTH WERE WRONG.
 *
 * The boot was identified as "after any earlier journey by the same identity, at or before this
 * journey begins". That premise does not hold: `ensureJourneyBoundary()` starts a NEW journey on every
 * non-product -> product transition, so one boot legitimately contains several journeys, while the
 * receipts are emitted once per boot. The position rule therefore either admitted another boot's
 * receipts (when the boundary rows were not fetched at all) or rejected the boot's OWN receipts
 * (once they were, because an earlier journey of the same boot became the lower bound). Ordering
 * cannot separate "new boot" from "re-entered the product", because that fact was not in the data.
 *
 * It is now. `boot_id` is minted once per page bootstrap and attached by the envelope, so a receipt
 * and a journey belong to the same boot iff they carry the same value. This is an equality check
 * against a declared authority, not an inference from timing — there is no window left to get wrong.
 *
 * FAILS CLOSED. Missing, malformed or conflicting boot authority HOLDs rather than guessing: a
 * qualification that cannot establish which boot produced the evidence has not qualified anything.
 *
 * This lives in a checked module, not in the query string, because the refusal is the whole point and
 * a rule expressed only in SQL cannot be driven by a casualty — which is exactly what the previous
 * version of this comment claimed while leaving the scope rule in SQL.
 */

export interface TimestampedEvent {
    event: string;
    /** Carried for diagnostics only. Nothing in this module infers a boundary from it any more. */
    timestamp?: string | number | null;
    journeyId?: string | null;
    /** The boot that emitted this row. Absent/blank is unusable authority, never a wildcard. */
    bootId?: string | null;
}


/**
 * The BOOT AUTHORITY for `journeyId`: the single `boot_id` its rows agree on, or a refusal.
 *
 * A journey whose rows carry no boot id, or disagree about it, has no authority to bind receipts to
 * and HOLDs — the same rule `resolveQualifyingIdentity` applies to identity, and for the same reason:
 * falling back to an unbound match is how a receipt from somewhere else becomes evidence.
 */
export function resolveBootAuthority(
    events: readonly TimestampedEvent[],
    journeyId: string,
): { ok: true; bootId: string } | { ok: false; reason: string } {
    const declared = new Set<string>();
    let sawSelectedRow = false;

    for (const row of events) {
        if (row?.journeyId !== journeyId) continue;
        sawSelectedRow = true;
        const bootId = typeof row.bootId === 'string' ? row.bootId.trim() : '';
        // A blank or absent id is UNUSABLE AUTHORITY, not an absent constraint. Skipping it here and
        // accepting the remaining rows would let one well-formed row speak for a journey whose other
        // rows disagree, which is the conflict case this is supposed to refuse.
        if (bootId.length === 0) {
            return {
                ok: false,
                reason: 'the selected journey has a row with no boot identity, so its boot cannot be established',
            };
        }
        declared.add(bootId);
    }

    if (!sawSelectedRow) {
        return {
            ok: false,
            reason: 'the selected journey produced no readable events, so there is no boot to bind its receipts to',
        };
    }
    if (declared.size > 1) {
        return {
            ok: false,
            reason: 'the selected journey reports more than one boot identity, so its boot is ambiguous',
        };
    }
    return { ok: true, bootId: [...declared][0] };
}

/** Whether a receipt row was emitted by the boot that produced the selected journey. */
export function receiptBelongsToBoot(row: TimestampedEvent, bootId: string): boolean {
    const declared = typeof row?.bootId === 'string' ? row.bootId.trim() : '';
    return declared.length > 0 && declared === bootId;
}

/** The pre-journey receipt families this boot actually produced. */
export function bootScopedReceiptFamilies(
    events: readonly TimestampedEvent[],
    bootId: string,
    preJourneyFamilies: readonly string[],
): string[] {
    const families = new Set(preJourneyFamilies);
    const found = new Set<string>();
    for (const row of events) {
        if (!families.has(row?.event)) continue;
        if (receiptBelongsToBoot(row, bootId)) found.add(row.event);
    }
    return [...found];
}

/**
 * #1421 P1 — THE READBACK MUST FETCH THE ROWS THE BOOT AUTHORITY IS CARRIED ON.
 *
 * The query restricted rows to `journey_id = <selected> OR event IN <pre-journey families>`. The
 * receipts are emitted under the PRE-PRODUCT journey, and the boot authority now has to be read off
 * BOTH the selected journey's rows and the receipt rows, so a query scoped to the selected journey id
 * cannot return what the qualification needs.
 *
 * The scope is every governed event for the bound identity in the release, traffic class and window.
 * That is safe: journey-scoped families are still selected by `journeyId === journeyId`, and receipts
 * are still admitted only by an exact `boot_id` match, so the extra rows can carry authority but
 * cannot become evidence.
 *
 * It is built here, as a value, so the scope is a contract a casualty can drive. The version this
 * replaces carried a comment claiming "a rule expressed only in SQL cannot be driven by a casualty"
 * and then left the rule in SQL, where two successive defects hid.
 */
/**
 * #1258 (RWT run 37514078995, F1): the readback MUST bound and order its own result. Without a LIMIT the PostHog query API
 * applies its default row cap and returns an arbitrary subset (no ORDER BY) — that run's identity needed 187 rows, and whole
 * journeys read as "never observed" although PostHog held them. The explicit cap is far above one run's volume; a result
 * that REACHES it is truncated and HOLDs (`readbackTruncated`), because an incomplete answer can never prove absence.
 */
export const READBACK_ROW_LIMIT = 10_000;
export const readbackTruncated = (rowCount: number): boolean => rowCount >= READBACK_ROW_LIMIT;

export function buildReadbackQuery(params: {
    windowHours: number;
    releaseSha: string;
    trafficType: string;
    qualifyingIdentity: string;
    governedEvents: readonly string[];
    quote: (value: string) => string;
}): string {
    const { windowHours, releaseSha, trafficType, qualifyingIdentity, governedEvents, quote } = params;
    const governedList = governedEvents.map(quote).join(', ');
    /**
     * #1421 P1 — SELECT WHAT THE QUALIFICATION READS, AND ONLY THAT.
     *
     * The boot id is the authority: without it the decoder reads undefined and every journey HOLDs.
     * The three property fields feed the stage invariants. They are named individually rather than
     * selecting the whole property bag, so the readback cannot carry transcript, feedback prose,
     * audio, a URL, a token or a free-form error even by accident — each field here is a closed-set
     * value or a governed opaque identifier.
     *
     * #1421 P1 `3984043475`: the ambient attempt and the attribution receipt's subject and verdict are
     * appended, never inserted, so every existing column keeps its position in the decoder.
     * #1421 P1s `3984043479` + `3984043486`: the stage a `stage_latency` or `transcript_authority` row names,
     * and the review receipt's two verdicts, appended the same way.
     * #1538 Codex P1 r4117960368: the coaching card's receipt fields that `focusCoachingRendered` reads — a
     * closed-set surface, a closed-set phase and a boolean — appended the same way. Without them every genuine
     * Focus Points journey held as "rendered no AI coaching" although the receipt was received.
     * #1258 (#1563, Codex r4196394184): the outcome-correlation fields — closed enums and bounded integers — appended the
     * same way, so the received Practice-again press→arrival and feedback submit→outcome can be paired.
     * Codex r4197007868: plus the producer time `$ts` (`producer_ts`), which orders that pairing — the received
     * `timestamp` is the flush's capture time, shared by events drained together.
     * #1593 (Sam 15:51, case-1 contract): the coaching lifecycle's opaque request id, the ORIGIN attempt it started under
     * and its closed end reason, appended the same way, so an interrupted repeat take can prove its own request was
     * explicitly superseded rather than having supersession inferred from a missing render. Plus the request's origin
     * boot and the accepted repeat Start (`recording_intent` kind/outcome) that proves the A → repeat → B transition.
     * Sam (16:44:51): plus the review's own Repeat press (`journey_step` step/option_selected), so the repeat is the
     * button the review offered, never a generic Start.
     * Nightly 51804393186 (J4.a): the attribution receipt's closed `receipt_path`, appended the same way. The Retry Save stage
     * reads it, but it was never selected, so every genuine Retry Save receipt held as "not the retry_full_save path".
     * tests/unit/readbackSelectCoversStageRules.test.ts now fails when a stage rule reads a property this SELECT lacks.
     */
    return `
        SELECT event, timestamp, properties.journey_id AS journey_id, properties.boot_id AS boot_id,
               properties.outcome AS outcome, properties.to_state AS to_state,
               properties.acquired_candidate_id AS acquired_candidate_id,
               properties.expected_candidate_id AS expected_candidate_id,
               properties.candidate_id AS candidate_id,
               properties.engine AS engine, properties.runtime_version AS runtime_version,
               properties.attempt_id AS attempt_id, properties.attempt_seq AS attempt_seq,
               properties.subject_boot_id AS subject_boot_id, properties.subject_journey_id AS subject_journey_id,
               properties.subject_attempt_id AS subject_attempt_id, properties.subject_attempt_seq AS subject_attempt_seq,
               properties.attribution_status AS attribution_status,
               properties.stage AS stage, properties.transcript_visibly_present AS transcript_visibly_present,
               properties.digests_match AS digests_match,
               properties.transport_initialized AS transport_initialized,
               properties.flush_outcome AS flush_outcome,
               properties.dropped_count AS dropped_count,
               properties.comparison_evidence_document_id AS comparison_evidence_document_id,
               properties.review_surface AS review_surface, properties.phase AS phase,
               properties.suggestions_present AS suggestions_present,
               properties.action AS action, properties.action_seq AS action_seq,
               properties.intended_route AS intended_route, properties.route_class AS route_class,
               properties.link_state AS link_state, properties.submit_seq AS submit_seq,
               properties.error_category AS error_category,
               properties.$ts AS producer_ts,
               properties.persisted AS persisted,
               properties.diagnostic_request_id AS diagnostic_request_id,
               properties.origin_attempt_id AS origin_attempt_id,
               properties.end_reason AS end_reason,
               properties.origin_boot_id AS origin_boot_id,
               properties.intent_kind AS intent_kind, properties.intent_outcome AS intent_outcome,
               properties.step AS step, properties.option_selected AS option_selected,
               properties.render_target_attempt_id AS render_target_attempt_id,
               properties.receipt_path AS receipt_path
        FROM events
        WHERE timestamp > now() - INTERVAL ${Math.floor(windowHours)} HOUR
          AND properties.release_sha = ${quote(releaseSha)}
          AND properties.traffic_type = ${quote(trafficType)}
          AND distinct_id = ${quote(qualifyingIdentity)}
          AND event IN (${governedList})
        ORDER BY timestamp ASC
        LIMIT ${READBACK_ROW_LIMIT}
    `;
}

/** A decoded readback row as the stage evaluation sees it. */
export interface StageEvidenceRow extends TimestampedEvent {
    properties?: Record<string, unknown> | null;
}

/**
 * #1421 P1 `3984043475` — THE ROWS A STAGE IS JUDGED ON.
 *
 * This journey's own rows and the pre-journey receipts, as before, plus any attribution receipt whose
 * SUBJECT is this journey. A Retry Save emits its receipt under whatever journey is ambient when the
 * server verdict settles, so a scope of "rows carrying this journey id" never sees it. Locating it by
 * subject journey only brings it into view: whether it counts is decided by
 * `savedTakesHaveOneVerifiedReceipt`, which requires an exact subject match and the same boot. A receipt
 * naming another journey stays out, so it can never qualify the ambient journey it was emitted under.
 */
export function stageEvidenceRows<T extends StageEvidenceRow>(
    events: readonly T[],
    journeyId: string,
    preJourneyFamilies: readonly string[],
): T[] {
    const preJourney = new Set(preJourneyFamilies);
    return events.filter((row) => row?.journeyId === journeyId
        || preJourney.has(row?.event)
        || (row?.event === 'model_attribution_receipt' && row?.properties?.subject_journey_id === journeyId));
}
