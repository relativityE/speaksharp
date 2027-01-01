/**
 * J3.a / J3.b evidence (#1904, Sam's first Focus wave). Each control must trip its own reason: a substituted take or point
 * result, missing speech or detection, a legacy build or the wrong privacy choice never passes. Partial counts as detected.
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
    type FocusRepeatChange, focusRepeatChangeVerdict,
    J3B_REPEAT_ROW, J3_ACCEPTANCE_CONSENT_MODE, J3_PRIVACY_ROW, J3_SAVED_TIMING_ROW, focusAcceptancePrivacyVerdict,
    armJ3bFailureObserver, averagePerPointVerdict, focusSavedTimingVerdict, fullyCoveredCountExpected, j3bFallbackStatus, j3bRepeatReopenVerdict, j3bUpstreamStatus,
    readJ3bFailureObserver, readJ3bSavedPanel, repeatReviewCard, type RepeatReopenObservation, type SavedTimingObservation,
    PACE_UNAVAILABLE_REASON, paceAvailabilityVerdict, paceBasisOf, type PaceShown,
} from '../live/helpers/rwtJ3Evidence';
import { savedFocusIdentityVerdict, type SavedFocusIdentityObservation } from '../live/helpers/rwtSavedFocusIdentity';
import { detectedCountExpected, persistedVerdictMismatches } from '../live/helpers/rwtOracles';
import { loadedReviewSessionId } from '../live/helpers/rwtJ1dJourney';
import { UNAVAILABLE_HEADLINES, takeExchangeEvidence } from '../live/helpers/coachingExternal';
import { receiptAcceptance, requiredAutomatedRows, type ReceiptRow } from '../live/helpers/rwtAcceptance';

describe('focusAcceptancePrivacyVerdict — bound before Start', () => {
    it('passes only the post-#1835 build with Save Yes / Coaching Yes recorded', () => {
        expect(J3_ACCEPTANCE_CONSENT_MODE).toBe('save_on_coaching_on');
        expect(focusAcceptancePrivacyVerdict({ build: 'includes_1835', mode: 'save_on_coaching_on', choiceRecorded: true }))
            .toEqual({ status: 'PASS', reason: 'save_yes_coaching_yes' });
    });
    it.each([
        [{ build: 'predates_1835', mode: 'save_on_coaching_on', choiceRecorded: false }, 'FAIL', 'legacy_build'],
        [{ build: 'predates_1835', mode: null, choiceRecorded: false }, 'FAIL', 'legacy_build'],
        [{ build: 'unknown', mode: 'save_on_coaching_on', choiceRecorded: true }, 'HOLD', 'build_unknown'],
        [{ build: 'includes_1835', mode: 'save_on_coaching_on', choiceRecorded: false }, 'HOLD', 'choice_unverified'],
        [{ build: 'includes_1835', mode: 'save_on', choiceRecorded: true }, 'HOLD', 'not_acceptance_mode'],
        [{ build: 'includes_1835', mode: 'save_off', choiceRecorded: true }, 'HOLD', 'not_acceptance_mode'],
        [{ build: 'includes_1835', mode: null, choiceRecorded: true }, 'HOLD', 'not_acceptance_mode'],
    ] as const)('%o → %s %s', (input, status, reason) => {
        expect(focusAcceptancePrivacyVerdict(input)).toEqual({ status, reason });
    });
});

// J3.b's first take as #2302 saves it (migration 20261127210000): two covered points, one partly made, one not detected.
const partialEvidence = [
    { verdict: 'detected', detected_at_seconds: 3, coverage: 'covered' },
    { verdict: 'detected', detected_at_seconds: 9, coverage: 'covered' },
    { verdict: 'detected', detected_at_seconds: 16, coverage: 'partial' }, // the partial point: detected, not covered
    { verdict: 'not_detected', detected_at_seconds: null, coverage: null },
];
/** A02: meaning decided the take and verified a fully covered point, so the card shows a number and no unavailable reason. */
const MEANING_PACE: PaceShown = { basis: 'meaning', dialText: '0:30 /point\npace per point', unavailableReason: null };
// #2302 (CoveragePace.tsx:54-56): the pace is the duration ÷ the points FULLY covered, 59 ÷ 2.
const timing = (over: Partial<SavedTimingObservation> = {}): SavedTimingObservation => ({
    elapsedSec: 60, savedDurationSec: 59, shownAverageSec: 29.5, averageRead: 'read', evidence: partialEvidence, detectedExpected: 3, coveredExpected: 2,
    pace: MEANING_PACE, ...over,
});

describe('focusSavedTimingVerdict — the exact saved take', () => {
    it('passes when saved duration, shown average and detection times agree with the take', () => {
        expect(focusSavedTimingVerdict(timing())).toEqual({ status: 'PASS', reason: 'saved_timing' });
    });
    it.each([
        ['saved state unread', { savedDurationSec: null }, 'HOLD', 'saved_unread'],
        ['evidence unread', { evidence: null }, 'HOLD', 'saved_unread'],
        ['average read failed', { shownAverageSec: null, averageRead: 'unread' }, 'HOLD', 'average_unread'],
        // M4 main half (nightly audit Dec 23): the old verdict HELD both of these (it had no way to tell absent from unread).
        ['average missing on the saved take', { shownAverageSec: null, averageRead: 'absent' }, 'FAIL', 'average_missing'],
        ['average shown but not a clock', { shownAverageSec: null, averageRead: 'read' }, 'FAIL', 'average_missing'],
        ['take not measured', { elapsedSec: 0 }, 'HOLD', 'take_unmeasured'],
        ['no saved duration', { savedDurationSec: 0 }, 'FAIL', 'no_saved_duration'],
        ['another take\'s duration (substituted take)', { savedDurationSec: 42 }, 'FAIL', 'duration_not_this_take'],
        ['missing speech: nothing detected', { evidence: partialEvidence.map(() => ({ verdict: 'not_detected', detected_at_seconds: null })) }, 'FAIL', 'detected_count'],
        ['partial point not counted as detected', { evidence: [partialEvidence[0], partialEvidence[1], { verdict: 'not_detected', detected_at_seconds: null, coverage: null }, partialEvidence[3]] }, 'FAIL', 'detected_count'],
        // #2302: the pace divides by the fully covered points only. 19.7 s is 59 ÷ 3, the old divisor that counted the partial point.
        ['shown pace counts the partial point as covered (59 ÷ 3)', { shownAverageSec: 19.7 }, 'FAIL', 'average_not_saved'],
        ['partial point saved as covered', { evidence: [partialEvidence[0], partialEvidence[1], { ...partialEvidence[2], coverage: 'covered' }, partialEvidence[3]] }, 'FAIL', 'covered_count'],
        ['a detection saved without its coverage', { evidence: [partialEvidence[0], partialEvidence[1], { ...partialEvidence[2], coverage: null }, partialEvidence[3]] }, 'HOLD', 'coverage_unread'],
        ['detection after the take ended', { evidence: [{ verdict: 'detected', detected_at_seconds: 75, coverage: 'covered' }, ...partialEvidence.slice(1)] }, 'FAIL', 'detection_outside_take'],
        ['detection without a time', { evidence: [{ verdict: 'detected', detected_at_seconds: null, coverage: 'covered' }, ...partialEvidence.slice(1)] }, 'FAIL', 'detection_outside_take'],
        ['time on an undetected point', { evidence: [...partialEvidence.slice(0, 3), { verdict: 'not_detected', detected_at_seconds: 5, coverage: null }] }, 'FAIL', 'time_on_undetected'],
        ['shown average echoes the guide', { shownAverageSec: 60 }, 'FAIL', 'average_not_saved'],
    ] as const)('%s', (_name, over, status, reason) => {
        expect(focusSavedTimingVerdict(timing(over as Partial<SavedTimingObservation>))).toEqual({ status, reason });
    });
});

// journey author (Dec 24): each J3 pace check gets a negative that fails on the old divisor (covered + partial), and the saved-timing
// verdict is checked against being handed the count that includes the partial point.
describe("J3.b pace rows: #2302 divides by the points FULLY covered, never by every detected point", () => {
    const J3B = ['covered', 'covered', 'partial', 'missing'];
    // The rule 'average per point' used before W19-2, restated: elapsed ÷ the shown covered count (= detected, covered + partial).
    const oldAverageRow = (shown: number | null, elapsed: number, detected: number) =>
        shown !== null && detected > 0 && Math.abs(shown - elapsed / detected) <= 4 && !(shown === 60 && Math.abs(elapsed / detected - 60) > 4) ? 'PASS' : 'FAIL';
    const avg = (shownAverageSec: number | null, over: Partial<{ elapsedSec: number; coveredExpected: number }> = {}) =>
        averagePerPointVerdict({ shownAverageSec, elapsedSec: 59, coveredExpected: fullyCoveredCountExpected(J3B), guideSec: 60, toleranceSec: 4, pace: MEANING_PACE, ...over });
    it('the divisor is the fully covered count (2 on J3.b), not the detected count (3)', () => {
        expect(fullyCoveredCountExpected(J3B)).toBe(2);
        expect(detectedCountExpected(J3B)).toBe(3);
        expect(fullyCoveredCountExpected(['covered', 'covered', 'covered', 'covered'])).toBe(4);
        expect(fullyCoveredCountExpected(['partial', 'missing'])).toBe(0);
    });
    it("'average per point': the correct #2302 pace (59 ÷ 2) PASSes; the old rule FAILed it", () => {
        expect(avg(29.5)).toEqual({ status: 'PASS', reason: 'elapsed_over_covered' });
        expect(oldAverageRow(29.5, 59, 3)).toBe('FAIL');
    });
    it("NEGATIVE 'average per point': the old pace (59 ÷ 3, partial counted) FAILs now; the old rule PASSed it", () => {
        expect(oldAverageRow(19.7, 59, 3)).toBe('PASS');
        expect(avg(19.7)).toEqual({ status: 'FAIL', reason: 'not_elapsed_over_covered' });
        // Handed the count that includes the partial point, the same correct pace would FAIL: the divisor is pinned below.
        expect(avg(29.5, { coveredExpected: 3 }).status).toBe('FAIL');
    });
    it("NEGATIVE 'average per point': missing, guide echoed, no covered point expected", () => {
        expect(avg(null)).toEqual({ status: 'FAIL', reason: 'average_missing' });
        expect(avg(60)).toEqual({ status: 'FAIL', reason: 'echoes_guide' });
        expect(avg(60, { elapsedSec: 120 })).toEqual({ status: 'PASS', reason: 'elapsed_over_covered' });
        // A02: with no point verified fully covered the card owes "Unavailable", so a shown number now FAILs by that rule first.
        expect(avg(29.5, { coveredExpected: 0 })).toEqual({ status: 'FAIL', reason: 'number_without_verified_covered' });
        expect(avg(33.5)).toEqual({ status: 'PASS', reason: 'elapsed_over_covered' });
        expect(avg(33.6).status).toBe('FAIL');
    });
    it("NEGATIVE 'saved timing matches the take': handed the count that includes the partial point, it does not PASS", () => {
        // The saved-timing verdict before W19-2, restated: saved duration ÷ every saved detection.
        const oldSavedPace = (shown: number, saved: number, detected: number) => Math.abs(shown - saved / detected) <= 4 ? 'PASS' : 'FAIL';
        expect(oldSavedPace(19.7, 59, 3)).toBe('PASS');
        expect(oldSavedPace(29.5, 59, 3)).toBe('FAIL');
        expect(focusSavedTimingVerdict(timing())).toEqual({ status: 'PASS', reason: 'saved_timing' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: 19.7 }))).toEqual({ status: 'FAIL', reason: 'average_not_saved' });
        // coveredExpected given as covered + partial (3): the saved rows' 2 fully covered points FAIL the count.
        expect(focusSavedTimingVerdict(timing({ coveredExpected: 3 }))).toEqual({ status: 'FAIL', reason: 'covered_count' });
        expect(focusSavedTimingVerdict(timing({ coveredExpected: 3, shownAverageSec: 19.7 }))).toEqual({ status: 'FAIL', reason: 'covered_count' });
        // detectedExpected stays covered + partial (3): given only the fully covered count, the detected count FAILs.
        expect(focusSavedTimingVerdict(timing({ detectedExpected: 2 }))).toEqual({ status: 'FAIL', reason: 'detected_count' });
    });
});

/**
 * A02 (PM, on patch 65): "J3.a/b require real meaning for their semantic assertions; a confirmed keyword fallback FAILs those
 * rows. Pace is independent: verified covered >0 requires the saved average; zero verified covered must show unavailable with its
 * real reason (wrong numeric or missing reason FAIL)." #2302 CoveragePace.tsx:111-127: a take meaning did not verify shows
 * "Unavailable" / "Meaning unverified"; meaning with no fully covered point shows "Unavailable" / "No verified covered points".
 */
describe('A02: pace is judged by the engine that decided the take, not by whether the semantic setup worked', () => {
    const J3B = ['covered', 'covered', 'partial', 'missing'];
    const UNVERIFIED: PaceShown = { basis: 'unverified', dialText: 'Unavailable\npace per point\nMeaning unverified', unavailableReason: PACE_UNAVAILABLE_REASON.unverified };
    const NONE_COVERED: PaceShown = { basis: 'meaning', dialText: 'Unavailable\npace per point\nNo verified covered points', unavailableReason: PACE_UNAVAILABLE_REASON.noVerifiedCovered };
    // A keyword-fallback J3.b take: the keyword rules found points 1 and 2 (saved covered), not the paraphrased 3, nor 4.
    const keywordEvidence = [partialEvidence[0], partialEvidence[1], { verdict: 'not_detected', detected_at_seconds: null, coverage: null }, partialEvidence[3]];
    const avg = (shownAverageSec: number | null, pace: PaceShown, coveredExpected = fullyCoveredCountExpected(J3B)) =>
        averagePerPointVerdict({ shownAverageSec, elapsedSec: 59, coveredExpected, guideSec: 60, toleranceSec: 4, pace });

    it('the basis is the detection note engine verdict (#13): meaning, a confirmed non-meaning take, or unread', () => {
        expect(paceBasisOf({ status: 'PASS', reason: 'meaning' }, J3B)).toBe('meaning');
        for (const reason of ['keyword_fallback', 'keyword', 'meaning_unverified']) expect(paceBasisOf({ status: 'PASS', reason }, J3B)).toBe('unverified');
        expect(paceBasisOf({ status: 'HOLD', reason: 'note_absent' }, J3B)).toBeNull();
        expect(paceBasisOf({ status: 'FAIL', reason: 'keyword_labelled_meaning' }, J3B)).toBeNull();
        expect(paceBasisOf(null, J3B)).toBeNull();
    });

    it('a part-verified take: one unverified point makes the whole pace "Unavailable" / "Meaning unverified"; a verified partial does not', () => {
        const meaning = { status: 'PASS', reason: 'meaning' };
        expect(paceBasisOf(meaning, ['covered', 'covered', 'unverified', 'missing'])).toBe('unverified');
        expect(paceBasisOf(meaning, ['covered', 'covered', 'partial', 'missing'])).toBe('meaning');
        for (const unread of [[], ['covered', null, 'partial', 'missing']]) expect(paceBasisOf(meaning, unread)).toBeNull();
        expect(paceBasisOf({ status: 'PASS', reason: 'keyword_fallback' }, ['covered', 'covered'])).toBe('unverified');
        const part: PaceShown = { ...UNVERIFIED, basis: paceBasisOf(meaning, ['covered', 'covered', 'unverified', 'missing']) };
        expect(avg(null, part)).toEqual({ status: 'PASS', reason: 'unavailable_meaning_unverified' });
        expect(avg(29.5, part)).toEqual({ status: 'FAIL', reason: 'number_without_verified_covered' });
        expect(avg(null, { ...part, unavailableReason: PACE_UNAVAILABLE_REASON.noVerifiedCovered })).toEqual({ status: 'FAIL', reason: 'reason_wrong' });
        expect(avg(null, { ...part, unavailableReason: null })).toEqual({ status: 'FAIL', reason: 'reason_missing' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: part }))).toEqual({ status: 'PASS', reason: 'saved_timing_unavailable_meaning_unverified' });
        // Every verdict verified (a partial included) with covered points: "Unavailable" is still wrong.
        expect(avg(null, { ...part, basis: paceBasisOf(meaning, J3B) })).toEqual({ status: 'FAIL', reason: 'unavailable_while_verified_covered' });
    });

    it('FAIL-before: the patch-65 rules FAILed a correct keyword-fallback "Unavailable" pace (both rows); now both PASS', () => {
        // The rules patch 65 / R14-0002 wrote, restated: no shown clock is 'average_missing' whatever the engine.
        const oldAverageRow = (shown: number | null) => (shown === null ? 'FAIL' : 'PASS');
        const oldSavedRow = (shown: number | null, read: string) => (shown === null ? (read === 'unread' ? 'HOLD' : 'FAIL') : 'PASS');
        expect([oldAverageRow(null), oldSavedRow(null, 'read')]).toEqual(['FAIL', 'FAIL']);
        expect(avg(null, UNVERIFIED)).toEqual({ status: 'PASS', reason: 'unavailable_meaning_unverified' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: UNVERIFIED, evidence: keywordEvidence })))
            .toEqual({ status: 'PASS', reason: 'saved_timing_unavailable_meaning_unverified' });
    });

    it('NEGATIVE zero verified covered: a number shown, the reason missing or wrong, or no "Unavailable" FAILs (both rows)', () => {
        const cases: ReadonlyArray<readonly [string, number | null, PaceShown, string]> = [
            ['keyword take shows a pace (number while zero verified covered)', 29.5, { ...UNVERIFIED, dialText: '0:30 /point', unavailableReason: null }, 'number_without_verified_covered'],
            ['keyword take shows a pace beside the reason', 29.5, UNVERIFIED, 'number_without_verified_covered'],
            ['keyword take: Unavailable with no reason', null, { ...UNVERIFIED, unavailableReason: null }, 'reason_missing'],
            ['keyword take: Unavailable with an empty reason', null, { ...UNVERIFIED, unavailableReason: ' ' }, 'reason_missing'],
            ['keyword take: the meaning-decided reason', null, { ...UNVERIFIED, unavailableReason: PACE_UNAVAILABLE_REASON.noVerifiedCovered }, 'reason_wrong'],
            ['keyword take: "No elapsed time measured"', null, { ...UNVERIFIED, unavailableReason: 'No elapsed time measured' }, 'reason_wrong'],
            ['keyword take: more than one reason', null, { ...UNVERIFIED, unavailableReason: '(more than one reason)' }, 'reason_wrong'],
            ['keyword take: no dial (absent)', null, { ...UNVERIFIED, dialText: '' }, 'unavailable_not_shown'],
            ['keyword take: a dial that is neither a clock nor Unavailable', null, { ...UNVERIFIED, dialText: '\u221e /point' }, 'unavailable_not_shown'],
            ['meaning, none fully covered: a number shown', 20, { ...NONE_COVERED, dialText: '0:20 /point' }, 'number_without_verified_covered'],
            ['meaning, none fully covered: the unverified reason', null, { ...NONE_COVERED, unavailableReason: PACE_UNAVAILABLE_REASON.unverified }, 'reason_wrong'],
        ];
        const fixtureCovered = (p: PaceShown) => (p.basis === 'meaning' ? 0 : fullyCoveredCountExpected(J3B));
        expect(cases.map(([label, shown, pace]) => [label, avg(shown, pace, fixtureCovered(pace))])).toEqual(cases.map(([label, , , reason]) => [label, { status: 'FAIL', reason }]));
        expect(cases.map(([label, shown, pace]) => [label, focusSavedTimingVerdict(timing({ shownAverageSec: shown, pace, coveredExpected: fixtureCovered(pace),
            evidence: pace.basis === 'meaning' ? [partialEvidence[2], { ...partialEvidence[2], detected_at_seconds: 20 }, partialEvidence[3], partialEvidence[3]] : keywordEvidence,
            detectedExpected: 2 }))])).toEqual(cases.map(([label, , , reason]) => [label, { status: 'FAIL', reason }]));
    });

    it('NEGATIVE verified covered > 0: "Unavailable" shown, or a wrong number, FAILs (both rows)', () => {
        expect(avg(null, { ...MEANING_PACE, dialText: 'Unavailable\npace per point\nMeaning unverified', unavailableReason: 'Meaning unverified' }))
            .toEqual({ status: 'FAIL', reason: 'unavailable_while_verified_covered' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: { ...MEANING_PACE, dialText: 'Unavailable', unavailableReason: 'Meaning unverified' } })))
            .toEqual({ status: 'FAIL', reason: 'unavailable_while_verified_covered' });
        expect(avg(null, { ...MEANING_PACE, dialText: '' })).toEqual({ status: 'FAIL', reason: 'average_missing' });
        expect(avg(40, MEANING_PACE)).toEqual({ status: 'FAIL', reason: 'not_elapsed_over_covered' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: 40 }))).toEqual({ status: 'FAIL', reason: 'average_not_saved' });
        expect(avg(29.5, MEANING_PACE)).toEqual({ status: 'PASS', reason: 'elapsed_over_covered' });
        expect(focusSavedTimingVerdict(timing())).toEqual({ status: 'PASS', reason: 'saved_timing' });
    });

    it('meaning decided and verified none fully covered: "Unavailable" / "No verified covered points" PASSes; the saved count must be 0 too', () => {
        expect(avg(null, NONE_COVERED, 0)).toEqual({ status: 'PASS', reason: 'unavailable_no_verified_covered' });
        const allPartial = [{ ...partialEvidence[2], detected_at_seconds: 4 }, partialEvidence[2], partialEvidence[3], partialEvidence[3]];
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: NONE_COVERED, coveredExpected: 0, detectedExpected: 2, evidence: allPartial })))
            .toEqual({ status: 'PASS', reason: 'saved_timing_unavailable_no_verified_covered' });
        // A point saved fully covered under meaning contradicts "no verified covered point": the semantic count FAILs.
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: NONE_COVERED, coveredExpected: 0, detectedExpected: 2, evidence: [partialEvidence[0], ...allPartial.slice(1)] })))
            .toEqual({ status: 'FAIL', reason: 'covered_count' });
    });

    it('an unverified take keeps every non-semantic timing check: another take\'s duration, a detection outside the take, a time on an undetected point', () => {
        const kw = (over: Partial<SavedTimingObservation>) => focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: UNVERIFIED, evidence: keywordEvidence, ...over }));
        expect(kw({ savedDurationSec: 42 })).toEqual({ status: 'FAIL', reason: 'duration_not_this_take' });
        expect(kw({ savedDurationSec: 0 })).toEqual({ status: 'FAIL', reason: 'no_saved_duration' });
        expect(kw({ evidence: [{ verdict: 'detected', detected_at_seconds: 75, coverage: 'covered' }, ...keywordEvidence.slice(1)] })).toEqual({ status: 'FAIL', reason: 'detection_outside_take' });
        expect(kw({ evidence: [...keywordEvidence.slice(0, 3), { verdict: 'not_detected', detected_at_seconds: 5, coverage: null }] })).toEqual({ status: 'FAIL', reason: 'time_on_undetected' });
        expect(kw({ elapsedSec: 0 })).toEqual({ status: 'HOLD', reason: 'take_unmeasured' });
        expect(kw({ savedDurationSec: null })).toEqual({ status: 'HOLD', reason: 'saved_unread' });
    });

    it('HOLD: an unread dial or reason, or no engine read, even beside the right number; a number wrong under every engine still FAILs', () => {
        expect(avg(null, { ...UNVERIFIED, dialText: undefined })).toEqual({ status: 'HOLD', reason: 'average_unread' });
        expect(avg(null, { ...UNVERIFIED, unavailableReason: undefined })).toEqual({ status: 'HOLD', reason: 'reason_unread' });
        expect(avg(null, { ...UNVERIFIED, basis: null })).toEqual({ status: 'HOLD', reason: 'pace_basis_unread' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, averageRead: 'unread', pace: UNVERIFIED }))).toEqual({ status: 'HOLD', reason: 'average_unread' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: null, pace: { ...UNVERIFIED, basis: null } }))).toEqual({ status: 'HOLD', reason: 'pace_basis_unread' });
        expect(avg(29.5, { ...MEANING_PACE, basis: null })).toEqual({ status: 'HOLD', reason: 'pace_basis_unread' });
        expect(focusSavedTimingVerdict(timing({ pace: { ...MEANING_PACE, basis: null } }))).toEqual({ status: 'HOLD', reason: 'pace_basis_unread' });
        // The saved counts are semantic: with the engine unread they are not judged, so a keyword-shaped take HOLDs, never FAILs.
        expect(focusSavedTimingVerdict(timing({ evidence: keywordEvidence, pace: { ...MEANING_PACE, basis: null } }))).toEqual({ status: 'HOLD', reason: 'pace_basis_unread' });
        // No fully covered point is expected: a number is wrong whichever engine decided.
        expect(focusSavedTimingVerdict(timing({ coveredExpected: 0, pace: { ...MEANING_PACE, basis: null } }))).toEqual({ status: 'FAIL', reason: 'average_not_saved' });
        expect(avg(19.7, { ...MEANING_PACE, basis: null })).toEqual({ status: 'FAIL', reason: 'not_elapsed_over_covered' });
        expect(focusSavedTimingVerdict(timing({ shownAverageSec: 19.7, pace: { ...MEANING_PACE, basis: null } }))).toEqual({ status: 'FAIL', reason: 'average_not_saved' });
        expect(paceAvailabilityVerdict({ pace: MEANING_PACE, shownAverageSec: 29.5, coveredExpected: 2 })).toBeNull();
    });

    it('the product\'s reason strings are the ones CoveragePace.tsx renders', () => {
        const source = readFileSync('frontend/src/components/session/CoveragePace.tsx', 'utf8');
        expect(source).toContain(`{!verified ? '${PACE_UNAVAILABLE_REASON.unverified}' : paceCount === 0 ? '${PACE_UNAVAILABLE_REASON.noVerifiedCovered}' : 'No elapsed time measured'}`);
        expect(source).toContain('data-testid="coverage-pace-unavailable-reason"');
        expect(source).toContain("{pacePerPointSec != null ? fmtDuration(pacePerPointSec) : 'Unavailable'}");
    });
});

const labels = ['p1', 'p2', 'p3', 'p4'];
const fixtureStatuses = ['covered', 'covered', 'partial', 'missing'] as const;
const points = labels.map((label, i) => ({ id: `rp${i}`, brief_id: 'b1', sort_order: i, label }));
const repeatEvidence = [
    { brief_point_id: 'rp0', verdict: 'detected' }, { brief_point_id: 'rp1', verdict: 'detected' },
    { brief_point_id: 'rp2', verdict: 'detected' }, { brief_point_id: 'rp3', verdict: 'not_detected' },
];
const visible = ['From this session', 'Meaning unverified for this take’s points.'];
const identity = (over: Partial<SavedFocusIdentityObservation> = {}) => savedFocusIdentityVerdict({
    expectedBriefId: 'b1', savedBriefId: 'b1', expected: labels.map((label, i) => ({ label, railStatus: fixtureStatuses[i] })),
    savedPoints: points, evidence: repeatEvidence, visibleEvidence: visible, ...over,
});
const change = (over: Partial<FocusRepeatChange> = {}): FocusRepeatChange => ({
    firstEligible: true, repeatEligible: true, retryAttempts: 1, made: { before: 3, after: 2, total: 4 },
    read: { sections: 1, originalHref: '/progress/s1', comparisons: 1, heading: 'What changed', points: 'Points made: 3 of 4 → 2 of 4' }, ...over,
});
const repeat = (over: Partial<RepeatReopenObservation> = {}): RepeatReopenObservation => ({
    reviewMode: 'coaching_on', firstSessionId: 's1', repeatSessionId: 's2', firstObjectiveId: 'o1',
    repeatObjective: { id: 'o2', source_session_id: 's2', brief_id: 'b1' }, repeatCoachingSaved: true, firstBriefId: 'b1',
    repeatIdentity: identity(), firstMismatchesAfter: [], repeatCardId: 's2', repeatChange: change(), ...over,
});

describe('focusRepeatChangeVerdict — "What changed" on the reopened repeat, and the link "Retry this set" made', () => {
    const shown = (over: object) => change({ read: { ...change().read!, ...over } });
    it.each([
        ['both takes\' own points, in order', change(), 'PASS', 'repeat_change_matches_saved_points'],
        ['not observed', null, 'HOLD', 'repeat_change_unread'],
        ['the card was not read', change({ read: null }), 'HOLD', 'repeat_change_unread'],
        ['the saved links were not read', change({ retryAttempts: null }), 'HOLD', 'repeat_change_unread'],
        ['Retry this set linked nothing', change({ retryAttempts: 0 }), 'FAIL', 'retry_this_set_not_linked'],
        ['Retry this set linked twice', change({ retryAttempts: 2 }), 'FAIL', 'retry_this_set_not_linked'],
        ['a take that cannot be compared', change({ firstEligible: false }), 'HOLD', 'repeat_takes_not_comparable'],
        ['no comparison shown', shown({ comparisons: 0, heading: null, points: null }), 'FAIL', 'repeat_change_missing'],
        ['compared with another take', shown({ originalHref: '/progress/s9' }), 'FAIL', 'repeat_change_of_another_take'],
        ['the two takes swapped', shown({ points: 'Points made: 2 of 4 → 3 of 4' }), 'FAIL', 'repeat_change_wrong_points'],
        ['points the app could not check', shown({ points: 'Points: not compared, because they weren’t all checked in both takes.' }), 'HOLD', 'repeat_points_not_checked'],
    ] as const)('%s', (_name, o, status, reason) => {
        expect(focusRepeatChangeVerdict(o, 's1')).toEqual({ status, reason });
        expect(j3bRepeatReopenVerdict(repeat({ repeatChange: o }))).toEqual(status === 'PASS' ? { status, reason: 'repeat_saved_and_reopened' } : { status, reason });
    });
});

describe('j3bRepeatReopenVerdict — one repeat on the same set, its own save, reopened', () => {
    it('passes the repeat that matches the fixture and leaves the first take unchanged', () => {
        expect(j3bRepeatReopenVerdict(repeat())).toEqual({ status: 'PASS', reason: 'repeat_saved_and_reopened' });
    });
    it.each([
        ['coaching off', { reviewMode: 'coaching_off_saved' }, 'HOLD', 'not_acceptance_mode'],
        ['no first take', { firstObjectiveId: null }, 'HOLD', 'no_first_take'],
        ['no repeat take', { repeatSessionId: null }, 'HOLD', 'no_repeat_take'],
        ['repeat is the first take', { repeatSessionId: 's1' }, 'FAIL', 'repeat_is_first_take'],
        ['repeat unread', { repeatObjective: 'error' }, 'HOLD', 'repeat_unread'],
        ['repeat never scored (missing detection)', { repeatObjective: null }, 'FAIL', 'repeat_not_scored'],
        ['scored result from another take', { repeatObjective: { id: 'o2', source_session_id: 's9', brief_id: 'b1' } }, 'FAIL', 'repeat_result_substituted'],
        ['first take\'s result shown as the repeat', { repeatObjective: { id: 'o1', source_session_id: 's2', brief_id: 'b1' } }, 'FAIL', 'repeat_result_substituted'],
        ['a different set', { repeatObjective: { id: 'o2', source_session_id: 's2', brief_id: 'b2' } }, 'FAIL', 'not_the_same_set'],
        ['first take unread after the repeat', { firstMismatchesAfter: null }, 'HOLD', 'saved_unread'],
        ['repeat changed the first take', { firstMismatchesAfter: [2] }, 'FAIL', 'first_take_changed'],
        ['repeat coaching not saved', { repeatCoachingSaved: false }, 'HOLD', 'no_saved_review'],
        ['repeat identity unread', { repeatIdentity: null }, 'HOLD', 'saved_unread'],
        // Sam, Nov 19 on 947d357: the reopened card must be the repeat's own, by its loaded id.
        ['no card id loaded', { repeatCardId: null }, 'HOLD', 'repeat_card_not_loaded'],
        ['the first take\'s card, identical statuses, wrong id', { repeatCardId: 's1' }, 'FAIL', 'repeat_card_wrong_id'],
        ['another session\'s card', { repeatCardId: 's9' }, 'FAIL', 'repeat_card_wrong_id'],
    ] as const)('%s', (_name, over, status, reason) => {
        expect(j3bRepeatReopenVerdict(repeat(over as Partial<RepeatReopenObservation>))).toEqual({ status, reason });
    });
    it.each([
        ['a substituted point result (partial saved as not detected)', { evidence: [...repeatEvidence.slice(0, 2), { brief_point_id: 'rp2', verdict: 'not_detected' }, repeatEvidence[3]] }],
        ['missing detection (no evidence rows)', { evidence: [] }],
        ['evidence from another take\'s points', { evidence: repeatEvidence.map((r) => ({ ...r, brief_point_id: `x${r.brief_point_id}` })) }],
        ['the reopened review claims a point result', { visibleEvidence: ['Detected: point 1 at 0:03, point 2 at 0:09.', 'Not detected: point 3, point 4.'] }],
        ['the reopened review shows nothing', { visibleEvidence: [] }],
        ['saved points reordered', { savedPoints: points.map((p, i) => ({ ...p, label: labels[(i + 1) % 4] })) }],
    ] as const)('FAIL on %s', (_name, over) => {
        expect(j3bRepeatReopenVerdict(repeat({ repeatIdentity: identity(over as Partial<SavedFocusIdentityObservation>) })))
            .toEqual({ status: 'FAIL', reason: 'repeat_differs_from_fixture' });
    });
    const outage = (over: Partial<RepeatReopenObservation> = {}): RepeatReopenObservation => ({
        ...repeat({ repeatCoachingSaved: false }),
        repeatFailure: { takeId: 's2', providerStatus: 429, fallback: 'PASS' },
        ...over,
    });
    it.each([429, 503] as const)('passes the app-owned repeat on confirmed Gemini %s without saved coaching', (providerStatus) => {
        expect(j3bRepeatReopenVerdict(outage({ repeatFailure: { takeId: 's2', providerStatus, fallback: 'PASS' } })))
            .toEqual({ status: 'PASS', reason: 'repeat_saved_and_reopened_provider_limited' });
    });
    it.each([
        ['first take error', { repeatFailure: { takeId: 's1', providerStatus: 429, fallback: 'PASS' } }, 'HOLD', 'no_saved_review'],
        ['Retry missing', { repeatFailure: { takeId: 's2', providerStatus: 429, fallback: 'FAIL' } }, 'FAIL', 'repeat_fallback_missing'],
        ['delayed response after view changed', { repeatFailure: { takeId: 's2', providerStatus: 503, fallback: 'HOLD' } }, 'HOLD', 'repeat_fallback_unobserved'],
        ['another take reopened', { repeatCardId: 's1' }, 'FAIL', 'repeat_card_wrong_id'],
        ['wrong points', { repeatIdentity: identity({ visibleEvidence: [] }) }, 'FAIL', 'repeat_differs_from_fixture'],
        ['first take changed', { firstMismatchesAfter: [0] }, 'FAIL', 'first_take_changed'],
    ] as const)('rejects %s despite the provider exception', (_name, change, status, reason) => {
        expect(j3bRepeatReopenVerdict(outage(change as Partial<RepeatReopenObservation>))).toEqual({ status, reason });
    });

    it('the first-take re-read catches a swapped pair that keeps both counts', () => {
        const pts = labels.map((_, i) => ({ id: `fp${i}`, sort_order: i }));
        const swapped = [{ brief_point_id: 'fp0', verdict: 'detected' }, { brief_point_id: 'fp1', verdict: 'detected' },
            { brief_point_id: 'fp2', verdict: 'not_detected' }, { brief_point_id: 'fp3', verdict: 'detected' }];
        expect(persistedVerdictMismatches([...fixtureStatuses], pts, swapped)).toEqual([2, 3]);
    });
});

describe('J3.b provider-limited evidence in the app-owned views', () => {
    it.each([
        [502, 'provider_http_4xx', 429, 429], [502, 'provider_http_5xx', 503, 503],
        [502, 'provider_timeout', 429, 429], [502, 'provider_timeout', 503, 503],
        [502, 'provider_timeout', null, null], [502, 'provider_http_5xx', 500, null],
        [503, 'service_configuration', 503, null], [429, 'quota_exceeded', null, null],
    ] as const)('classifies HTTP %s / %s / upstream %s as %s', (httpStatus, reason, providerStatus, expected) => {
        expect(j3bUpstreamStatus({ httpStatus, reason, providerStatus })).toBe(expected);
    });
    it('the browser closures do not depend on an outer keepNames helper after TypeScript serialization', () => {
        const browserFunctions = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
            import { armJ3bFailureObserver, readJ3bFailureObserver, readJ3bSavedPanel } from './tests/live/helpers/rwtJ3Evidence.ts';
            console.log(JSON.stringify([armJ3bFailureObserver, readJ3bFailureObserver, readJ3bSavedPanel].map(fn => fn.toString())));
        `], { encoding: 'utf8' });
        expect(browserFunctions.status).toBe(0);
        const serialized: string[] = JSON.parse(browserFunctions.stdout);
        expect(serialized).toHaveLength(3);
        for (const source of serialized) expect(source).not.toMatch(/\b__name\b/);
    });
    const onScreen = () => vi.spyOn(HTMLElement.prototype, 'getClientRects')
        .mockReturnValue({ length: 1 } as DOMRectList);
    const panel = (viewId: string) => `
        <section data-testid="saved-review" data-session-id="${viewId}" data-product="focus_points">No coaching was saved for this session.</section>
        <section data-testid="saved-focus-points"><ol>${labels.map((label, i) =>
            `<li data-testid="focus-point-${i}" data-status="unverified"><p>${label}</p></li>`).join('')}
        </ol></section>`;
    it('reads the actual sibling panel, including label order, and refuses another loaded review', () => {
        const rects = onScreen();
        const previousUrl = document.location.pathname;
        try {
            document.defaultView!.history.replaceState(null, '', '/progress/s2');
            document.body.innerHTML = panel('s1');
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'review_other_take' });
            document.body.innerHTML = panel('s2');

            const read = readJ3bSavedPanel('s2');
            const rows = 'rows' in read ? read.rows : null;
            expect(rows).toEqual(labels.map((label, i) => ({ ordinal: i + 1, label, status: 'unverified' })));
            expect(identity({ visibleEvidence: [], visiblePanel: rows! }).verdict).toBe('PASS');
            const claimed = rows!.map((row, i) => i === 0 ? { ...row, status: 'covered' } : row);
            expect(identity({ visibleEvidence: [], visiblePanel: claimed }).verdict).toBe('FAIL');
            const badLabel = rows!.map((row, i) => i === 0 ? { ...row, label: 'substituted' } : row);
            expect(identity({ visibleEvidence: [], visiblePanel: badLabel }).verdict).toBe('FAIL');
            expect(identity({ visibleEvidence: [], visiblePanel: [...rows!].reverse() }).verdict).toBe('FAIL');
            document.defaultView!.history.replaceState(null, '', '/progress/s1');
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'wrong_route' });
            // J3.b run 46282594793: the legacy alias path is not the canonical detail (it redirects to /progress since #1718);
            // the reader names that refusal instead of returning an empty list.
            document.defaultView!.history.replaceState(null, '', '/analytics/s2');
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'wrong_route' });
            document.defaultView!.history.replaceState(null, '', '/progress/s2');
            document.body.innerHTML = panel('s2').replace('data-product="focus_points"', 'data-product="open_mic"');
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'review_not_focus' });
            document.body.innerHTML = panel('s2').replace(/<section data-testid="saved-focus-points">[\s\S]*<\/section>/, '');
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'panel_missing' });
            document.body.innerHTML = '';
            expect(readJ3bSavedPanel('s2')).toEqual({ refused: 'review_not_visible' });
        } finally {
            document.defaultView!.history.replaceState(null, '', previousUrl);
            document.body.replaceChildren();
            rects.mockRestore();
        }
    });
    it.each([429, 503] as const)('keeps the actual raw receipt incomplete on a delayed Gemini %s even when the app-owned repeat passes', async (providerStatus) => {
        const rects = onScreen();
        const root = document.documentElement;
        const previousUrl = document.location.pathname;
        const setTake = (id: string) => {
            root.setAttribute('data-session-persisted', 'true');
            root.setAttribute('data-session-persisted-id', id);
        };
        const fallback = `<span data-testid="ai-suggestions-headline">${[...UNAVAILABLE_HEADLINES][0]}</span>
            <button data-testid="ai-suggestions-retry">Try again</button>`;
        try {
            setTake('s2');
            document.body.innerHTML = '<div data-testid="session-shell" data-session-state="after"><div data-testid="ai-suggestions-card" data-review-state="loading"></div></div>';
            armJ3bFailureObserver([...UNAVAILABLE_HEADLINES]);
            // The request settles after the observer is attached; the caller does not wait before its rapid Repeat.
            await new Promise((resolve) => setTimeout(resolve, 1));
            const card = document.querySelector('[data-testid="ai-suggestions-card"]')!;
            card.setAttribute('data-review-state', 'error');
            card.innerHTML = fallback;
            await Promise.resolve();
            const ui = j3bFallbackStatus(readJ3bFailureObserver('s2'));
            const exchange = takeExchangeEvidence([{
                sent: { sessionId: 's2', product: 'focus_points', requestId: 'r1', attemptId: 'a1', clientAttempt: 1, clientReleaseId: null },
                status: 502, diagnostics: { provider_status: providerStatus, reason: providerStatus === 429 ? 'provider_http_4xx' : 'provider_http_5xx' },
                suggestions: null, clientMs: 50, at: 100, outcome: 'answered',
            }]);
            expect(exchange.unique).toBe(true);
            document.defaultView!.history.replaceState(null, '', '/progress/s2');
            document.body.innerHTML = panel('s2');
            const observed = j3bRepeatReopenVerdict(repeat({
                repeatCoachingSaved: false,
                repeatIdentity: identity({ visibleEvidence: [], visiblePanel: (readJ3bSavedPanel('s2') as { rows: never[] }).rows }),
                repeatFailure: { takeId: 's2', providerStatus: j3bUpstreamStatus(exchange.evidence)!, fallback: ui },
            }));
            expect(observed).toEqual({ status: 'PASS', reason: 'repeat_saved_and_reopened_provider_limited' });
            const requirements = requiredAutomatedRows('focus-points-partial')!;
            const proof: ReceiptRow[] = [...new Set([...requirements.required, ...requirements.product])].map((step) => ({
                step, detail: 'synthetic receipt control', verdict: step === J3B_REPEAT_ROW ? observed.status
                    : step === 'Focus coaching differs between takes' || step === 'coaching prompt binding' ? 'HOLD' : 'PASS',
            }));
            expect(receiptAcceptance(proof).acceptance).toBe('INCOMPLETE');
            proof.push({ step: 'unexpected residue control', detail: 'synthetic failure', verdict: 'FAIL' });
            expect(receiptAcceptance(proof).acceptance).toBe('FAIL');
        } finally {
            readJ3bFailureObserver('s2');
            document.defaultView!.history.replaceState(null, '', previousUrl);
            root.removeAttribute('data-session-persisted');
            root.removeAttribute('data-session-persisted-id');
            document.body.replaceChildren();
            rects.mockRestore();
        }
    });
    it('does not attribute a delayed error on the next take to the repeat', async () => {
        const rects = onScreen();
        const root = document.documentElement;
        try {
            root.setAttribute('data-session-persisted', 'true');
            root.setAttribute('data-session-persisted-id', 's2');
            document.body.innerHTML = '<div data-testid="session-shell" data-session-state="after"></div>';
            armJ3bFailureObserver([...UNAVAILABLE_HEADLINES]);
            root.setAttribute('data-session-persisted-id', 's3');
            document.querySelector('[data-testid="session-shell"]')!.innerHTML =
                `<div data-testid="ai-suggestions-card" data-review-state="error"><span data-testid="ai-suggestions-headline">${[...UNAVAILABLE_HEADLINES][0]}</span><button data-testid="ai-suggestions-retry">Try again</button></div>`;
            await Promise.resolve();
            expect(j3bFallbackStatus(readJ3bFailureObserver('s2'))).toBe('HOLD');
        } finally {
            readJ3bFailureObserver('s2');
            root.removeAttribute('data-session-persisted');
            root.removeAttribute('data-session-persisted-id');
            document.body.replaceChildren();
            rects.mockRestore();
        }
    });
});

describe('J3 rows are required and written by the journey', () => {
    const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    it('both legs require the privacy and saved-timing rows; only J3.b requires the repeat row', () => {
        const full = requiredAutomatedRows('focus-points-session')!.product;
        const partial = requiredAutomatedRows('focus-points-partial')!.product;
        for (const row of [J3_PRIVACY_ROW, J3_SAVED_TIMING_ROW]) {
            expect(full).toContain(row);
            expect(partial).toContain(row);
        }
        expect(partial).toContain(J3B_REPEAT_ROW);
        expect(full).not.toContain(J3B_REPEAT_ROW);
    });
    it('the privacy row is the verdict, never a fixed PASS, written only by the consent gate', () => {
        expect(journey).not.toMatch(/receipt\.row\('practice privacy choice'/);
        expect(journey).not.toContain('J3_PRIVACY_ROW');
        const evidence = readFileSync('tests/live/helpers/rwtJ3Evidence.ts', 'utf8');
        expect(evidence).toMatch(/focusAcceptancePrivacyVerdict\(\{ build: consent\.build, mode: consent\.mode/);
        // Bound before Start (J3 consent gate, Sam Nov 20): the gate exists before the first take is armed; the row itself is
        // written at the first capture-capable press, after a fresh readback (tests/unit/rwtJ3ConsentGate.test.ts).
        expect(journey.indexOf('consentGate = captureConsentGate({')).toBeGreaterThan(0);
        expect(journey.indexOf('consentGate = captureConsentGate({')).toBeLessThan(journey.indexOf('firstTakeMonitor = await armTakeMonitor'));
    });
    it('the repeat is judged against the fixture statuses, not its own rail or saved result', () => {
        const step = journey.slice(journey.indexOf("'J3.b — the repeat take saved and reopened against the fixture'"));
        // The repeat take plays its own recording, so it is judged against that recording's pinned statuses.
        expect(step).toMatch(/railStatuses: repeatExpectedFinal\.map/);
        expect(journey).toMatch(/const repeatFixture = fixtureKey === 'focus_points_partial_tts' \? loadRwtFixture\('focus_points_partial_repeat_tts'\) : null;/);
        expect(journey).toMatch(/const repeatExpectedFinal = repeatFixture \? repeatFixture\.entry\.expectedFinal \?\? \[\] : expectedFinal;/);
        expect(step).toMatch(/expectedBriefId: firstBriefId/);
        expect(journey).toMatch(/if \(fixtureKey === 'focus_points_partial_tts'\) \{\n\s+stopAtCheckpoint\(receipt, 'J3\.b[^']*'\);\n\s+await test\.step\('J3\.b/);
    });
    it('saved timing reads this take\'s own objective session and its detection times', () => {
        // #14 (#2302): the same read also carries each point's saved coverage (covered / partial), which focus_points_decided must equal.
        expect(journey).toMatch(/select\('brief_point_id,verdict,detected_at_seconds,coverage'\)\s*\n\s*\.eq\('session_id', session\.id\)/);
        expect(journey).toMatch(/focusSavedTimingVerdict\(\{ elapsedSec, savedDurationSec: savedDuration, shownAverageSec: average/);
        // M4 main half: the average is read tri-state (a failed read is the only HOLD) and passed with its read state.
        expect(journey).toContain('shownAverageSec: average, averageRead, detectedExpected, coveredExpected,');
        // #2302: both the wall-clock row and the saved-timing row divide by the fixture's fully covered points.
        expect(journey).toContain('const coveredExpected = fullyCoveredCountExpected(expectedFinal);');
        expect(journey).toContain('const expectedAverage = coveredExpected > 0 ? elapsedSec / coveredExpected : null;');
        // journey author (Dec 24): 'average per point' is written from its pure verdict with the fully covered divisor, and the saved-timing
        // row is handed both counts, each from its own fixture helper.
        expect(journey).toContain('const averageRow = averagePerPointVerdict({ shownAverageSec: average, elapsedSec, coveredExpected, guideSec: GUIDE_SECONDS, toleranceSec: AVERAGE_TOLERANCE_SECONDS, pace });');
        // A02: both pace rows get the same pace read: the engine the detection note named after Stop, the dial and its reason.
        expect(journey).toContain('const pace: PaceShown = { basis: paceBasisOf(engineRow, paceRail), dialText: perPointText, unavailableReason };');
        expect(journey).toContain('const paceRail = (await readRail(page, points.length)).statuses;');
        expect(journey).toContain("const reasonEl = page.getByTestId('coverage-pace-unavailable-reason');");
        expect(journey.indexOf('const engineRow = focusDetectionEngineVerdict(')).toBeLessThan(journey.indexOf('const pace: PaceShown'));
        expect(journey).toContain("receipt.row('average per point', averageRow.status,");
        expect(journey).toContain('const detectedExpected = detectedCountExpected(expectedFinal);');
        expect(journey).not.toMatch(/coveredExpected: detectedExpected|coveredExpected = detectedCountExpected/);
        expect(journey).toContain('coverage: (r.coverage as string | null) ?? null })), pace }),');
        expect(journey).toContain("const perPointCount = await perPointEl.count().catch(() => -1);");
        expect(journey).toContain("const averageRead: 'read' | 'absent' | 'unread' = perPointText === undefined ? 'unread' : perPointCount === 0 ? 'absent' : 'read';");
        expect(journey).not.toContain("parseClock(await page.getByTestId('coverage-pace-perpoint').innerText().catch(() => ''))");
    });
});

describe('J3.b reads only the repeat\'s own review card (Sam, Nov 19 on 947d357)', () => {
    const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    const step = journey.slice(journey.indexOf("'J3.b — the repeat take saved and reopened against the fixture'"),
        journey.indexOf("'no repeat comparison is shown or stored without a target'"));
    const S1 = '11111111-1111-4111-8111-111111111111';
    const S2 = '22222222-2222-4222-8222-222222222222';
    /** A reopened Analytics page whose first card is still the first take's, with the same visible statuses. */
    const staleFirstCardPage = () => {
        const selectors: string[] = [];
        return { selectors, page: {
            getByTestId: (id: string) => ({ first: () => ({ getAttribute: async (name: string) => (id === 'saved-review' && name === 'data-session-id' ? S1 : null) }) }),
            waitForTimeout: async () => undefined,
            locator: (sel: string) => { selectors.push(sel); return sel; },
        } };
    };
    it('control: the first take\'s card with identical statuses but the wrong id never passes as the repeat', async () => {
        const { page } = staleFirstCardPage();
        const loaded = await loadedReviewSessionId(page, 1_000);
        expect(loaded).toBe(S1);
        // The statuses on that card match the fixture exactly (the old read would have taken them as the repeat's).
        const sameStatuses = identity();
        expect(sameStatuses.verdict).toBe('PASS');
        expect(j3bRepeatReopenVerdict(repeat({ firstSessionId: S1, repeatSessionId: S2, repeatObjective: { id: 'o2', source_session_id: S2, brief_id: 'b1' },
            repeatIdentity: sameStatuses, repeatCardId: loaded }))).toEqual({ status: 'FAIL', reason: 'repeat_card_wrong_id' });
    });
    it('HOLD when no card id loads in time', async () => {
        let t = 0;
        const page = { getByTestId: () => ({ first: () => ({ getAttribute: async () => null }) }), waitForTimeout: async (ms: number) => { t += ms; } };
        const loaded = await loadedReviewSessionId(page, 1_000, () => t);
        expect(loaded).toBeNull();
        expect(j3bRepeatReopenVerdict(repeat({ repeatCardId: loaded }))).toEqual({ status: 'HOLD', reason: 'repeat_card_not_loaded' });
    });
    it('the card scope is the saved-review card carrying exactly the repeat id, and refuses a non-UUID', () => {
        const { page, selectors } = staleFirstCardPage();
        expect(repeatReviewCard(page, S2)).toBe(`[data-testid="saved-review"][data-session-id="${S2}"]`);
        expect(selectors).toEqual([`[data-testid="saved-review"][data-session-id="${S2}"]`]);
        expect(() => repeatReviewCard(page, '"] , *')).toThrow(/fail closed/);
    });
    it('the journey waits for the loaded id, reads evidence only inside the repeat\'s card, and judges the loaded id', () => {
        // #2055 (#2106 review): the repeat's card is reached by a router move in the journey's own document, never a goto.
        const load = step.indexOf('repeatCardId = routed ? await loadedReviewSessionId(tab) : null;');
        expect(load).toBeGreaterThan(step.indexOf('const routed = await routeInJourneyDocument(tab, `/progress/${repeatSessionId}`, journeyDoc);'));
        expect(step.indexOf('const routed = await routeInJourneyDocument(tab, `/progress/${repeatSessionId}`, journeyDoc);')).toBeGreaterThan(-1);
        expect(step).not.toMatch(/tab\.goto\(/);
        expect(step.indexOf('if (repeatCardId === repeatSessionId) {')).toBeGreaterThan(load);
        expect(step.indexOf("repeatReviewCard(tab, repeatSessionId).getByTestId('review-evidence').first()")).toBeGreaterThan(load);
        expect(step).not.toMatch(/tab\.getByTestId\('review-evidence'\)/);
        expect(step).toMatch(/firstMismatchesAfter, repeatCardId, repeatFailure, repeatChange \}\);/);
    });
});
