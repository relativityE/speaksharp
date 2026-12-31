/**
 * G03 (#1548 A2, APP-G4; #1716 = #1697 leaf a4f7b939): on the saved review's own page, the repeat result names the
 * MEASURED delivery metric, never whether the coaching tip was followed.
 *
 * The expected copy is written here from the accepted product contract (#1697) and the server's derivation
 * (`advance_recommendation_attempt`, migration 20260731130000), not imported from `ProgressPanel`. Rows carry closed
 * codes and booleans only: no session or recommendation id, no shown text.
 *
 * Contract (Sam 1793009891.923779, Elon 1793010094.153359 + 1793010122.691439):
 * - the recommendation is bound by source session, formula version and account; the attempt by that recommendation and
 *   `practice_session_id` = this journey's saved repeat take, and it must be the newest (the panel renders the newest);
 * - without those bindings nothing is navigated (`loadSessionProgress` can reconcile) and the row is HOLD;
 * - "ran unlinked" needs this journey's one proceeding press to be an unlinked `direct` press; anything else is
 *   "linkage unverified";
 * - a missing or wrong line is FAIL only on the exact route with the panel settled in its eligible state.
 */

export const REPEAT_METRIC_ROW = 'repeat result names the measured metric';
/** `PROGRESS_FORMULA_VERSION` (buildProgressEvaluation.ts) that the recommendation must be bound to. */
export const PROGRESS_FORMULA = 'clarity_v1';

type Metric = 'filler_rate' | 'pace' | 'clear_delivery';
type Direction = 'decrease' | 'increase' | 'maintain';
const METRIC_LABEL: Readonly<Record<Metric, string>> = { filler_rate: 'Filler rate', pace: 'Pace', clear_delivery: 'Clear delivery' };
const DIRECTION_LABEL: Readonly<Record<Direction, string>> = { decrease: 'decrease toward', increase: 'increase toward', maintain: 'maintain at' };
export const SCOPE_LINE = 'This comparison measures delivery, not whether the coaching tip was followed.';
/** The pre-#1697 verdict on the tip. Its presence is a FAIL in the review-owned path. */
export const LEGACY_PHRASE = 'practiced direction';

const isMetric = (value: unknown): value is Metric => value === 'filler_rate' || value === 'pace' || value === 'clear_delivery';
const isDirection = (value: unknown): value is Direction => value === 'decrease' || value === 'increase' || value === 'maintain';
export const normalizeLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

export interface RecommendationRow { targetMetric: unknown; targetDirection: unknown; targetValue: unknown; targetUnits: unknown }
export interface ValidRecommendation { metric: Metric; direction: Direction; value: number; units: string }

export function validRecommendation(row: RecommendationRow): ValidRecommendation | null {
    const { targetMetric, targetDirection, targetValue, targetUnits } = row;
    if (!isMetric(targetMetric) || !isDirection(targetDirection)) return null;
    if (typeof targetValue !== 'number' || !Number.isFinite(targetValue)) return null;
    if (typeof targetUnits !== 'string' || targetUnits.trim().length === 0) return null;
    return { metric: targetMetric, direction: targetDirection, value: targetValue, units: targetUnits };
}

/** The full target sentence; clear delivery shows its saved value rounded, the other metrics as stored. */
export function expectedTargetLine(rec: ValidRecommendation): string {
    const value = rec.metric === 'clear_delivery' ? Math.round(rec.value) : rec.value;
    return normalizeLine(`Separate delivery comparison: ${METRIC_LABEL[rec.metric]} (saved target: ${DIRECTION_LABEL[rec.direction]} ${value} ${rec.units}).`);
}

/**
 * The outcome sentence for a stored attempt. `moved` follows the server: decrease strictly lower, increase strictly
 * higher, maintain the same or higher.
 */
export function expectedOutcomeLine(rec: ValidRecommendation, attempt: { lifecycle: string; outcome: string | null }): string {
    const metric = METRIC_LABEL[rec.metric];
    if (attempt.lifecycle === 'pending') return 'Your linked repeat is pending.';
    if (attempt.outcome === 'not_comparable') return `${metric} could not be compared for this repeat.`;
    if (attempt.outcome !== 'moved' && attempt.outcome !== 'did_not_move') return 'The stored repeat was not completed.';
    const moved = attempt.outcome === 'moved';
    if (rec.direction === 'maintain') {
        return moved ? `${metric} stayed the same or increased compared with the original session.`
            : `${metric} decreased compared with the original session.`;
    }
    const comparative = rec.direction === 'decrease' ? 'lower' : 'higher';
    return moved ? `${metric} was ${comparative} on the repeat than in the original session.`
        : `${metric} was not ${comparative} on the repeat than in the original session.`;
}

/** A tapped event as the journey keeps it: the name and its closed outcome fields only. */
export interface PressEvent { event: string; fields?: Readonly<Record<string, string | number | boolean>> }
export type Linkage =
    | { kind: 'linked'; linkedAttempt: 'ok' | 'unobserved' }
    | { kind: 'unlinked' }
    /** `contradictory` is telemetry that disagrees with itself; missing telemetry is not. */
    | { kind: 'unverified'; reason: string; contradictory: boolean };

const PROCEEDING = new Set(['accept_linked', 'open_session', 'open_focus_setup', 'open_practice']);

/**
 * This journey's practice press, from the events inside its repeat window. The press handler sets `link_state` and
 * `action` together with `linked_repeat`, and `action_seq` binds the linked attempt to that press.
 */
export function pressLinkage(events: readonly PressEvent[]): Linkage {
    const presses = events.filter((e) => e.event === 'saved_review_practice_action' && PROCEEDING.has(String(e.fields?.action)));
    if (presses.length === 0) return { kind: 'unverified', reason: 'no_proceeding_press', contradictory: false };
    if (presses.length > 1) return { kind: 'unverified', reason: 'multiple_proceeding_presses', contradictory: true };
    const { action, link_state: linkState, action_seq: seq } = presses[0].fields ?? {};
    if (action === 'accept_linked' && linkState === 'linked') {
        const attempts = events.filter((e) => e.event === 'saved_review_linked_attempt' && e.fields?.action_seq === seq);
        if (attempts.length > 1) return { kind: 'unverified', reason: 'multiple_linked_attempts', contradictory: true };
        if (attempts.length === 1 && attempts[0].fields?.outcome !== 'ok') return { kind: 'unverified', reason: 'linked_attempt_not_ok', contradictory: true };
        return { kind: 'linked', linkedAttempt: attempts.length === 1 ? 'ok' : 'unobserved' };
    }
    if (action !== 'accept_linked' && linkState === 'direct') return { kind: 'unlinked' };
    return { kind: 'unverified', reason: 'press_state_inconsistent', contradictory: true };
}

/** One attempt row as read: its stored state, `accepted_at` (ordering only) and whether it is bound to this repeat. */
export interface ServerAttempt { lifecycle: unknown; outcome: unknown; acceptedAt: unknown; isThisRepeat: boolean; id: unknown }

/**
 * The resolved lifecycle → outcome pairs `advance_recommendation_attempt` writes (migration 20260731130000). Each
 * value is checked as a PAIR: an incoherent combination such as abandoned + moved is not judged.
 */
const RESOLVED_PAIRS: Readonly<Record<string, readonly string[]>> = {
    completed: ['moved', 'did_not_move'],
    not_comparable: ['not_comparable'],
    abandoned: ['not_completed'],
};

/**
 * The server rows, from two separate reads: `newest` is the recommendation's newest two attempts by accepted_at
 * (ordering and ties), and `boundCount` is how many attempts carry `practice_session_id` = this journey's saved
 * repeat take (read with limit 2, so 2 means "more than one"). No schema constraint makes that binding unique.
 */
export type ServerEvidence =
    | { kind: 'read'; recommendation: RecommendationRow | null; newest: readonly ServerAttempt[]; boundCount: number; boundId: unknown }
    | { kind: 'read_failed' };

export interface ExpectedLines { metric: Metric; direction: Direction; target: string; outcome: string }
export type Prerequisite = { observe: true; expected: ExpectedLines } | { observe: false; reason: string; detail: string };

const hold = (reason: string, detail: string): Prerequisite => ({ observe: false, reason, detail });

/** Whether the page may be opened at all. Every `observe: false` is a HOLD written without navigating. */
export function repeatMetricPrerequisites(server: ServerEvidence, linkage: Linkage): Prerequisite {
    if (server.kind === 'read_failed') return hold('server_read_failed', 'the recommendation or attempt could not be read');
    if (server.boundCount > 1) return hold('multiple_bound_attempts', 'more than one attempt is bound to this repeat take');
    if (server.boundCount < 1) {
        if (linkage.kind === 'unlinked') return hold('ran_unlinked', 'the repeat ran unlinked, so the review-owned comparison is not reachable');
        if (linkage.kind === 'unverified') return hold('linkage_unverified', `linkage unverified (${linkage.reason}) and no attempt is bound to this repeat`);
        return hold('repeat_unbound', 'no resolved attempt is bound to this journey\'s repeat take');
    }
    // A server row bound to this repeat take proves the link. Missing telemetry does not weaken it; telemetry that
    // contradicts itself, or an unlinked press, does.
    if (linkage.kind === 'unlinked') return hold('linkage_contradiction', 'the press ran unlinked but an attempt is bound to its repeat');
    if (linkage.kind === 'unverified' && linkage.contradictory) {
        return hold('linkage_contradiction', `the press telemetry is contradictory (${linkage.reason}) although an attempt is bound to its repeat`);
    }
    if (!server.recommendation) return hold('no_recommendation', 'no recommendation is bound to the first session');
    const rec = validRecommendation(server.recommendation);
    if (!rec) return hold('recommendation_invalid', 'the bound recommendation has no valid structured target');
    // The two reads must agree: the sole bound attempt from the bound read IS the newest row, and the newest two contain
    // no second bound attempt (a duplicate inserted between the reads would otherwise pass). Ids stay in memory only.
    if (server.newest.filter((a) => a.isThisRepeat).length > 1) return hold('multiple_bound_attempts', 'the newest attempts contain more than one bound to this repeat take');
    const [attempt, next] = server.newest;
    if (!attempt?.isThisRepeat) return hold('not_newest_attempt', 'another attempt is newer than this repeat\'s, so the panel would not show it');
    if (typeof server.boundId !== 'string' || server.boundId.length === 0 || attempt.id !== server.boundId) {
        return hold('bound_read_mismatch', 'the bound attempt and the newest attempt are not the same row');
    }
    // The panel reads the newest by accepted_at with no tie-break: a tie leaves which row it shows undetermined.
    const acceptedAt = (a: ServerAttempt) => (typeof a.acceptedAt === 'string' ? Date.parse(a.acceptedAt) : Number.NaN);
    if (!Number.isFinite(acceptedAt(attempt))) return hold('attempt_order_unknown', 'the bound attempt has no readable accepted_at');
    if (next && !(acceptedAt(next) < acceptedAt(attempt))) {
        return hold('newest_attempt_ambiguous', 'another attempt ties with or is not older than this repeat\'s, so the panel\'s row is undetermined');
    }
    if (attempt.lifecycle === 'pending') return hold('repeat_unresolved', 'the bound attempt is still pending');
    const outcomes = typeof attempt.lifecycle === 'string' && Object.prototype.hasOwnProperty.call(RESOLVED_PAIRS, attempt.lifecycle)
        ? RESOLVED_PAIRS[attempt.lifecycle] : [];
    if (typeof attempt.lifecycle !== 'string' || typeof attempt.outcome !== 'string' || !outcomes.includes(attempt.outcome)) {
        return hold('attempt_state_unknown', 'the bound attempt has an unknown or incoherent lifecycle/outcome pair, so no copy is expected');
    }
    const resolved = { lifecycle: attempt.lifecycle, outcome: attempt.outcome };
    return { observe: true, expected: { metric: rec.metric, direction: rec.direction, target: expectedTargetLine(rec), outcome: expectedOutcomeLine(rec, resolved) } };
}

/**
 * What the page showed. `state` is `eligible` only on the exact route with the panel settled in its eligible branch;
 * the lines are the three attempt lines' text, or null when absent.
 */
export interface PanelObservation {
    state: 'eligible' | 'wrong_route' | 'not_settled' | 'error' | 'insufficient' | 'ineligible' | 'closed' | 'unreadable';
    target: string | null; outcome: string | null; scope: string | null; legacyPhrase: boolean;
    /**
     * Whether the page stayed open, on the route and settled eligible through every text read, and every read either
     * returned text or found the element absent. A read that failed, or a page that changed during the reads, is not
     * evidence that a line is missing.
     */
    readsStable: boolean;
}

export function repeatMetricWordingVerdict(expected: ExpectedLines, page: PanelObservation): {
    verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, string | boolean | null>;
} {
    const base = { metric: expected.metric, direction: expected.direction, panelState: page.state };
    if (page.state === 'eligible' && !page.readsStable) {
        return { verdict: 'HOLD', detail: 'the panel closed, moved or became unreadable while its lines were read', evidence: { ...base, panelState: 'unreadable' } };
    }
    if (page.state !== 'eligible') {
        return { verdict: 'HOLD', detail: `the review-owned comparison was not observed in its eligible state (${page.state})`, evidence: base };
    }
    const same = (shown: string | null, wanted: string) => shown !== null && normalizeLine(shown) === wanted;
    const evidence = {
        ...base,
        targetShown: page.target !== null, targetMatches: same(page.target, expected.target),
        outcomeShown: page.outcome !== null, outcomeMatches: same(page.outcome, expected.outcome),
        scopeShown: page.scope !== null, scopeMatches: same(page.scope, SCOPE_LINE),
        legacyPhrase: page.legacyPhrase,
    };
    if (evidence.targetMatches && evidence.outcomeMatches && evidence.scopeMatches && !page.legacyPhrase) {
        return { verdict: 'PASS', detail: 'the repeat result names the measured delivery metric, its saved target and the stored outcome', evidence };
    }
    return { verdict: 'FAIL', detail: 'a verified, settled comparison does not name the measured metric exactly as the contract requires', evidence };
}

/**
 * Both Focus legs (J3.a, J3.b). A saved take that names no point gives its repeat no target and nothing to compare: no attempt is stored
 * and no comparison is shown. A saved take whose verified missed point became the target (`saved-target-correct`) is the other case:
 * then exactly one attempt is stored, and that same row binds this take and this repeat. It is never credit for a comparison.
 * A comparable first take that names no point still links its repeat for the delivery number alone: `firstTake: 'eligible'` (its own saved
 * evaluation), a linked press and the same one attempt on both takes.
 * J1.b keeps both comparison rows unchanged.
 */
export const NO_COMPARISON_ROW = 'no repeat comparison is shown or stored without a target';
export interface NoComparisonInput {
    /** The reason the same-target row PASSed with: `no-target-correct` or `saved-target-correct`; anything else establishes neither. */
    sameTargetReason: string | null;
    linkage: Linkage;
    /** What the first take's own saved evaluation says; absent or 'unknown' = not read, so a linked press is not explained. */
    firstTake?: 'eligible' | 'ineligible' | 'unknown';
    /** Attempts bound to the repeat take, and attempts on the first take's recommendations; null = a read failed. */
    stored: { boundToRepeat: number; onSource: number; sameAttempt: boolean } | null;
    page: { state: PanelObservation['state']; attemptLines: number; readsStable: boolean } | null;
}

/** One reading of the Progress panel: what is visible at that moment. */
export interface PanelReading { loading: boolean; alert: boolean; eligible: boolean; insufficient: boolean; ineligible: boolean; attemptLines: number }
/**
 * The state one reading establishes. The eligible panel can also carry an alert (a failed action or a pending repeat), so an
 * alert is never settled, whatever else is shown.
 */
export function panelReadingState(r: PanelReading): 'error' | 'not_settled' | 'eligible' | 'insufficient' | 'ineligible' {
    if (r.alert) return 'error';
    if (r.loading) return 'not_settled';
    return r.eligible ? 'eligible' : r.insufficient ? 'insufficient' : r.ineligible ? 'ineligible' : 'not_settled';
}
/** Two readings judged together: stable only when both are the same state, in the journey's own document. */
export function panelFromReadings(first: PanelReading, second: PanelReading, sameDocument: boolean): NonNullable<NoComparisonInput['page']> {
    const [a, b] = [panelReadingState(first), panelReadingState(second)];
    return { state: a === b ? a : b === 'error' || a === 'error' ? 'error' : 'not_settled',
        attemptLines: Math.max(first.attemptLines, second.attemptLines), readsStable: a === b && sameDocument };
}

/** How long the panel of the asked-for take may need to settle, and how often it is read. */
export const NO_COMPARISON_PANEL_MS = 45_000;
const NO_COMPARISON_POLL_MS = 250;
/**
 * The Progress panel of ONE take. J3.b opens it from the repeat's own page, whose panel can still be on screen after the router
 * move and is just as settled (the short fixture's takes are both ineligible). Reading that one first and the first take's
 * loading panel second held the row on a correct product, and could pass a comparison only the first take shows. So a reading
 * counts only while the loaded review beside the panel names `takeId` and the panel is not the one left on the earlier page (the
 * app rebuilds the page for each take, so that element is gone), before and after the pair, and two readings in a row must
 * settle on the same state; until then it keeps reading, bounded. Attempt lines seen in any counted reading are kept.
 */
export async function readSettledPanel(o: {
    takeId: string; shownTakeId: () => Promise<string | null>; ownPanel: () => Promise<boolean>; reading: () => Promise<PanelReading>; stillHere: () => Promise<boolean>;
    wait: (ms: number) => Promise<unknown>; now?: () => number; timeoutMs?: number;
}): Promise<NonNullable<NoComparisonInput['page']>> {
    const now = o.now ?? Date.now;
    const timeoutMs = o.timeoutMs ?? NO_COMPARISON_PANEL_MS;
    const deadline = now() + timeoutMs;
    const firstTakes = async (): Promise<boolean> => await o.shownTakeId() === o.takeId && await o.ownPanel();
    let last: NonNullable<NoComparisonInput['page']> = { state: 'not_settled', attemptLines: 0, readsStable: false };
    // The attempt cap only stops a frozen clock: each real attempt waits at least one poll.
    for (let i = 0; i <= Math.ceil(timeoutMs / NO_COMPARISON_POLL_MS); i += 1) {
        if (await firstTakes()) {
            const first = await o.reading();
            const second = await o.reading();
            const read = panelFromReadings(first, second, await firstTakes());
            last = { ...read, attemptLines: Math.max(read.attemptLines, last.attemptLines) };
            if (read.readsStable && ['eligible', 'insufficient', 'ineligible'].includes(read.state)) break;
        }
        if (now() >= deadline) break;
        await o.wait(NO_COMPARISON_POLL_MS);
    }
    return { ...last, readsStable: last.readsStable && await o.stillHere() };
}

/**
 * What must hold before the page is opened: a verified no-target repeat, a proven unlinked press and nothing stored. A repeat with the
 * saved target is decided here, without the page: its one stored attempt is the binding itself.
 */
export function noComparisonPrerequisite(input: Omit<NoComparisonInput, 'page'>): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; reason: string } | null {
    if (input.sameTargetReason === 'saved-target-correct') {
        if (input.linkage.kind !== 'linked') return { verdict: 'HOLD', detail: 'the practice press was not proven linked', reason: 'press_not_linked' };
        if (!input.stored) return { verdict: 'HOLD', detail: 'the stored attempts could not be read', reason: 'server_read_failed' };
        if (input.stored.boundToRepeat !== 1 || input.stored.onSource !== 1 || !input.stored.sameAttempt) {
            return { verdict: 'FAIL', detail: 'the repeat of the saved target is not bound by exactly one attempt on its own take', reason: 'target_attempt_not_bound_once' };
        }
        return { verdict: 'PASS', detail: 'the repeat had the saved target and exactly one attempt binds it to that take, so nothing is compared without a target', reason: 'target-bound-once' };
    }
    if (input.sameTargetReason !== 'no-target-correct') return { verdict: 'HOLD', detail: 'the repeat was not verified as correctly having no target', reason: 'no_target_unverified' };
    if (input.linkage.kind === 'linked' && input.firstTake === 'ineligible') {
        return { verdict: 'FAIL', detail: 'the repeat was linked although the first take is saved as not comparable', reason: 'linked_without_comparable_take' };
    }
    if (input.linkage.kind === 'linked' && input.firstTake === 'eligible') {
        if (!input.stored) return { verdict: 'HOLD', detail: 'the stored attempts could not be read', reason: 'server_read_failed' };
        if (input.stored.boundToRepeat !== 1 || input.stored.onSource !== 1 || !input.stored.sameAttempt) {
            return { verdict: 'FAIL', detail: 'the repeat of a comparable take is not bound by exactly one attempt on its own take', reason: 'delivery_attempt_not_bound_once' };
        }
        return { verdict: 'PASS', detail: 'the repeat had no point to practise; the first take is comparable, so exactly one attempt links their delivery numbers', reason: 'delivery-link-bound-once' };
    }
    if (input.linkage.kind !== 'unlinked') return { verdict: 'HOLD', detail: 'the practice press was not proven unlinked', reason: 'press_not_unlinked' };
    if (!input.stored) return { verdict: 'HOLD', detail: 'the stored attempts could not be read', reason: 'server_read_failed' };
    if (input.stored.boundToRepeat > 0 || input.stored.onSource > 0) return { verdict: 'FAIL', detail: 'an attempt is stored although the repeat had no target', reason: 'attempt_stored' };
    return null;
}

export function noComparisonVerdict(input: NoComparisonInput): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, string | number | boolean | null> } {
    const { page } = input;
    const evidence = { linkage: input.linkage.kind, boundToRepeat: input.stored?.boundToRepeat ?? null, onSource: input.stored?.onSource ?? null, sameAttempt: input.stored?.sameAttempt ?? null,
        panelState: page?.state ?? 'not_read', attemptLines: page?.attemptLines ?? null };
    const out = (verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, reason: string) => ({ verdict, detail, evidence: { ...evidence, reason } });
    const blocked = noComparisonPrerequisite(input);
    if (blocked) return out(blocked.verdict, blocked.detail, blocked.reason);
    if (!page || !page.readsStable || !['eligible', 'insufficient', 'ineligible'].includes(page.state)) {
        return out('HOLD', 'the Progress panel was not read in a settled state', 'panel_not_settled');
    }
    if (page.attemptLines > 0) return out('FAIL', 'the Progress panel shows a repeat comparison although the repeat had no target', 'comparison_shown');
    return out('PASS', 'the repeat had no target, so no attempt is stored and no repeat comparison is shown', 'no-comparison-correct');
}

/** J3.a: its take after the product switch is held for a few seconds, so it can never be compared, whatever its fillers. */
export const SHORT_TAKE_ROW = 'a take too short to compare stores no comparison';
export function shortTakeVerdict(input: {
    saved: boolean;
    evaluation: { state: 'observed'; eligible: boolean; exclusionReasons: readonly unknown[] } | { state: 'absent' | 'unread' | 'contradictory' };
    /** Targets stored for this take, and attempts bound to it; null = a read failed. */
    stored: { targets: number; attempts: number } | null;
    /** That take's own Progress panel (readSettledPanel); null = not opened. */
    page: NoComparisonInput['page'];
}): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, string | number | boolean | null> } {
    const { evaluation, stored, page } = input;
    const tooShort = evaluation.state === 'observed' && evaluation.exclusionReasons.includes('too_short');
    const out = (verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, reason: string) => ({ verdict, detail, evidence: { reason, evaluation: evaluation.state, tooShort,
        targets: stored?.targets ?? null, attempts: stored?.attempts ?? null, panelState: page?.state ?? 'not_read', attemptLines: page?.attemptLines ?? null } });
    if (!input.saved) return out('HOLD', 'the short take was not saved', 'short_take_not_saved');
    if (stored && (stored.targets > 0 || stored.attempts > 0)) return out('FAIL', 'a comparison is stored for a take too short to compare', 'short_take_comparison_stored');
    if (page && (page.attemptLines > 0 || (page.readsStable && page.state === 'eligible'))) return out('FAIL', 'Progress shows a comparison for a take too short to compare', 'short_take_comparison_shown');
    if (evaluation.state !== 'observed') return out('HOLD', 'the short take\'s saved evaluation was not read', 'short_take_evaluation_unread');
    if (evaluation.eligible) return out('FAIL', 'a take of a few seconds is saved as comparable', 'short_take_eligible');
    if (!tooShort) return out('HOLD', 'the take was not saved as too short, so it does not test this rule', 'short_take_not_too_short');
    if (!stored) return out('HOLD', 'the stored comparison rows could not be read', 'server_read_failed');
    if (!page || !page.readsStable || page.state !== 'ineligible') return out('HOLD', 'the short take\'s own Progress panel was not read as settled with no comparison', 'short_take_panel_not_settled');
    return out('PASS', 'the short take is saved as too short to compare, with no target and no attempt, and its own Progress page shows no comparison', 'no-comparison-too-short');
}
