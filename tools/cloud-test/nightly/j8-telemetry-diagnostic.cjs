'use strict';
/**
 * J8 per-family analytics diagnostic, the runner side (Sam on the J8 HOLD of run 50672629105, PO option B 2026-12-20).
 *
 * DIAGNOSTIC ONLY: nothing here feeds a verdict, a row, a floor, a reason code, the exit code or the J8_RUNNER_RESULT line (whose
 * exact shape the hosted launcher checks). It prints ONE separate line, `J8_TELEMETRY_DIAGNOSTIC {...}`, of closed names and
 * bounded counts: no id, release, payload, property value or free text.
 *
 * Per leg it joins two independent sources and never derives one from the other:
 * - `browser`: the spec's own file (tests/live/helpers/j8TelemetryDiagnostic.ts), validated exactly; anything malformed, partial,
 *   duplicated, or bound to another release, suite or create attempt makes the WHOLE browser side `not-written`.
 * - `readback`: the readback CLI's own evidence line for the leg's ONE bound journey, bound to the release, journey, canary
 *   traffic, declared stages and attempts the runner asked for, or `not-read`. Families are `family-present` only when the line's
 *   own `observed_families` names them (positive evidence; absence from `missing` is never used), else `unobserved`. The
 *   `share_feedback` stage is `matched` only when the line is QUALIFIED with that stage declared (the one case the CLI positively
 *   evaluated it), `unmet` when the line holds a `share_feedback:` stage reason, else `unknown`.
 */

const LINE_PREFIX = 'J8_TELEMETRY_DIAGNOSTIC ';
const LEGS = Object.freeze(['J8.a', 'J8.b', 'J8.c']);
const FAMILIES = Object.freeze(['telemetry_positive_control', 'account_identified', 'feedback_dialog_opened', 'feedback_field', 'feedback_submit']);
const PRE_JOURNEY = new Set(['telemetry_positive_control', 'account_identified']);
const FEEDBACK_KEYS = Object.freeze(['attempts', 'stored', 'failed', 'unresolved', 'observedOutcomeEvents', 'observedOutcomeEventsUnmatched']);
const COUNT_CAP = 10_000;
const FILE_MAX_BYTES = 16 * 1024;
const SUITE = 'feedback-association-boundaries-j8';
const FILE_NAME = `${SUITE}.telemetry-diagnostic.json`;
const GATE = 'TELEMETRY-READBACK-COMPLETENESS';
const VERDICT_BY_STATUS = Object.freeze({ 0: 'QUALIFIED', 1: 'HOLD', 3: 'FAIL' });

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (v, keys) => plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= COUNT_CAP;
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

/** One leg of the spec's file, copied key by key, or null. */
function browserLeg(v) {
    if (v === 'unbound') return 'unbound';
    if (!exactKeys(v, ['families', 'feedback']) || !exactKeys(v.families, FAMILIES) || !exactKeys(v.feedback, FEEDBACK_KEYS)) return null;
    const families = {};
    for (const f of FAMILIES) {
        const c = v.families[f];
        // Sam V2 review 3: only a pre-journey family can be boot-unbound; a journey family is always counted.
        if (c === 'boot-unbound' && PRE_JOURNEY.has(f)) { families[f] = c; continue; }
        if (!exactKeys(c, ['envelope', 'transport2xx']) || !count(c.envelope) || !count(c.transport2xx) || c.transport2xx > c.envelope) return null;
        families[f] = { envelope: c.envelope, transport2xx: c.transport2xx };
    }
    const fb = v.feedback;
    if (!FEEDBACK_KEYS.every((k) => count(fb[k]))) return null;
    if (fb.stored + fb.failed + fb.unresolved !== fb.attempts || fb.stored + fb.failed + fb.observedOutcomeEventsUnmatched !== fb.observedOutcomeEvents) return null;
    // Sam V2 review 3: attempts and outcomes are both feedback_submit events, so together they cannot exceed its envelope.
    if (fb.attempts + fb.observedOutcomeEvents > families.feedback_submit.envelope) return null;
    return { families, feedback: Object.fromEntries(FEEDBACK_KEYS.map((k) => [k, fb[k]])) };
}

/** The spec's file, validated whole against this run's binding: `{ attempted, blindBeaconsRun, legs }` or null. */
function validBrowserDiagnostic(file, { release, runnerAttempt }) {
    if (!exactKeys(file, ['suite', 'release', 'runnerAttempt', 'attempted', 'blindBeaconsRun', 'legs'])) return null;
    if (file.suite !== SUITE || file.release !== release || typeof runnerAttempt !== 'string' || file.runnerAttempt !== runnerAttempt) return null;
    if (file.attempted !== 'unknown' || !count(file.blindBeaconsRun) || !exactKeys(file.legs, LEGS)) return null;
    const legs = {};
    for (const leg of LEGS) { const l = browserLeg(file.legs[leg]); if (l === null) return null; legs[leg] = l; }
    return { attempted: 'unknown', blindBeaconsRun: file.blindBeaconsRun, legs };
}

/** Reads the spec's file (written by THIS spec run: not before `notBeforeMs`), or null. Never throws. */
function readBrowserDiagnostic(fs, file, { release, runnerAttempt, notBeforeMs }) {
    try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size < 1 || st.size > FILE_MAX_BYTES || !Number.isFinite(notBeforeMs) || !(st.mtimeMs >= notBeforeMs)) return null;
        return validBrowserDiagnostic(JSON.parse(fs.readFileSync(file, 'utf8')), { release, runnerAttempt });
    } catch { return null; }
}

/**
 * One readback's family states from its own evidence line (already parsed), bound to exactly what was asked and agreeing with
 * the exit status, or null.
 */
function readbackFamilyStates(o, status, ask) {
    const verdict = VERDICT_BY_STATUS[status];
    if (!verdict || !plain(o) || o.gate !== GATE || o.verdict !== verdict || o.release_sha !== ask.release || o.journey_id !== ask.journeyId
        || o.traffic_type !== 'canary' || !sameList(o.stages_declared, ask.stages) || !sameList(o.attempts_declared, ask.attemptIds)) return null;
    if (!Array.isArray(o.observed_families) || !o.observed_families.every((f) => typeof f === 'string')) return null;
    if (!Array.isArray(o.stage_reasons) || !o.stage_reasons.every((r) => typeof r === 'string')) return null;
    const observed = new Set(o.observed_families);
    const declared = o.stages_declared.includes('share_feedback');
    const stage = verdict === 'QUALIFIED' && declared ? 'matched'
        : declared && o.stage_reasons.some((r) => r.startsWith('share_feedback:')) ? 'unmet' : 'unknown';
    return { stage, families: Object.fromEntries(FAMILIES.map((f) => [f, observed.has(f) ? 'family-present' : 'unobserved'])) };
}

const READBACK_STAGES = Object.freeze(['matched', 'unmet', 'unknown']);
const FAMILY_STATES = Object.freeze(['family-present', 'unobserved']);
function validReadbackLeg(v) {
    if (v === 'not-read') return 'not-read';
    if (!exactKeys(v, ['stage', 'families']) || !READBACK_STAGES.includes(v.stage) || !exactKeys(v.families, FAMILIES)
        || !FAMILIES.every((f) => FAMILY_STATES.includes(v.families[f]))) return null;
    return { stage: v.stage, families: Object.fromEntries(FAMILIES.map((f) => [f, v.families[f]])) };
}

/**
 * The printed object: `{ attempted, blindBeaconsRun, legs: { leg: { browser, readback } } }`. `browser` null -> every leg's browser
 * side is `not-written`. `readback` must name every leg once; anything else -> null (nothing printed).
 */
function telemetryDiagnostic(browser, readback) {
    if (!exactKeys(readback, LEGS)) return null;
    const legs = {};
    for (const leg of LEGS) {
        const r = validReadbackLeg(readback[leg]);
        if (r === null) return null;
        legs[leg] = { browser: browser ? browser.legs[leg] : 'not-written', readback: r };
    }
    return { attempted: 'unknown', blindBeaconsRun: browser ? browser.blindBeaconsRun : 'not-written', legs };
}

module.exports = {
    COUNT_CAP, FAMILIES, FEEDBACK_KEYS, FILE_NAME, LEGS, LINE_PREFIX,
    readBrowserDiagnostic, readbackFamilyStates, telemetryDiagnostic, validBrowserDiagnostic,
};
