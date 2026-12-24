// @vitest-environment node
/**
 * Nightly audit Dec 23, finding #14, on PR-B (#2302): ONE `focus_points_decided` event per take, with every point's result in
 * order, the deciding engine and the fallback reason; a zero-word take is never counted as observed (#14 residual: either form HOLDs). Offline bad/good controls for the pure
 * verdict in tests/live/helpers/rwtFocusDecidedEvent.ts, the FAIL-before against the 'coverage_evaluation sent' row it sits
 * beside, the wiring pins, and contract pins on #2302's own allowlist and emitter (every field and value is read from them).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    FOCUS_DECIDED_CONTRACT, FOCUS_DECIDED_ROW, FOCUS_DECIDED_UNOBSERVABLE, KEYWORD_FALLBACK_REASONS, POINT_RESULTS, SILENT_TAKE_LIMITATION,
    focusDecidedDetail, focusDecidedEventVerdict, focusDecidedEvidence, focusDecidedFieldsOf, savedResultOf, savedVerdictsByPosition,
    type FocusDecidedEventRead, type FocusDecidedFields, type FocusDecidedInput, type FocusDecidedVerdict,
} from '../live/helpers/rwtFocusDecidedEvent';
import { sentVerdict } from '../live/helpers/rwtJourney';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

const TAKE = { attemptId: 'a-first', journeyId: 'j-1' };
// J3.b's partial fixture as #2302 saves it: points 1–2 covered, point 3 partly made, point 4 never spoken.
const SAVED = ['covered', 'covered', 'partial', 'missing'];
const fields = (over: Partial<FocusDecidedFields> = {}): FocusDecidedFields => ({
    decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 4, pointVerdicts: [...SAVED], ...over,
});
const ev = (over: Partial<FocusDecidedEventRead> = {}): FocusDecidedEventRead =>
    ({ event: 'focus_points_decided', attemptId: TAKE.attemptId, journeyId: TAKE.journeyId, focusDecided: fields(), ...over });
const input = (over: Partial<FocusDecidedInput> = {}): FocusDecidedInput => ({
    events: [{ event: 'session_started', attemptId: TAKE.attemptId, journeyId: TAKE.journeyId }, { event: 'coverage_evaluation', attemptId: TAKE.attemptId }, ev()],
    take: TAKE, expectedPoints: 4, savedVerdicts: SAVED, words: 'spoken', blindInWindow: 0, ...over,
});
const verdict = (over: Partial<FocusDecidedInput> = {}) => focusDecidedEventVerdict(input(over));
const withFields = (over: Partial<FocusDecidedFields>, rest: Partial<FocusDecidedInput> = {}) => verdict({ events: [ev({ focusDecided: fields(over) })], ...rest });

describe('#14 one ordered focus_points_decided event for the exact take', () => {
    it('PASS: one event for this take, every point in order with its engine and reason, each equal to the saved result', () => {
        expect(verdict()).toEqual({ status: 'PASS', reason: 'decided_by_meaning' });
        for (const reason of ['feature_off', 'not_ready', 'timeout', 'error', 'no_result']) {
            expect(withFields({ decidedBy: 'keyword', fallbackReason: reason })).toEqual({ status: 'PASS', reason: 'decided_by_keyword' });
        }
        // Another take's event in the same run is not this take's and does not disturb it.
        expect(verdict({ events: [ev(), ev({ attemptId: 'a-repeat' })] }).status).toBe('PASS');
    });
    it('NEGATIVE wrong take, wrong journey', () => {
        expect(verdict({ events: [ev({ attemptId: 'a-repeat' })] })).toEqual({ status: 'FAIL', reason: 'wrong_take' });
        expect(verdict({ events: [ev({ journeyId: 'j-other' })] })).toEqual({ status: 'FAIL', reason: 'wrong_journey' });
    });
    it('NEGATIVE missing point, extra point, wrong order, a result unlike the saved one', () => {
        const three = SAVED.slice(0, 3);
        expect(withFields({ pointsDecided: 3, pointVerdicts: three })).toEqual({ status: 'FAIL', reason: 'missing_point' });
        expect(withFields({ pointsDecided: 4, pointVerdicts: three })).toEqual({ status: 'FAIL', reason: 'points_count_mismatch' });
        expect(withFields({ pointsDecided: 5, pointVerdicts: [...SAVED, 'missing'] })).toEqual({ status: 'FAIL', reason: 'extra_point' });
        // Point 4's miss reported against point 1 (the list carries order by index only).
        expect(withFields({ pointVerdicts: ['missing', 'covered', 'partial', 'covered'] })).toEqual({ status: 'FAIL', reason: 'wrong_order' });
        // A partly made point reported as covered (both save as 'detected': only the coverage column tells them apart).
        expect(withFields({ pointVerdicts: ['covered', 'covered', 'covered', 'missing'] })).toEqual({ status: 'FAIL', reason: 'verdict_differs_from_saved' });
        expect(withFields({ pointVerdicts: ['covered', 'covered', 'partial', 'not_detected'] })).toEqual({ status: 'FAIL', reason: 'unknown_point_verdict' });
        expect(withFields({ pointVerdicts: ['covered', 'covered', 'partial', null] })).toEqual({ status: 'FAIL', reason: 'unknown_point_verdict' });
    });
    it('NEGATIVE missing engine, missing reason, unknown engine, a reason that contradicts the engine or names no cause', () => {
        expect(withFields({ decidedBy: null })).toEqual({ status: 'FAIL', reason: 'missing_engine' });
        expect(withFields({ fallbackReason: null })).toEqual({ status: 'FAIL', reason: 'missing_reason' });
        // The pre-#2302 guesses: 'nli' is the coverage engine's own name, never the event's value.
        expect(withFields({ decidedBy: 'nli' })).toEqual({ status: 'FAIL', reason: 'unknown_engine' });
        expect(withFields({ decidedBy: 'regex' })).toEqual({ status: 'FAIL', reason: 'unknown_engine' });
        expect(withFields({ decidedBy: 'meaning', fallbackReason: 'timeout' })).toEqual({ status: 'FAIL', reason: 'reason_inconsistent' });
        expect(withFields({ decidedBy: 'keyword', fallbackReason: 'none' })).toEqual({ status: 'FAIL', reason: 'reason_inconsistent' });
        // Keywords decided and nothing said why: the #14 gap itself.
        expect(withFields({ decidedBy: 'keyword', fallbackReason: 'unknown' })).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        expect(withFields({ decidedBy: 'keyword', fallbackReason: 'model_unavailable' })).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        expect(withFields({ pointVerdicts: null })).toEqual({ status: 'FAIL', reason: 'missing_point_list' });
    });
    it('NEGATIVE two events for one take', () => {
        expect(verdict({ events: [ev(), ev()] })).toEqual({ status: 'FAIL', reason: 'duplicate_for_take' });
        // Even with a hidden body in the window: two visible events are already one too many.
        expect(verdict({ events: [ev(), ev()], blindInWindow: 2 })).toEqual({ status: 'FAIL', reason: 'duplicate_for_take' });
    });
    it('NEGATIVE a spoken take reported as having no words', () => {
        expect(withFields({ decidedBy: 'none', fallbackReason: 'no_words', pointsDecided: 0, pointVerdicts: [] }))
            .toEqual({ status: 'FAIL', reason: 'no_words_on_spoken_take' });
        expect(withFields({ decidedBy: 'keyword', fallbackReason: 'no_words' })).toEqual({ status: 'FAIL', reason: 'no_words_on_spoken_take' });
    });
    it('zero-word take, either form (journey author: accept either, never count it as observed): HOLD silent_take_not_observable', () => {
        const zero = { decidedBy: 'none', fallbackReason: 'no_words', pointsDecided: 0, pointVerdicts: [] };
        const z = (over: Partial<FocusDecidedFields>, rest: Partial<FocusDecidedInput> = {}) => withFields({ ...zero, ...over }, { words: 'none', savedVerdicts: null, ...rest });
        const unobservable = { status: 'HOLD', reason: 'silent_take_not_observable' };
        // Form 1, meaning engine (SpeechRuntimeController.ts:7657): none / no_words / 0 / [].
        expect(z({})).toEqual(unobservable);
        // Form 2, meaning not ready or the feature off: keyword + its reason + every point missing, nothing saying "no words".
        const allMissing = { decidedBy: 'keyword', pointsDecided: 4, pointVerdicts: ['missing', 'missing', 'missing', 'missing'] };
        for (const reason of ['not_ready', 'feature_off', 'timeout', 'error', 'no_result']) {
            expect(z({ ...allMissing, fallbackReason: reason })).toEqual(unobservable);
        }
        expect(z({ ...allMissing, fallbackReason: 'not_ready' }, { savedVerdicts: ['missing', 'missing', 'missing', 'missing'] })).toEqual(unobservable);
        // Neither form is ever a PASS, and a hidden body changes nothing.
        expect(z({}, { blindInWindow: 1 })).toEqual(unobservable);
    });
    it('NEGATIVE zero-word take: a contradiction in either form still FAILs', () => {
        const zero = { decidedBy: 'none', fallbackReason: 'no_words', pointsDecided: 0, pointVerdicts: [] };
        const z = (over: Partial<FocusDecidedFields>, rest: Partial<FocusDecidedInput> = {}) => withFields({ ...zero, ...over }, { words: 'none', savedVerdicts: null, ...rest });
        const kw = (over: Partial<FocusDecidedFields>, rest: Partial<FocusDecidedInput> = {}) =>
            z({ decidedBy: 'keyword', fallbackReason: 'not_ready', pointsDecided: 4, pointVerdicts: ['missing', 'missing', 'missing', 'missing'], ...over }, rest);
        expect(z({ fallbackReason: 'timeout' })).toEqual({ status: 'FAIL', reason: 'zero_word_reason' });
        expect(z({ pointsDecided: 4, pointVerdicts: [...SAVED] })).toEqual({ status: 'FAIL', reason: 'zero_word_points' });
        expect(z({ pointsDecided: 1 })).toEqual({ status: 'FAIL', reason: 'points_count_mismatch' });
        // Meaning never decides a take with no words: the app sends the zero-word form instead.
        expect(z({ decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 4, pointVerdicts: ['missing', 'missing', 'missing', 'missing'] }))
            .toEqual({ status: 'FAIL', reason: 'zero_word_decided_by_meaning' });
        expect(z({ decidedBy: 'nli' })).toEqual({ status: 'FAIL', reason: 'unknown_engine' });
        expect(kw({ fallbackReason: 'none' })).toEqual({ status: 'FAIL', reason: 'reason_inconsistent' });
        expect(kw({ fallbackReason: 'no_words' })).toEqual({ status: 'FAIL', reason: 'reason_inconsistent' });
        expect(kw({ fallbackReason: 'unknown' })).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        expect(kw({ pointsDecided: 3, pointVerdicts: ['missing', 'missing', 'missing'] })).toEqual({ status: 'FAIL', reason: 'missing_point' });
        expect(kw({ pointsDecided: 5, pointVerdicts: ['missing', 'missing', 'missing', 'missing', 'missing'] })).toEqual({ status: 'FAIL', reason: 'extra_point' });
        expect(kw({ pointVerdicts: ['missing', 'missing', 'missing', null] })).toEqual({ status: 'FAIL', reason: 'unknown_point_verdict' });
        // No words, yet a point found: a contradiction, not the limitation.
        expect(kw({ pointVerdicts: ['covered', 'missing', 'missing', 'missing'] })).toEqual({ status: 'FAIL', reason: 'zero_word_point_found' });
        expect(kw({}, { savedVerdicts: ['missing', 'partial', 'missing', 'missing'] })).toEqual({ status: 'FAIL', reason: 'verdict_differs_from_saved' });
        expect(verdict({ events: [ev(), ev()], words: 'none' })).toEqual({ status: 'FAIL', reason: 'duplicate_for_take' });
    });
    it('a spoken take decided by keywords with every point missing is the silent event: HOLD indistinguishable_from_silent, never PASS', () => {
        const none4 = ['missing', 'missing', 'missing', 'missing'];
        for (const reason of ['not_ready', 'feature_off', 'timeout', 'error', 'no_result']) {
            expect(withFields({ decidedBy: 'keyword', fallbackReason: reason, pointVerdicts: none4 }, { savedVerdicts: none4 }))
                .toEqual({ status: 'HOLD', reason: 'indistinguishable_from_silent' });
        }
        // Meaning only decides a take that had words: every point missing under meaning is observed.
        expect(withFields({ pointVerdicts: none4 }, { savedVerdicts: none4 })).toEqual({ status: 'PASS', reason: 'decided_by_meaning' });
        // A value fault still FAILs first.
        expect(withFields({ decidedBy: 'keyword', fallbackReason: 'not_ready', pointVerdicts: none4 })).toEqual({ status: 'FAIL', reason: 'verdict_differs_from_saved' });
    });
    it('the receipt says the limitation as such, not as an unread read', () => {
        expect(focusDecidedDetail({ status: 'HOLD', reason: 'silent_take_not_observable' })).toBe(SILENT_TAKE_LIMITATION);
        expect(focusDecidedDetail({ status: 'HOLD', reason: 'indistinguishable_from_silent' })).toBe(SILENT_TAKE_LIMITATION);
        expect(SILENT_TAKE_LIMITATION).toMatch(/^known telemetry limitation: /);
        expect(SILENT_TAKE_LIMITATION).toContain('not observed and not counted');
        expect(focusDecidedDetail({ status: 'HOLD', reason: 'saved_unread' })).not.toBe(SILENT_TAKE_LIMITATION);
        expect(focusDecidedDetail({ status: 'PASS', reason: 'decided_by_meaning' })).toMatch(/^one focus_points_decided event for this take/);
        expect(focusDecidedDetail({ status: 'FAIL', reason: 'not_sent' })).toMatch(/missing, repeated/);
        expect([...FOCUS_DECIDED_UNOBSERVABLE].sort()).toEqual(['indistinguishable_from_silent', 'silent_take_not_observable']);
    });
    it('HOLD: unreadable fields, unbound take, unread saved results, and a hidden body that could hide or repeat the event', () => {
        expect(verdict({ events: [ev({ focusDecided: undefined })] })).toEqual({ status: 'HOLD', reason: 'unreadable' });
        expect(verdict({ take: null })).toEqual({ status: 'HOLD', reason: 'take_unbound' });
        expect(verdict({ savedVerdicts: null })).toEqual({ status: 'HOLD', reason: 'saved_unread' });
        expect(verdict({ savedVerdicts: ['covered', null, 'partial', 'missing'] })).toEqual({ status: 'HOLD', reason: 'saved_unread' });
        expect(verdict({ events: [], blindInWindow: 1 })).toEqual({ status: 'HOLD', reason: 'blind_beacon' });
        expect(verdict({ blindInWindow: 1 })).toEqual({ status: 'HOLD', reason: 'duplicate_unproven' });
        // A value fault is still definitive under a hidden body.
        expect(withFields({ decidedBy: null }, { blindInWindow: 1 }).status).toBe('FAIL');
    });
    it('never sent, with every body readable, FAILs (the finding itself is a missing event)', () => {
        expect(verdict({ events: [{ event: 'coverage_evaluation', attemptId: TAKE.attemptId }] })).toEqual({ status: 'FAIL', reason: 'not_sent' });
    });
});

/**
 * A03 (PM, #14): "actual `unknown` fallback reason FAILs the telemetry requirement when captured; missing/unreadable capture
 * HOLDs. No silent-take coverage claim." R14-0001 already does this (rwtFocusDecidedEvent.ts focusDecidedEventVerdict); these pin
 * the three edges no case named: `unknown` read from the raw captured body by the tap's own field reader, `unknown` under a hidden
 * PostHog body (a captured value fault is never softened to HOLD), and `unknown` on the zero-word form.
 */
describe('A03 #14: a captured `unknown` reason FAILs; a missing or unreadable capture HOLDs; a silent take is never counted', () => {
    const C = FOCUS_DECIDED_CONTRACT;
    const captured = (props: Record<string, unknown>, rest: Partial<FocusDecidedInput> = {}) =>
        verdict({ events: [ev({ focusDecided: focusDecidedFieldsOf(props) })], ...rest });
    const body = (over: Record<string, unknown> = {}) => ({ [C.decidedBy]: 'keyword', [C.fallbackReason]: 'unknown', [C.pointsDecided]: 4, [C.pointVerdicts]: [...SAVED], ...over });
    it('captured through the tap\'s field reader, `unknown` FAILs reason_unknown (spoken take, and under a hidden body)', () => {
        expect(focusDecidedFieldsOf(body()).fallbackReason).toBe('unknown');
        expect(captured(body())).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        expect(captured(body(), { blindInWindow: 2 })).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        // The control: the same body with a named cause PASSes, and only the hidden body HOLDs it.
        expect(captured(body({ [C.fallbackReason]: 'not_ready' }))).toEqual({ status: 'PASS', reason: 'decided_by_keyword' });
        expect(captured(body({ [C.fallbackReason]: 'not_ready' }), { blindInWindow: 2 })).toEqual({ status: 'HOLD', reason: 'duplicate_unproven' });
    });
    it('`unknown` on a silent take FAILs in either form; it is never the limitation HOLD', () => {
        const none4 = ['missing', 'missing', 'missing', 'missing'];
        expect(captured(body({ [C.pointVerdicts]: none4 }), { words: 'none', savedVerdicts: null })).toEqual({ status: 'FAIL', reason: 'reason_unknown' });
        expect(captured({ [C.decidedBy]: 'none', [C.fallbackReason]: 'unknown', [C.pointsDecided]: 0, [C.pointVerdicts]: [] }, { words: 'none', savedVerdicts: null }))
            .toEqual({ status: 'FAIL', reason: 'zero_word_reason' });
    });
    it('missing or unreadable capture HOLDs: fields the tap did not keep, the event only behind a hidden body, an unbound take', () => {
        expect(verdict({ events: [ev({ focusDecided: undefined })] })).toEqual({ status: 'HOLD', reason: 'unreadable' });
        expect(verdict({ events: [ev({ focusDecided: undefined })], words: 'none', savedVerdicts: null })).toEqual({ status: 'HOLD', reason: 'unreadable' });
        expect(verdict({ events: [], blindInWindow: 1 })).toEqual({ status: 'HOLD', reason: 'blind_beacon' });
        expect(verdict({ take: null })).toEqual({ status: 'HOLD', reason: 'take_unbound' });
    });
    it('no silent-take coverage claim: both limitation HOLDs are said as the known limitation, and neither is a PASS', () => {
        const none4 = ['missing', 'missing', 'missing', 'missing'];
        const silent = [
            captured({ [C.decidedBy]: 'none', [C.fallbackReason]: 'no_words', [C.pointsDecided]: 0, [C.pointVerdicts]: [] }, { words: 'none', savedVerdicts: null }),
            captured(body({ [C.fallbackReason]: 'not_ready', [C.pointVerdicts]: none4 }), { words: 'none', savedVerdicts: null }),
            captured(body({ [C.fallbackReason]: 'not_ready', [C.pointVerdicts]: none4 }), { savedVerdicts: none4 }),
        ];
        expect(silent.map((v) => v.status)).toEqual(['HOLD', 'HOLD', 'HOLD']);
        expect(silent.map(focusDecidedDetail)).toEqual([SILENT_TAKE_LIMITATION, SILENT_TAKE_LIMITATION, SILENT_TAKE_LIMITATION]);
        expect(silent.every((v) => FOCUS_DECIDED_UNOBSERVABLE.has(v.reason))).toBe(true);
    });
});

describe('FAIL-before: the row it sits beside passes runs where this event is wrong or missing', () => {
    // The journey's old row: receipt.row('coverage_evaluation sent', sentVerdict(tap.sent('coverage_evaluation').length > 0, tap, rowsStoppedAt), …)
    const oldRow = (events: readonly FocusDecidedEventRead[]) => sentVerdict(events.some((e) => e.event === 'coverage_evaluation'), { blindAt: [] }, 0);
    const cov = { event: 'coverage_evaluation', attemptId: TAKE.attemptId };
    const runs: Record<string, FocusDecidedEventRead[]> = {
        missing: [cov],
        'wrong take': [cov, ev({ attemptId: 'a-repeat' })],
        duplicate: [cov, ev(), ev()],
        'no engine': [cov, ev({ focusDecided: fields({ decidedBy: null }) })],
        'point missing': [cov, ev({ focusDecided: fields({ pointsDecided: 3, pointVerdicts: SAVED.slice(0, 3) }) })],
        'keywords, no cause': [cov, ev({ focusDecided: fields({ decidedBy: 'keyword', fallbackReason: 'unknown' }) })],
        'partial reported covered': [cov, ev({ focusDecided: fields({ pointVerdicts: ['covered', 'covered', 'covered', 'missing'] }) })],
    };
    for (const [name, events] of Object.entries(runs)) {
        it(`${name}: 'coverage_evaluation sent' PASSes, the new row FAILs`, () => {
            expect(oldRow(events)).toBe('PASS');
            expect(focusDecidedEventVerdict(input({ events })).status).toBe('FAIL');
        });
    }
});

describe('FAIL-before (#14 residual): patch 63 FAILed a correct silent keyword take and counted silent takes as observed', () => {
    // Patch 63's zero-word rule and its spoken-take end, restated over the same fields (F14-0001R, rwtFocusDecidedEvent.ts).
    const old63 = (f: FocusDecidedFields, words: 'spoken' | 'none'): FocusDecidedVerdict['status'] => {
        if (words === 'none') {
            if (f.decidedBy !== 'none' || f.fallbackReason !== 'no_words' || (f.pointVerdicts ?? []).length !== 0) return 'FAIL';
            return 'PASS';
        }
        return 'PASS'; // a keyword take equal to its saved results (here: every point missing)
    };
    const none4 = ['missing', 'missing', 'missing', 'missing'];
    const keywordSilent = fields({ decidedBy: 'keyword', fallbackReason: 'not_ready', pointVerdicts: none4 });
    const zeroForm = fields({ decidedBy: 'none', fallbackReason: 'no_words', pointsDecided: 0, pointVerdicts: [] });
    it('silent take, keyword form (what ff66ca57 sends when meaning was not ready): old FAIL, now HOLD (accepted, not observed)', () => {
        expect(old63(keywordSilent, 'none')).toBe('FAIL');
        expect(focusDecidedEventVerdict(input({ events: [ev({ focusDecided: keywordSilent })], words: 'none', savedVerdicts: none4 })))
            .toEqual({ status: 'HOLD', reason: 'silent_take_not_observable' });
    });
    it('silent take, zero-word form: old PASS (counted as observed), now HOLD', () => {
        expect(old63(zeroForm, 'none')).toBe('PASS');
        expect(focusDecidedEventVerdict(input({ events: [ev({ focusDecided: zeroForm })], words: 'none', savedVerdicts: null })).status).toBe('HOLD');
    });
    it('spoken fixture, keyword event with every point missing (the app heard no words): old PASS, now HOLD', () => {
        expect(old63(keywordSilent, 'spoken')).toBe('PASS');
        expect(focusDecidedEventVerdict(input({ events: [ev({ focusDecided: keywordSilent })], savedVerdicts: none4 })).status).toBe('HOLD');
    });
});

describe("pins (ff66ca57): the limitation's product line, the layer names, and where 'unknown' can come from", () => {
    const controller = src('frontend/src/services/SpeechRuntimeController.ts');
    const emitter = src('frontend/src/services/telemetry/focusMeaningTelemetry.ts');
    const coverage = src('frontend/src/services/objective/objectiveCoverage.ts');
    const finalize = src('frontend/src/services/objective/finalizeObjectiveSessionOnSave.ts');
    it('the zero-word form is sent only when the meaning engine decided (the known limitation; no app change)', () => {
        // If this line changes (every silent take sends the zero-word form), revisit SILENT_TAKE_LIMITATION and the keyword form.
        expect(controller).toContain("const nothingToJudge = transcriptIdentity(segments) === null;");
        expect(controller).toContain("nothingToJudge: objResult.engine === 'nli' && nothingToJudge,");
        expect(controller).toContain('engine: objResult.engine, fallbackReason: objResult.engineFallback, verdicts: objResult.coverage.map((c) => c.status),');
        expect(emitter).toContain('if (input.nothingToJudge) {');
    });
    it("'nli' is the coverage engine's internal id; the event's decided_by is 'meaning'", () => {
        expect(coverage).toContain("export type CoverageEngine = 'keyword' | 'nli';");
        expect(emitter).toContain("decided_by: engine === 'nli' ? 'meaning' : 'keyword',");
        expect(FOCUS_DECIDED_CONTRACT.meaningEngine).toBe('meaning');
    });
    it("'unknown' needs a keyword engine without a reason, which no ff66ca57 path makes: a FAIL there is a real defect", () => {
        expect(emitter).toContain("input.fallbackReason ?? 'unknown'");
        // The only maker of engine 'keyword' always carries a reason, and every call names one.
        expect(coverage).toMatch(/const keyword = \(fallbackReason: MeaningFallbackReason\): ObjectiveCoverageWithEngine => \(\{\s*\.\.\.computeObjectiveCoverage\(points, segments, durationSeconds\),\s*engine: 'keyword',\s*fallbackReason,\s*\}\);/);
        expect(coverage.match(/engine: 'keyword'/g)).toHaveLength(1);
        expect([...coverage.matchAll(/return keyword\(([^)]*)\)/g)].map((m) => m[1]).sort()).toEqual(["'error'", "'no_result'", "'not_ready'", "'timeout'"]);
        // Finalize copies the reason through to the controller's objResult.
        expect(finalize).toContain('...(result.fallbackReason ? { engineFallback: result.fallbackReason } : {}),');
        expect(finalize).toContain('...(engineFallback ? { engineFallback } : {}),');
        expect(controller.match(/emitFocusPointsDecided\(/g)).toHaveLength(1);
    });
});

describe('the tap keeps only closed enums and bounded integers; saved rows map as #2302 saves them', () => {
    it('reads the contract fields in index order and drops anything that is not a closed token', () => {
        expect(focusDecidedFieldsOf({ decided_by: 'meaning', fallback_reason: 'none', points_decided: 2, point_verdicts: ['covered', 'missing'] }))
            .toEqual({ decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 2, pointVerdicts: ['covered', 'missing'] });
        // An object item (the pre-#2302 guess) is no closed token: it reads as null, and the verdict FAILs it.
        expect(focusDecidedFieldsOf({ point_verdicts: [{ position: 0, verdict: 'covered' }] }).pointVerdicts).toEqual([null]);
        const prose = focusDecidedFieldsOf({ decided_by: 'Talk about pricing', fallback_reason: 42, points_decided: 2.5, point_verdicts: ['My first point'] });
        expect(prose).toEqual({ decidedBy: null, fallbackReason: null, pointsDecided: null, pointVerdicts: [null] });
        expect(focusDecidedFieldsOf({ point_verdicts: 'covered,missing' }).pointVerdicts).toBeNull();
        expect(focusDecidedFieldsOf({}).decidedBy).toBeNull();
    });
    it('a saved row maps to exactly one event result, or none', () => {
        expect(savedResultOf({ verdict: 'detected', coverage: 'covered' })).toBe('covered');
        expect(savedResultOf({ verdict: 'detected', coverage: 'partial' })).toBe('partial');
        expect(savedResultOf({ verdict: 'not_detected', coverage: null })).toBe('missing');
        expect(savedResultOf({ verdict: 'not_detected' })).toBe('missing');
        // No single result: a detection without its coverage, a miss that carries one, an unapproved predicate's row.
        expect(savedResultOf({ verdict: 'detected', coverage: null })).toBeNull();
        expect(savedResultOf({ verdict: 'not_detected', coverage: 'partial' })).toBeNull();
        expect(savedResultOf({ verdict: 'unavailable', coverage: null })).toBeNull();
    });
    it('saved results come out in brief order; an unmapped or doubled row is unread', () => {
        const pts = [{ id: 'p2', sort_order: 2 }, { id: 'p0', sort_order: 0 }, { id: 'p1', sort_order: 1 }];
        const evi = [{ brief_point_id: 'p1', verdict: 'not_detected', coverage: null }, { brief_point_id: 'p0', verdict: 'detected', coverage: 'partial' },
            { brief_point_id: 'p2', verdict: 'detected', coverage: 'covered' }];
        expect(savedVerdictsByPosition(pts, evi)).toEqual(['partial', 'missing', 'covered']);
        expect(savedVerdictsByPosition(pts, [...evi, { brief_point_id: 'p0', verdict: 'detected', coverage: 'covered' }])).toEqual([null, 'missing', 'covered']);
        expect(savedVerdictsByPosition(pts, [...evi, { brief_point_id: 'px', verdict: 'detected', coverage: 'covered' }])).toBeNull();
        expect(savedVerdictsByPosition([], [])).toBeNull();
    });
    it('the row evidence is content-free', () => {
        const e = focusDecidedEvidence(input());
        expect(e).toEqual(expect.objectContaining({ sentForTake: 1, decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 4,
            pointVerdicts: '0:covered,1:covered,2:partial,3:missing', saved: SAVED.join(','), blindInWindow: 0 }));
    });
});

describe('wiring: the journey writes the row, the lists require it, and the old delivery row stays', () => {
    const FPJ = src('tests/live/helpers/rwtFocusPointsJourney.ts');
    const ACC = src('tests/live/helpers/rwtAcceptance.ts');
    const allow = createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/coaching-row-allowlist.cjs')) as { ROW_ALLOWLIST: Map<string, Map<string, unknown>> };
    it('rows are written from the journey with the pure verdict, bound to the first take and its saved coverage', () => {
        expect(FPJ).toContain('receipt.row(FOCUS_DECIDED_ROW, decided.status, focusDecidedDetail(decided), { reason: decided.reason, ...focusDecidedEvidence(decidedInput) });');
        expect(FPJ).toContain('take: takeStartedAfter(tap.events, firstTakeFrom, repeatWindow?.[0] ?? tap.events.length)');
        expect(FPJ).toContain('savedVerdicts: firstSavedVerdicts');
        expect(FPJ).toContain('[FOCUS_DECIDED_CONTRACT.event]: 1');
        expect(FPJ).toContain("select('brief_point_id,verdict,detected_at_seconds,coverage')");
        expect(FPJ).toContain('coverage: (r.coverage as string | null) ?? null');
        // Kept: its blind HOLD settles from the session_after_focus_points readback, which reads no focus_points_decided value.
        expect(FPJ).toContain("receipt.row('coverage_evaluation sent'");
    });
    it('both J3 legs require it and the nightly allowlist names it', () => {
        expect(ACC).toContain(`'${FOCUS_DECIDED_ROW}'`);
        for (const suite of ['focus-points-session', 'focus-points-partial']) {
            expect(allow.ROW_ALLOWLIST.get(suite)!.has(FOCUS_DECIDED_ROW)).toBe(true);
            expect(allow.ROW_ALLOWLIST.get(suite)!.has('coverage_evaluation sent')).toBe(true);
        }
    });
});

describe("contract pins: #2302's allowlist and emitter carry exactly the names and values this row reads", () => {
    const allowlist = src('frontend/src/services/telemetryAllowlist.ts');
    const block = new RegExp(`\\n\\s*${FOCUS_DECIDED_CONTRACT.event}: \\{([\\s\\S]*?)\\n\\s*\\},`).exec(allowlist)?.[1] ?? '';
    const enumValues = (key: string): string[] | null => {
        const m = new RegExp(`\\b${key}: (?:enumOf\\(\\[|\\{ kind: 'enum\\[\\]', values: \\[)([^\\]]*)\\]`).exec(block);
        return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort() : null;
    };
    it('declares the event with the four fields', () => {
        expect(block).not.toBe('');
        for (const key of [FOCUS_DECIDED_CONTRACT.decidedBy, FOCUS_DECIDED_CONTRACT.fallbackReason, FOCUS_DECIDED_CONTRACT.pointsDecided, FOCUS_DECIDED_CONTRACT.pointVerdicts]) {
            expect({ key, declared: new RegExp(`\\b${key}:`).test(block) }).toEqual({ key, declared: true });
        }
    });
    it('the engines, reasons and results are the allowlist\'s own closed sets', () => {
        const C = FOCUS_DECIDED_CONTRACT;
        expect(enumValues(C.decidedBy)).toEqual([C.keywordEngine, C.meaningEngine, C.noWordsEngine].sort());
        // Every allowed reason is either the meaning reason, the zero-word reason, a keyword cause, or 'unknown' (refused here).
        expect(enumValues(C.fallbackReason)).toEqual([C.meaningDecidedReason, C.noWordsReason, ...KEYWORD_FALLBACK_REASONS, 'unknown'].sort());
        expect(enumValues(C.pointVerdicts)).toEqual([...POINT_RESULTS].sort());
    });
    it('the emitter sends meaning/none, keyword with its cause, and the zero-word event', () => {
        const emitter = src('frontend/src/services/telemetry/focusMeaningTelemetry.ts');
        expect(emitter).toContain("decided_by: 'none', fallback_reason: 'no_words', points_decided: 0, point_verdicts: []");
        expect(emitter).toContain("decided_by: engine === 'nli' ? 'meaning' : 'keyword'");
        expect(emitter).toContain("fallback_reason: engine === 'nli' ? 'none' : input.engine === undefined ? 'feature_off' : input.fallbackReason ?? 'unknown'");
        expect(emitter).toContain('point_verdicts: [...input.verdicts]');
        // The matcher's own reasons are the keyword causes this row accepts (besides feature_off).
        const coverage = src('frontend/src/services/objective/objectiveCoverage.ts');
        const reasons = /export type MeaningFallbackReason = ([^;]+);/.exec(coverage)?.[1].match(/'([^']+)'/g)?.map((s) => s.slice(1, -1)).sort();
        expect(reasons).toEqual([...KEYWORD_FALLBACK_REASONS].filter((r) => r !== 'feature_off').sort());
    });
    it('a saved point is detected + coverage, or not_detected (the save path this row compares against)', () => {
        const coverage = src('frontend/src/services/objective/objectiveCoverage.ts');
        expect(coverage).toContain("coverage: c.status === 'partial' ? 'partial' as const : 'covered' as const }");
        expect(coverage).toContain(': { brief_point_id: c.briefPointId, detected_at_seconds: null }));');
    });
});
