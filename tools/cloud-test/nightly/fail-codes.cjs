"use strict";
/**
 * Run 51690450753: the kept dispositions named the failing rows by id only, so a FAIL could not say which predicate failed. These
 * are the fixed, content-free codes those rows already compute, carried for FAIL and HOLD only. Each code is a literal its
 * producer writes (tests/live/helpers/rwtDownloadBar.ts, rwtProgressOverview.ts, rwtSignOutRecorder.ts, modelReuseWitness.ts,
 * rwtFocusCoachingIntegrity.ts, rwtShownNext.ts, rwtRepeatOrigin.ts, rwtJourney.ts, oracles/payment-wall.cjs); a test pins every list to those
 * sources. Any other value becomes `code-unlisted` and is never copied. Never changes a verdict.
 */
const UNLISTED = 'code-unlisted';
const FAMILY_FAIL = ['complete-before-bytes', 'ahead-of-bytes', 'bar-went-back', 'complete-before-stored', 'bar-gone-before-complete', 'no-bar',
    'weights-downloaded-again'];
const FAMILY_HOLD = ['bar-not-sampled', 'cache-unchecked', 'not-cold', 'terminal-not-seen', 'transfer-unfinished', 'delivery-unproven'];
/** Beside an ahead bar: how far in points, which reading showed it, and whether the browser's network count or its times were late. */
const FAMILY_CAUSE = ['ahead-15-25', 'ahead-25-50', 'ahead-over-50', 'ahead-by-status', 'network-count-late', 'bytes-timed-on-arrival'];
const AHEAD_BY = ['speech-ahead-by-indicator', 'speech-ahead-by-indicator-fill', 'speech-ahead-by-mic', 'meaning-ahead-by-meaning', 'meaning-ahead-by-meaning-fill'];
const WITNESS_FAULTS = ['not-started', 'worker-not-watched', 'unwatched-target', 'record-lost', 'another-page-open', 'service-worker-opened',
    'record-not-live', 'cache-mode-not-set', 'model-request-not-recorded', 'worker-requests-not-covered', 'playwright-saw-no-model-request'];
const DOWNLOAD_BAR_CODES = Object.freeze(new Set([
    ...['speech', 'meaning'].flatMap((f) => [...FAMILY_FAIL, ...FAMILY_HOLD, ...FAMILY_CAUSE].map((c) => `${f}-${c}`)), ...AHEAD_BY,
    'size-text-shown', 'open-mic-meaning-shown', 'focus-ready-before-both', 'start-cache-unchecked', 'start-not-seen', 'recorder-lost', 'witness-blind',
    'recorder-not-started', 'speech-cache-identity-unknown', 'bar-reading-time-unproven', ...WITNESS_FAULTS,
]));
const PROGRESS_REASONS = ['card_value_missing', 'card_value_not_saved', 'card_value_unreadable', 'cards_not_default', 'custom_not_chosen',
    'custom_not_shown', 'focus_choice_ignored', 'focus_control_missing', 'focus_menu_cards_not_named', 'focus_menu_checked', 'focus_menu_options',
    'focus_not_default', 'focus_not_kept', 'header_count_missing', 'header_count_not_saved', 'header_count_unreadable', 'latest_focus_not_shown_focus',
    'latest_missing', 'latest_product_not_saved', 'measured_card_empty', 'reset_not_default', 'unmeasured_card_numbered',
    'card_values_unread', 'controls_not_run', 'focus_not_chosen', 'newest_product_unknown', 'newest_product_unread', 'overview_unread',
    'saved_rates_unread', 'saved_takes_unread',
    ...['focus_menu', 'choose_custom', 'stat_cards', 'analysis_tools', 'reset_to_default'].map((s) => `control_${s}`),
    ...['stat_cards', 'analysis_tools'].map((n) => `${n}_picker_empty`)];
const SIGNOUT_REASONS = ['unobservable', 'read-after-signout', 'late-data-after-signout', 'late-close-answer-unverified'];
const J1D_REASONS = Object.freeze(new Set([...PROGRESS_REASONS, ...SIGNOUT_REASONS]));

const { SHORT_STOP_CODES } = require('./oracles/payment-wall.cjs');
/** modelReuseWitness.ts: the switch row's codes, per family, the runtime, the products and the witness faults. */
const REUSE_CODES = Object.freeze(new Set([
    ...['speech', 'meaning'].flatMap((f) => ['model-downloaded-again', 'transfer-not-finished', 'still-loading-at-switch', 'first-load-not-witnessed'].map((c) => `${f}-${c}`)),
    'runtime-downloaded-again', 'runtime-transfer-not-finished', 'runtime-still-loading-at-switch', 'unknown-model-requested',
    'unknown-model-still-loading-at-switch', 'off-site-model-requested', 'open-mic-not-reopened', 'focus-points-not-reopened',
    'switched-product-not-ready', 'not-listening', ...WITNESS_FAULTS,
    // Nightly 51690450753: a normal-mode HTTP cache the cacheable repeat did not show on, and a runtime repeat under it.
    'http-cache-not-proven', 'runtime-again-cache-mode-unread',
    // Review, 25 Dec: a repeat whose status is not its own (an id sent more than once) and whose bytes prove nothing.
    'speech-status-ambiguous', 'meaning-status-ambiguous', 'runtime-status-ambiguous',
]));
/** rwtFocusCoachingIntegrity.ts: `Focus coaching length`'s own integrity reasons (the 8 to 10 word band is advisory, never a code). */
const INTEGRITY_REASONS = Object.freeze(new Set(['saved_pair_missing', 'over_server_ceiling', 'visible_missing', 'expected_unread',
    'visible_truncated', 'visible_differs', 'clip_unread', 'visible_clipped', 'served_whole']));
/** rwtShownNext.ts ShownNext kinds, and where What went well came from (rwtJourney.ts), for `Focus coaching visible = saved`. */
const SHOWN_NEXT = Object.freeze(['saved_action', 'no_measured_step', 'on_track', 'all_points_found', 'keywords_only', 'none', 'conflict']);
const WELL_FROM = Object.freeze(['coach', 'results']);
const VISIBLE_SAVED_CODES = Object.freeze(new Set([...SHOWN_NEXT.map((k) => `shownNext:${k}`), ...WELL_FROM.map((w) => `wellFrom:${w}`)]));
/** rwtRepeatOrigin.ts: why J1.d's reopened repeat page failed or held (nightly 51804393186: it held with no published reason). */
const REPEAT_REASONS = Object.freeze(new Set(['clarity_shown_as_progress', 'discourse_counted_as_filler', 'evidence_unread', 'no_repeat_shown',
    'no_stored_comparison', 'own_repeat_attempt_unread', 'own_repeat_not_comparable', 'own_repeat_not_compared', 'own_repeat_unobserved', 'repeat_attempt_unresolved', 'repeat_block_twice', 'repeat_original_differs', 'repeat_original_unknown', 'repeat_unread', 'repeat_without_saved_attempt', 'saved_attempt_unread', 'saved_repeat_block_missing',
    'signal_without_evidence', 'target_not_saved', 'tip_not_original']));
const J1D_SUITE = 'returning-signout-j1d';
/** rwtLatestScored.ts: why J1.d's score-after-a-short-take row failed or held (nightly 52581830652: it held with no published reason). */
const LATEST_SCORED_REASONS = Object.freeze(new Set(['not_signed_in_again', 'short_take_not_saved', 'no_earlier_score', 'card_unread', 'score_lost',
    'score_of_another_take', 'score_differs', 'no_reason_shown']));
/** rwtRepeatChange.ts: why J1.d's "What changed" row failed or held. */
const REPEAT_CHANGE_REASONS = Object.freeze(new Set(['compared_with_another_take', 'comparison_missing', 'comparison_shown_twice', 'comparison_unread', 'parts_wrong', 'repeat_not_linked', 'repeat_take_unread', 'score_without_evidence', 'score_wrong', 'scores_unread', 'take_not_scored']));
/** rwtJ1dJourney.ts publicPagesVerdict: why J1.d's last row failed or held after a completed sign-out. */
const PUBLIC_PAGE_REASONS = Object.freeze(new Set(['public_pages_unread', 'public_help_missing', 'public_help_no_sign_in', 'share_address_wrong', 'public_example_missing', 'public_price_missing', 'public_retired_plan_words',
    'signup_sent_invalid', 'signup_email_not_explained', 'signup_password_not_explained']));
/** rwtOracles.ts SwitchIsolationReason and rwtOneInstance.ts RefusalReason: nightly 52581830652 failed the first and held the second with no published reason. */
const SWITCH_REASONS = Object.freeze(new Set(['rail_not_pending_before', 'no_open_mic_take', 'stale_coaching', 'focus_take_not_saved', 'saved_as_other_product',
    'rail_incomplete', 'heard_point_not_detected', 'unheard_point_detected', 'open_mic_contradictory', 'open_mic_changed', 'open_mic_unread',
    'marker_not_heard_before', 'saving_state_wrong', 'expiry_unproven', 'plan_invalid']));
const REFUSAL_REASONS = Object.freeze(new Set(['no_answer_seen', 'request_failed', 'answer_body_unread', 'answer_body_late', 'admitted', 'enforcement_off',
    'answer_not_boolean', 'page_unread', 'refusal_screen_missing', 'app_shown', 'start_activity_unread', 'microphone_used', 'model_requested',
    'first_browser_unread', 'first_browser_stopped']));
/** rwtSessionImprovementShown.ts outOf100Verdict. */
const OUT_OF_100_REASONS = Object.freeze(new Set(['score_unread', 'score_of_another_take', 'score_block_wrong', 'score_never_settled', 'saved_score_unread', 'transcript_points_not_saved',
    'no_score', 'not_out_of_100', 'score_differs', 'breakdown_unread', 'breakdown_not_shown', 'breakdown_parts_wrong', 'breakdown_does_not_add_up']));
/** rwtAfterStop.ts afterStopVerdict. */
const AFTER_STOP_REASONS = Object.freeze(new Set(['after_stop_unread', 'estimate_shown', 'never_settled', 'no_draft_at_stop', 'draft_gone', 'no_finalizing_status', 'no_clock',
    'clock_went_back', 'clock_stood_still']));
const J6_SUITES = new Set(['one-instance-strict']);
const oneReason = (e) => (typeof e.reason === 'string' ? [e.reason] : []);
const FOCUS_SUITES = new Set(['focus-points-session', 'focus-points-partial']);
const csv = (v) => (typeof v === 'string' && v.length <= 2000 ? v.split(',').filter(Boolean) : []);
const { ROW_CAUSES } = require('./row-causes.cjs');
/** Each further row: its suites, its receipt step, its published id, how its codes are read, and their vocabulary. */
const MORE = Object.freeze([
    { suites: new Set(['open-mic-first-session', 'short-stop-own-account-j1c']), step: 'short-stop-no-save', id: 'short-stop-no-save', read: (e) => csv(e.codes), vocabulary: new Set(SHORT_STOP_CODES) },
    { suites: FOCUS_SUITES, step: 'switching products downloads no model again', id: 'switching-downloads-no-model-again', read: (e) => csv(e.codes), vocabulary: REUSE_CODES },
    { suites: FOCUS_SUITES, step: 'Focus coaching length', id: 'focus-coaching-length', read: (e) => (typeof e.reason === 'string' ? [e.reason] : []), vocabulary: INTEGRITY_REASONS },
    { suites: FOCUS_SUITES, step: 'Focus coaching visible = saved', id: 'focus-coaching-visible-saved',
        read: (e) => [...(typeof e.shownNext === 'string' ? [`shownNext:${e.shownNext}`] : []), ...(typeof e.wellFrom === 'string' ? [`wellFrom:${e.wellFrom}`] : [])],
        vocabulary: VISIBLE_SAVED_CODES },
    { suites: new Set([J1D_SUITE]), step: 'J1.d:repeat-page-shows-saved-target-no-clarity', id: 'repeat-page-shows-saved-target-no-clarity',
        read: (e) => (typeof e.reason === 'string' ? [e.reason] : []), vocabulary: REPEAT_REASONS },
    { suites: new Set([J1D_SUITE]), step: 'J1.d:progress-keeps-latest-score-after-short-take', id: 'progress-keeps-latest-score-after-short-take',
        read: (e) => (typeof e.reason === 'string' ? [e.reason] : []), vocabulary: LATEST_SCORED_REASONS },
    { suites: new Set([J1D_SUITE]), step: 'J1.d:repeat-shows-what-changed', id: 'repeat-shows-what-changed', read: oneReason, vocabulary: REPEAT_CHANGE_REASONS },
    { suites: new Set([J1D_SUITE]), step: 'J1.d:return-signed-out', id: 'return-signed-out', read: oneReason, vocabulary: PUBLIC_PAGE_REASONS },
    { suites: FOCUS_SUITES, step: 'take after switching products is clean', id: 'take-after-switching-products-is-clean', read: oneReason, vocabulary: SWITCH_REASONS },
    { suites: new Set(['open-mic-first-session']), step: 'after Stop the draft stays and the finalizing time runs', id: 'after-stop-draft-and-time', read: oneReason, vocabulary: AFTER_STOP_REASONS },
    { suites: new Set(['open-mic-first-session']), step: 'a coached take shows its score out of 100', id: 'coached-score-out-of-100', read: oneReason, vocabulary: OUT_OF_100_REASONS },
    { suites: J6_SUITES, step: 'another device is refused at the app boundary', id: 'other-device-refused', read: oneReason, vocabulary: REFUSAL_REASONS },
    { suites: J6_SUITES, step: 'Try again while the first browser records is still refused', id: 'try-again-still-refused', read: oneReason, vocabulary: REFUSAL_REASONS },
    ...ROW_CAUSES,
]);
const BAR_STEP = 'download bar shows only what has arrived, to 100%';
const BAR_SUITES = new Set(['open-mic-first-session', 'focus-points-session', 'focus-points-partial']);
const J1D_STEPS = new Set(['progress-header-counts-saved-takes', 'progress-default-focus', 'progress-controls-open', 'signout-no-unauthorized-read']
    .map((id) => `J1.d:${id}`));
/** The row ids (coaching-row-allowlist.cjs) that may publish codes, and each one's vocabulary. */
const CODE_IDS = Object.freeze(new Map([
    ['download-bar-truthful', DOWNLOAD_BAR_CODES],
    ...[...J1D_STEPS].map((s) => [s.slice('J1.d:'.length), J1D_REASONS]),
    ...MORE.map((m) => [m.id, m.vocabulary]),
]));
const MAX = 12;
/** The download bar's row names both models' causes too: how far ahead, on which readings, and the network count. */
const BAR_MAX = 24;

/** The codes of one FAIL or HOLD row from its single matching receipt row; null for any other suite, row or verdict. */
function observedFailCodes(row, raw, suite) {
    if (row?.verdict !== 'FAIL' && row?.verdict !== 'HOLD') return null;
    const bar = BAR_SUITES.has(suite) && row.step === BAR_STEP;
    const j1d = suite === J1D_SUITE && J1D_STEPS.has(row.step);
    const more = MORE.find((m) => m.suites.has(suite) && m.step === row.step);
    if (!bar && !j1d && !more) return null;
    const matches = (Array.isArray(raw) ? raw : []).filter((x) => x?.step === row.step);
    if (matches.length !== 1 || matches[0].verdict !== row.verdict) return null;
    const e = matches[0].evidence !== null && typeof matches[0].evidence === 'object' && !Array.isArray(matches[0].evidence) ? matches[0].evidence : {};
    const values = bar ? csv(e.codes) : more ? more.read(e, matches[0].detail) : typeof e.reason === 'string' ? [e.reason] : [];
    const vocabulary = bar ? DOWNLOAD_BAR_CODES : more ? more.vocabulary : J1D_REASONS;
    const codes = [...new Set(values.map((v) => (vocabulary.has(v) ? v : UNLISTED)))].slice(0, bar ? BAR_MAX : MAX);
    return codes.length ? codes : [UNLISTED];
}
/**
 * Re-checked at publication for that row id: only its listed codes, at most twelve (the bar's: twenty-four); anything malformed publishes nothing. A row-causes.cjs
 * row also needs its own suite, because other suites use the same id for a row that this list was not reviewed for.
 */
function publishedFailCodes(id, codes, suite) {
    const cause = ROW_CAUSES.find((m) => m.id === id);
    if (cause && !cause.suites.has(suite)) return null;
    const vocabulary = CODE_IDS.get(id);
    return vocabulary && Array.isArray(codes) && codes.length > 0 && codes.length <= (vocabulary === DOWNLOAD_BAR_CODES ? BAR_MAX : MAX)
        && codes.every((c) => c === UNLISTED || vocabulary.has(c)) ? [...codes] : null;
}
module.exports = { UNLISTED, DOWNLOAD_BAR_CODES, J1D_REASONS, REUSE_CODES, INTEGRITY_REASONS, VISIBLE_SAVED_CODES, REPEAT_REASONS, LATEST_SCORED_REASONS, REPEAT_CHANGE_REASONS, PUBLIC_PAGE_REASONS, OUT_OF_100_REASONS, AFTER_STOP_REASONS, SWITCH_REASONS, REFUSAL_REASONS, CODE_IDS, observedFailCodes, publishedFailCodes };
