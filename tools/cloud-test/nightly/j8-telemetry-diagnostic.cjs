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
 *   An unobserved family names where the line's `missing_family_scope` saw it (`unobserved-other-journey-same-boot`,
 *   `unobserved-other-boot`, `unobserved-unclassified`, `unobserved-not-seen`), or plain `unobserved` when the line carries no valid
 *   scope. The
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
    // #2262 review item 5: `lastSend2xxAt` (test-clock ms or null) is optional, for files written before it; never printed itself.
    const timed = plain(file) && Object.hasOwn(file, 'lastSend2xxAt');
    if (!exactKeys(file, ['suite', 'release', 'runnerAttempt', 'attempted', 'blindBeaconsRun', 'legs', ...(timed ? ['lastSend2xxAt'] : [])])) return null;
    if (timed && file.lastSend2xxAt !== null && !(Number.isSafeInteger(file.lastSend2xxAt) && file.lastSend2xxAt > 0)) return null;
    if (file.suite !== SUITE || file.release !== release || typeof runnerAttempt !== 'string' || file.runnerAttempt !== runnerAttempt) return null;
    if (file.attempted !== 'unknown' || !count(file.blindBeaconsRun) || !exactKeys(file.legs, LEGS)) return null;
    const legs = {};
    for (const leg of LEGS) { const l = browserLeg(file.legs[leg]); if (l === null) return null; legs[leg] = l; }
    return { attempted: 'unknown', blindBeaconsRun: file.blindBeaconsRun, legs, ...(timed ? { lastSend2xxAt: file.lastSend2xxAt } : {}) };
}

// #2262 review item 5: seconds from the last 2xx analytics send to the start of the analytics query, as a closed bucket only.
const SEND_TO_FIRST_READBACK_QUERY = Object.freeze(['under-30s', '30-60s', '60-120s', '120-300s', '300s-plus', 'unknown']);
function sendToFirstReadbackQueryBucket(lastSend, firstReadbackQueryAt) {
    if (!Number.isSafeInteger(lastSend) || !Number.isSafeInteger(firstReadbackQueryAt) || firstReadbackQueryAt < lastSend) return 'unknown';
    const s = (firstReadbackQueryAt - lastSend) / 1000;
    return s < 30 ? 'under-30s' : s < 60 ? '30-60s' : s < 120 ? '60-120s' : s < 300 ? '120-300s' : '300s-plus';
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
    const scope = missingScope(o, observed);
    return { stage, families: Object.fromEntries(FAMILIES.map((f) => [f, observed.has(f) ? 'family-present'
        : scope && Object.hasOwn(scope, f) ? `unobserved-${scope[f]}` : 'unobserved'])) };
}

/**
 * Sam's J8 read-back GO (2026-12-22): the line's optional `missing_family_scope` (scripts/lib/readbackMissingFamilyScope.ts), where
 * each missing family appeared among the rows the readback already fetched. Kept only when it is a plain object of closed labels,
 * every key a family the line also names in `missing` and none it observed; anything else drops the whole scope (plain
 * `unobserved`). Diagnostic only, like everything here.
 */
const MISSING_SCOPES = Object.freeze(['other-journey-same-boot', 'other-boot', 'unclassified', 'not-seen']);
function missingScope(o, observed) {
    if (!Object.hasOwn(o, 'missing_family_scope')) return null;
    const s = o.missing_family_scope;
    if (!plain(s) || !Array.isArray(o.missing) || !o.missing.every((f) => typeof f === 'string')) return null;
    const missing = new Set(o.missing);
    for (const [f, v] of Object.entries(s)) if (!missing.has(f) || observed.has(f) || !MISSING_SCOPES.includes(v)) return null;
    return s;
}

const READBACK_STAGES = Object.freeze(['matched', 'unmet', 'unknown']);
const FAMILY_STATES = Object.freeze(['family-present', 'unobserved', ...MISSING_SCOPES.map((v) => `unobserved-${v}`)]);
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
function telemetryDiagnostic(browser, readback, timing) {
    if (!exactKeys(readback, LEGS)) return null;
    const legs = {};
    for (const leg of LEGS) {
        const r = validReadbackLeg(readback[leg]);
        if (r === null) return null;
        legs[leg] = { browser: browser ? browser.legs[leg] : 'not-written', readback: r };
    }
    const out = { attempted: 'unknown', blindBeaconsRun: browser ? browser.blindBeaconsRun : 'not-written', legs };
    // Only when the runner passes its query start: the bucket, never either timestamp.
    if (timing && Object.hasOwn(timing, 'firstReadbackQueryAt')) out.sendToFirstReadbackQuery = sendToFirstReadbackQueryBucket(browser?.lastSend2xxAt ?? null, timing.firstReadbackQueryAt);
    return out;
}

// Optional diagnostics are copied only after strict whole-object and exact binding validation.
function projectTelemetryEnvelope(payload, expected) {
    if (!expected || !exactKeys(payload, ['runId', 'attempt', 'release', 'diagnostic'])
        || typeof expected.runId !== 'string' || !/^[1-9]\d{0,15}$/.test(expected.runId)
        || expected.attempt !== 1 || !/^[a-f0-9]{40}$/.test(expected.release)
        || payload.runId !== expected.runId || payload.attempt !== expected.attempt || payload.release !== expected.release) return null;
    const d = payload.diagnostic;
    // #2262 review item 5: `sendToFirstReadbackQuery` is optional and, when present, one word of the closed bucket set.
    const timed = plain(d) && Object.hasOwn(d, 'sendToFirstReadbackQuery');
    if (timed && !SEND_TO_FIRST_READBACK_QUERY.includes(d.sendToFirstReadbackQuery)) return null;
    if (!exactKeys(d, ['attempted', 'blindBeaconsRun', 'legs', ...(timed ? ['sendToFirstReadbackQuery'] : [])]) || d.attempted !== 'unknown'
        || (d.blindBeaconsRun !== 'not-written' && !count(d.blindBeaconsRun)) || !exactKeys(d.legs, LEGS)) return null;
    const legs = {};
    for (const leg of LEGS) {
        const row = d.legs[leg];
        if (!exactKeys(row, ['browser', 'readback'])) return null;
        const browser = row.browser === 'not-written' ? 'not-written' : browserLeg(row.browser);
        const readback = validReadbackLeg(row.readback);
        if (browser === null || readback === null
            || ((browser === 'not-written') !== (d.blindBeaconsRun === 'not-written'))) return null;
        legs[leg] = { browser, readback };
    }
    return { runId: expected.runId, attempt: expected.attempt, release: expected.release,
        diagnostic: { attempted: 'unknown', blindBeaconsRun: d.blindBeaconsRun, legs, ...(timed ? { sendToFirstReadbackQuery: d.sendToFirstReadbackQuery } : {}) } };
}

function parseTelemetryLine(stdout, expected) {
    const lines = stdout.split(/\r?\n/).filter(line => line.startsWith(LINE_PREFIX));
    if (lines.length !== 1 || Buffer.byteLength(lines[0]) > FILE_MAX_BYTES) return null;
    try { return projectTelemetryEnvelope(JSON.parse(lines[0].slice(LINE_PREFIX.length)), expected); }
    catch { return null; }
}
module.exports = {
    parseTelemetryLine, projectTelemetryEnvelope,
    COUNT_CAP, FAMILIES, FEEDBACK_KEYS, FILE_NAME, LEGS, LINE_PREFIX, SEND_TO_FIRST_READBACK_QUERY, sendToFirstReadbackQueryBucket,
    readBrowserDiagnostic, readbackFamilyStates, telemetryDiagnostic, validBrowserDiagnostic,
};
