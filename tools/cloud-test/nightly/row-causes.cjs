"use strict";
/**
 * Nightly 51804393186: three rows failed or held and their published disposition named no cause. J1's `probe saves isolated`, and J3.b's
 * `no repeat comparison is shown or stored without a target` and `Focus coaching helps cover the chosen points`. Each entry below is
 * one reviewed row: its exact suite, receipt step and published id, a reader of its own named fields, and the complete list of codes it may
 * publish. Nothing is derived from a source file or from the value's shape: a value outside its list becomes `code-unlisted`
 * (fail-codes.cjs) and is never copied. Counts are whole numbers from 0 to 8, or `9+`, under a fixed field name; any other value publishes
 * `<field>:invalid`. Never changes a verdict.
 */
const COUNTS = Object.freeze(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9+', 'invalid']);
const countCodes = (fields) => fields.flatMap((f) => COUNTS.map((n) => `${f}:${n}`));
/** One bounded count, or nothing when the writer did not record that field. */
const count = (e, field) => !Object.hasOwn(e, field) ? [] : [`${field}:${!Number.isSafeInteger(e[field]) || e[field] < 0 ? 'invalid' : e[field] > 8 ? '9+' : e[field]}`];
/** A field whose value must be one of `allowed`: `<name>:<value>`, else a value no list holds, which is published as `code-unlisted`. */
const word = (e, field, name, allowed) => !Object.hasOwn(e, field) || e[field] === null ? [] : [allowed.includes(e[field]) ? `${name}:${e[field]}` : ''];

/** rwtHarnessParity.ts probeSaveIsolationRow and its two callers in the J1 journey: the row's whole detail sentence, never a part of it. */
const ISOLATION_CAUSES = Object.freeze({
    'the designed take save expectations are invalid': 'expectations-invalid',
    'a captured take of the journey is unknown, so isolation cannot be judged': 'captured-take-unknown',
    'a session was saved that no Start press began (a stray save)': 'stray-save',
    'the journey started more takes than designed': 'more-takes-than-designed',
    'fewer takes or recording leases than designed, so isolation cannot be judged': 'fewer-takes-than-designed',
    'the completed-session read failed': 'session-read-failed',
    'a completed session has no recorded lease, so its take cannot be established': 'session-without-lease',
    'a completed session was created under a lease no take of the journey acquired': 'session-under-foreign-lease',
    'a take saved more than one session (a double save)': 'double-save',
    'a no-save recording probe created a completed session': 'probe-saved-a-session',
    "a take's recording saved no completed session": 'take-saved-nothing',
    "a captured take's session is not the session of that take's own recording": 'captured-session-not-its-take',
    'a no-save recording probe observed a save': 'probe-observed-a-save',
    'a take has no saved session observed in its own interval': 'save-not-observed-in-interval',
    'a take has more than one saved session observed in its interval': 'two-saves-observed-in-interval',
    "a take's observed save is not the session of its own recording": 'observed-save-not-its-take',
    'no server read is available in this run': 'server-read-unavailable',
    "J1.c's short Stop was not exercised, so whether its take may save is unknown": 'short-stop-not-exercised',
});
const ISOLATION_COUNTS = Object.freeze(['designedTakes', 'takes', 'leases', 'missingBindings', 'ambiguousBindings', 'straySaves', 'capturedTakes',
    'completedSessions', 'foreign', 'disagree']);

/** repeatMetricWording.ts noComparisonVerdict (its PASS reason is not a cause) and the journey's own failed observation. */
const NO_COMPARISON_REASONS = Object.freeze(['no_target_unverified', 'press_not_unlinked', 'server_read_failed', 'attempt_stored', 'panel_not_settled', 'comparison_shown']);
const LINKAGES = Object.freeze(['linked', 'unlinked', 'unverified']);
const PANELS = Object.freeze(['eligible', 'not_settled', 'error', 'insufficient', 'ineligible', 'not_read']);
const NO_COMPARISON_COUNTS = Object.freeze(['boundToRepeat', 'onSource', 'attemptLines']);
const OBSERVATION_FAILED = /^the no-comparison observation failed \([A-Za-z]{1,45}\)$/;

/** rwtCoachingJudge.ts: why the advice could not be judged, else which part did not pass and, for a phrase, its grounding reason. */
const JUDGE_HOLDS = Object.freeze(['rail_evidence_missing', 'rail_status_unsettled', 'no_phrases', 'open_point_without_rubric', 'scores_unavailable',
    'meaning_scorer_cancelled', 'meaning_worker_not_found', 'meaning_model_error', 'meaning_model_timeout', 'meaning_question_failed', 'meaning_scorer_error',
    'meaning_scorer_timeout', 'judge_browser_unavailable', 'judge_step_timeout']);
const PART_VERDICTS = Object.freeze(['FAIL', 'HOLD']);
const GROUNDING = Object.freeze(['not_about_this_speech', 'transcript_unavailable', 'contradicted_by_transcript', 'unsupported_detail']);
const JUDGED_PARTS = Object.freeze([['openPointVerdict', 'open-point'], ['omissionVerdict', 'omission'], ['groundingWell', 'well'], ['groundingNext', 'next']]);
/** A judged part that passed names nothing. */
const part = (e, field, name) => (e[field] === 'PASS' ? [] : word(e, field, name, PART_VERDICTS));
const grounding = (e, field, name) => (e[field] === 'PASS' ? [] : word(e, `${field}Reason`, `${name}-grounding`, GROUNDING));
const judged = (e, detail) => {
    if (typeof e.reason === 'string') return [e.reason];
    const parts = [...JUDGED_PARTS.flatMap(([field, name]) => part(e, field, name)), ...grounding(e, 'groundingWell', 'well'), ...grounding(e, 'groundingNext', 'next')];
    return parts.length ? parts : detail === 'no coaching answer' ? ['no-coaching-answer'] : [];
};

const list = (...codes) => Object.freeze(new Set(codes.flat()));
/** `read(evidence, detail)` gives raw values; fail-codes.cjs keeps only those in `vocabulary` and re-checks them, with the suite, at publication. */
const ROW_CAUSES = Object.freeze([
    { suites: new Set(['open-mic-first-session']), step: 'probe saves isolated', id: 'probe-saves-isolated',
        read: (e, detail) => [(typeof detail === 'string' && Object.hasOwn(ISOLATION_CAUSES, detail) && ISOLATION_CAUSES[detail]) || '', ...ISOLATION_COUNTS.flatMap((f) => count(e, f))],
        vocabulary: list(Object.values(ISOLATION_CAUSES), countCodes(ISOLATION_COUNTS)) },
    { suites: new Set(['focus-points-partial']), step: 'no repeat comparison is shown or stored without a target', id: 'no-comparison-without-a-target',
        read: (e, detail) => [typeof e.reason === 'string' ? e.reason : OBSERVATION_FAILED.test(String(detail ?? '')) ? 'observation-failed' : '',
            ...word(e, 'linkage', 'linkage', LINKAGES), ...word(e, 'panelState', 'panel', PANELS), ...NO_COMPARISON_COUNTS.flatMap((f) => (e[f] === null ? [] : count(e, f)))],
        vocabulary: list(NO_COMPARISON_REASONS, 'observation-failed', LINKAGES.map((v) => `linkage:${v}`), PANELS.map((v) => `panel:${v}`), countCodes(NO_COMPARISON_COUNTS)) },
    { suites: new Set(['focus-points-partial']), step: 'Focus coaching helps cover the chosen points', id: 'focus-coaching-helps-cover-the-chosen-points',
        read: judged,
        vocabulary: list(JUDGE_HOLDS, 'no-coaching-answer', JUDGED_PARTS.flatMap(([, name]) => PART_VERDICTS.map((v) => `${name}:${v}`)),
            ['well', 'next'].flatMap((p) => GROUNDING.map((g) => `${p}-grounding:${g}`))) },
]);
module.exports = { ISOLATION_CAUSES, ISOLATION_COUNTS, NO_COMPARISON_REASONS, LINKAGES, PANELS, JUDGE_HOLDS, GROUNDING, ROW_CAUSES };
