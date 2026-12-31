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

/**
 * Nightly 51863138126: J5.c's `next take saves only itself` failed and named no cause. rwtRecoveryCapture.ts recoveryFenceRow and the
 * oracle behind it (rwtRecoveryFence1593.ts): the row's whole detail sentence, never a part of it, and its own closed states.
 */
const FENCE_CAUSES = Object.freeze({
    'an account read observed a duplicate session identity': 'an-account-read-observed-a-duplicate-session-identity',
    'a required capture point was not reached': 'a-required-capture-point-was-not-reached',
    "the next take's creation was not answered before its rows were read": 'the-next-take-creation-was-not-answered-before-its-rows-were-read',
    "the next take's recording lease is gone, but the server never confirmed releasing it": 'the-next-take-recording-lease-is-gone-but-the-server-never-confirmed-releasing-it',
    "a take's creation contradicted itself (creation_owner_mismatch)": 'a-take-creation-contradicted-itself-creation-owner-mismatch',
    "a take's creation contradicted itself (creation_lease_mismatch)": 'a-take-creation-contradicted-itself-creation-lease-mismatch',
    "a take's creation contradicted itself (one_session_two_leases)": 'a-take-creation-contradicted-itself-one-session-two-leases',
    'missing snapshot binding': 'missing-snapshot-binding',
    'snapshot run/owner mismatch': 'snapshot-run-owner-mismatch',
    'rows unavailable or incomplete': 'rows-unavailable-or-incomplete',
    'unreadable row identity': 'unreadable-row-identity',
    'row owner mismatch': 'row-owner-mismatch',
    'duplicate row identity': 'duplicate-row-identity',
    'required session field unselected or unreadable': 'required-session-field-unselected-or-unreadable',
    'session status unreadable': 'session-status-unreadable',
    'unknown session status cannot establish a closed row': 'unknown-session-status-cannot-establish-a-closed-row',
    'authority read unavailable': 'authority-read-unavailable',
    'authority identity unreadable': 'authority-identity-unreadable',
    'authority owner mismatch': 'authority-owner-mismatch',
    'bound session row missing': 'bound-session-row-missing',
    'recording binding unavailable': 'recording-binding-unavailable',
    'recording observation unavailable': 'recording-observation-unavailable',
    'bound take was not observed recording': 'bound-take-was-not-observed-recording',
    'recording row/status/lease mismatch': 'recording-row-status-lease-mismatch',
    'recording take is fenced': 'recording-take-is-fenced',
    'recording authority mismatch': 'recording-authority-mismatch',
    'new take identity/count mismatch or reused session': 'new-take-identity-count-mismatch-or-reused-session',
    'run/owner binding unavailable': 'run-owner-binding-unavailable',
    'successor reused abandoned/baseline identity or lease': 'successor-reused-abandoned-baseline-identity-or-lease',
    'unknown active row during recording': 'unknown-active-row-during-recording',
    'saved page binding unavailable': 'saved-page-binding-unavailable',
    'saved page binding mismatch': 'saved-page-binding-mismatch',
    'successor completion/lease mismatch': 'successor-completion-lease-mismatch',
    'successor was displaced before save': 'successor-was-displaced-before-save',
    'recording authority remains after save': 'recording-authority-remains-after-save',
    'abandoned lease binding changed': 'abandoned-lease-binding-changed',
    'active abandoned row lacks unchanged permanent displaced fence': 'active-abandoned-row-lacks-unchanged-permanent-displaced-fence',
    'abandoned status unknown or reopened': 'abandoned-status-unknown-or-reopened',
    'unproven active row after save': 'unproven-active-row-after-save',
});
const BINDINGS = Object.freeze(['observed', 'unavailable', 'contradiction']);
/** A yes/no field: `<name>:yes`, `<name>:no`; anything else but absent or null is published as `code-unlisted`. */
const flag = (e, field, name) => !Object.hasOwn(e, field) || e[field] === null ? [] : [e[field] === true ? `${name}:yes` : e[field] === false ? `${name}:no` : ''];
const FENCE_FLAGS = Object.freeze([['successorCreated', 'next-take-created-before-read'], ['successorReleased', 'next-take-released'], ['duplicateObserved', 'duplicate-observed']]);

/** The same run: J3.b's `Practice again keeps the saved target` failed with its reason unpublished. rwtFocusSameTarget.ts, and the journey's own `no-source`. */
const SAME_TARGET_REASONS = Object.freeze(['no-source', 'source-unread', 'saved-take-missing', 'source-set-missing', 'saved-results-invalid', 'no-distinct-repeat',
    'not-observed', 'invented-target', 'no-target-unsettled', 'saved-target-mismatch', 'saved-target-unavailable', 'saved-target-lost', 'saved-target-not-shown', 'source-after-unread',
    'saved-results-changed', 'repeat-set-unread', 'set-changed', 'review-unsettled', 'device-check-unread', 'not-checked-on-device', 'cue-unread', 'cue-stored',
    'cue-mismatch', 'invented-step', 'no-step-shown', 'cue-unlabelled']);
const SHOWN_TARGETS = Object.freeze(['ready', 'pending', 'unavailable', 'absent', 'not-observed']);
const SAME_TARGET_FLAGS = Object.freeze([['savedAction', 'saved-point'], ['targetMatches', 'target-matches'], ['resultsKept', 'results-kept'], ['sameSet', 'same-set'],
    ['reviewStep', 'review-step'], ['checkedOnDevice', 'checked-on-device'], ['cueShown', 'cue-shown'], ['cueMatches', 'cue-matches']]);
const flagCodes = (flags) => flags.flatMap(([, name]) => [`${name}:yes`, `${name}:no`]);

/** repeatMetricWording.ts noComparisonVerdict (its PASS reason is not a cause) and the journey's own failed observation. */
const NO_COMPARISON_REASONS = Object.freeze(['no_target_unverified', 'press_not_unlinked', 'server_read_failed', 'attempt_stored', 'panel_not_settled', 'comparison_shown',
    'press_not_linked', 'target_attempt_not_bound_once', 'linked_without_comparable_take', 'delivery_attempt_not_bound_once']);
/** repeatMetricWording.ts shortTakeVerdict: J3.a's take of a few seconds, which can never be compared. */
const SHORT_TAKE_REASONS = Object.freeze(['short_take_not_saved', 'short_take_comparison_stored', 'short_take_comparison_shown', 'short_take_panel_not_settled', 'short_take_evaluation_unread', 'short_take_eligible', 'short_take_not_too_short', 'server_read_failed']);
const EVALUATIONS = Object.freeze(['observed', 'absent', 'unread', 'contradictory']);
const LINKAGES = Object.freeze(['linked', 'unlinked', 'unverified']);
const PANELS = Object.freeze(['eligible', 'not_settled', 'error', 'insufficient', 'ineligible', 'not_read']);
const NO_COMPARISON_COUNTS = Object.freeze(['boundToRepeat', 'onSource', 'attemptLines']);
const OBSERVATION_FAILED = /^the no-comparison observation failed \([A-Za-z]{1,45}\)$/;

/** rwtCoachingJudge.ts: why the advice could not be judged, else which part did not pass and, for a phrase, its grounding reason. */
const JUDGE_HOLDS = Object.freeze(['rail_evidence_missing', 'rail_status_unsettled', 'no_phrases', 'open_point_without_rubric', 'scores_unavailable',
    'meaning_scorer_cancelled', 'meaning_worker_not_found', 'meaning_model_error', 'meaning_model_timeout', 'meaning_question_failed', 'meaning_scorer_error',
    'meaning_scorer_timeout', 'judge_browser_unavailable', 'judge_step_timeout']);
const PART_VERDICTS = Object.freeze(['FAIL', 'HOLD']);
const GROUNDING = Object.freeze(['not_about_this_speech', 'transcript_unavailable', 'contradicted_by_transcript', 'thin_link_to_speech', 'unsupported_detail']);
const JUDGED_PARTS = Object.freeze([['openPointVerdict', 'open-point'], ['omissionVerdict', 'omission'], ['groundingWell', 'well'], ['groundingNext', 'next']]);
/** A judged part that passed names nothing. */
const part = (e, field, name) => (e[field] === 'PASS' ? [] : word(e, field, name, PART_VERDICTS));
const grounding = (e, field, name) => (e[field] === 'PASS' ? [] : word(e, `${field}Reason`, `${name}-grounding`, GROUNDING));
const judged = (e, detail) => {
    if (typeof e.reason === 'string') return [e.reason];
    const parts = [...JUDGED_PARTS.flatMap(([field, name]) => part(e, field, name)), ...grounding(e, 'groundingWell', 'well'),
        ...(e.groundingWellReason === 'unsupported_detail' ? count(e, 'unsupportedDetailWords') : []),
        ...(e.groundingWellReason === 'thin_link_to_speech' ? count(e, 'spokenWordsWell') : []), ...grounding(e, 'groundingNext', 'next')];
    return parts.length ? parts : detail === 'no coaching answer' ? ['no-coaching-answer'] : [];
};

const list = (...codes) => Object.freeze(new Set(codes.flat()));
/** `read(evidence, detail)` gives raw values; fail-codes.cjs keeps only those in `vocabulary` and re-checks them, with the suite, at publication. */
const ROW_CAUSES = Object.freeze([
    { suites: new Set(['open-mic-first-session']), step: 'probe saves isolated', id: 'probe-saves-isolated',
        read: (e, detail) => [(typeof detail === 'string' && Object.hasOwn(ISOLATION_CAUSES, detail) && ISOLATION_CAUSES[detail]) || '', ...ISOLATION_COUNTS.flatMap((f) => count(e, f))],
        vocabulary: list(Object.values(ISOLATION_CAUSES), countCodes(ISOLATION_COUNTS)) },
    { suites: new Set(['focus-points-session', 'focus-points-partial']), step: 'no repeat comparison is shown or stored without a target', id: 'no-comparison-without-a-target',
        read: (e, detail) => [typeof e.reason === 'string' ? e.reason : OBSERVATION_FAILED.test(String(detail ?? '')) ? 'observation-failed' : '',
            ...word(e, 'linkage', 'linkage', LINKAGES), ...word(e, 'panelState', 'panel', PANELS), ...NO_COMPARISON_COUNTS.flatMap((f) => (e[f] === null ? [] : count(e, f))),
            ...flag(e, 'sameAttempt', 'same-attempt')],
        vocabulary: list(NO_COMPARISON_REASONS, 'observation-failed', LINKAGES.map((v) => `linkage:${v}`), PANELS.map((v) => `panel:${v}`), countCodes(NO_COMPARISON_COUNTS), 'same-attempt:yes', 'same-attempt:no') },
    { suites: new Set(['focus-points-session']), step: 'a take too short to compare stores no comparison', id: 'short-take-stores-no-comparison',
        read: (e) => [typeof e.reason === 'string' ? e.reason : '', ...word(e, 'evaluation', 'evaluation', EVALUATIONS), ...word(e, 'panelState', 'panel', PANELS), ...['targets', 'attempts', 'attemptLines'].flatMap((f) => (e[f] === null ? [] : count(e, f)))],
        vocabulary: list(SHORT_TAKE_REASONS, EVALUATIONS.map((v) => `evaluation:${v}`), PANELS.map((v) => `panel:${v}`), countCodes(['targets', 'attempts', 'attemptLines'])) },
    { suites: new Set(['focus-points-session', 'focus-points-partial']), step: 'Practice again keeps the saved target', id: 'practice-again-keeps-the-saved-target',
        read: (e) => [typeof e.reason === 'string' ? e.reason : '', ...word(e, 'shown', 'shown', SHOWN_TARGETS), ...SAME_TARGET_FLAGS.flatMap(([f, name]) => flag(e, f, name))],
        vocabulary: list(SAME_TARGET_REASONS, SHOWN_TARGETS.map((v) => `shown:${v}`), flagCodes(SAME_TARGET_FLAGS)) },
    { suites: new Set(['abandon-and-two-tabs-navigate-away', 'abandon-and-two-tabs-close-tab']), step: 'next take saves only itself', id: 'next-take-saves-only-itself',
        read: (e, detail) => [(typeof detail === 'string' && Object.hasOwn(FENCE_CAUSES, detail) && FENCE_CAUSES[detail]) || '', ...word(e, 'bindingA', 'left-take', BINDINGS),
            ...word(e, 'bindingB', 'next-take', BINDINGS), ...FENCE_FLAGS.flatMap(([f, name]) => flag(e, f, name))],
        vocabulary: list(Object.values(FENCE_CAUSES), ['left-take', 'next-take'].flatMap((n) => BINDINGS.map((v) => `${n}:${v}`)), flagCodes(FENCE_FLAGS)) },
    { suites: new Set(['focus-points-partial']), step: 'Focus coaching helps cover the chosen points', id: 'focus-coaching-helps-cover-the-chosen-points',
        read: judged,
        vocabulary: list(JUDGE_HOLDS, 'no-coaching-answer', JUDGED_PARTS.flatMap(([, name]) => PART_VERDICTS.map((v) => `${name}:${v}`)),
            ['well', 'next'].flatMap((p) => GROUNDING.map((g) => `${p}-grounding:${g}`)), countCodes(['unsupportedDetailWords', 'spokenWordsWell'])) },
]);
module.exports = { FENCE_CAUSES, SAME_TARGET_REASONS, SHOWN_TARGETS, ISOLATION_CAUSES, ISOLATION_COUNTS, NO_COMPARISON_REASONS, SHORT_TAKE_REASONS, EVALUATIONS, LINKAGES, PANELS, JUDGE_HOLDS, GROUNDING, ROW_CAUSES };
