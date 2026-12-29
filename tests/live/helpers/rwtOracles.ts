/**
 * #1532 — pure, dependency-free RWT oracles (unit-tested in tests/unit/rwtOracles1532.test.ts), closing the open
 * Codex P1s on b5071da25. Content-free: verdicts, fixed details and counts only.
 */
import type { Verdict } from './rwtAcceptance';
import type { FocusRailStatus as IdentityRailStatus, SavedFocusEvidenceRow, SavedFocusIdentityObservation, SavedFocusPointIdentity } from './rwtSavedFocusIdentity';

/**
 * r4105978609 — the pre-credential surface is approved only when the app's centralized readiness authority
 * (`data-app-visible-ready`, via the shared `waitForAppVisibleReady`) agreed. A visible form is not readiness proof.
 */
export function surfaceReadinessFailures(appVisibleReady: boolean): string[] {
    return appVisibleReady ? [] : ['the app never reported data-app-visible-ready; the route is not committed'];
}

export type FocusRailStatus = 'pending' | 'partial' | 'covered' | 'missing' | 'unverified';

/**
 * r4105978619 — exact per-point expectations. `partial` must be PARTIAL (the partial fixture exists to exercise the
 * yellow state); the retired loose `not-covered-or-partial` matches nothing, so a manifest still using it fails.
 */
export function focusPointMeetsExpectation(expected: string, got: FocusRailStatus | null): boolean {
    if (expected === 'covered' || expected === 'partial' || expected === 'missing') return got === expected;
    return false;
}

/** The product persists covered OR partial evidence as detected, so the expected detected count includes partial. */
export function detectedCountExpected(expectedFinal: readonly string[]): number {
    return expectedFinal.filter((e) => e === 'covered' || e === 'partial').length;
}

/**
 * #1532 Codex P2 r4127572206 (PM RETURN 5879843525) — spoken points change LIVE. Every point expected to finish detected
 * FULLY must turn green during speech. PO 2026-12-25: a point made only in part stays open until Stop, so one expected
 * `partial` or `missing` is not required to change (`marker timing vs audio` fails it if it does). Judged PER POINT — a count would let a wrong point's change stand in for the partial one. The
 * live state need not already be the final verdict (the final verdict is checked separately after Stop).
 */
export const expectsLiveChange = (expected: string): boolean => expected === 'covered';

export function liveChangeFailures(
    expectedFinal: readonly string[],
    firstChange: ReadonlyArray<{ status: string } | null | undefined>,
): number[] {
    return expectedFinal.flatMap((expected, i) => (expectsLiveChange(expected) && !expectsLiveChange(firstChange[i]?.status ?? '') ? [i] : []));
}

/**
 * r4105978630 — retention is proven only AFTER the run-owned account is deleted: the report must still exist and its
 * user link must be cleared (user_issue_reports.user_id ON DELETE SET NULL). Anything unproven is HOLD, never PASS.
 */
export function feedbackRetentionVerdict(input: {
    reportId: string | null;
    deletion: 'deleted' | 'failed';
    read: { error: boolean; rows: ReadonlyArray<{ user_id: unknown }> } | null;
}): { verdict: Verdict; detail: string; evidence: Record<string, number | boolean> } {
    if (!input.reportId) {
        return { verdict: 'HOLD', detail: 'no report was stored exactly once, so retention after deletion cannot be checked', evidence: { checked: false } };
    }
    if (input.deletion !== 'deleted' || !input.read) {
        return { verdict: 'HOLD', detail: 'the run-owned account deletion did not complete; retention after deletion is unproven', evidence: { checked: false } };
    }
    if (input.read.error) {
        return { verdict: 'HOLD', detail: 'the post-deletion report read failed; retention is unproven', evidence: { checked: false } };
    }
    const rows = input.read.rows.length;
    const unlinked = rows === 1 && input.read.rows[0].user_id === null;
    if (unlinked) {
        return { verdict: 'PASS', detail: 'after the account was deleted, the report is still stored with its user link cleared', evidence: { rows, userLinkCleared: true } };
    }
    return {
        verdict: 'FAIL',
        detail: rows === 0 ? 'the report was deleted with the account' : 'after deletion the report is not exactly one row with its user link cleared',
        evidence: { rows, userLinkCleared: false },
    };
}

/** The content-free timing fields of the app's own `private_model_acquisition_success` receipt. */
export interface AcquisitionTiming {
    cacheResult?: string;
    completeness?: string;
    downloadMs?: number | null;
    initMs?: number | null;
    totalMs?: number | null;
}

/**
 * v12 preflight (PM 5859727542) — first-use DOWNLOAD vs engine SETUP timing, taken from the app's own acquisition
 * receipt (`download_ms` / `init_ms`, measured by the app, never estimated here). The FIRST acquisition in the journey
 * is the first-use cost. PASS only when both halves were measured (`measurement_completeness: complete`); a missing
 * receipt, a partial measurement or a missing half is HOLD — timing that was not measured is never reported as measured.
 * This row records timing; it applies no performance threshold.
 */
export function acquisitionTimingVerdict(receipts: readonly AcquisitionTiming[]): {
    verdict: Verdict; detail: string; evidence: Record<string, string | number | boolean | null>;
} {
    const first = receipts[0];
    const count = receipts.length;
    if (!first) return { verdict: 'HOLD', detail: 'no model acquisition receipt was sent, so download vs setup timing is unobserved', evidence: { acquisitions: 0 } };
    // Browser-sent receipt fields (what the page sent to PostHog), not the PostHog-received readback.
    const evidence = {
        evidenceClass: 'browser_sent', acquisitions: count, cacheResult: first.cacheResult ?? null,
        completeness: first.completeness ?? null, downloadMs: first.downloadMs ?? null, initMs: first.initMs ?? null,
        totalMs: first.totalMs ?? null,
    };
    // PM 5860859136: a first-use DOWNLOAD claim needs a proven cold acquisition (`cache_result: miss`).
    if (first.cacheResult !== 'miss') {
        return { verdict: 'HOLD', detail: `the first acquisition was not a cold download (cache_result ${first.cacheResult ?? 'absent'}), so first-use download timing is not shown`, evidence };
    }
    const measured = first.completeness === 'complete'
        && typeof first.downloadMs === 'number' && typeof first.initMs === 'number';
    return measured
        ? { verdict: 'PASS', detail: 'the cold first-use model download and engine setup were measured separately by the app', evidence }
        : { verdict: 'HOLD', detail: 'the first acquisition was not completely measured, so download vs setup cannot be separated', evidence };
}

/**
 * #1538 (PROPOSAL for PM, 2026-09-28) — FOCUS COACHING PROVENANCE. The saved pair is Focus coaching only when the
 * server generated it from the saved point results (`gemini_coaching_focus_v1`), and the page asked as a client that
 * reads that provenance (`accepted_coaching_versions`). A legacy request is answered with a relabelled v1 copy, so it
 * cannot prove what the person saw was Focus provenance. No saved version is a HOLD, never a pass.
 */
export function focusCoachingProvenanceVerdict(input: { savedVersion: string | null | undefined; acceptedVersions: unknown }): {
    verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string;
} {
    const capable = Array.isArray(input.acceptedVersions) && input.acceptedVersions.includes('gemini_coaching_focus_v1');
    if (typeof input.savedVersion !== 'string' || input.savedVersion === '') {
        return { verdict: 'HOLD', detail: 'no saved coaching version to read' };
    }
    if (input.savedVersion !== 'gemini_coaching_focus_v1') {
        return { verdict: 'FAIL', detail: `saved pair is ${input.savedVersion}: not generated from the saved point results` };
    }
    if (!capable) return { verdict: 'FAIL', detail: 'the coaching request did not declare it reads Focus provenance' };
    return { verdict: 'PASS', detail: 'saved pair generated from the saved point results; the request declared Focus provenance' };
}

/**
 * #1532 Codex P1 r4119969323 (PM RETURN 5866220417) — READBACK STAGES ARE BOUND TO THE JOURNEY THAT EXERCISED THEM.
 *
 * A reload mints a new journey id. The full suites follow the PO's manual v12 order (PM RETURN 5870036039): Analytics
 * (list, PDF, detail, reload) BEFORE Share feedback, so feedback lands in the journey the reload minted. Each stage set
 * is bound to the journey that exercised it — never one journey claimed for events that span two: the recording stages bind to the
 * journey of the FIRST canary `session_saved` (the take the suite verifies); `share_feedback` to the journey of the
 * first canary `feedback_submit`; `session_pdf_export` to the journey of the first canary `session_pdf_downloaded` (live, with
 * action-time bindings: the first one sent at or after its own capture, so J1.a's PDF is proved for its own take, not merely first
 * globally — Sam, Dec 24 ruling 3; any other PDF event is report-only). Every other canary journey is reported, never qualified. A required anchor that was
 * never sent is listed in `missingBindings` (fail closed), never dropped. A feedback-only journey is qualified against
 * its own stage families, singletons and (no) acquisition — `exactlyOnceFamiliesForStages` / `declaresRecordingStage`.
 */
export type { ReadbackBinding } from './rwtAcceptance';
import type { ReadbackActionBinding, ReadbackActionStage, ReadbackBinding } from './rwtAcceptance';
import { correlateFeedbackAttempts, correlatePracticePresses, type CorrelationEvent } from '../../../frontend/src/services/telemetry/outcomeCorrelation';
export interface ReadbackPlan {
    journeys: ReadbackBinding[];
    reportedJourneyIds: string[];
    missingBindings: string[];
    /** #1258 F3: one closed, content-free reason per missing binding label; present only when something is missing. */
    bindingReasons?: Record<string, BindingMissReason>;
    /** #1258 F3 (PO 2026-10-11): the binding-relevant event order, ids relabelled; present only when something is missing. */
    bindingSequence?: string;
}

/** #1258 F3 — why `AnalyticsTap.captureActionBinding` did or did not snapshot an action's identity (closed set). */
export type ActionCaptureOutcome = 'captured' | 'invalid_identity_input' | 'not_analytics_page' | 'no_current_boot_control'
    | 'route_not_analytics' | 'boot_not_on_analytics' | 'no_journey';
export interface ActionCaptureAttempt { stage: ReadbackActionStage; outcome: ActionCaptureOutcome; at?: number }
/** #1258 F3 — why the oracle left a declared binding unbound (closed set; `no_capture/<outcome>` names the capture's refusal). */
export type BindingMissReason = 'take_not_started' | 'anchor_not_sent' | 'duplicate_capture' | 'identity_mismatch'
    | 'boot_not_latest' | 'route_not_latest' | 'anchor_mismatch' | 'no_capture' | `no_capture/${Exclude<ActionCaptureOutcome, 'captured'>}`
    | 'no_take' | 'ambiguous_take' | 'db_take_mismatch';

/** A recording take the RUN pressed and saw record, identified by the Start the page sent — never by its save. */
export interface ExpectedTake { attemptId: string; journeyId: string }

/**
 * #1532 Codex P1 r4124290575 (PM RETURN 5874333083) — THE TAKE STARTED AT OR AFTER `fromIndex` IN THE SENT STREAM.
 *
 * `session_started` is pushed only after a Start actually reaches recording (a refused or failed Start throws before it,
 * `useSessionLifecycle`), so the first canary `session_started` inside the window the suite noted around a take's Start
 * IS that take's attempt. Its identity is therefore known even if the take's `session_saved` never
 * arrives — which is exactly the case a save-anchored binding could not see. Null (no Start sent) is a named HOLD upstream.
 */
export function takeStartedAfter(
    events: readonly { event: string; journeyId?: string; attemptId?: string; trafficType?: string }[],
    fromIndex: number,
    toIndex: number = events.length,
): ExpectedTake | null {
    // Bounded to the take's own window: a later, unrelated Start (e.g. next-Start) must never be mistaken for it.
    for (const e of events.slice(Math.max(0, fromIndex), Math.max(0, toIndex))) {
        if (e.event === 'session_started' && e.trafficType === 'canary' && e.journeyId && e.attemptId) {
            return { attemptId: e.attemptId, journeyId: e.journeyId };
        }
    }
    return null;
}

export function bindReadbackJourneys(
    events: readonly {
        event: string; at: number; journeyId?: string; trafficType?: string; bootId?: string; releaseSha?: string;
        journeyStep?: string; toRoute?: string;
    }[],
    /**
     * `takes` (#1532 Codex P1 r4124290575, PM RETURNs 5873754861 / 5874333083): the recording takes the run itself pressed —
     * the first take and the save-producing Practice-again take — each identified by the Start the page sent
     * (`takeStartedAfter`), independently of whether its save arrived. `/analytics` → `/session` stays inside the journey the
     * Analytics reload minted, so the repeat take shares that journey with feedback/PDF and with UNSAVED repeat/next-Start
     * takes; each binding therefore names its expected `attemptIds`, and the recording singletons are judged per attempt.
     * Only the first take's binding carries the first-download receipt (the repeat load is a warm cache hit by construction).
     * Without `takes`, the first recording binding falls back to the first canary `session_saved`.
     */
    plan: {
        recording: readonly string[];
        repeatRecording?: readonly string[];
        takes?: { first: ExpectedTake | null; repeat?: ExpectedTake | null };
        feedback: boolean;
        pdfExport?: boolean;
        /** #1258 (#1563): the journey of the first canary Practice-again press is read back for press→arrival. */
        practiceAgain?: boolean;
        /** Present in live suites: strict action-time binding is mandatory, even if the decoded anchor exists. */
        actionBindings?: readonly ReadbackActionBinding[];
        /** #1258 F3: the tap's capture outcomes, so an absent action binding reports the capture's own refusal. */
        actionCaptures?: readonly ActionCaptureAttempt[];
        expectedReleaseSha?: string;
        expectedRunId?: string;
        expectedRunAttempt?: string;
        /**
         * #9 (J4.a, Sam 16 Dec): the faulted take whose Retry Save the readback corroborates, as `j4aRetrySaveTake` proved it
         * (one eligible Start, one saved take, one sent Start), or the closed reason it could not be proven. A proven take binds
         * `retry_full_save_receipt` with its attempt; a reason is a named `retry_save` miss. Absent: nothing changes.
         */
        retrySave?: { take: ExpectedTake } | { reason: 'no_take' | 'ambiguous_take' | 'db_take_mismatch' };
    },
): ReadbackPlan {
    const canary = events.filter((e) => e.trafficType === 'canary' && typeof e.journeyId === 'string' && e.journeyId !== '');
    const anchor = (name: string): string | null =>
        [...canary].filter((e) => e.event === name).sort((a, b) => a.at - b.at)[0]?.journeyId ?? null;
    const bound = new Map<string, { stages: string[]; attemptIds: string[] }>();
    const missingBindings: string[] = [];
    const bindingReasons: Record<string, BindingMissReason> = {};
    let miss: BindingMissReason = 'anchor_not_sent';
    const bind = (journeyId: string | null, stages: readonly string[], label: string, attemptId?: string) => {
        if (!journeyId) { missingBindings.push(label); bindingReasons[label] = miss; return; }
        const prev = bound.get(journeyId) ?? { stages: [], attemptIds: [] };
        bound.set(journeyId, {
            stages: [...new Set([...prev.stages, ...stages])],
            attemptIds: attemptId && !prev.attemptIds.includes(attemptId) ? [...prev.attemptIds, attemptId] : prev.attemptIds,
        });
    };
    const actionJourney = (stage: ReadbackActionStage, anchorName: string): string | null => {
        // Keep legacy pure-oracle callers explicit: live RWT call sites always pass the array, including an empty one,
        // which makes independent action-time identity mandatory and prevents fallback to the anchor under review.
        miss = 'anchor_not_sent';
        if (plan.actionBindings === undefined) return anchor(anchorName);
        const candidates = plan.actionBindings.filter((binding) => binding.stage === stage);
        if (candidates.length !== 1) {
            const refusal = [...(plan.actionCaptures ?? [])].reverse().find((attempt) => attempt.stage === stage && attempt.outcome !== 'captured');
            miss = candidates.length > 1 ? 'duplicate_capture' : refusal && refusal.outcome !== 'captured' ? `no_capture/${refusal.outcome}` : 'no_capture';
            return null;
        }
        const binding = candidates[0];
        const expectedRelease = plan.expectedReleaseSha ?? '';
        const expectedRunId = plan.expectedRunId ?? '';
        const expectedRunAttempt = plan.expectedRunAttempt ?? '';
        // #1570 Codex P1 r4212726964: re-check the binding as of the action. Its boot's control must be the latest one sent
        // by then (a hard reload starts a new boot), and its journey must be that boot's latest Analytics route — or, for a
        // boot with no route_change (loaded directly on Analytics), the journey its own positive control carries.
        const isControl = (event: (typeof events)[number]) => event.event === 'telemetry_positive_control'
            && event.trafficType === 'canary' && event.releaseSha === binding.releaseSha;
        const controls = events.filter((event) => isControl(event) && event.at <= binding.capturedAt).sort((a, b) => a.at - b.at);
        const latestControl = controls[controls.length - 1];
        const bootWasObserved = latestControl?.bootId === binding.bootId;
        const bootRoutes = events.filter((event) => event.event === 'journey_step' && event.journeyStep === 'route_change'
            && event.bootId === binding.bootId && event.at <= binding.capturedAt).sort((a, b) => a.at - b.at);
        const lastRoute = bootRoutes[bootRoutes.length - 1];
        const routeWasObserved = binding.entry === 'route_change'
            ? lastRoute !== undefined && lastRoute.journeyId === binding.journeyId
                && lastRoute.releaseSha === binding.releaseSha && lastRoute.trafficType === 'canary'
                && ['/progress', '/progress/id', '/analytics', '/analytics/id'].includes(lastRoute.toRoute ?? '')
            : binding.entry === 'boot_load' && bootRoutes.length === 0
                && latestControl?.journeyId === binding.journeyId;
        const identityIsValid = Boolean(binding.journeyId && binding.bootId)
            && binding.trafficType === 'canary'
            && /^[a-f0-9]{40}$/.test(expectedRelease)
            && binding.releaseSha === expectedRelease
            && /^\d{1,20}$/.test(expectedRunId) && binding.runId === expectedRunId
            && /^\d{1,4}$/.test(expectedRunAttempt) && binding.runAttempt === expectedRunAttempt;
        if (!identityIsValid) { miss = 'identity_mismatch'; return null; }
        if (!bootWasObserved) { miss = 'boot_not_latest'; return null; }
        if (!routeWasObserved) { miss = 'route_not_latest'; return null; }
        // Sam, Dec 24 ruling 3: J1.a's PDF event is proved for its own take: the one its own press sent, i.e. the first PDF event
        // at or after the action-time capture taken just before pressing that take's download (J1 spec, download-pdf-btn-<take>).
        // Any other PDF event (an earlier one, another leg's or take's) is report-only: it is never this binding's anchor.
        const sentAnchor = [...canary].filter((event) => event.event === anchorName && (stage !== 'session_pdf_export' || event.at >= binding.capturedAt))
            .sort((a, b) => a.at - b.at)[0];
        if (sentAnchor && (sentAnchor.journeyId !== binding.journeyId
            || sentAnchor.bootId !== binding.bootId || sentAnchor.releaseSha !== binding.releaseSha)) { miss = 'anchor_mismatch'; return null; }
        return binding.journeyId;
    };
    let firstRecording: string | null = null;
    if (plan.recording.length > 0) {
        const first = plan.takes ? plan.takes.first : null;
        firstRecording = plan.takes ? (first?.journeyId ?? null) : anchor('session_saved');
        miss = plan.takes ? 'take_not_started' : 'anchor_not_sent';
        bind(firstRecording, plan.recording, 'recording', first?.attemptId);
    }
    if (plan.repeatRecording && plan.repeatRecording.length > 0) {
        // Declared repeat recording: the take the run pressed must be identified from its sent Start, or it is a HOLD.
        const repeat = plan.takes?.repeat ?? null;
        miss = 'take_not_started';
        bind(repeat?.journeyId ?? null, plan.repeatRecording, 'repeat_recording', repeat?.attemptId);
    }
    if (plan.retrySave) {
        const proven = 'take' in plan.retrySave ? plan.retrySave.take : null;
        if (!proven && 'reason' in plan.retrySave) miss = plan.retrySave.reason;
        bind(proven?.journeyId ?? null, ['retry_full_save_receipt'], 'retry_save', proven?.attemptId);
    }
    if (plan.feedback) bind(actionJourney('share_feedback', 'feedback_submit'), ['share_feedback'], 'share_feedback');
    // The v12 PDF is downloaded after the detail reload (Back to Dashboard → Download PDF), so it binds to its own journey.
    if (plan.pdfExport) bind(actionJourney('session_pdf_export', 'session_pdf_downloaded'), ['session_pdf_export'], 'session_pdf_export');
    miss = 'anchor_not_sent';
    if (plan.practiceAgain) bind(anchor('saved_review_practice_action'), ['practice_again'], 'practice_again');
    const journeys = [...bound].map(([journeyId, { stages, attemptIds }]) => ({
        journeyId, stages,
        ...(journeyId === firstRecording ? { firstDownload: true } : {}),
        ...(attemptIds.length > 0 ? { attemptIds } : {}),
    }));
    const reportedJourneyIds = [...new Set(canary.map((e) => e.journeyId as string))].filter((j) => !bound.has(j));
    return {
        journeys, reportedJourneyIds, missingBindings,
        ...(missingBindings.length > 0 ? { bindingReasons, bindingSequence: bindingSequence(events, plan.actionCaptures ?? []) } : {}),
    };
}

const SEQUENCE_EVENTS: Record<string, string> = {
    telemetry_positive_control: 'control', feedback_submit: 'feedback', session_pdf_downloaded: 'pdf',
    saved_review_practice_action: 'practice',
};
const SEQUENCE_MAX_TOKENS = 60;

/**
 * #1258 F3 (PO 2026-10-11): the order the tap SAW the binding-relevant events and capture attempts, so a missing binding
 * is diagnosable from the receipt alone. Content-free by construction: boots and journeys become B1/J1… in order of first
 * appearance (no ids), routes are the app's route classes, times are ms after the first token (tap send time), and
 * non-canary traffic is marked `u:`. Only the last SEQUENCE_MAX_TOKENS tokens are kept.
 */
export function bindingSequence(
    events: readonly { event: string; at: number; journeyId?: string; bootId?: string; trafficType?: string; journeyStep?: string; toRoute?: string }[],
    captures: readonly ActionCaptureAttempt[],
): string {
    const labels = new Map<string, string>();
    const label = (prefix: 'B' | 'J', id: string | undefined): string => {
        if (!id) return `${prefix}?`;
        const key = `${prefix}:${id}`;
        if (!labels.has(key)) labels.set(key, `${prefix}${[...labels.keys()].filter((k) => k.startsWith(`${prefix}:`)).length + 1}`);
        return labels.get(key) as string;
    };
    const raw: Array<{ at: number; describe: () => string }> = [];
    for (const e of events) {
        const name = e.event === 'journey_step' && e.journeyStep === 'route_change' ? `route>${e.toRoute ?? '?'}` : SEQUENCE_EVENTS[e.event];
        if (!name) continue;
        raw.push({ at: e.at, describe: () => `${e.trafficType === 'canary' ? '' : 'u:'}${label('B', e.bootId)}/${label('J', e.journeyId)} ${name}` });
    }
    for (const c of captures) if (typeof c.at === 'number') raw.push({ at: c.at, describe: () => `capture ${c.stage}=${c.outcome}` });
    // Labels are assigned in time order, after sorting, so B1/J1 is always the earliest boot/journey shown.
    raw.sort((a, b) => a.at - b.at);
    const tokens = raw.map((t) => ({ at: t.at, text: t.describe() }));
    const origin = tokens[0]?.at ?? 0;
    return tokens.slice(-SEQUENCE_MAX_TOKENS).map((t) => `+${Math.max(0, t.at - origin)} ${t.text}`).join('; ');
}

export { runJourneyIds } from './rwtAcceptance';

/**
 * #1532 Codex P2 r4120338752 (PM RETURN 5866867380) — THE SAVED VERDICT OF EACH POINT MATCHES THE RAIL, BY POINT.
 *
 * Returns the rail indices whose persisted verdict does not match (empty = PASS). Points are ordered by their saved
 * `sort_order` (the rail's order); the product persists `covered` OR `partial` as `detected` and `missing` as
 * `not_detected`. A point with no row, more than one row, `unavailable`, or a still-pending rail status is a mismatch;
 * a row naming a point outside this brief is reported as index -1. Counts are never compared.
 */
export function persistedVerdictMismatches(
    rail: readonly (FocusRailStatus | null)[],
    points: readonly { id: string; sort_order: number }[],
    evidence: readonly { brief_point_id: string; verdict: string }[],
): number[] {
    const ordered = [...points].sort((a, b) => a.sort_order - b.sort_order);
    const indexOf = new Map(ordered.map((p, i) => [p.id, i] as const));
    const expected = (s: FocusRailStatus | null): string | null =>
        s === 'covered' || s === 'partial' ? 'detected' : s === 'missing' ? 'not_detected' : null;
    const mismatches = new Set<number>();
    if (evidence.some((r) => !indexOf.has(r.brief_point_id))) mismatches.add(-1);
    rail.forEach((status, i) => {
        const rows = evidence.filter((r) => indexOf.get(r.brief_point_id) === i);
        const want = expected(status);
        if (want === null || rows.length !== 1 || rows[0].verdict !== want) mismatches.add(i);
    });
    if (ordered.length !== rail.length) mismatches.add(-1);
    return [...mismatches].sort((a, b) => a - b);
}

/**
 * #1258 (#1563 closure) — a Practice-again press is proven only when the SAME press arrived where it meant to go.
 * Pairs each navigating `saved_review_practice_action` with the next `saved_review_practice_arrived` carrying its
 * `action_seq` in the SAME boot (entering a product mints a new journey, so pairing is by boot, sequence and order, never
 * journey). A linked
 * press whose attempt did not succeed names that outcome instead of an arrival. Closed values only.
 */
type OutcomeEvent = { event: string; bootId?: string; fields?: Readonly<Record<string, string | number | boolean>> };
const asCorrelation = (events: readonly OutcomeEvent[]): CorrelationEvent[] =>
    events.map((e) => ({ event: e.event, bootId: e.bootId ?? null, props: e.fields ?? {} }));
export function practiceArrivalVerdict(events: readonly OutcomeEvent[]): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, string | number> } {
    // The ONE pairing rule shared with the deployed readback (frontend/src/services/telemetry/outcomeCorrelation.ts).
    const c = correlatePracticePresses(asCorrelation(events));
    const evidence = { presses: c.presses, arrived: c.arrived, mismatched: c.mismatched, missing: c.missing, linkedFailed: c.linkedFailed, first: c.first };
    if (c.presses === 0) return { verdict: 'HOLD', detail: 'no navigating Practice-again press was sent', evidence: { presses: 0 } };
    // Truthful-proof rule (PM 6010721789): an OBSERVED failure (wrong route, failed linked attempt) is FAIL; a press with
    // no arrival is missing evidence (e.g. not yet flushed) and is HOLD, never PASS and never FAIL.
    if (c.mismatched > 0 || c.linkedFailed > 0) return { verdict: 'FAIL', detail: 'a Practice-again press reached the wrong route or its linked attempt failed', evidence };
    return c.arrived === c.presses
        ? { verdict: 'PASS', detail: 'every Practice-again press arrived at its intended route (same boot and action_seq)', evidence }
        : { verdict: 'HOLD', detail: 'a Practice-again press has no observed arrival (missing evidence, not an observed failure)', evidence };
}

/** #1258 (#1563 closure) — each Share Feedback attempt resolved to a stored outcome with the SAME boot and `submit_seq`;
 * a reused `submit_seq` (reopened dialog) never lets one outcome resolve two attempts (Codex r4196394199). */
export function feedbackOutcomeVerdict(events: readonly OutcomeEvent[]): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, string | number> } {
    const c = correlateFeedbackAttempts(asCorrelation(events));
    if (c.attempts === 0) return { verdict: 'HOLD', detail: 'no Share Feedback attempt was sent', evidence: { attempts: 0 } };
    const evidence = { attempts: c.attempts, stored: c.stored, failed: c.failed, unresolved: c.unresolved, errorCategory: c.errorCategory };
    if (c.failed > 0) return { verdict: 'FAIL', detail: 'a Share Feedback attempt failed to store (see errorCategory)', evidence };
    return c.stored === c.attempts
        ? { verdict: 'PASS', detail: 'every Share Feedback attempt resolved to storage_ok with the same boot and submit_seq', evidence }
        : { verdict: 'HOLD', detail: 'a Share Feedback attempt has no observed outcome (missing evidence, not an observed failure)', evidence };
}

/**
 * #1258 (Browser PM 6087216991, option B) — Focus "Start a new set" and "Edit" on the deployed engine. The new set keeps two
 * points the fixture SPEAKS and starts with one it never says; Edit replaces that one with a third spoken point. Scored on the
 * edited set every point is detected (3/3); on the unedited new set the unspoken point would be missed, and on the old set the
 * total would differ. Returns the three fixture indices, or null when the fixture expects fewer than three covered points.
 */
export function newSetSourcePoints(expectedFinal: readonly string[]): [number, number, number] | null {
    const covered = expectedFinal.flatMap((e, i) => (e === 'covered' ? [i] : []));
    return covered.length >= 3 ? [covered[0], covered[1], covered[2]] : null;
}

export interface NewSetEditObservation {
    newSetBlank: boolean;
    editSeeded: boolean;
    railLabelsMatchEdit: boolean;
    takeAId: string | null;
    takeBId: string | null;
    briefA: string | null;
    briefB: string | null;
    /** Take A's saved verdicts before New Set and after take B (sorted). */
    takeAVerdictsBefore: readonly string[];
    takeAVerdictsAfter: readonly string[];
    /** The three labels the edited set was saved with, in order. */
    editedLabels: readonly string[];
    /** Take B's rail after Stop: label and status per point, in rail order. */
    railOrdered: readonly { label: string; status: string | null }[];
    /** Take B's SAVED verdicts bound to its brief: label and verdict per point, in saved sort order. */
    takeBSavedOrdered: readonly { label: string; verdict: string }[];
}

type RowVerdict = { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string };

export function newSetEditVerdicts(o: NewSetEditObservation): { newSet: RowVerdict; edit: RowVerdict } {
    const sameA = o.takeAVerdictsBefore.length > 0 && o.takeAVerdictsBefore.join(',') === o.takeAVerdictsAfter.join(',');
    const newSetOk = o.newSetBlank && o.takeBId !== null && o.takeBId !== o.takeAId && o.briefB !== null && o.briefB !== o.briefA && sameA;
    const newSet: RowVerdict = newSetOk
        ? { verdict: 'PASS', detail: 'Start a new set opened blank; the next take saved under a new set, and the earlier take kept its saved verdicts' }
        : { verdict: 'FAIL', detail: !o.newSetBlank ? 'Start a new set did not open a blank setup'
            : o.takeBId === null || o.takeBId === o.takeAId ? 'the take after the new set did not save as its own session'
                : o.briefB === null || o.briefB === o.briefA ? 'the take after the new set was not saved under a new set'
                    : 'the earlier take\'s saved verdicts changed' };
    // Browser PM 6093772463: bound per point — the edited label, its rail status and its saved verdict at the SAME position.
    const n = o.editedLabels.length;
    const scored = n === 3 && o.railOrdered.length === n && o.takeBSavedOrdered.length === n
        && o.editedLabels.every((label, i) => o.railOrdered[i].label.includes(label) && o.railOrdered[i].status === 'covered'
            && o.takeBSavedOrdered[i].label === label && o.takeBSavedOrdered[i].verdict === 'detected');
    const editOk = o.editSeeded && o.railLabelsMatchEdit && scored;
    const edit: RowVerdict = editOk
        ? { verdict: 'PASS', detail: 'Edit opened seeded with the set; the edited point replaced the unspoken one and the next take was scored 3/3 on the edited set' }
        : { verdict: 'FAIL', detail: !o.editSeeded ? 'Edit did not open seeded with the current set'
            : !o.railLabelsMatchEdit ? 'the rail does not show the edited set'
                : 'the next take was not scored and saved 3/3 on the edited set' };
    return { newSet, edit };
}

/**
 * #1258 (Browser PM 6089313104) — "Start a new set" opened BLANK: the goal is unchosen, the topic (rendered only for a custom
 * goal; null when absent) is empty, at least one point input is rendered and EVERY rendered point input is empty, and no
 * value carries an old-set label. Point 0 alone is not enough: a stale goal, topic or second point must never pass.
 */
export function setupIsBlank(o: { goal: string; topic: string | null; pointValues: readonly string[]; staleLabels: readonly string[] }): boolean {
    const values = [o.goal, o.topic ?? '', ...o.pointValues].map((v) => v.trim());
    const carriesOld = values.some((v) => v !== '' && o.staleLabels.some((label) => label.trim() !== '' && v.includes(label.trim())));
    return o.goal.trim() === '' && (o.topic ?? '').trim() === '' && o.pointValues.length > 0
        && o.pointValues.every((v) => v.trim() === '') && !carriesOld;
}

/**
 * Enough of a spoken point's own sentence for "the earlier take heard it": one misheard word in a sentence is still that sentence.
 * The switch recording says every point in other words than its label (PO 2026-12-27), so its labels are never in a transcript.
 */
export const SENTENCE_HEARD_SHARE = 0.75;

/** `minShare` of a label's content words (default: every one) appear in the transcript (case and punctuation ignored). Compared in Node only. */
export function labelHeardIn(label: string, transcript: string, minShare = 1): boolean {
    const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'our', 'with', 'that', 'this', 'are', 'will']);
    const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(Boolean);
    const heard = new Set(words(transcript));
    const content = words(label).filter((w) => w.length >= 3 && !STOP.has(w));
    return content.length > 0 && content.filter((w) => heard.has(w)).length >= content.length * minShare;
}

/**
 * The short take after the switch, from the recording's own point windows: which points it hears WHOLE, and how long to record.
 * It hears the first two points SPOKEN, in whatever order the script says them (focus_points_tts: 3, 1, 2, 4), stops one second
 * after the second ends, and must stop at least two seconds before the next one starts, so no point is ever cut part-way. Null when
 * the recording leaves no such stop.
 */
export function shortSwitchTake(windows: readonly (readonly number[] | null)[]): { heardPoints: number[]; seconds: number } | null {
    const spoken = windows.map((w, point) => ({ point, start: w?.[0] ?? NaN, end: w?.[1] ?? NaN }))
        .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end)).sort((a, b) => a.start - b.start);
    if (spoken.length < 3) return null;
    const seconds = spoken[1].end + 1;
    return spoken[2].start - seconds < 2 ? null : { heardPoints: [spoken[0].point, spoken[1].point].sort((a, b) => a - b), seconds };
}

/**
 * #1258 (Browser PM 6089889070, 6090552875) — a Focus take recorded right after an Open Mic take is clean. The fake microphone
 * replays the Focus fixture from the start at each acquisition (the existing marker-timing row relies on this), so a short
 * take hears only the points spoken first (`heardPoints`). The others are markers only when the earlier Open Mic take actually RECOGNISED them
 * (`markerSupport`); then any of them detected (or partial) in the new take is carry-over, partial or whole. The proof needs
 * exactly four readable statuses and a real `open_mic` source row; a marker the source never heard makes the row HOLD.
 * Stale coaching is observed at the Focus pre-Start boundary, where no current Focus review can exist yet.
 */
export interface SwitchSourceSnapshot {
    product: string | null;
    digest: string | null;
    /**
     * Available means a positively read nonempty transcript; expired means explicit expired state + SQL NULL; metrics_only
     * (#1835, saving off) means a completed row with a positive duration, SQL NULL transcript and state `not_captured`.
     */
    state?: 'available' | 'expired' | 'metrics_only' | 'missing' | 'query_error' | 'malformed';
    sessionId?: string | null;
    userId?: string | null;
}

/**
 * #1882 / #1835: a saved session row's transcript state, read fail closed. `metrics_only` needs ALL of: SQL NULL transcript,
 * state `not_captured`, status `completed` and a finite positive duration. Anything that is neither a clean transcript,
 * a lawful expiry nor a clean metrics-only row is `malformed`.
 */
export function switchSourceState(row: { transcript?: unknown; transcript_state?: unknown; status?: unknown; duration?: unknown }):
    'available' | 'expired' | 'metrics_only' | 'malformed' {
    if (row.transcript_state === 'available' && typeof row.transcript === 'string' && row.transcript.trim() !== '') return 'available';
    if (row.transcript_state === 'expired' && row.transcript === null) return 'expired';
    if (row.transcript_state === 'not_captured' && row.transcript === null && row.status === 'completed'
        && typeof row.duration === 'number' && Number.isFinite(row.duration) && row.duration > 0) return 'metrics_only';
    return 'malformed';
}

export interface SwitchIsolationObservation {
    railPendingBefore: boolean;
    openMicId: string | null;
    focusId: string | null;
    savedProduct: string | null;
    finalStatuses: readonly (string | null)[];
    /** #1882: actual rows the rail showed after the take. When given, anything but exactly four FAILs (an empty rail included). */
    railRowCount?: number | null;
    staleCoachingBeforeStart: boolean;
    /** The points (0-based) the short take's own audio says whole; every other point is a marker. */
    heardPoints: readonly number[];
    /** Every point the short take does not hear, in order: did the earlier Open Mic take's saved transcript contain it? */
    markerSupport: readonly boolean[];
    openMicBefore: SwitchSourceSnapshot;
    openMicAfter: SwitchSourceSnapshot;
    /** Needed to prove a retention transition; legacy unchanged-row observations do not infer one. */
    ownerId?: string;
    /**
     * #1835: this run's transcript-saving choice. Absent or 'on' keeps every transcript assertion. 'off' REPLACES the two
     * transcript-dependent ones (the Open Mic digest and marker support) with explicit metrics-only checks: both reads of
     * the Open Mic row must be metrics only, with no transcript, same identity and product. Nothing is skipped.
     */
    transcriptSaving?: 'on' | 'off';
}

/**
 * #1882 diagnostic readout: are the rail rows on screen exactly this set's four Focus points, in order? A missing row, an
 * extra row, a reordered or reworded label, a row that could not be read, or a set that is not four points is false.
 */
export function railShowsExactFourPoints(labels: ReadonlyArray<string | null>, points: readonly string[]): boolean {
    return points.length === 4 && labels.length === 4 && labels.every((label, i) => label !== null && label === points[i].trim());
}

/** #1897 review 5: the saving-off switch's two separate rows. */
export const SWITCH_METRICS_ONLY_ROW = 'switch: Open Mic take stayed metrics-only';
export const SWITCH_CARRY_OVER_TESTED_ROW = 'switch: carry-over tested';

/**
 * #1897 Codex P2 (eeab028): the product of the take saved after the switch, read only from a row that is that exact take,
 * owned by the run's account, and in the state its consent asks for: a transcript when saving is on, a metrics-only row
 * (no transcript) when saving is off. Any other row gives null, which `switchIsolationVerdict` FAILs by name. Before this,
 * a correctly saved saving-off Focus take (metrics_only) gave null and FAILed before the saving-off branch was reached.
 */
export function switchSavedFocusProduct(o: {
    saved: SwitchSourceSnapshot; focusId: string | null; ownerId: string | null; transcriptSaving: 'on' | 'off';
}): string | null {
    if (!o.focusId || !o.ownerId) return null;
    if (o.saved.sessionId !== o.focusId || o.saved.userId !== o.ownerId) return null;
    const expected = o.transcriptSaving === 'off' ? 'metrics_only' : 'available';
    return o.saved.state === expected ? o.saved.product : null;
}

/**
 * #1897 review 5 (Sam, Nov 18): on a saving-OFF run, two SEPARATE verdicts that were one:
 *   - `metricsOnly`: both reads of the Open Mic row are a completed metrics-only row (positive duration, no transcript) of
 *     the same session and product. A transcript saved while off FAILs.
 *   - `carryOverTested`: the earlier Open Mic take recognised every marker point (2–4), read as three content-free booleans
 *     from THAT take's bound completing page (`completingPageMarkersInPage`). Without all three, the Focus take's "other points
 *     absent" cannot prove isolation: HOLD, never PASS. The rail's own carry-over check is unchanged and still FAILs.
 */
export function switchSaveOffVerdicts(o: Pick<SwitchIsolationObservation, 'openMicBefore' | 'openMicAfter' | 'markerSupport' | 'heardPoints'>): {
    metricsOnly: { verdict: 'PASS' | 'FAIL'; detail: string }; carryOverTested: { verdict: 'PASS' | 'HOLD'; detail: string };
} {
    let metricsOnly: { verdict: 'PASS' | 'FAIL'; detail: string } = { verdict: 'PASS', detail: 'saving off: the Open Mic take stayed a metrics-only row with no saved transcript, same session and product, before and after' };
    for (const source of [o.openMicBefore, o.openMicAfter]) {
        if (source.state === 'available' || source.digest !== null) { metricsOnly = { verdict: 'FAIL', detail: 'saving off: the Open Mic take saved a transcript' }; break; }
        if (source.state !== 'metrics_only') { metricsOnly = { verdict: 'FAIL', detail: 'saving off: the Open Mic take is not a completed metrics-only row' }; break; }
        if (source.product !== 'open_mic') { metricsOnly = { verdict: 'FAIL', detail: 'no saved Open Mic source take to switch from' }; break; }
    }
    const markers = 4 - o.heardPoints.length;
    const heard = o.markerSupport.length === markers && o.markerSupport.every((m) => m === true);
    const carryOverTested = heard
        ? { verdict: 'PASS' as const, detail: 'the Open Mic take\'s own completing page heard every marker point, so their absence in the Focus take tests carry-over' }
        : { verdict: 'HOLD' as const, detail: o.markerSupport.length === markers
            ? 'the Open Mic take\'s completing page did not hear every marker point, so their absence cannot prove isolation'
            : 'no marker reading from the Open Mic take\'s bound completing page, so carry-over was not tested' };
    return { metricsOnly, carryOverTested };
}

/**
 * Runs IN THE PAGE. #1897 review 5: on a saving-off run the completing page of the take bound to `sessionId` shows the
 * take's transcript locally (`local-review-transcript`; not saved). Returns ONLY whether each label's content words were
 * heard in it, as `labelHeardIn` judges; null when the page is not that take's bound completing page or shows no text.
 * Self-contained (it is serialised into the page); the transcript never leaves the page.
 */
export function completingPageMarkersInPage(arg: { sessionId: string; labels: readonly string[]; minShare?: number }): boolean[] | null {
    const root = document.documentElement;
    if (root.getAttribute('data-session-persisted') !== 'true' || root.getAttribute('data-session-persisted-id') !== arg.sessionId) return null;
    // Rendered only by #1835's saving-off completing page (not yet on main); reached only on a saving-off run.
    const localReviewTranscript = 'local-review-transcript';
    const box = document.querySelector(`[data-testid="${localReviewTranscript}"]`);
    const paragraphs = box ? box.querySelectorAll('p') : null;
    const text = paragraphs && paragraphs.length >= 2 ? paragraphs[paragraphs.length - 1].textContent ?? '' : '';
    if (text.trim() === '') return null;
    const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'our', 'with', 'that', 'this', 'are', 'will']);
    const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(Boolean);
    const heard = new Set(words(text));
    return arg.labels.map((label) => {
        const content = words(label).filter((w) => w.length >= 3 && !STOP.has(w));
        return content.length > 0 && content.filter((w) => heard.has(w)).length >= content.length * (arg.minShare ?? 1);
    });
}

/** Why the switch row did not pass, as one fixed code (nightly 52581830652: it failed with no published reason). */
export type SwitchIsolationReason = 'rail_not_pending_before' | 'no_open_mic_take' | 'stale_coaching' | 'focus_take_not_saved' | 'saved_as_other_product'
    | 'rail_incomplete' | 'heard_point_not_detected' | 'unheard_point_detected' | 'open_mic_contradictory' | 'open_mic_changed' | 'open_mic_unread'
    | 'marker_not_heard_before' | 'saving_state_wrong' | 'expiry_unproven' | 'plan_invalid';

export function switchIsolationVerdict(o: SwitchIsolationObservation): { verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; reason?: SwitchIsolationReason } {
    const fail = (reason: SwitchIsolationReason, detail: string) => ({ verdict: 'FAIL' as const, detail, reason });
    const hold = (reason: SwitchIsolationReason, detail: string) => ({ verdict: 'HOLD' as const, detail, reason });
    if (o.heardPoints.length < 1 || o.heardPoints.length > 3 || new Set(o.heardPoints).size !== o.heardPoints.length
        || o.heardPoints.some((p) => ![0, 1, 2, 3].includes(p))) return hold('plan_invalid', 'the short take has no valid list of points it hears, so nothing can be judged');
    if (!o.railPendingBefore) return fail('rail_not_pending_before', 'the Focus rail was not all-pending before the take (state carried over from Open Mic)');
    if (!o.openMicId) return fail('no_open_mic_take', 'no saved Open Mic source take to switch from');
    // Missing source proof cannot mask an independently observed identity, product or carry-over failure.
    if (o.staleCoachingBeforeStart) return fail('stale_coaching', 'the Open Mic take\'s coaching was shown on Focus Points before the new take started');
    if (!o.focusId || o.focusId === o.openMicId) return fail('focus_take_not_saved', 'the take after the switch did not save as its own session');
    if (o.savedProduct !== 'focus_points') return fail('saved_as_other_product', 'the take after the switch was not saved as Focus Points');
    if (o.railRowCount !== undefined && o.railRowCount !== 4) return fail('rail_incomplete', `incomplete marker observation: the rail showed ${o.railRowCount ?? 'unreadable'} point rows, not exactly four`);
    if (o.finalStatuses.length !== 4 || o.finalStatuses.some((s) => s === null)) return fail('rail_incomplete', 'incomplete marker observation: the rail did not show exactly four readable point verdicts');
    if (o.heardPoints.some((p) => o.finalStatuses[p] !== 'covered')) return fail('heard_point_not_detected', 'no current-take recognition: a point this take heard was not detected');
    if (o.finalStatuses.some((s, p) => !o.heardPoints.includes(p) && s !== 'missing')) return fail('unheard_point_detected', 'old-take carry-over: a point spoken only in the earlier Open Mic take was detected in the new take');
    for (const source of [o.openMicBefore, o.openMicAfter]) {
        if (source.state === 'malformed') return fail('open_mic_contradictory', 'the Open Mic source has contradictory transcript state');
        if (source.state === 'expired' && source.digest !== null) return fail('open_mic_contradictory', 'the expired Open Mic source still has transcript content');
        if (source.state && ((source.sessionId && source.sessionId !== o.openMicId) || (o.ownerId && source.userId && source.userId !== o.ownerId))) return fail('open_mic_changed', 'the Open Mic source identity changed');
        if (source.product !== null && source.product !== 'open_mic') return fail('open_mic_changed', 'the earlier Open Mic session changed product');
    }
    for (const source of [o.openMicBefore, o.openMicAfter]) {
        if (source.state === 'missing' || source.state === 'query_error') return hold('open_mic_unread', 'the Open Mic source row could not be read; retention and isolation are unproven');
        if (source.state && (!o.ownerId || !source.sessionId || !source.userId)) return hold('open_mic_unread', 'the Open Mic source identity is incomplete');
    }
    if (o.transcriptSaving === 'off') {
        // #1835 saving OFF: no transcript exists to compare, so the digest is replaced by the metrics-only check, and marker
        // support comes from the bound completing page (switchSaveOffVerdicts). #1897 review 5 (Sam): the two are separate
        // verdicts; staying metrics-only never stands in for a carry-over test, and absent markers HOLD, never PASS.
        const parts = switchSaveOffVerdicts(o);
        if (parts.metricsOnly.verdict !== 'PASS') return { ...parts.metricsOnly, reason: 'saving_state_wrong' };
        if (parts.carryOverTested.verdict !== 'PASS') return { ...parts.carryOverTested, reason: 'marker_not_heard_before' };
        return { verdict: 'PASS', detail: 'saving off: the Open Mic take heard every marker point on its own completing page, the Focus take after it detected only the points it heard (the others absent) and saved as Focus Points, and the Open Mic take stayed a metrics-only row with no saved transcript, same session and product, before and after' };
    }
    for (const source of [o.openMicBefore, o.openMicAfter]) {
        if (source.state === 'metrics_only') return fail('saving_state_wrong', 'saving on: the Open Mic take saved no transcript');
    }
    if (o.openMicAfter.state === 'expired' && (o.openMicBefore.state !== 'available' || !o.openMicBefore.digest)) {
        return hold('expiry_unproven', 'expiry without a prior positive saved transcript does not prove an unchanged source take');
    }
    if (o.openMicBefore.product !== 'open_mic' || !o.openMicBefore.digest) return fail('no_open_mic_take', 'no saved Open Mic source take to switch from');
    const expiredAfterWitness = o.openMicBefore.state === 'available' && o.openMicAfter.state === 'expired'
        && o.openMicAfter.digest === null && o.openMicAfter.product === 'open_mic';
    if (!expiredAfterWitness && (o.openMicBefore.product !== o.openMicAfter.product || o.openMicBefore.digest !== o.openMicAfter.digest)) {
        return fail('open_mic_changed', 'the earlier Open Mic session changed (product or transcript)');
    }
    if (o.markerSupport.length !== 4 - o.heardPoints.length || o.markerSupport.some((heard) => !heard)) {
        return { verdict: 'HOLD', reason: 'marker_not_heard_before', detail: 'the earlier Open Mic take did not recognise every marker point, so their absence cannot prove isolation' };
    }
    return { verdict: 'PASS', detail: expiredAfterWitness
        ? 'the Focus take heard only its own audio, saved as Focus Points, and the previously witnessed Open Mic transcript lawfully expired without changing its identity'
        : 'the Focus take after Open Mic heard only its own audio (the points it heard were detected; the others, which the Open Mic take recognised, were absent), saved as Focus Points, and left the Open Mic take unchanged' };
}

/**
 * #1258 (Browser PM 6093772463) — Focus Points: Progress → browser Back → the SAME saved session → reload, reusing the
 * existing take. PASS only when both the Back and the reload restore that session read-only (no idle recorder, no live mic),
 * its saved transcript and verdicts are unchanged, its review is shown after Back AND after the reload (the saved coaching,
 * or Try again when none was saved), and nothing requested coaching. Verdicts that could not be read never PASS.
 */
export interface FocusBackReloadObservation {
    leftForProgress: boolean;
    restoredAfterBack: boolean;
    /** #1576 Codex P1 4237614260: live capture tracks read right after Back (null = unreadable). */
    liveMicTracksAfterBack: number | null;
    restoredAfterReload: boolean;
    sameSessionAfterReload: boolean;
    idleRecorderShown: boolean;
    liveMicTracks: number | null;
    transcriptMatchesSaved: boolean;
    reviewAfterBack: 'saved' | 'try_again' | 'not_available' | 'missing';
    reviewAfterReload: 'saved' | 'try_again' | 'not_available' | 'missing';
    coachingSaved: boolean;
    verdictsBefore: readonly string[];
    verdictsAfter: readonly string[];
    coachingRequestsBefore: number;
    coachingRequestsAfter: number;
}

export function focusBackReloadVerdict(o: FocusBackReloadObservation): { verdict: 'PASS' | 'FAIL'; detail: string } {
    const fail = (detail: string) => ({ verdict: 'FAIL' as const, detail });
    if (!o.leftForProgress) return fail('the header Progress link did not open Progress');
    if (!o.restoredAfterBack) return fail('browser Back did not restore this saved session');
    if (o.idleRecorderShown) return fail('the idle recorder was shown instead of the saved session');
    if (o.liveMicTracksAfterBack !== 0) return fail('a microphone was live (or unreadable) right after Back');
    if (!o.restoredAfterReload || !o.sameSessionAfterReload) return fail('a reload did not restore the same saved session');
    if (o.liveMicTracks !== 0) return fail('a microphone was live on the restored session');
    if (!o.transcriptMatchesSaved) return fail('the restored transcript is not the saved one');
    // Browser PM RETURN on c76283d12: the rehearsal take keeps its transcript and Focus results, so with no saved coaching the
    // only correct view is Try again — after Back AND after the reload; `not_available` is never a waiver.
    const expected = o.coachingSaved ? 'saved' : 'try_again';
    if (o.reviewAfterBack !== expected) return fail(`after Back the review was ${o.reviewAfterBack}, expected ${expected}`);
    if (o.reviewAfterReload !== expected) return fail(`after the reload the review was ${o.reviewAfterReload}, expected ${expected}`);
    if (o.verdictsBefore.length === 0 || o.verdictsBefore.join(',') !== o.verdictsAfter.join(',')) return fail('the saved point verdicts were unreadable or changed');
    if (o.coachingRequestsAfter !== o.coachingRequestsBefore) return fail('Progress, Back or the reload requested coaching');
    return { verdict: 'PASS', detail: 'Progress → Back and a reload restored the same saved Focus session read-only, with its saved transcript, verdicts and review, and requested nothing' };
}

/**
 * #1258 (Browser PM 6096833549) — the Analytics identity proof's inputs for ONE take: the brief its setup created (read before
 * any take), the labels the person entered and the rail statuses captured at that take's Stop (never derived from the saved
 * result under test), and that take's saved points, evidence rows and visible saved-review evidence. Kept in memory only.
 */
export function focusIdentityObservation(input: {
    expectedBriefId: string | null; savedBriefId: string | null; labels: readonly string[]; railStatuses: readonly (IdentityRailStatus | null)[];
    savedPoints: readonly SavedFocusPointIdentity[]; evidence: readonly SavedFocusEvidenceRow[]; visibleEvidence: readonly string[];
}): SavedFocusIdentityObservation {
    return {
        expectedBriefId: input.expectedBriefId ?? '',
        savedBriefId: input.savedBriefId ?? '',
        expected: input.labels.map((label, i) => ({ label, railStatus: input.railStatuses[i] ?? null })),
        savedPoints: input.savedPoints,
        evidence: input.evidence,
        visibleEvidence: input.visibleEvidence,
    };
}

/**
 * #1576 Codex P1 4237614257 — a NEW durable save: `data-session-persisted="true"` AND a non-null id different from the
 * predecessor. Start clears the attribute, so a bare "not the previous id" check accepts null.
 */
export function isNewPersistedSession(state: { persisted: string | null; id: string | null }, previous: string | null): boolean {
    return state.persisted === 'true' && typeof state.id === 'string' && state.id !== '' && state.id !== previous;
}

/**
 * #1407 / #1491 6180077610 — the Focus FIRST take is saved EXACTLY ONCE, and the one completed save IS the take the page bound.
 *
 * Measured at the first take's own save, before any later legitimate take (Practice again, product switch), so a whole-run
 * count is never used. `session saved` proves only that a save exists; a duplicate completed row under a different primary
 * key would pass it. Fail closed: a query error or a missing page identity never passes.
 */
export interface FirstTakeSaveObservation {
    /** The id the page bound (`data-session-persisted-id`), or null when none. */
    persistedId: string | null;
    /** Every completed session id for this run-owned account at the first take's save; null when the query failed. */
    completedIds: readonly string[] | null;
}

export function firstTakeSavedExactlyOnceVerdict(o: FirstTakeSaveObservation): { verdict: 'PASS' | 'FAIL'; detail: string } {
    if (o.completedIds === null) return { verdict: 'FAIL', detail: 'the completed-session read failed (fail closed)' };
    if (!o.persistedId) return { verdict: 'FAIL', detail: 'the page bound no saved session for the first take' };
    if (o.completedIds.length === 0) return { verdict: 'FAIL', detail: 'no completed session exists for the first take' };
    if (o.completedIds.length > 1) return { verdict: 'FAIL', detail: `${o.completedIds.length} completed sessions exist after one take (a duplicate save)` };
    if (o.completedIds[0] !== o.persistedId) return { verdict: 'FAIL', detail: 'the one completed session is not the take the page bound' };
    return { verdict: 'PASS', detail: 'exactly one completed session, and it is the take the page bound' };
}
