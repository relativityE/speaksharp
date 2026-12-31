"use strict";
// Real-product J1–J9 nightly regression: score each dispatch's receipts and run the ordered plan serially, offline.
//
// Rules (PO, 4 Dec):
// - Missing evidence is HOLD or NOT RUN, never PASS. A diagnostic run always ends red in rc-gates; that is not a product
//   failure, so the verdict is read from the receipts, never from the run's conclusion.
// - A product failure that was torn down cleanly is recorded and the run moves on to the next journey; it stays visible.
// - The run STOPS (every later leg NOT RUN "not reached") on release drift, unexpected writes (a receipt this dispatch
//   should not produce, or a redacted leak receipt) or missing cleanup evidence.
// - A mock or sandbox result is never a live pass: only receipts written by the live specs on the expected release count.
// - Where `pnpm rwt:finalize` has written `<suite>.final.json` bound to the exact receipt bytes, its acceptance is used;
//   otherwise open human checks keep the suite HOLD, except the coaching-quality questions below (PO, 26 Dec) and the optional one.
//
// The executor that dispatches, watches and downloads is injected: offline tests pass a fake one; the live one is
// regression-live-executor.cjs, used only by the `live` command, which needs an explicit acknowledgement.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { JOURNEYS } = require('./journey-plan.cjs');
const { NIGHTLY, STRICT, preflightMatches, trustedNightlyKickoff } = require('./release-binding-policy.cjs');
const { VerdictLedger, runVerdict } = require('./leg-verdicts.cjs');
const { outcomeOf } = require('./case-results.cjs');
const { J8_REASON_CODES, J8_SUITE, mapJ8Receipt, rowLettersAgree } = require('./j8-receipt-mapping.cjs');
const { buildPlan, dispatchArgv, quotaEstimate } = require('./regression-sequence.cjs');
const { NO_READBACK_STAGE_SUITES, ownRowsProven } = require('./no-readback-stage.cjs');
const { NOT_COMPARABLE_REASONS } = require('./planned-checks.cjs');
const { OPTIONAL_HUMAN_ROW, REVIEW_SUITES } = require('./human-review-evidence.cjs');
const { J8_RUNNER_LOG, UNFINALIZED_NOTE, UNFINALIZED_SUITES, readArtifactDir } = require('./artifact-files.cjs');

const RANK = Object.freeze({ PASS: 0, 'NOT RUN': 1, HOLD: 2, FAIL: 3 });
const worse = (a, b) => (RANK[b] > RANK[a] ? b : a);
const SHA = /^[0-9a-f]{40}$/;
const CLEANUP_ROW = 'run-owned cleanup';
const FENCE_CLEANUP_ROW = 'feedback fence cleanup';
const RECEIPT_HYGIENE_ROW = 'receipt content-free';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const short = (t, n = 140) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };

class Stop extends Error {}
const LIVE_ACK = 'NIGHTLY-J1-J9-LIVE';

/** Parse one artifact file, or null when absent. `files` maps a file name to its exact text. */
function readJson(files, name) {
    if (!files.has(name)) return null;
    try { return { text: files.get(name), json: JSON.parse(files.get(name)) }; } catch { return { text: files.get(name), json: undefined }; }
}

/**
 * PO, 26 Dec: J1.a, J1.b and J3.a pass when their automated checks pass; how good the coaching is, is reviewed separately. These two
 * questions, named whole, therefore hold nothing while unanswered. They stay listed as open and are never counted as a pass.
 */
const COACHING_QUALITY_ROWS = Object.freeze([
    Object.freeze({ suite: REVIEW_SUITES.J1, step: 'human: coaching is about this speech', observationId: 'open_mic_coaching_relevant' }),
    Object.freeze({ suite: REVIEW_SUITES['J3.a'], step: 'human: Focus coaching helps cover the chosen points', observationId: 'focus_coaching_covers_points' }),
]);
const qualityOpen = (receipt) => COACHING_QUALITY_ROWS.flatMap((question) => unanswered(receipt, question));

/**
 * The unanswered rows of the one optional human question (rwtAcceptance.ts OPTIONAL_HUMAN_OBSERVATIONS). It is recorded once; a receipt
 * that repeats it gets no exemption. An answered row is not HUMAN, so a recorded FAIL is scored like any other.
 */
const optionalNotObserved = (receipt) => unanswered(receipt, OPTIONAL_HUMAN_ROW);
/** One named question's row when it was recorded exactly once, whole, and nobody has answered it. */
function unanswered(receipt, question) {
    const rows = receipt.rows.filter((r) => r.evidence?.observationId === question.observationId || r.step === question.step);
    return rows.length === 1 && receipt.suite === question.suite && rows[0].verdict === 'HUMAN' && rows[0].step === question.step
        && rows[0].evidence?.observationId === question.observationId ? rows : [];
}

/**
 * The receipt rows folded the way the finalizer folds them: FAIL fails; HOLD, HUMAN and EXTERNAL hold; report-only HOLDs are skipped. The
 * optional question left unanswered neither holds nor passes: it is listed in `optional` and is in no count. An unanswered coaching-quality
 * question is the same, listed in `quality`.
 */
function foldRows(receipt) {
    const nonGating = new Set((Array.isArray(receipt.nonGating) ? receipt.nonGating : []).filter((n) => n && n.verdict === 'HOLD').map((n) => n.step));
    let outcome = 'PASS';
    let firstFail = null;
    let firstHold = null;
    let pass = 0;
    let total = 0;
    const human = [];
    const optional = optionalNotObserved(receipt), quality = qualityOpen(receipt);
    const external = [];
    const notPassing = [];
    for (const r of receipt.rows) {
        if (nonGating.has(r.step) && r.verdict === 'HOLD') continue;
        if (optional.includes(r) || quality.includes(r)) continue;
        total += 1;
        if (r.verdict === 'PASS') { pass += 1; continue; }
        notPassing.push(r.step);
        if (r.verdict === 'FAIL') { outcome = 'FAIL'; firstFail ??= r; continue; }
        outcome = worse(outcome, 'HOLD');
        firstHold ??= r;
        if (r.verdict === 'HUMAN') human.push(r.step);
        if (r.verdict === 'EXTERNAL') external.push(r.step);
    }
    const first = firstFail ?? firstHold;
    return { outcome, pass, total, human, optional: optional.map((r) => r.step), quality: quality.map((r) => r.step), external, notPassing, firstError: first ? `${first.step}: ${short(first.detail)}` : null };
}

/** The automated rows settled with the readback, or null (with a note) when the settlement file is absent, unbound or errored. */
function settledRows(a, { suite, expectedSha, receiptText, readbackText }, notes) {
    if (!a) return null;
    const j = a.json;
    const why = !j || typeof j !== 'object' ? 'is unreadable'
        : j.suite !== suite || j.release !== expectedSha ? 'names another suite or release'
            : j.receiptSha256 !== sha256(receiptText) ? 'is not bound to this exact receipt'
                : j.readbackSha256 !== (readbackText === null ? null : sha256(readbackText)) ? 'is not bound to this exact readback'
                    : !Array.isArray(j.errors) || j.errors.length ? `reported ${Array.isArray(j.errors) ? j.errors.length : 'unknown'} error(s)`
                        : !Array.isArray(j.rows) || j.rows.some((x) => !x || typeof x.step !== 'string' || x.verdict === 'HUMAN') ? 'has malformed rows'
                            : null;
    if (why) { notes.push(`automated readback settlement ${why}, so it is ignored and the raw receipt is scored`); return null; }
    return j.rows;
}

/**
 * Whether a bound, final result is INCOMPLETE only because the run is diagnostic (rwtAcceptance scopedAcceptance): the
 * receipt records `runScope: 'diagnostic'`, every gating automated row passed, every human check PASSed and nothing was
 * EXTERNAL. The one optional question may instead be recorded "optional, not observed". Anything less (a pending or failed human
 * check, any other check not observed, an outage, an unscoped receipt) is not lifted.
 */
function diagnosticScopeOnly(final, receipt) {
    return final.finalAcceptance === 'INCOMPLETE' && receipt.meta?.runScope === 'diagnostic' && final.automatedRowsAllPass === true
        && Array.isArray(final.external) && final.external.length === 0 && final.successfulCoachingOutstanding === false
        && Array.isArray(final.humanObservations) && final.humanObservations.every((h) => h && (h.result === 'PASS'
            || (h.result === 'optional_not_observed' && h.id === OPTIONAL_HUMAN_ROW.observationId && optionalNotObserved(receipt).length === 1)));
}

// Reduced diagnostic classes only. In particular, never copy receipt text, counts or marker timing into a disposition.
// 16 Dec: the coaching binding and differs rows name only their enumerated cause. The binding's own fixed reasons and the
// differs judge's fixed sentences map to fixed kinds; any other reason, sentence or extra text names no kind.
const BINDING_REASON_KINDS = new Map([
    ['generation_request_or_session_binding_mismatch', 'binding-generation-mismatch'],
    ['server_prompt_digest_mismatch', 'binding-prompt-digest-mismatch'],
]);
const SAVED_TAKE_FAILS = new Set(['saved_identity_mismatch', 'saved_evidence_changed']);
const DIFFERS_SENTENCE_KINDS = new Map([
    ['a saved take changed or does not match its run-owned identity', 'differs-saved-take-changed'],
    ['a captured take failed its saved-input generation binding', 'differs-binding-fail'],
    ['captured coaching failed the saved-pair or take-identity contract', 'differs-artifact-refused'],
    ['two takes with different saved evidence received the identical coaching pair', 'differs-identical-coaching'],
]);
const DIFFERS_ROWS = new Set(['Focus coaching differs between takes', 'coaching differs between takes']);
const G0_ROW = 'one-instance enforcement is on for this run';
const { instanceTimeline, instanceTraceGaps } = require('./instance-timeline.cjs');
const { ROW_ALLOWLIST, coachingQuality, latePoints, markerTiming } = require('./coaching-row-allowlist.cjs');
const BINDING_ROWS = new Set(['coaching prompt binding', 'first take coaching prompt binding']);
const { observedHoldCodes } = require('./hold-codes.cjs');
const { observedFailCodes } = require('./fail-codes.cjs');
const { observedQualityFindings } = require('./quality-findings.cjs');
/** J6 G0 (Sam, 12-18): its content-free call timeline, only on a non-passing row; never on PASS. */
function observedInstanceTimeline(row, raw) {
    if (row.step !== G0_ROW || !['FAIL', 'HOLD'].includes(row.verdict)) return null;
    const matches = raw.filter(x => x?.step === row.step);
    // The receipt carries it flat (one encoded string); any other shape is not a timeline.
    const encoded = matches.length === 1 && matches[0].verdict === row.verdict ? matches[0].evidence?.traceA : null;
    return typeof encoded === 'string' ? instanceTimeline(encoded) : null;
}
function observedInstanceTraceGaps(row, raw, suite) {
    if (suite !== 'one-instance-strict' || row.step !== G0_ROW || !['FAIL', 'HOLD'].includes(row.verdict)) return null;
    const matches = raw.filter(x => x?.step === row.step);
    return matches.length === 1 && matches[0].verdict === row.verdict
        ? instanceTraceGaps(matches[0].evidence, true) : null;
}
const G0_REFUSAL_KINDS = new Set(['g0-handoff-not-ready', 'g0-refused-stale-login', 'g0-refused-held-same-login-other-document', 'g0-refused-held-prior-login',
    'g0-refused-held-unseen', 'g0-refused-unclassified', 'g0-trace-incomplete', 'g0-pre-handoff-mismatch', 'g0-handoff-target-mismatch', 'g0-post-handoff-mismatch']);
// Each binding FAIL path is keyed on the exact sentence its producer (rwtCoachingCollector.ts) authors for it, never on a
// free value alone: a planted `refusal` or `reason` under any other sentence names no cause (Sam, 16 Dec).
const BINDING_SENTENCES = Object.freeze({
    savedTake: 'a saved take changed or does not match its run-owned identity',
    refused: 'the run\'s coaching evidence did not satisfy the restricted artifact contract',
    generation: 'a take\'s generation does not match its saved prompt inputs or binding',
});
function bindingFailureKind(e, detail) {
    if (detail === BINDING_SENTENCES.savedTake) return SAVED_TAKE_FAILS.has(e?.reason) ? 'binding-saved-take-changed' : null;
    // The producer's fixed code only (coachingEvidenceOutcome emits `code: 'artifact_write_refused'` on its refusal branch); the
    // restricted `refusal` text is never matched, so no well-shaped but unrelated sentence can name this cause.
    if (detail === BINDING_SENTENCES.refused) return e?.code === 'artifact_write_refused' ? 'binding-artifact-refused' : null;
    if (detail !== BINDING_SENTENCES.generation) return null;
    const kinds = new Set(['first', 'repeat'].filter(t => e?.[t + 'Binding'] === 'FAIL').map(t => BINDING_REASON_KINDS.get(e[t + 'Reason'])));
    if (kinds.has(undefined) || kinds.size === 0) return null;
    return kinds.size > 1 ? 'binding-multiple-violations' : kinds.values().next().value;
}

// J6 (run 50514741032): which of G0's own bounded waits ran out, on its HOLD only (rwtOneInstance.ts G0Wait).
const G0_WAITS = new Set(['g0-body-timeout', 'g0-settle-timeout', 'g0-page-read-timeout']);

const CLAUDE_GUARD_KINDS = new Set(['claude-answer-without-grant', 'claude-answers-over-cap']);
/** PO 2026-12-22 (evidence only): the repeated take's closed Stop/hold failure codes (repeat-stop-codes.cjs; a FAIL is never 'none'). */
const REPEAT_STOP_ROW = 'repeated take stopped, microphone off';
const REPEAT_STOP_KINDS = new Set(require('./repeat-stop-codes.cjs').REPEAT_STOP_FAIL_CODES);
function observedFailureKind(row, raw) {
    if (row.verdict === 'HOLD' && row.step === G0_ROW) {
        const held = raw.filter(x => x?.step === row.step);
        return held.length === 1 && held[0].verdict === 'HOLD' && G0_WAITS.has(held[0].evidence?.g0Wait) ? held[0].evidence.g0Wait : null;
    }
    if (row.verdict !== 'FAIL' || !['telemetry decodable', 'marker timing vs audio', ...BINDING_ROWS, 'coaching request budget', G0_ROW, REPEAT_STOP_ROW, ...DIFFERS_ROWS].includes(row.step)) return null;
    const matches = raw.filter(x => x?.step === row.step);
    if (matches.length !== 1 || matches[0].verdict !== row.verdict) return null;
    const e = matches[0].evidence;
    // J6 G0 (Sam, 12-18): only the helper's fixed refusal class (rwtOneInstance.ts g0RefusalKind); its trace is never copied.
    if (row.step === G0_ROW) return G0_REFUSAL_KINDS.has(e?.g0RefusalKind) ? e.g0RefusalKind : null;
    if (row.step === REPEAT_STOP_ROW) return REPEAT_STOP_KINDS.has(e?.stopFailure) ? e.stopFailure : null;
    if (BINDING_ROWS.has(row.step)) return bindingFailureKind(e, matches[0].detail);
    // Layout A (PO 12-22): the budget row's closed Claude guard code (rwtCoachingCollector.ts claudeAnswerGuard), only under
    // the exact sentence prefix its producer writes for that code; the row's other FAIL causes publish no kind.
    if (row.step === 'coaching request budget') return CLAUDE_GUARD_KINDS.has(e?.claudeReason)
        && String(matches[0].detail ?? '').startsWith(`${e.claudeReason}: `) ? e.claudeReason : null;
    if (DIFFERS_ROWS.has(row.step)) return DIFFERS_SENTENCE_KINDS.get(matches[0].detail) ?? null;
    if (row.step === 'telemetry decodable') {
        const counts = [e?.events, e?.undecodable, e?.blindBeacons];
        if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
        // Request-level only (Sam, 15 Dec): absent in receipts written before the count existed, which then classify as before.
        const eventless = e.eventlessBodies === undefined ? 0 : e.eventlessBodies;
        if (!Number.isSafeInteger(eventless) || eventless < 0) return null;
        if (e.undecodable > 0) return 'telemetry-undecodable-body';
        if (e.events === 0) return eventless > 0 ? 'telemetry-eventless-body'
            : e.blindBeacons > 0 ? 'telemetry-no-readable-bodies' : 'telemetry-no-events';
        return null;
    }
    if (typeof e?.perPoint !== 'string' || e.perPoint.length > 512) return null;
    const kinds = new Set(e.perPoint.split(',').flatMap(value => {
        if (/^early@-?\d+\.\d{3}\.\.-?\d+\.\d{3}$/.test(value)) return ['marker-early'];
        if (/^late@-?\d+\.\d{3}\.\.-?\d+\.\d{3}$/.test(value)) return ['marker-late'];
        if (/^out-of-order@-?\d+\.\d{3}\.\.-?\d+\.\d{3}$/.test(value)) return ['marker-out-of-order'];
        if (value === 'marked-though-never-spoken') return ['marker-unspoken'];
        if (value === 'marked-though-not-fully-made') return ['marker-not-fully-made'];
        if (value === 'no-live-change') return ['marker-no-live-change'];
        return [];
    }));
    return kinds.size > 1 ? 'marker-multiple-violations' : kinds.values().next().value ?? null;
}

// Late markers, J3.a and J3.b: the shared helper's fixed point/band pairs, copied only when they name exactly the points its own verdicts prove late.
const LATE_POINT_SUITES = new Set(['focus-points-session', 'focus-points-partial']);
function observedLatePoints(row, raw, suite) {
    if (!LATE_POINT_SUITES.has(suite) || row.step !== 'marker timing vs audio' || row.verdict !== 'FAIL') return null;
    const matches = raw.filter(x => x?.step === row.step);
    if (matches.length !== 1 || matches[0].verdict !== row.verdict) return null;
    const e = matches[0].evidence;
    if (typeof e?.perPoint !== 'string' || e.perPoint.length > 512 || typeof e.lateMarkers !== 'string' || e.lateMarkers.length > 64) return null;
    const proven = e.perPoint.split(',').flatMap((v, i) => /^late@-?\d+\.\d{3}\.\.-?\d+\.\d{3}$/.test(v) ? [i + 1] : []);
    const pairs = latePoints(e.lateMarkers.split(',').map(v => ({ point: /^[1-4]:/.test(v) ? Number(v[0]) : null, band: v.slice(2) })));
    return pairs && pairs.map(p => p.point).join() === proven.join() ? pairs : null;
}

// PO 2026-12-25, J3.a and J3.b on every verdict: the take's speech pass times and each point's time to turn green, as whole numbers.
function observedMarkerTiming(row, raw, suite) {
    if (!LATE_POINT_SUITES.has(suite) || row.step !== 'marker timing vs audio') return null;
    const matches = raw.filter(x => x?.step === row.step);
    if (matches.length !== 1 || matches[0].verdict !== row.verdict) return null;
    const e = matches[0].evidence;
    if (typeof e?.reactionMs !== 'string' || e.reactionMs.length > 200) return null;
    const points = e.reactionMs.split(',').map(v => {
        const seen = /^([1-4]):(-?\d{1,6})-(-?\d{1,6})$/.exec(v), unseen = /^([1-4]):(not-observed-[a-z0-9-]{1,20})$/.exec(v);
        return seen ? { point: Number(seen[1]), fromMs: Number(seen[2]), toMs: Number(seen[3]) } : unseen ? { point: Number(unseen[1]), code: unseen[2] } : null;
    });
    return markerTiming({ passes: e.liveDecodesCompleted, medianMs: e.liveDecodeMedianMs, maxMs: e.liveDecodeMaxMs, points });
}

// Focus only: publish a closed observation class, not receipt times, counts or text. An arrival is not a point match.
function observedFocusArrival(row, raw, suite) {
    if (!['focus-points-session', 'focus-points-partial'].includes(suite) ||
        row.step !== 'marker timing vs audio' || !['FAIL', 'HOLD'].includes(row.verdict)) return null;
    const matches = raw.filter(x => x?.step === row.step);
    if (matches.length !== 1 || matches[0].verdict !== row.verdict) return null;
    const e = matches[0].evidence;
    const n = e?.focusControllerArrivalSamples;
    const first = e?.focusControllerArrivalFirstMs;
    const last = e?.focusControllerArrivalLastMs;
    const observed = e?.focusPoint3ObservedMs;
    const before = e?.focusPoint3ControllerArrivalsBeforeObservation;
    const ms = v => Number.isSafeInteger(v) && v >= 0 && v <= 300_000;
    if (!Number.isSafeInteger(n) || n < 0 || n > 32 || typeof e?.focusControllerArrivalTruncated !== 'boolean' ||
        (n === 0 ? first !== null || last !== null : !ms(first) || !ms(last) || first > last) ||
        (observed === null ? before !== null : !ms(observed) || !Number.isSafeInteger(before) || before < 0 || before > n) ||
        (n > 0 && observed !== null && ((first <= observed) !== (before > 0) || (last <= observed) !== (before === n)))) return null;
    if (e.focusControllerArrivalTruncated) return n === 32 ? 'focus-arrival-samples-truncated' : null;
    if (n === 0) return 'focus-controller-no-arrival-samples';
    if (observed === null) return 'focus-controller-arrivals-marker-unobserved';
    return before > 0 ? 'focus-controller-arrival-before-observation' : 'focus-controller-arrivals-after-observation';
}

/** J3.b's measured coaching quality (rwtCoachingJudge.ts), on every verdict: report-only, never read by a leg (coaching-row-allowlist.cjs). */
function observedCoachingQuality(row, raw, suite) {
    if (suite !== 'focus-points-partial' || row.step !== 'Focus coaching helps cover the chosen points') return null;
    const matches = raw.filter((x) => x?.step === row.step);
    const e = matches.length === 1 && matches[0].verdict === row.verdict ? matches[0].evidence : null;
    if (e === null || typeof e !== 'object') return null;
    const few = (n) => (Number.isSafeInteger(n) && n > 9 ? 9 : n), optional = (key, n) => (n === null || n === undefined ? {} : { [key]: few(n) });
    // One judge reason covers two different findings: a name or number the speech does not hold, and ordinary words the check could not match.
    const phrase = (reason, facts) => (/^unsupported_(?:well|next)_\d+$/.test(String(reason)) ? 'unsupported_claim'
        : reason !== 'unsupported_detail' ? reason : facts === 'PASS' ? 'ordinary_detail_not_matched' : 'name_or_number_not_in_speech');
    return coachingQuality({ openPoint: e.openPointReview, wellFacts: e.factsWell, nextFacts: e.factsNext, well: phrase(e.groundingWellReason, e.factsWell), next: phrase(e.groundingNextReason, e.factsNext),
        openPoints: few(e.openPoints), pointsAddressed: few(e.pointsAddressed), ...optional('unsaidDetailWords', e.unsupportedDetailWords), ...optional('spokenWords', e.spokenWordsWell) });
}
/** Count receipt-backed assertions, not manifest entries or unobserved verdicts.
 * Cleanup and the receipt's own privacy check do not witness product execution.
 * A suite spanning several legs contributes its assertions once;
 * without a reviewed mapping those checks cannot prove execution of each individual leg.
 */
function observedAssertions(rows, nonGating = [], { suite = '', raw = rows, readback = null } = {}) {
    const notes = new Set((Array.isArray(nonGating) ? nonGating : []).filter((r) => r?.verdict === 'HOLD').map((r) => r.step));
    return rows.filter((r) => typeof r?.step === 'string' && r.step && r.step !== CLEANUP_ROW && r.step !== FENCE_CLEANUP_ROW
        && r.step !== RECEIPT_HYGIENE_ROW
        && !(r.verdict === 'HOLD' && notes.has(r.step)))
        .map((r) => {
            const j8 = suite === J8_SUITE && /^(J8\.[abc]): (?!prerequisites$).+/.exec(r.step);
            // The exact short-Stop oracle is authored with this named leg and witnessed Stop, not a guessed row prefix.
            // Its generic suite outcome cannot claim J1.c ran if Stop was never pressed.
            const ownShortStop = suite === 'short-stop-own-account-j1c' && r.step === 'short-stop-no-save'
                && raw.filter((x) => x?.step === r.step && x.verdict === r.verdict && x.evidence?.leg === 'J1.c'
                    && x.evidence?.stopPressedWhileRecording === true).length === 1;
            // Only the authored J1 product observations can attest execution of these legs. The separate diagnostic
            // allowlist is not authority: a shared row, a duplicate, or a claimed label on another row is insufficient.
            const j1ProductLeg = suite === 'open-mic-first-session'
                ? /^filler "(?:um|uh|ah)" vs corpus$/.test(r.step) ? 'J1.a'
                    : r.step === 'coaching differs between takes' ? 'J1.b' : null
                : null;
            const sameStep = j1ProductLeg ? raw.filter(x => x?.step === r.step) : [];
            const ownProduct = sameStep.length === 1 && sameStep[0].verdict === r.verdict
                && sameStep[0].evidence?.leg === j1ProductLeg;
            const leg = j8 ? j8[1] : ownShortStop ? 'J1.c' : ownProduct ? j1ProductLeg : null;
            const failureKind = observedFailureKind(r, raw);
            const focusArrival = observedFocusArrival(r, raw, suite);
            const timeline = observedInstanceTimeline(r, raw);
            const traceGaps = observedInstanceTraceGaps(r, raw, suite);
            const late = observedLatePoints(r, raw, suite);
            const timed = observedMarkerTiming(r, raw, suite);
            const quality = observedCoachingQuality(r, raw, suite);
            const findings = observedQualityFindings(r, raw, suite);
            const holdCodes = observedHoldCodes(r, raw, suite, readback);
            const failCodes = observedFailCodes(r, raw, suite);
            return { assertion: short(r.step, 180), verdict: r.verdict, ...(leg ? { leg } : {}),
                ...(failureKind ? { failureKind } : {}), ...(late ? { latePoints: late } : {}), ...(timed ? { markerTiming: timed } : {}), ...(quality ? { coachingQuality: quality } : {}), ...(findings ? { qualityFindings: findings } : {}), ...(focusArrival ? { focusArrival } : {}), ...(timeline ? { timeline } : {}), ...(traceGaps ? { traceGaps } : {}), ...(holdCodes ? { holdCodes } : {}), ...(failCodes ? { failCodes } : {}),
                ...(r.verdict === 'PASS' ? {} : { reason: short(r.detail, 240) || 'no reason in the receipt' }) };
        });
}

/**
 * J1.a and J1.b share one receipt. J1.b is built on J1.a's take, so it keeps the whole receipt's verdict; J1.a is judged without the rows
 * reviewed as J1.b's (coaching-row-allowlist.cjs). PO 2026-12-27: a leg passes on the results it produced; nightly 52052101790 held J1.a on
 * three J1.b rows alone. Shared, unlisted and J1.a rows, the settled contract, the readback and the cleanup still decide it. A test that did not
 * end passed is explained only by J1.b's own FAIL row, which is what ends it `failed` (rwtJourney.ts row()).
 */
function ownLegVerdict(suite, outcome, { receipt, scoredRows, settled, declared, readback }) {
    if (suite !== REVIEW_SUITES.J1 || outcome === 'PASS' || !settled || (declared && !readback)) return null;
    const later = (step) => ROW_ALLOWLIST.get(suite).get(step)?.leg === 'J1.b';
    const folded = foldRows({ ...receipt, rows: scoredRows.filter((x) => !later(x.step)) });
    const ended = receipt.testStatus === 'passed' || (receipt.testStatus === 'failed' && scoredRows.some((x) => later(x.step) && x.verdict === 'FAIL'));
    return { leg: 'J1.a', outcome: worse(folded.outcome, ended ? 'PASS' : 'HOLD'), reason: `${folded.pass} of ${folded.total} checked steps of its own passed; J1.b's rows are J1.b's`
        + `${folded.notPassing.length ? `; not passing: ${folded.notPassing.slice(0, 4).join(', ')}` : ''}${ended ? '' : `; the test ended ${String(receipt.testStatus)}`}` };
}

/** One suite's result, from its receipt (and its final.json / readback verdicts when present). Throws Stop on a run-stopping fault. */
function scoreSuite(d, suite, files, expectedSha) {
    const r = readJson(files, `${suite}.receipt.json`);
    // G9 (NOT-RUN-GATES.md): a suite whose account another receipt owns (J1.d on J1.a's account, saved takes and sign-in)
    // writes its receipt only when it is reached. Absent, it was not reached: its legs are HOLD (never PASS, never FAIL) and
    // it creates no stop of its own. The owner's receipt still proves the cleanup: a missing or unproven owner cleanup row
    // is this suite's stop too, so the run stops exactly as before when the account is not proven gone.
    if (!r && d.cleanupBy[suite] && !files.has(`${suite}.receipt.json`)) {
        const owner = d.cleanupBy[suite];
        const ownerRows = readJson(files, `${owner}.receipt.json`)?.json?.rows;
        const cleanup = Array.isArray(ownerRows) ? ownerRows.find((x) => x.step === CLEANUP_ROW) : undefined;
        const stop = cleanup?.verdict === 'PASS' ? null
            : `${suite}: not reached, and ${owner}'s receipt does not prove the shared account's cleanup (${cleanup?.verdict ?? 'missing'})`;
        const reason = `not reached: ${owner} stopped before this leg, which runs only on its account and saved takes`;
        const legs = new Map(d.suites[suite].map((leg) => [leg, { outcome: 'HOLD', reason, notReached: true }]));
        return { suite, outcome: 'HOLD', reason, legs, firstError: null, checks: { pass: 0, total: 0 }, notes: [reason], assertions: [],
            cleanup: `${owner}: ${cleanup?.verdict ?? 'missing'}`, stop, notReached: true };
    }
    if (!r) throw new Stop(`${suite}: no receipt, so its cleanup cannot be proven`);
    const receipt = r.json;
    if (!receipt || typeof receipt !== 'object' || receipt.suite !== suite) throw new Stop(`${suite}: the receipt is unreadable or names another suite`);
    if (!Array.isArray(receipt.rows) || receipt.rows.length === 0)
        throw new Stop(`${suite}: a redacted receipt with no rows (the leak guard found a registered value), so nothing in it can be trusted`);
    if (receipt.release !== expectedSha) throw new Stop(`${suite}: release drift: the receipt ran on ${String(receipt.release).slice(0, 12)}, expected ${expectedSha.slice(0, 12)}`);
    const owner = d.cleanupBy[suite] ?? suite;
    const ownerReceipt = owner === suite ? receipt : readJson(files, `${owner}.receipt.json`)?.json;
    // Codex P2 on 192afe5e: unproven cleanup still STOPS the run, but only after the receipt's product rows are scored, so an
    // observed product FAIL (and its first useful error) is kept; legs that passed become HOLD, since their cleanup is unproven.
    const cleanup = ownerReceipt?.rows?.find((x) => x.step === CLEANUP_ROW);
    const fence = receipt.rows.find((x) => x.step === FENCE_CLEANUP_ROW);
    const cleanupStop = !cleanup ? `${suite}: no "${CLEANUP_ROW}" row in ${owner}'s receipt, so cleanup is not proven`
        : cleanup.verdict !== 'PASS' ? `${suite}: cleanup not proven (${cleanup.verdict}): ${short(cleanup.detail)}`
            : fence && fence.verdict !== 'PASS' ? `${suite}: feedback fence cleanup not proven (${fence.verdict}): ${short(fence.detail)}`
                : null;

    const notes = [];
    // Codex P2 on c85ff7fe: while the human worksheet is still blank, the automated half of finalization (automatedEvaluation,
    // written by the live executor as <suite>.automated.json) settles the readback into the automated rows, so an observed
    // telemetry FAIL is scored FAIL now. It is used only when bound to these exact receipt and readback bytes and error-free;
    // the human checks are not in it and stay open.
    const readbackText = files.has(`${suite}.readback-verdicts.json`) ? files.get(`${suite}.readback-verdicts.json`) : null;
    // Codex P2 on 91d82517: a suite the finalizer does not register is scored from its raw receipt only.
    const unfinalized = UNFINALIZED_SUITES.includes(suite);
    if (unfinalized) notes.push(UNFINALIZED_NOTE);
    const settled = unfinalized ? null : settledRows(readJson(files, `${suite}.automated.json`), { suite, expectedSha, receiptText: r.text, readbackText }, notes);
    const scoredRows = settled ? [...settled, ...receipt.rows.filter((x) => x.verdict === 'HUMAN')] : receipt.rows;
    const folded = foldRows({ ...receipt, rows: scoredRows });
    let outcome = folded.outcome;
    let reason = outcome === 'PASS' ? `every checked step passed (${folded.pass} of ${folded.total})`
        : `${folded.pass} of ${folded.total} checks passed; not passing: ${folded.notPassing.slice(0, 4).join(', ')}${folded.notPassing.length > 4 ? ', ...' : ''}`;
    if (folded.external.length) notes.push(`provider outage recorded as EXTERNAL (${folded.external.join(', ')}): not a product failure and not a pass`);

    const final = unfinalized ? null : readJson(files, `${suite}.final.json`)?.json;
    let finalBound = false;
    if (final) {
        // Codex P2 on de0f5446: also bound to the readback it was finalized with (null when there was none), so a stale final
        // result cannot overwrite a current, bound readback settlement.
        if (final.receiptSha256 !== sha256(r.text) || final.suite !== suite || final.release !== expectedSha
            || final.readbackSha256 !== (readbackText === null ? null : sha256(readbackText))) {
            outcome = worse(outcome, 'HOLD');
            notes.push('final.json is not bound to this exact receipt, readback and release, so it is ignored');
        } else if (final.status === 'final' && diagnosticScopeOnly(final, receipt)) {
            finalBound = true;
            // Codex P2 on 91d82517: every nightly dispatch is a diagnostic run, and the finalizer bounds a diagnostic PASS to
            // INCOMPLETE so it can never be Gate 3 acceptance. That is a scope word, not an unresolved journey check: with every
            // automated row and human check PASS and nothing EXTERNAL, the journey observation is a PASS, labelled as such.
            outcome = 'PASS';
            reason = `finalized by pnpm rwt:finalize: every automated row and ${final.humanObservations.some((h) => h.result !== 'PASS') ? 'required human check passed; the optional one was not observed' : 'human check passed'} (diagnostic scope: a journey observation, not a Gate 3 acceptance)`;
        } else if (final.status === 'final') {
            finalBound = true;
            // The reviewed finalizer re-scores every row, including the human checks and readback settlement.
            outcome = final.finalAcceptance === 'PASS' ? 'PASS' : final.finalAcceptance === 'FAIL' ? 'FAIL' : 'HOLD';
            reason = `finalized by pnpm rwt:finalize: ${final.finalAcceptance}`;
        } else {
            outcome = worse(outcome, 'HOLD');
            notes.push(`rwt:finalize reported ${String(final.status)}`);
        }
    } else if (folded.human.length) {
        notes.push(`awaiting rwt:finalize: ${folded.human.length} human check(s) open (${folded.human.join(', ')})`);
    }
    const unobserved = finalBound ? (final.humanObservations ?? []).some((h) => h?.id === OPTIONAL_HUMAN_ROW.observationId && h.result === 'optional_not_observed') : folded.optional.length > 0;
    if (unobserved) notes.push(`OPTIONAL NOT OBSERVED: ${OPTIONAL_HUMAN_ROW.step}. It does not hold the suite, is in no count and is never a PASS`);
    if (!finalBound && folded.quality.length) notes.push(`COACHING QUALITY, REVIEWED SEPARATELY: ${folded.quality.join(', ')}. It does not hold the suite, is in no count and is never a PASS`);
    // A raw receipt shows only the rows it has, so a missing mandatory row is invisible to it. A suite with a registered
    // required-row contract passes only on evidence that checked that contract: a bound, error-free settlement or a bound final
    // result. A reviewed no-readback suite gets no settlement, so its own receipt must carry that whole contract, checked here so
    // it holds for every caller of this scorer, not only the nightly report. A FAIL stays FAIL.
    // G10: an unfinalized suite that is also a reviewed no-readback suite (J1.c, J1.d on their own accounts) is held to its
    // own whole contract too; being unknown to the finalizer never lets a raw receipt with a missing mandatory row pass.
    if (outcome === 'PASS' && (!unfinalized || NO_READBACK_STAGE_SUITES.includes(suite)) && !settled && !finalBound && !ownRowsProven(suite, receipt.rows)) {
        outcome = 'HOLD'; reason = 'the required rows were not proven: no bound settlement, final result or complete set of required rows';
    }
    // Readback is required wherever the receipt declares journeys to read back; its absence is HOLD, never PASS.
    const declared = Array.isArray(receipt.readback?.journeys) && receipt.readback.journeys.length > 0;
    const readback = readJson(files, `${suite}.readback-verdicts.json`)?.json;
    if (declared && !readback && outcome === 'PASS') { outcome = 'HOLD'; reason = 'telemetry readback verdicts are missing'; }
    if (outcome === 'PASS' && receipt.testStatus !== 'passed') { outcome = 'HOLD'; reason = `every row passed but the test ended ${String(receipt.testStatus)}`; }

    // Per-leg verdicts: J8 splits through its reviewed mapping; any other suite gives its verdict to each leg it proves.
    const legs = new Map();
    if (suite === J8_SUITE) {
        const mapped = mapJ8Receipt(receipt, readback ?? undefined);
        for (const a of mapped.assertions) {
            const o = outcomeOf(a.result);
            const had = legs.get(a.leg);
            legs.set(a.leg, { outcome: had ? worse(had.outcome, o) : o, reason: had?.reason ?? 'split by j8-receipt-mapping' });
        }
        for (const [leg, v] of legs) legs.set(leg, { outcome: worse(v.outcome, outcome === 'FAIL' ? 'FAIL' : 'PASS'), reason: v.outcome === 'PASS' ? reason : `${v.outcome} by the J8 mapping; ${reason}` });
    } else {
        for (const leg of d.suites[suite]) legs.set(leg, { outcome, reason });
        const own = final ? null : ownLegVerdict(suite, outcome, { receipt, scoredRows, settled, declared, readback });
        if (own && legs.has(own.leg)) legs.set(own.leg, { outcome: own.outcome, reason: own.reason });
    }
    for (const [leg, cap] of Object.entries(d.cap)) {
        const v = legs.get(leg);
        if (v && v.outcome === 'PASS') legs.set(leg, { outcome: cap.outcome, reason: `${cap.reason} (the receipt itself passed)` });
    }
    // A leg that passes only with a named receipt meta value (J7.a: samePageRecovery EXERCISED). Exact match only; a FAIL stays FAIL.
    for (const [leg, need] of Object.entries(d.requireMeta ?? {})) {
        const v = legs.get(leg);
        if (v && v.outcome === 'PASS' && receipt.meta?.[need.key] !== need.value) legs.set(leg, { outcome: need.outcome, reason: `${need.reason} (the receipt rows passed)` });
    }
    let firstError = folded.firstError;
    if (cleanupStop) {
        // Only a product row decides FAIL here: an unproven cleanup is the stop itself, not a product failure.
        const product = foldRows({ ...receipt, rows: scoredRows.filter((x) => x.step !== CLEANUP_ROW && x.step !== FENCE_CLEANUP_ROW) });
        outcome = product.outcome === 'FAIL' ? 'FAIL' : 'HOLD';
        firstError = product.outcome === 'FAIL' ? product.firstError : null;
        for (const leg of legs.keys()) {
            legs.set(leg, outcome === 'FAIL' ? { outcome: 'FAIL', reason: `${reason}; then ${cleanupStop}` } : { outcome: 'HOLD', reason: `stopped: ${cleanupStop}` });
        }
    }
    const notComparable = suite === 'focus-points-session' ? receipt.meta?.numericNotComparable : undefined;
    return { suite, outcome, reason, legs, firstError, ...(NOT_COMPARABLE_REASONS.includes(notComparable) ? { numericNotComparable: notComparable } : {}), checks: { pass: folded.pass, total: folded.total }, notes, assertions: observedAssertions(scoredRows, receipt.nonGating, { suite, raw: receipt.rows, readback }),
        cleanup: `${owner}: ${cleanup?.verdict ?? 'missing'}${fence && fence.verdict !== 'PASS' ? `, fence ${fence.verdict}` : ''}`, stop: cleanupStop };
}

/**
 * #10: the leg's fixed reason labels from the runner summary, as ` (label, label)`. Only J8_REASON_CODES labels are shown, in their
 * order; anything else in the summary is ignored, so no free text reaches the report. Empty when the leg names none.
 */
function j8Labels(sum, leg) {
    const named = Array.isArray(sum?.reasons?.[leg]) ? sum.reasons[leg] : [];
    return J8_REASON_CODES.filter((c) => named.includes(c));
}
function j8ReasonSuffix(sum, leg) {
    const labels = j8Labels(sum, leg);
    return labels.length ? ` (${labels.join(', ')})` : '';
}

/**
 * J8 runs in rc-gates' own j8-runner job (Codex P2 on c85ff7fe). Its artifact holds the spec's receipt and the parent runner's
 * one summary line (`J8_RUNNER_RESULT {...}`, j8RunSummary): per-leg verdicts already settled by the runner's own readback and
 * evaluation, the cleanup result and the create journal. The legs count only with positive zero-residue cleanup (`complete`,
 * which the runner grants only after the spec's own zero-residue row and the parent's landed-and-cleaned reads) and a
 * resolved create journal; anything missing, duplicated, refused or from another release STOPS, and nothing passes on it.
 */
function scoreJ8Runner(d, files, expectedSha) {
    const legs = new Map();
    const stop = (why) => ({ stop: `${J8_SUITE}: ${why}`, suites: [], legs });
    const [suite] = Object.keys(d.suites);
    const unexpected = [...files.keys()].filter((f) => f.endsWith('.receipt.json') && f !== `${suite}.receipt.json`);
    if (unexpected.length) return stop(`unexpected receipt(s) ${unexpected.join(', ')}: this dispatch wrote outside its plan`);
    const log = files.has(J8_RUNNER_LOG) ? files.get(J8_RUNNER_LOG) : null;
    const lines = log === null ? [] : log.split('\n').filter((l) => l.startsWith('J8_RUNNER_RESULT '));
    if (lines.length !== 1) return stop(`expected exactly one J8 runner summary in ${J8_RUNNER_LOG}, found ${log === null ? 'no log' : lines.length}`);
    let sum;
    try { sum = JSON.parse(lines[0].slice('J8_RUNNER_RESULT '.length)); } catch { return stop('the J8 runner summary is unreadable'); }
    if (!sum || typeof sum !== 'object') return stop('the J8 runner summary is unreadable');
    if (sum.refused) return stop(`the J8 parent runner refused before running (exit ${sum.exitCode})`);
    const r = readJson(files, `${suite}.receipt.json`);
    if (!r || !r.json || r.json.suite !== suite) return stop('no readable spec receipt, so the run cannot be bound to this release');
    if (r.json.release !== expectedSha) return stop(`release drift: the receipt ran on ${String(r.json.release).slice(0, 12)}, expected ${expectedSha.slice(0, 12)}`);
    // Codex P2 on 192afe5e: past this point the summary is bound to this release, so an unproven cleanup or journal still STOPS
    // but keeps any leg the runner observed FAIL (with its error); every other leg is HOLD, and nothing passes on it.
    const blocker = sum.cleanup !== 'complete' ? `cleanup not proven: the parent runner reported cleanup ${String(sum.cleanup)}`
        : sum.createJournal !== 'resolved' ? `the run's create journal is ${String(sum.createJournal)}, so the account is not proven gone` : null;
    // Each leg's own per-check letters, evidence beside its verdict: absent or disagreeing letters are carried as none.
    const letters = rowLettersAgree(sum.rows, sum.legs, sum.reasons) ? sum.rows : null;
    if (blocker) {
        const res = stop(blocker);
        for (const leg of d.suites[suite]) {
            res.legs.set(leg, sum.legs?.[leg] === 'FAIL' ? { outcome: 'FAIL', labels: j8Labels(sum, leg), reason: `J8 parent runner: FAIL${j8ReasonSuffix(sum, leg)}; ${blocker}` } : { outcome: 'HOLD', labels: j8Labels(sum, leg), reason: `stopped: ${blocker}${j8ReasonSuffix(sum, leg) && `; J8 parent runner: ${['PASS', 'HOLD'].includes(sum.legs?.[leg]) ? sum.legs[leg] : 'HOLD'}${j8ReasonSuffix(sum, leg)}`}` });
        }
        const failed = [...res.legs].filter(([, v]) => v.outcome === 'FAIL').map(([l]) => l);
        res.suites = [{ suite, outcome: failed.length ? 'FAIL' : 'HOLD', reason: `J8 parent runner (exit ${sum.exitCode}); ${blocker}`, legs: res.legs,
            // Nothing passes past an unproven cleanup, so a passed row is held here; a failed one stays failed.
            ...(letters ? { rowLetters: Object.fromEntries(Object.entries(letters).map(([l, v]) => [l, v.replaceAll('P', 'H')])) } : {}),
            firstError: failed.length ? `${failed.join(', ')} FAIL (see the J8 runner receipt)` : null, checks: null, notes: [],
            cleanup: `J8 parent runner: cleanup ${String(sum.cleanup)}, create journal ${String(sum.createJournal)}` }];
        return res;
    }
    let outcome = 'PASS';
    for (const leg of d.suites[suite]) {
        const v = sum.legs?.[leg];
        const o = v === 'PASS' || v === 'FAIL' || v === 'HOLD' ? v : 'HOLD';
        legs.set(leg, { outcome: o, labels: v === o && o !== 'PASS' ? j8Labels(sum, leg) : [], reason: v === o ? `J8 parent runner: ${o}${j8ReasonSuffix(sum, leg)}` : 'the J8 parent runner reported no verdict for this leg' });
        outcome = worse(outcome, o);
    }
    const reason = `J8 parent runner (exit ${sum.exitCode}): ${[...legs].map(([l, v]) => `${l} ${v.outcome}`).join(', ')}`;
    const firstError = outcome === 'PASS' ? null : `${[...legs].find(([, v]) => v.outcome === outcome)[0]} ${outcome} (see the J8 runner receipt)`;
    return { stop: null, legs, suites: [{ suite, outcome, reason, legs, ...(letters ? { rowLetters: letters } : {}), firstError, checks: null, notes: [], assertions: observedAssertions(r.json.rows, r.json.nonGating, { suite }), cleanup: `J8 parent runner: cleanup ${sum.cleanup}, create journal ${sum.createJournal}` }] };
}

/** Score one dispatch's downloaded artifact. Returns { stop, suites, legs }: stop is the run-stopping reason or null. */
function scoreDispatch(d, files, expectedSha) {
    if (d.parentRunner) return scoreJ8Runner(d, files, expectedSha);
    const expected = new Set(Object.keys(d.suites));
    const unexpected = [...files.keys()].filter((f) => f.endsWith('.receipt.json')).map((f) => f.slice(0, -'.receipt.json'.length)).filter((s) => !expected.has(s));
    if (unexpected.length) return { stop: `unexpected receipt(s) ${unexpected.join(', ')}: this dispatch wrote outside its plan`, suites: [], legs: new Map() };
    const suites = [];
    const legs = new Map();
    // Codex P2 on b79bc728: an unproven cleanup stops the RUN, not the scoring of this completed dispatch. Its other receipts
    // already ran (J1.d writes its own receipt while J1.a owns the cleanup), so they are still scored and their product
    // failures kept. An untrusted receipt (unreadable, redacted or from another release) still stops scoring at once.
    const stops = [];
    for (const suite of expected) {
        let s;
        try { s = scoreSuite(d, suite, files, expectedSha); } catch (e) {
            if (e instanceof Stop) return { stop: [...stops, e.message].join('; '), suites, legs };
            throw e;
        }
        suites.push(s);
        for (const [leg, v] of s.legs) legs.set(leg, v);
        if (s.stop) stops.push(s.stop);
    }
    return { stop: stops.length ? stops.join('; ') : null, suites, legs };
}

/**
 * Run the plan serially. `executor.preflight()` returns the served and main SHAs; `executor.run(dispatch, argv)` runs one
 * dispatch TO COMPLETION and returns { runUrl, artifact, files } (files: Map name → text). The next dispatch starts only
 * after the previous one returned (Gemini's free-tier per-minute limit is shared across journeys).
 */
async function runSequence({ mode = 'rehearsal', expectedSha, claudeGrant = '', executor, releasePolicy = STRICT, orchestrationSha }) {
    if (!SHA.test(expectedSha ?? '')) throw new Error('the run needs the exact 40-hex release SHA');
    if (![STRICT, NIGHTLY].includes(releasePolicy)) throw new Error('unrecognized release binding policy');
    const plan = buildPlan({ mode, claudeGrant });
    const ledger = new VerdictLedger();
    const record = (leg, outcome, reason) => ledger.record({ leg, outcome, reason });
    const journeys = new Map(JOURNEYS.map((j) => [j.id, { journey: j.id, title: j.title, runs: [], firstError: null, exceptions: [], notes: [], cleanup: [], served: null, saw: [], assertionSuites: [] }]));
    const order = [];
    let stopped = null;
    if (releasePolicy === NIGHTLY && (executor.orchestrationSha !== orchestrationSha ||
        !await trustedNightlyKickoff({ discover: executor.discoverTrustedServed, releaseSha: expectedSha, orchestrationSha }))) {
        stopped = 'trusted nightly kickoff failed: serving lineage or exact orchestration source was not verified';
    }
    for (const step of plan.steps) {
        const j = journeys.get(step.journey);
        if (stopped) { for (const leg of step.legs) record(leg, 'NOT RUN', `not reached: the run stopped (${stopped})`); continue; }
        if (step.kind !== 'dispatch') {
            const outcome = step.kind === 'blocked' ? 'HOLD' : 'NOT RUN';
            for (const leg of step.legs) record(leg, outcome, step.reason);
            (step.kind === 'gap' ? j.exceptions : j.notes).push(`${step.id}: ${step.reason}`);
            continue;
        }
        const d = step.dispatch;
        // An executor fault (unreadable production, an unbound dispatch, a run that never completed) stops the run: the
        // dispatch is never repeated, and nothing after it can be trusted to start from a known state.
        const fault = (what, e) => {
            stopped = `${d.id}: ${what}: ${short(e?.message ?? e, 300)}`;
            j.firstError ??= stopped;
            for (const leg of step.legs) record(leg, what === 'preflight' ? 'NOT RUN' : 'HOLD', `stopped: ${stopped}`);
        };
        let pre;
        try { pre = await executor.preflight(); } catch (e) { fault('preflight', e); continue; }
        if (!preflightMatches(releasePolicy, pre, expectedSha)) {
            stopped = `release drift before ${d.id}: served ${String(pre.served).slice(0, 12)}, main ${String(pre.main).slice(0, 12)}, expected ${expectedSha.slice(0, 12)}`;
            for (const leg of step.legs) record(leg, 'NOT RUN', `not reached: ${stopped}`);
            continue;
        }
        j.served = pre.served;
        order.push(d.id);
        let out;
        try { out = await executor.run(d, dispatchArgv(d, { expectedSha, claudeGrant })); } catch (e) { fault('executor', e); continue; }
        if (releasePolicy === NIGHTLY && out.orchestrationSha !== orchestrationSha) {
            fault('executor', new Error('child orchestration SHA was not bound'));
            continue;
        }
        j.runs.push(`${d.id}: ${out.runUrl ?? 'no run link'}${out.artifact ? ` (${out.artifact})` : ''}`);
        j.notes.push(...(out.notes ?? []).map((n) => `${d.id}: ${n}`));
        j.notes.push(...d.notes.map((n) => `${d.id}: ${n}`));
        j.exceptions.push(...d.exceptions.map((n) => `${d.id}: ${n}`), ...Object.entries(d.cap).map(([leg, c]) => `${leg}: ${c.reason}`));
        const scored = scoreDispatch(d, out.files ?? new Map(), expectedSha);
        for (const s of scored.suites) {
            if (Array.isArray(s.assertions)) {
                const bindings = d.suites[s.suite] ?? [];
                j.assertionSuites.push({ dispatch: d.id, suite: s.suite, boundLegs: bindings, assertions: s.assertions });
            }
            j.cleanup.push(s.cleanup);
            j.notes.push(...s.notes.map((n) => `${s.suite}: ${n}`));
            j.saw.push(`${s.suite}: ${s.reason}`);
            if (s.firstError && !j.firstError) j.firstError = `${s.suite} → ${s.firstError}`;
        }
        for (const [leg, v] of scored.legs) record(leg, v.outcome, v.reason);
        if (scored.stop) {
            stopped = `${d.id}: ${scored.stop}`;
            j.firstError ??= scored.stop;
            j.cleanup.push(`STOP: ${scored.stop}`);
            for (const leg of step.legs.filter((l) => !scored.legs.has(l))) record(leg, 'HOLD', `stopped: ${scored.stop}`);
        }
    }
    // Sam on 192afe5e: the per-dispatch preflight never sees drift during the LAST dispatch. Recheck main and served once
    // after it (and its cleanup), before the run can be called passed; drift or an unreadable recheck stops it.
    if (!stopped && order.length) {
        try {
            const post = await executor.preflight();
            if (!preflightMatches(releasePolicy, post, expectedSha)) {
                stopped = `release drift after the last dispatch (${order[order.length - 1]}): served ${String(post.served).slice(0, 12)}, main ${String(post.main).slice(0, 12)}, expected ${expectedSha.slice(0, 12)}`;
            }
        } catch (e) {
            stopped = `release recheck after the last dispatch (${order[order.length - 1]}) failed: ${short(e?.message ?? e, 300)}`;
        }
    }
    const verdicts = ledger.verdicts();
    const scope = plan.steps.filter((s) => s.kind === 'dispatch').flatMap((s) => s.legs);
    return { plan, order, stopped, verdicts, journeys, releaseBinding: { policy: releasePolicy, servedSha: expectedSha, orchestrationSha: releasePolicy === NIGHTLY ? orchestrationSha : expectedSha }, run: runVerdict(verdicts, scope, stopped), quota: quotaEstimate(plan) };
}

/** A journey's row: FAIL if any leg failed, HOLD if any held, PASS only if every leg passed, NOT RUN if none ran; otherwise PARTIAL. */
function journeyVerdict(jid, verdicts) {
    const legs = JOURNEYS.find((j) => j.id === jid).legs.map((l) => ({ leg: l.id, ...(verdicts.get(l.id) ?? { outcome: 'NOT RUN' }) }));
    const outs = legs.map((l) => l.outcome);
    const outcome = outs.includes('FAIL') ? 'FAIL' : outs.includes('HOLD') ? 'HOLD' : outs.every((o) => o === 'PASS') ? 'PASS'
        : outs.every((o) => o === 'NOT RUN') ? 'NOT RUN' : 'PARTIAL';
    return { outcome, legs };
}

/**
 * The verdict coverage of one journey row (Sam, 9-row report plan): how many of its branches in the CANONICAL J1–J9 plan
 * carry a reported verdict. A branch with no ledger entry is NOT RUN. A reported verdict is not proof of execution (a
 * preflight HOLD is reported), so coverage is `complete` / `incomplete` / `not reported`, never "ran". Scoring is unchanged:
 * the row's outcome is journeyVerdict's. Every planned subtest retains its own result, including PASS and NOT RUN.
 */
function rowCoverage(jid, verdicts) {
    const v = journeyVerdict(jid, verdicts);
    const reported = v.legs.filter((l) => l.outcome !== 'NOT RUN').length;
    const coverage = reported === 0 ? 'not reported' : reported === v.legs.length ? 'complete' : 'incomplete';
    return { journey: jid, outcome: v.outcome, coverage, branches: v.legs.length, reported,
        subtests: v.legs,
        notPassed: v.legs.filter((l) => l.outcome !== 'PASS').map((l) => ({ leg: l.leg, outcome: l.outcome })) };
}

const ROW_OUTCOME_ORDER = ['PASS', 'FAIL', 'HOLD', 'PARTIAL', 'NOT RUN'];
/** All nine rows, in canonical J1 → J9 order, whatever the run reported, plus their coverage and outcome counts. */
function rowSummary(result) {
    const rows = JOURNEYS.map((j) => rowCoverage(j.id, result.verdicts));
    const count = (coverage) => rows.filter((r) => r.coverage === coverage).length;
    const outcomes = {};
    for (const o of [...ROW_OUTCOME_ORDER, ...rows.map((r) => r.outcome)]) if (!(o in outcomes)) outcomes[o] = rows.filter((r) => r.outcome === o).length;
    return { total: rows.length, complete: count('complete'), incomplete: count('incomplete'), notReported: count('not reported'), outcomes, rows };
}

/** Runtime proof is additive. It is not the scope catalog, and it cannot adjust scoring. */
function executionEvidence(result) {
    const rows = JOURNEYS.map(({ id: journey }) => {
        const suites = result.journeys?.get(journey)?.assertionSuites ?? [];
        const { legs } = journeyVerdict(journey, result.verdicts);
        const assertions = suites.flatMap((s) => s.assertions);
        const ran = assertions.filter((a) => a.verdict === 'PASS' || a.verdict === 'FAIL').length;
        const subtests = legs.map((leg) => {
            const boundSuites = suites.filter((s) => s.boundLegs.includes(leg.leg));
            const observed = boundSuites.flatMap((s) => s.assertions.filter((a) =>
                (s.boundLegs.length === 1 || a.leg === leg.leg) && (a.verdict === 'PASS' || a.verdict === 'FAIL')));
            const executed = observed.length > 0;
            // A witnessed check in a multi-leg suite does not inherit another leg's FAIL.
            // Distinguish the evidence from the unchanged legacy score.
            const witnessedVerdict = !executed ? null : observed.some((a) => a.verdict === 'FAIL') ? 'FAIL' : 'PASS';
            return { ...leg, executed, witnessedVerdict, witnessedAssertions: observed.length,
                reason: leg.reason || 'no verdict was recorded' };
        });
        return { journey, subtests, suites, assertions: { executed: ran, reported: assertions.length } };
    });
    return { rows, executedSubtests: rows.flatMap((r) => r.subtests).filter((s) => s.executed).length,
        executedAssertions: rows.reduce((sum, r) => sum + r.assertions.executed, 0) };
}

/** verdicts.json: the existing fields unchanged, plus the row summary (added, never replacing the raw leg verdicts). */
function verdictsJson(result, expectedSha) {
    return { release: expectedSha, releaseBinding: result.releaseBinding, mode: result.plan.mode, order: result.order, stopped: result.stopped, run: result.run,
        verdicts: Object.fromEntries(result.verdicts), rowSummary: rowSummary(result), executionEvidence: executionEvidence(result) };
}

const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');

/** The nine-row markdown report. */
function renderReport(result, { expectedSha }) {
    const summary = rowSummary(result);
    const evidence = executionEvidence(result);
    const lines = [
        `# J1–J9 nightly regression — ${result.plan.mode}`, '',
        `Release: \`${expectedSha}\` · Order run: ${result.order.join(' → ') || 'none'} · Run verdict: **${result.run.outcome}**`,
        ...(result.releaseBinding?.policy === NIGHTLY ? [
            `Binding: ordinary nightly · orchestration source \`${result.releaseBinding.orchestrationSha}\` · serving SHA remains pinned above.`,
        ] : []),
        result.stopped ? `**STOPPED:** ${result.stopped}` : 'Not stopped.', '',
        `**Rows:** ${summary.total} · verdict coverage: ${summary.complete} complete, ${summary.incomplete} incomplete, ${summary.notReported} not reported · row verdicts: ${Object.entries(summary.outcomes).map(([o, k]) => `${k} ${o}`).join(' / ')}`, '',
        `**Receipt-backed execution:** ${evidence.executedSubtests} individually evidenced subtests; ${evidence.executedAssertions} observed assertion outcomes. Shared-suite and unmapped results are not counted as individual subtest execution.`, '',
        '| # | Journey | Verdict | Coverage | Subtest results | Served SHA | Runs / receipts | What the user saw | First useful error | Exceptions | Cleanup |',
        '|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    let n = 0;
    for (const r of summary.rows) {
        n += 1;
        const jid = r.journey;
        const j = result.journeys.get(jid) ?? { title: JOURNEYS.find((x) => x.id === jid).title, served: null, runs: [], saw: [], firstError: null, exceptions: [], notes: [], cleanup: [] };
        const subtests = r.subtests.map((l) => cell(`${l.leg} ${l.outcome}`)).join('<br>');
        lines.push(`| ${n} | ${jid} ${cell(j.title)} | **${r.outcome}** | ${r.coverage} (${r.reported}/${r.branches}) | ${subtests} | ${j.served ? `\`${j.served.slice(0, 12)}\`` : '—'} | ${cell(j.runs.join('<br>')) || '—'} | ${cell(j.saw.join('<br>')) || '—'} | ${cell(j.firstError) || '—'} | ${cell([...j.exceptions, ...j.notes].join('<br>')) || '—'} | ${cell(j.cleanup.join('<br>')) || '—'} |`);
    }
    lines.push('', '## Subtest details', '');
    for (const row of evidence.rows) {
        for (const subtest of row.subtests) {
            lines.push(`- ${subtest.leg}: **${subtest.outcome}**; ${subtest.executed ? `execution observed (${subtest.witnessedAssertions} checks; ${subtest.witnessedVerdict})` : 'individual execution not proven'}; ${cell(subtest.reason)}`);
        }
        for (const suite of row.suites) {
            for (const assertion of suite.assertions.filter((a) => a.verdict !== 'PASS')) {
                lines.push(`  - ${cell(suite.suite)} › ${cell(assertion.assertion)}: ${cell(assertion.verdict)}; ${cell(assertion.reason)}`);
            }
        }
    }
    const q = result.quota;
    lines.push('', `Full suite: ${result.run.reason}`, result.run.scope ? `Runnable scope: ${result.run.scope.summary}` : '', '',
        `Provider quota for this plan: ${q.coachingRequests} coaching requests (Claude ${q.claude.requests}, worst ${q.claude.worstCalls} calls; Gemini ${q.gemini.requests}, worst ${q.gemini.worstCalls} calls) + Gemini readiness ${q.gemini.readinessChecksHappy}–${q.gemini.readinessChecksWorst} checks (worst ${q.gemini.readinessCallsWorst} calls) over about ${q.minutes} minutes.`);
    return lines.join('\n');
}

if (require.main === module) {
    // node regression-run.cjs plan [--mode rehearsal|full] [--claude-grant <id>] --sha <40-hex>
    // node regression-run.cjs score --dispatch <id> --dir <artifact dir> --sha <40-hex>
    const arg = (k, dflt = '') => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : dflt; };
    const cmd = process.argv[2];
    if (cmd === 'plan') {
        const plan = buildPlan({ mode: arg('mode', 'rehearsal'), claudeGrant: arg('claude-grant') });
        for (const s of plan.steps) {
            if (s.kind !== 'dispatch') { console.log(`${s.id}\t${s.kind.toUpperCase()}\t${s.reason}`); continue; }
            console.log(`${s.id}\tDISPATCH\tgh ${dispatchArgv(s.dispatch, { expectedSha: arg('sha'), claudeGrant: arg('claude-grant') }).map((a) => (/[\s'"$()|]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a)).join(' ')}`);
        }
        console.log(JSON.stringify(quotaEstimate(plan)));
    } else if (cmd === 'score') {
        const { DISPATCHES } = require('./regression-sequence.cjs');
        const d = DISPATCHES.find((x) => x.id === arg('dispatch'));
        if (!d) { console.error('unknown --dispatch'); process.exit(2); }
        const s = scoreDispatch(d, readArtifactDir(arg('dir')), arg('sha'));
        console.log(JSON.stringify({ stop: s.stop, legs: Object.fromEntries(s.legs), suites: s.suites.map((x) => ({ suite: x.suite, outcome: x.outcome, reason: x.reason, firstError: x.firstError, notes: x.notes })) }, null, 2));
        process.exit(s.stop ? 3 : 0);
    } else if (cmd === 'live') {
        // node regression-run.cjs live --sha <40-hex> --work-dir <absolute new dir> --ack NIGHTLY-J1-J9-LIVE [--mode rehearsal|full] [--claude-grant <id>]
        // Dispatches real rc-gates runs against production, one at a time. Needs the PO's approval for that exact run.
        if (arg('ack') !== LIVE_ACK) { console.error(`live dispatch needs --ack ${LIVE_ACK} (the PO's approval for this exact run)`); process.exit(2); }
        const workDir = arg('work-dir');
        if (!workDir || !path.isAbsolute(workDir) || (fs.existsSync(workDir) && fs.readdirSync(workDir).length)) {
            console.error('--work-dir must be an absolute path to a new or empty directory'); process.exit(2);
        }
        fs.mkdirSync(workDir, { recursive: true });
        const { createLiveExecutor } = require('./regression-live-executor.cjs');
        const expectedSha = arg('sha');
        const executor = createLiveExecutor({ expectedSha, workDir, log: (m) => console.error(`[${new Date().toISOString()}] ${m}`) });
        runSequence({ mode: arg('mode', 'rehearsal'), expectedSha, claudeGrant: arg('claude-grant'), executor }).then((result) => {
            const report = renderReport(result, { expectedSha });
            fs.writeFileSync(path.join(workDir, 'report.md'), `${report}\n`);
            fs.writeFileSync(path.join(workDir, 'verdicts.json'), `${JSON.stringify(verdictsJson(result, expectedSha), null, 2)}\n`);
            console.log(report);
            process.exit(result.stopped ? 3 : 0);
        }, (e) => { console.error(`live run aborted: ${e?.message ?? e}`); process.exit(1); });
    } else {
        console.error('usage: regression-run.cjs plan --sha <sha> [--mode rehearsal|full] [--claude-grant <id>] | score --dispatch <id> --dir <dir> --sha <sha>');
        process.exit(2);
    }
}

module.exports = { LIVE_ACK, executionEvidence, foldRows, journeyVerdict, readArtifactDir, renderReport, rowCoverage, rowSummary, runSequence, scoreDispatch, scoreSuite, verdictsJson, REPEAT_STOP_KINDS };
