/**
 * J3.a / J3.b (#1904, Sam's first Focus wave): the three checks the existing Focus journey (#1897) did not yet make, each a
 * pure verdict so its negative controls run offline. Nothing here is live proof; the live run is its own authorized packet.
 *
 *  - `focusAcceptancePrivacyVerdict` (step 2): the privacy choice is bound before Start. Coaching credit needs the saved
 *    Focus result to reach coaching, so acceptance needs the post-#1835 build with Save Yes / Coaching Yes. A pre-#1835
 *    build FAILS (the release under test is post-#1835); any other mode is a diagnostic run and HOLDS.
 *  - `focusSavedTimingVerdict` (step 3): the measured timing of the exact saved take, from saved state: the saved duration
 *    agrees with the take's own Start → Stop, the shown per-point average is that saved duration ÷ the points saved fully
 *    covered when meaning verified some (A02: otherwise "Unavailable" with its real reason), and each saved detection time is
 *    inside the take.
 *  - `j3bRepeatReopenVerdict` (step 4): the one repeat take on the same set is its own save, its saved point results match
 *    the fixture (partial counts as detected), its reopened review shows exactly those results, and the first take's saved
 *    results are unchanged by it.
 *
 * Fail closed: an unreadable or missing input is HOLD, a contradiction is FAIL, PASS only when every part is proved.
 */
import type { RepeatChangeRead } from './rwtRepeatChange';
import type { ConsentMode, ConsentRowRecorder, PrivacyBuild, SettledConsent } from './rwtPracticeConsent';
import { isCoachingUnavailableHeadline, type CoachingFailureEvidence } from './coachingExternal';
import type { SavedFocusIdentityResult } from './rwtSavedFocusIdentity';

export type J3Verdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

export const J3_PRIVACY_ROW = 'practice privacy choice';
export const J3_SAVED_TIMING_ROW = 'saved timing matches the take';
export const J3B_REPEAT_ROW = 'J3.b: repeat take saved and reopened against the fixture';

/** The only consent mode that can earn J3 coaching credit. */
export const J3_ACCEPTANCE_CONSENT_MODE: ConsentMode = 'save_on_coaching_on';

/** `settlePracticeConsent` already threw on every unproven #1835 state; this decides what the settled state is worth. */
export function focusAcceptancePrivacyVerdict(input: { build: PrivacyBuild; mode: ConsentMode | null; choiceRecorded: boolean }): J3Verdict {
    if (input.build === 'predates_1835') return { status: 'FAIL', reason: 'legacy_build' };
    if (input.build !== 'includes_1835') return { status: 'HOLD', reason: 'build_unknown' };
    if (!input.choiceRecorded) return { status: 'HOLD', reason: 'choice_unverified' };
    if (input.mode !== J3_ACCEPTANCE_CONSENT_MODE) return { status: 'HOLD', reason: 'not_acceptance_mode' };
    return { status: 'PASS', reason: 'save_yes_coaching_yes' };
}

/** The receipt surface the J3 privacy row is written to (RwtReceipt.row). */
export interface J3PrivacyRowSink {
    row(name: string, verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence?: Record<string, string | number | boolean | null>): void;
}

/**
 * J3 consent gate (Sam, Nov 20; the #1910/#1911 gate): the recorder `captureConsentGate` writes the required privacy row
 * through, exactly once. A refused readback (or an unsettled prompt) is written as the gate's own HOLD/FAIL with its reason.
 * A readback that matched the run's choice immediately before the first capture-capable press is then judged for J3 credit:
 * only Save Yes / Coaching Yes on a #1835 build is PASS, any other mode is a diagnostic run that HOLDS.
 */
export function j3ConsentRowRecorder(sink: J3PrivacyRowSink, consentNow: () => SettledConsent): ConsentRowRecorder {
    return (status, detail, evidence) => {
        const consent = consentNow();
        const choice = { transcriptSave: consent.choice?.transcriptSave ?? null, aiCoaching: consent.choice?.aiCoaching ?? null };
        if (status !== 'PASS') { sink.row(J3_PRIVACY_ROW, status, detail, { ...evidence, ...choice }); return; }
        const privacy = focusAcceptancePrivacyVerdict({ build: consent.build, mode: consent.mode, choiceRecorded: consent.choice !== null });
        sink.row(J3_PRIVACY_ROW, privacy.status, privacy.status === 'PASS'
            ? 'this run\'s owner chose Save Yes / Coaching Yes through the Practice prompt, read back from the server immediately before the first capture-capable press'
            : 'this run\'s privacy choice read back before capture, but it cannot earn Focus coaching credit (diagnostic run)',
        { reason: privacy.reason, build: consent.build, mode: consent.mode ?? 'none', ...choice });
    };
}

/** Saved duration vs the take's own Start → Stop. Node-side Start/Stop include page latency, so a few seconds either way. */
export const J3_DURATION_TOLERANCE_SECONDS = 5;
/** The same per-point tolerance the shown-average row already uses (rwtFocusPointsJourney AVERAGE_TOLERANCE_SECONDS). */
export const J3_AVERAGE_TOLERANCE_SECONDS = 4;

export interface SavedTimingObservation {
    /** Node-side seconds from the take's Start to its Stop. */
    elapsedSec: number;
    /** `objective_session.actual_duration_seconds` of THIS take's objective session; null when unread. */
    savedDurationSec: number | null;
    /** The per-point average the page showed after Stop (seconds); null when not shown as a clock, or unread. */
    shownAverageSec: number | null;
    /**
     * M4 main half (nightly audit Dec 23, PM + journey author): how the average element was read after Stop. 'read': exactly one element,
     * its text read (null `shownAverageSec` then means it is not a clock); 'absent': no element on the settled review; 'unread':
     * the count or text read itself failed. Only 'unread' is missing evidence; an absent or unparseable average on a saved take
     * is a product miss and FAILs.
     */
    averageRead: 'read' | 'absent' | 'unread';
    /** This take's saved evidence rows (with their `coverage` column: covered | partial on a detection); null when unread. */
    evidence: readonly { verdict: string; detected_at_seconds: number | null; coverage?: string | null }[] | null;
    /** How many points the fixture expects detected (covered + partial). */
    detectedExpected: number;
    /**
     * #2302: how many points the fixture expects FULLY covered. The pace per point divides by the points the meaning check
     * found fully covered (CoveragePace.tsx:54-56 `paceCount`; focusCoverage.ts:67-73 `verifiedCovered`): a partly made point
     * is detected, but it is not a covered point and does not count in the pace.
     */
    coveredExpected: number;
    /** A02 (PM): what the pace card showed after Stop and which engine decided the take (`paceBasisOf`). */
    pace: PaceShown;
}

/**
 * A02 (PM, on patch 65): "J3.a/b require real meaning for their semantic assertions; a confirmed keyword fallback FAILs those
 * rows. Pace is independent: verified covered >0 requires the saved average; zero verified covered must show unavailable with
 * its real reason (wrong numeric or missing reason FAIL). Don't make correct unavailable pace itself FAIL merely because
 * semantic setup failed."
 *
 * #2302 (CoveragePace.tsx:54-56, :120, :124-127; SessionOverhaulView.tsx:917): the pace divides by the points MEANING verified
 * fully covered. When meaning did not verify the take (keyword fallback, or no engine), or verified none fully covered, the card
 * shows "Unavailable" with one reason: "Meaning unverified" when the take is not meaning-verified, "No verified covered points"
 * when meaning decided it and found none fully covered.
 *
 * The basis is the engine the detection note names after Stop (`focusDetectionEngineVerdict`, #13; the same attribute E03R's
 * rail verdict reads): 'meaning' only on its PASS `meaning`; 'unverified' on its PASS keyword_fallback / keyword /
 * meaning_unverified (a confirmed non-meaning take); null when the note was not read or contradicts itself (its own row FAILs).
 */
export type PaceBasis = 'meaning' | 'unverified' | null;
export interface PaceShown {
    basis: PaceBasis;
    /** The pace dial's whole text (`coverage-pace-perpoint`, read once): '' when absent, undefined when the read failed. */
    dialText: string | undefined;
    /** `coverage-pace-unavailable-reason`'s text: null when absent, undefined when the read failed. */
    unavailableReason: string | null | undefined;
}
/** The two reasons CoveragePace.tsx:126 can show beside "Unavailable" after Stop (the third needs no elapsed time). */
export const PACE_UNAVAILABLE_REASON = Object.freeze({ unverified: 'Meaning unverified', noVerifiedCovered: 'No verified covered points' });

/**
 * Part-verified takes: the page divides by covered points only when EVERY point is meaning-verified (focusCoverage.ts:71,
 * SessionOverhaulView.tsx:917). `railStatuses` are the settled rail rows: one unverified row makes the basis 'unverified'; a
 * verified partial does not; a row that was not read leaves the basis unread.
 */
export function paceBasisOf(engine: { status: string; reason: string } | null, railStatuses: readonly (string | null)[]): PaceBasis {
    if (!engine || engine.status !== 'PASS') return null;
    if (engine.reason === 'meaning') {
        if (railStatuses.length === 0 || railStatuses.some((s) => s === null)) return null;
        return railStatuses.some((s) => s === 'unverified') ? 'unverified' : 'meaning';
    }
    return engine.reason === 'keyword_fallback' || engine.reason === 'keyword' || engine.reason === 'meaning_unverified' ? 'unverified' : null;
}

/**
 * The part of both pace rows that does not depend on the semantic result. null: a number is owed and one is shown, so the
 * caller's numeric check decides. Otherwise the verdict: verified covered > 0 with no number FAILs; a take owing no number (any
 * point left unverified, or meaning with none fully covered) PASSes only on "Unavailable" with its real reason, and FAILs on
 * a number, a missing reason or another reason. An unread dial or reason, or an unknown basis with no number, HOLDs. With an
 * unknown basis and a number shown, the caller FAILs a number wrong under every basis and HOLDs a matching one, never PASS.
 */
export function paceAvailabilityVerdict(o: { pace: PaceShown; shownAverageSec: number | null; coveredExpected: number;
    averageRead?: 'read' | 'absent' | 'unread' }): J3Verdict | null {
    const { pace } = o;
    if (o.averageRead === 'unread') return { status: 'HOLD', reason: 'average_unread' };
    const verifiedCovered = pace.basis === 'meaning' ? o.coveredExpected : pace.basis === 'unverified' ? 0 : null;
    if (verifiedCovered === null) {
        // Whether a number or "Unavailable" is owed depends on the engine and rail, which were not read. A shown number still goes
        // to the caller, because one that matches no basis is wrong whichever engine decided.
        return o.shownAverageSec !== null ? null : { status: 'HOLD', reason: 'pace_basis_unread' };
    }
    const saysUnavailable = typeof pace.dialText === 'string' && /^\s*Unavailable\b/.test(pace.dialText);
    if (verifiedCovered > 0) {
        if (o.shownAverageSec !== null) return null;
        return { status: 'FAIL', reason: saysUnavailable ? 'unavailable_while_verified_covered' : 'average_missing' };
    }
    if (o.shownAverageSec !== null) return { status: 'FAIL', reason: 'number_without_verified_covered' };
    if (pace.dialText === undefined) return { status: 'HOLD', reason: 'average_unread' };
    if (!saysUnavailable) return { status: 'FAIL', reason: 'unavailable_not_shown' };
    if (pace.unavailableReason === undefined) return { status: 'HOLD', reason: 'reason_unread' };
    if (pace.unavailableReason === null || pace.unavailableReason.trim() === '') return { status: 'FAIL', reason: 'reason_missing' };
    const expected = pace.basis === 'meaning' ? PACE_UNAVAILABLE_REASON.noVerifiedCovered : PACE_UNAVAILABLE_REASON.unverified;
    if (pace.unavailableReason.trim() !== expected) return { status: 'FAIL', reason: 'reason_wrong' };
    return { status: 'PASS', reason: pace.basis === 'meaning' ? 'unavailable_no_verified_covered' : 'unavailable_meaning_unverified' };
}

/** #2302: the fixture's points that must end FULLY covered (the pace divisor); partial and missing points are not. */
export const fullyCoveredCountExpected = (expectedFinal: readonly string[]): number => expectedFinal.filter((s) => s === 'covered').length;

/**
 * 'average per point' (wall clock; journey author, Dec 24: the row needs a negative that fails on the old divisor). The shown pace must be
 * the take's Start→Stop ÷ the fixture's FULLY covered points (#2302 CoveragePace.tsx:54-56), within the row's tolerance, and must
 * not be the guide echoed back when the measured pace is far from it. The old row divided by every detected point (covered +
 * partial), which FAILs a correct #2302 J3.b review (59 s ÷ 2 shown) and PASSes the old pace (59 s ÷ 3).
 */
export function averagePerPointVerdict(o: { shownAverageSec: number | null; elapsedSec: number; coveredExpected: number; guideSec: number; toleranceSec: number;
    /** A02: the pace card and the take's engine; only meaning with a fully covered point owes a number. */
    pace: PaceShown }): J3Verdict {
    const availability = paceAvailabilityVerdict({ pace: o.pace, shownAverageSec: o.shownAverageSec, coveredExpected: o.coveredExpected });
    if (availability) return availability;
    const expected = o.coveredExpected > 0 ? o.elapsedSec / o.coveredExpected : null;
    if (expected === null) return { status: 'FAIL', reason: 'no_covered_point_expected' };
    if (o.shownAverageSec === null) return { status: 'FAIL', reason: 'average_missing' };
    if (o.shownAverageSec === o.guideSec && Math.abs(expected - o.guideSec) > o.toleranceSec) return { status: 'FAIL', reason: 'echoes_guide' };
    if (Math.abs(o.shownAverageSec - expected) > o.toleranceSec) return { status: 'FAIL', reason: 'not_elapsed_over_covered' };
    // The right number is only right if meaning verified the take, and that was not read.
    if (o.pace.basis === null) return { status: 'HOLD', reason: 'pace_basis_unread' };
    return { status: 'PASS', reason: 'elapsed_over_covered' };
}

export function focusSavedTimingVerdict(o: SavedTimingObservation): J3Verdict {
    if (o.savedDurationSec === null || o.evidence === null) return { status: 'HOLD', reason: 'saved_unread' };
    // A02: verified covered > 0 owes the saved average; zero verified covered owes "Unavailable" with its real reason.
    const availability = paceAvailabilityVerdict({ pace: o.pace, shownAverageSec: o.shownAverageSec, coveredExpected: o.coveredExpected, averageRead: o.averageRead });
    if (availability && availability.status !== 'PASS') return availability;
    // M4 main half: on a saved take (its saved state read), a missing average FAILs; only a failed read HOLDs.
    if (!availability && o.shownAverageSec === null) return o.averageRead === 'unread' ? { status: 'HOLD', reason: 'average_unread' } : { status: 'FAIL', reason: 'average_missing' };
    if (!Number.isFinite(o.elapsedSec) || o.elapsedSec <= 0) return { status: 'HOLD', reason: 'take_unmeasured' };
    if (!Number.isFinite(o.savedDurationSec) || o.savedDurationSec <= 0) return { status: 'FAIL', reason: 'no_saved_duration' };
    if (Math.abs(o.savedDurationSec - o.elapsedSec) > J3_DURATION_TOLERANCE_SECONDS) return { status: 'FAIL', reason: 'duration_not_this_take' };
    const detected = o.evidence.filter((r) => r.verdict === 'detected');
    // The saved counts are semantic: judged only when meaning decided the take (a confirmed keyword fallback FAILs J3's
    // semantic rows instead: 'coverage count', 'final point verdicts'). The detection times are not, so they are always judged.
    const meaning = o.pace.basis === 'meaning';
    if (meaning && (detected.length === 0 || detected.length !== o.detectedExpected)) return { status: 'FAIL', reason: 'detected_count' };
    for (const r of o.evidence) {
        const t = r.detected_at_seconds;
        if (r.verdict === 'detected') {
            if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > o.savedDurationSec) return { status: 'FAIL', reason: 'detection_outside_take' };
        } else if (t !== null) return { status: 'FAIL', reason: 'time_on_undetected' };
    }
    if (o.pace.basis === null) {
        // Only a shown number reaches here. Wrong under every basis FAILs; a matching one is not proved without the basis.
        const matches = o.shownAverageSec !== null && o.coveredExpected > 0
            && Math.abs(o.shownAverageSec - o.savedDurationSec / o.coveredExpected) <= J3_AVERAGE_TOLERANCE_SECONDS;
        return matches ? { status: 'HOLD', reason: 'pace_basis_unread' } : { status: 'FAIL', reason: 'average_not_saved' };
    }
    if (availability && !meaning) return { status: 'PASS', reason: `saved_timing_${availability.reason}` };
    // #2302: the shown pace is the saved duration ÷ the points saved as fully covered (detected + coverage 'covered').
    if (detected.some((r) => r.coverage !== 'covered' && r.coverage !== 'partial')) return { status: 'HOLD', reason: 'coverage_unread' };
    const fullyCovered = detected.filter((r) => r.coverage === 'covered').length;
    if ((!availability && fullyCovered === 0) || fullyCovered !== o.coveredExpected) return { status: 'FAIL', reason: 'covered_count' };
    // Meaning decided and verified none fully covered: "Unavailable" / "No verified covered points" was owed, and shown.
    if (availability) return { status: 'PASS', reason: `saved_timing_${availability.reason}` };
    // Unreachable (no availability verdict means a number is shown); kept so the compare below never reads null.
    if (o.shownAverageSec === null) return { status: 'FAIL', reason: 'average_missing' };
    if (Math.abs(o.shownAverageSec - o.savedDurationSec / fullyCovered) > J3_AVERAGE_TOLERANCE_SECONDS) {
        return { status: 'FAIL', reason: 'average_not_saved' };
    }
    return { status: 'PASS', reason: 'saved_timing' };
}

export interface RepeatReopenObservation {
    /** 'coaching_on' is the only mode whose reopened review shows point evidence. */
    reviewMode: string | null;
    firstSessionId: string | null;
    repeatSessionId: string | null;
    /** The first take's objective session id. */
    firstObjectiveId: string | null;
    /** The repeat take's objective session; null when absent, 'error' when unread. */
    repeatObjective: { id: string; source_session_id: string; brief_id: string } | null | 'error';
    /** Whether the repeat take saved its coaching: the reopened review shows point evidence only beside it. null: unread. */
    repeatCoachingSaved: boolean | null;
    /** The first take's brief: the set the repeat must reuse. */
    firstBriefId: string | null;
    /** `savedFocusIdentityVerdict` over the repeat take: fixture statuses, its saved points/evidence and its reopened review. */
    repeatIdentity: SavedFocusIdentityResult | null;
    /** `persistedVerdictMismatches` of the first take's evidence re-read after the repeat; null when unread. */
    firstMismatchesAfter: readonly number[] | null;
    /**
     * The session the reopened review card was actually read from (`loadedReviewSessionId`, the J1.d pattern: the card's
     * `data-session-id`). null: no id loaded in time. Evidence is read only from the card carrying the repeat's own id (Sam,
     * Nov 19 on 947d357), so a still-displayed first-take card with identical statuses can never stand in for the repeat.
     */
    repeatCardId: string | null;
    repeatFailure?: { takeId: string; providerStatus: 429 | 503; fallback: J3Verdict['status'] } | null;
    repeatChange: FocusRepeatChange | null;
}

/**
 * PO 2027-01-01: "What changed" on the reopened repeat, and the link its review's "Retry this set" press made. That last take is
 * stopped at once and never saved (no extra recording or coaching request), so only its link is judged here, not a comparison.
 */
export interface FocusRepeatChange {
    /** Whether each take can be compared, as its own saved evaluation says; null when unread. */
    firstEligible: boolean | null;
    repeatEligible: boolean | null;
    /** Attempts saved against the repeat take: what "Retry this set" on its review recorded. null: unread. */
    retryAttempts: number | null;
    read: Pick<RepeatChangeRead, 'sections' | 'originalHref' | 'comparisons' | 'heading' | 'points'> | null;
    /** Points each take made in full, from the first take's own rail and the repeat's recording. */
    made: { before: number; after: number; total: number };
}
export function focusRepeatChangeVerdict(o: FocusRepeatChange | null, firstSessionId: string): J3Verdict {
    if (!o || !o.read || o.firstEligible === null || o.repeatEligible === null || o.retryAttempts === null) return { status: 'HOLD', reason: 'repeat_change_unread' };
    if (o.repeatEligible && o.retryAttempts !== 1) return { status: 'FAIL', reason: 'retry_this_set_not_linked' };
    if (!o.firstEligible || !o.repeatEligible) return { status: 'HOLD', reason: 'repeat_takes_not_comparable' };
    if (o.read.sections !== 1 || o.read.comparisons !== 1 || o.read.heading !== 'What changed' || o.read.points === null) return { status: 'FAIL', reason: 'repeat_change_missing' };
    if (o.read.originalHref !== `/progress/${firstSessionId}`) return { status: 'FAIL', reason: 'repeat_change_of_another_take' };
    if (o.read.points === 'Points: not compared, because they weren’t all checked in both takes.') return { status: 'HOLD', reason: 'repeat_points_not_checked' };
    return o.read.points === `Points made: ${o.made.before} of ${o.made.total} → ${o.made.after} of ${o.made.total}`
        ? { status: 'PASS', reason: 'repeat_change_matches_saved_points' } : { status: 'FAIL', reason: 'repeat_change_wrong_points' };
}

export function j3bUpstreamStatus(e: CoachingFailureEvidence): 429 | 503 | null {
    if (e.httpStatus !== 502) return null;
    if (e.providerStatus === 429 && (e.reason === 'provider_http_4xx' || e.reason === 'provider_timeout')) return 429;
    if (e.providerStatus === 503 && (e.reason === 'provider_http_5xx' || e.reason === 'provider_timeout')) return 503;
    return null;
}

interface LiveFailureView { headline: string; retryEnabled: boolean }
interface LiveFailureObserver { samples: Map<string, LiveFailureView>; disconnect: () => void }
type ObserverWindow = Window & { __j3bFailureObserver?: LiveFailureObserver };

/** Observe only a terminal card on a still-active saved take. Never wait on or press the existing rapid Repeat. */
export function armJ3bFailureObserver(unavailableHeadlines: readonly string[]): void {
    const w = window as ObserverWindow;
    w.__j3bFailureObserver?.disconnect();
    const samples = new Map<string, LiveFailureView>();
    // Object methods survive browser serialization even when the TS runner uses esbuild keepNames.
    const scan = {
        visible(el: HTMLElement | null) {
            return Boolean(el && el.getClientRects().length > 0
                && !['hidden', 'collapse'].includes(getComputedStyle(el).visibility));
        },
        read() {
            const root = document.documentElement;
            if (root.getAttribute('data-session-persisted') !== 'true') return;
            const id = root.getAttribute('data-session-persisted-id');
            const shell = document.querySelector('[data-testid="session-shell"][data-session-state="after"]');
            const card = shell?.querySelector('[data-testid="ai-suggestions-card"][data-review-state="error"]');
            if (!id || !card || (samples.size >= 8 && !samples.has(id))) return;
            const headline = card.querySelector<HTMLElement>('[data-testid="ai-suggestions-headline"]');
            const retry = card.querySelector<HTMLButtonElement>('button[data-testid="ai-suggestions-retry"]');
            const copy = scan.visible(headline) ? (headline?.textContent ?? '').trim() : '';
            const prior = samples.get(id);
            if (prior && unavailableHeadlines.includes(prior.headline) && prior.retryEnabled) return;
            samples.set(id, {
                headline: unavailableHeadlines.includes(copy) ? copy : '',
                retryEnabled: Boolean(scan.visible(retry) && !retry?.matches(':disabled,[aria-disabled="true"]')
                    && retry?.textContent?.trim() === 'Try again'),
            });
        },
    };
    const observer = new MutationObserver(scan.read);
    observer.observe(document.documentElement, { attributes: true, childList: true, characterData: true, subtree: true });
    w.__j3bFailureObserver = { samples, disconnect() { observer.disconnect(); } };
    scan.read();
}

export function readJ3bFailureObserver(id: string): LiveFailureView | null {
    const w = window as ObserverWindow;
    const existing = w.__j3bFailureObserver;
    existing?.disconnect();
    delete w.__j3bFailureObserver;
    return existing?.samples.get(id) ?? null;
}

export function j3bFallbackStatus(o: LiveFailureView | null): J3Verdict['status'] {
    return o === null ? 'HOLD' : isCoachingUnavailableHeadline(o.headline) && o.retryEnabled ? 'PASS' : 'FAIL';
}

export type J3bPanelRow = { ordinal: number; label: string; status: string | null };
/** Why the saved Focus panel of the reopened take could not be read (named in the receipt instead of an empty list). */
export type J3bPanelRefusal = 'wrong_route' | 'review_not_visible' | 'review_other_take' | 'review_not_focus' | 'panel_missing' | 'panel_not_visible';
/**
 * Runs IN the page (serialized by `page.evaluate`, so it is self-contained). Reads the saved Focus panel of THIS take on its
 * canonical detail route. J3.b run 46282594793: since #1718 `/progress/:sessionId` is canonical and `/analytics/:sessionId`
 * redirects there, so the old `/analytics` check refused every no-coaching reopen and the row saw no points at all.
 */
export function readJ3bSavedPanel(sessionId: string): { rows: J3bPanelRow[] } | { refused: J3bPanelRefusal } {
    if (document.location.pathname !== `/progress/${sessionId}`) return { refused: 'wrong_route' };
    const view = { visible(el: HTMLElement | null) {
        return Boolean(el && el.getClientRects().length > 0
            && !['hidden', 'collapse'].includes(getComputedStyle(el).visibility));
    } };
    const savedReview = document.querySelector<HTMLElement>('[data-testid="saved-review"]');
    if (!view.visible(savedReview)) return { refused: 'review_not_visible' };
    if (savedReview?.getAttribute('data-session-id') !== sessionId) return { refused: 'review_other_take' };
    if (savedReview.getAttribute('data-product') !== 'focus_points') return { refused: 'review_not_focus' };
    const panels = document.querySelectorAll<HTMLElement>('[data-testid="saved-focus-points"]');
    const panel = panels.length === 1 ? panels[0] : null;
    if (!panel) return { refused: 'panel_missing' };
    if (!view.visible(panel)) return { refused: 'panel_not_visible' };
    return { rows: Array.from(panel.querySelectorAll<HTMLElement>('ol > li')).map((row) => {
        const label = row.querySelector<HTMLElement>('p');
        return {
            ordinal: Number(/^focus-point-(\d+)$/.exec(row.dataset.testid ?? '')?.[1] ?? NaN) + 1,
            label: view.visible(row) && view.visible(label) ? (label?.textContent ?? '').trim() : '',
            status: row.getAttribute('data-status'),
        };
    }) };
}

export function j3bRepeatReopenVerdict(o: RepeatReopenObservation): J3Verdict {
    if (o.reviewMode !== 'coaching_on') return { status: 'HOLD', reason: 'not_acceptance_mode' };
    if (!o.firstSessionId || !o.firstObjectiveId) return { status: 'HOLD', reason: 'no_first_take' };
    if (!o.repeatSessionId) return { status: 'HOLD', reason: 'no_repeat_take' };
    if (o.repeatSessionId === o.firstSessionId) return { status: 'FAIL', reason: 'repeat_is_first_take' };
    if (o.repeatObjective === 'error') return { status: 'HOLD', reason: 'repeat_unread' };
    if (o.repeatObjective === null) return { status: 'FAIL', reason: 'repeat_not_scored' };
    if (o.repeatObjective.source_session_id !== o.repeatSessionId) return { status: 'FAIL', reason: 'repeat_result_substituted' };
    if (o.repeatObjective.id === o.firstObjectiveId) return { status: 'FAIL', reason: 'repeat_result_substituted' };
    if (!o.firstBriefId || o.repeatObjective.brief_id !== o.firstBriefId) return { status: 'FAIL', reason: 'not_the_same_set' };
    if (o.firstMismatchesAfter === null || o.repeatCoachingSaved === null) return { status: 'HOLD', reason: 'saved_unread' };
    if (o.firstMismatchesAfter.length > 0) return { status: 'FAIL', reason: 'first_take_changed' };
    const failure = o.repeatFailure?.takeId === o.repeatSessionId ? o.repeatFailure : null;
    if (!o.repeatCoachingSaved && !failure) return { status: 'HOLD', reason: 'no_saved_review' };
    if (o.repeatCardId === null) return { status: 'HOLD', reason: 'repeat_card_not_loaded' };
    if (o.repeatCardId !== o.repeatSessionId) return { status: 'FAIL', reason: 'repeat_card_wrong_id' };
    if (o.repeatIdentity === null) return { status: 'HOLD', reason: 'saved_unread' };
    if (o.repeatIdentity.verdict !== 'PASS') return { status: 'FAIL', reason: 'repeat_differs_from_fixture' };
    const change = focusRepeatChangeVerdict(o.repeatChange, o.firstSessionId);
    if (change.status !== 'PASS') return change;
    if (!o.repeatCoachingSaved && failure) {
        if (failure.fallback === 'HOLD') return { status: 'HOLD', reason: 'repeat_fallback_unobserved' };
        if (failure.fallback === 'FAIL') return { status: 'FAIL', reason: 'repeat_fallback_missing' };
        return { status: 'PASS', reason: 'repeat_saved_and_reopened_provider_limited' };
    }
    return { status: 'PASS', reason: 'repeat_saved_and_reopened' };
}

/** The smallest part of a Playwright page the card scope needs. */
export interface CardScopePage<L> { locator(selector: string): L }

/** The saved-review card carrying exactly this session id (`data-session-id`); ids are UUIDs, so the selector is exact. */
export function repeatReviewCard<L>(page: CardScopePage<L>, sessionId: string): L {
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error('repeat card scope needs a session UUID (fail closed)');
    return page.locator(`[data-testid="saved-review"][data-session-id="${sessionId}"]`);
}
