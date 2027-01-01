"use strict";
const { isDeepStrictEqual } = require('node:util');
const { instanceTimeline, instanceTraceGaps } = require('./instance-timeline.cjs');
const { HOLD_CODE_SUITES, publishedHoldCodes } = require('./hold-codes.cjs');
const { publishedFailCodes } = require('./fail-codes.cjs');
const { publishedQualityFindings } = require('./quality-findings.cjs');
// Content-free failing-row diagnostics for the nightly coaching disposition (#2154 follow-up, shakeout 49002004878).
//
// The uploaded disposition must never carry receipt text, so it names a non-passing row only through this reviewed map:
// suite -> exact receipt step -> { id, leg }. The id is a fixed identifier written here, never derived from the step text.
// A step the map does not list is counted as `unlisted`, never named. A row on `shared` covers cross-cutting checks such as
// budgets, telemetry and fences. Diagnostics only: the map never decides which legs ran or what any leg's outcome is.
//
// Leg ownership follows the reviewed catalog homes in journey-plan.cjs (CATALOG_ROW_HOMES: grounded coaching, review
// reopen and PDF on J1.a; same-target repeat, repeat gates and next Start on J1.b; short Stop and probe isolation on J1.c).
// Rows the catalog does not home are placed by where the journey runs them (first take: J1.a; repeat and next take:
// J1.b). Anything cross-cutting or ambiguous is `shared`. G10 (Dec 25): J1.c's leg now has its own suite and account, so J1's
// in-journey short Stop and probe isolation (AHT-01's take 5) are J1.a's rows in this map; J1.c's own receipt proves and requires
// both for J1.c (J1C_OWN).
const SHARED = 'shared';
const FILLERS = Object.freeze([['um', 'um'], ['uh', 'uh'], ['ah', 'ah'], ['you know', 'you-know']]);

const OPEN_MIC = [
    // Nightly audit Dec 23 (pending PM): R2 reference-vs-product counts (a unit test), R3 base_q4 (receipt.meta), M1 coaching length
    // and M2 character ceiling (merged into 'coaching visible = saved') are no longer J1 rows.
    ['signup', 'signup', 'J1.a'],
    ['new account starts a 30-day trial', 'trial-thirty-days', 'J1.a'],
    ['session bears canary claim', 'canary-claim', 'J1.a'],
    ['sign-in', 'sign-in', 'J1.a'],
    ['Products → Open Mic', 'products-open-mic', 'J1.a'],
    ['no mic on navigation', 'no-mic-on-navigation', 'J1.a'],
    ['practice privacy choice', 'privacy-choice', 'J1.a'],
    ['model identity', 'model-identity', SHARED],
    ['new-account entitlement', 'new-account-entitlement', 'J1.a'],
    ['live filler highlighting', 'live-filler-highlighting', 'J1.a'],
    ['session saved', 'session-saved', 'J1.a'],
    ['saved exactly once', 'saved-once', 'J1.a'],
    ['coaching rendered', 'coaching-rendered', 'J1.a'],
    ['coaching request bound to this take', 'coaching-bound-to-take', 'J1.a'],
    ['coaching phrases distinct', 'coaching-distinct', 'J1.a'],
    ['coaching visible = saved', 'coaching-visible-saved', 'J1.a'],
    ['human: coaching is about this speech', 'human-coaching-about-speech', 'J1.a'],
    ['coaching server receipt', 'coaching-server-receipt', 'J1.a'],
    ...FILLERS.map(([word, id]) => [`filler "${word}": transcript / display / saved`, `filler-${id}-saved`, 'J1.a']),
    ['filler display matches saved (all words)', 'filler-display-saved', 'J1.a'],
    ['coachable filler headline', 'coachable-filler-headline', 'J1.a'],
    ['coaching consistent with saved fillers', 'coaching-filler-consistent', 'J1.a'],
    ['coaching invents no name or number', 'coaching-invents-nothing', 'J1.a'],
    // Nightly audit Dec 23: #36 script retention, #8 review word count, #1 the first take's Try again (error path only).
    ['known script retained', 'known-script-retained', 'J1.a'],
    ['review word count matches saved', 'review-word-count-saved', 'J1.a'],
    ['first-take coaching Try again recovers', 'first-take-coaching-retry', 'J1.a'],
    // #2300: the review's measures and the run-shape legend against the saved row (J1 #2 #6).
    ['review measures = saved', 'review-measures-saved', 'J1.a'],
    ['run shape legend = saved fillers', 'run-shape-legend-saved', 'J1.a'],
    // Nightly audit Dec 24 (M2, #23).
    // PO human test 2026-12-27: between Stop and the final transcript.
    ['after Stop the draft stays and the finalizing time runs', 'after-stop-draft-and-time', 'J1.a'],
    ['review pace, fillers and length = saved', 'review-numbers-saved', 'J1.a'],
    ['"What went well" is labelled AI coaching only for AI text', 'what-went-well-ai-label', 'J1.a'],
    ['a coached take shows its score out of 100', 'coached-score-out-of-100', 'J1.a'],
    ['human: spoken "uh" detected and saved (human speech)', 'human-uh-detected', 'J1.a'],
    ...FILLERS.map(([word, id]) => [`filler "${word}" vs corpus`, `filler-${id}-corpus`, 'J1.a']),
    ['Products menu opened in the session', 'products-menu-in-session', 'J1.a'],
    // F9 (PO human test 24 Dec): Open Mic first, then Focus Points for the first time (rwtColdSwitch.ts).
    ['Open Mic then Focus Points downloads no model again', 'open-mic-then-focus-no-download', 'J1.a'],
    // PO human test 24 Dec: the speech bar on the cold first press, against the bytes (rwtDownloadBar.ts, J1 spec row 3).
    ['download bar shows only what has arrived, to 100%', 'download-bar-truthful', 'J1.a'],
    ['Back from Progress restores the session', 'back-from-progress', 'J1.a'],
    ['restored review', 'restored-review', 'J1.a'],
    ['Back requests no coaching', 'back-no-coaching', 'J1.a'],
    ['session PDF', 'session-pdf', 'J1.a'],
    ['Analytics action', 'analytics-action', 'J1.a'],
    ['analytics session detail', 'analytics-session-detail', 'J1.a'],
    ['reopen after reload', 'reopen-after-reload', 'J1.a'],
    ['analytics detail shows both AI suggestions', 'analytics-both-suggestions', 'J1.a'],
    ['saved review is the first block', 'saved-review-first-block', 'J1.a'],
    ['"From this session" evidence', 'from-this-session-evidence', 'J1.a'],
    ['one practice action', 'one-practice-action', 'J1.a'],
    ['Analytics generates no coaching', 'analytics-no-coaching', 'J1.a'],
    ['feedback fence open', 'feedback-fence-open', SHARED],
    ['feedback', 'feedback', SHARED],
    ['feedback diagnostic chain', 'feedback-diagnostic-chain', SHARED],
    ['Progress evaluation', 'progress-evaluation', SHARED],
    ['Progress debt', 'progress-debt', SHARED],
    ['Analytics Practice again opens the product', 'analytics-practice-again', 'J1.b'],
    ['review Practice again starts after the gate clears', 'review-practice-again-gate', 'J1.b'],
    ['repeated take stopped, microphone off', 'repeat-take-stopped', 'J1.b'],
    ['coaching differs between takes', 'coaching-differs-between-takes', 'J1.b'],
    ['repeat coaching invents no name or number', 'repeat-coaching-invents-nothing', 'J1.b'],
    ['saved product marker', 'saved-product-marker', 'J1.b'],
    ['next Start', 'next-start', 'J1.b'],
    ['next take stopped, microphone off', 'next-take-stopped', 'J1.b'],
    ['interrupted take coaching saved and shown in its saved review', 'interrupted-take-coaching', 'J1.b'],
    // PO 2026-12-20 (J1.b D2): newest-only retention retires the save take exactly at the repeat's acknowledged save.
    ['retention expired the earlier take as designed', 'retention-expired-earlier-take', 'J1.b'],
    ['coaching prompt binding', 'coaching-prompt-binding', 'J1.b'],
    ['first take coaching prompt binding', 'first-take-prompt-binding', 'J1.a'],
    ['repeat result names the measured metric', 'repeat-names-metric', 'J1.b'],
    ['saved and displayed comparison numbers match', 'comparison-numbers-match', 'J1.b'],
    // G10 (Dec 25): J1.c's LEG runs on its own account (short-stop-own-account-j1c). In J1 this short Stop is AHT-01's designed
    // take 5, judged by J1's own probe-save-isolation row, so both rows are J1.a's diagnostics here; J1.c's REQUIRED
    // short-stop-no-save and probe-saves-isolated come from its own receipt (J1C_OWN below).
    ['short-stop-no-save', 'short-stop-no-save', 'J1.a'],
    ['probe saves isolated', 'probe-saves-isolated', 'J1.a'],
    ['fail-early watchdog', 'fail-early-watchdog', SHARED],
    ['coaching request budget', 'coaching-request-budget', SHARED],
    ['telemetry decodable', 'telemetry-decodable', SHARED],
    ['signup-stage telemetry (user class)', 'signup-telemetry-user-class', SHARED],
    ['signup-stage telemetry received', 'signup-telemetry-received', SHARED],
    ['journey telemetry (canary class)', 'journey-telemetry-canary-class', SHARED],
    ['journey telemetry received', 'journey-telemetry-received', SHARED],
    ['telemetry sent', 'telemetry-sent', SHARED],
    ['Practice again press → arrival (sent)', 'practice-again-arrival-sent', SHARED],
    ['feedback outcome (sent)', 'feedback-outcome-sent', SHARED],
    ['coaching telemetry sent', 'coaching-telemetry-sent', SHARED],
    ['inventory events sent', 'inventory-events-sent', SHARED],
    ['model download vs setup timing', 'model-download-timing', SHARED],
    ['no Cloud speech-to-text request', 'no-cloud-stt', SHARED],
    ['Start presses within budget', 'start-press-budget', SHARED],
    ['owned pages closed', 'owned-pages-closed', SHARED],
    ['feedback fence close', 'feedback-fence-close', SHARED],
    ['feedback retention', 'feedback-retention', SHARED],
    ['feedback fence cleanup', 'feedback-fence-cleanup', SHARED],
];

const J1D = ['history-preserved', 'switches-mic-off', 'signed-out', 'return-owner-preserved', 'no-recording-or-session-write',
    'return-entry-mic-off', 'deep-link-exact-return', 'deep-link-rendered-own-detail', 'deep-link-mic-off', 'return-signed-out',
    // Elon's UI review Dec 24 (findings 43-51), before the sign-out pair as in journey-plan NATIVE_LEG_ROWS.
    'session-improvement-after-recording-equals-saved', 'progress-method-names-three-signals',
    'progress-compare-shows-three-measures', 'progress-goal-bar-fills-to-goal', 'progress-practice-spelled-one-way',
    // Nightly audit Dec 24 (M7, #19, #21/#22/#41).
    'progress-header-counts-saved-takes', 'progress-default-focus', 'progress-controls-open',
    // Nightly audit Dec 24 (M6).
    'repeat-page-shows-saved-target-no-clarity',
    // PO human test 2026-12-27.
    'progress-keeps-latest-score-after-short-take',
    // PO 2027-01-01: what changed from the take it repeats, for both ways of repeating.
    'repeat-shows-what-changed',
    'signout-no-unauthorized-read', 'signout-no-stale-request'].map((id) => [`J1.d:${id}`, id, 'J1.d']);

// G10 (Dec 25): J1.c and J1.d on their own run-owned account (rwt-j1-own-account.live.spec.ts, helpers/rwtJ1OwnAccount.ts) are
// ordinary (zero-coaching) dispatches, each proving ONE leg. The fixture row says whether the takes the leg needs were saved.
// G10 (Dec 25; no test is watered down): the rows each leg had to show while it ran in J1 stay REQUIRED here: catalog
// AHT-01's and the invariants' owner-bound, start-press-budget, no-cloud-stt and owned-pages-closed (one receipt row each, as J4.b
// requires them), and on J1.c AHT-01's probe-save-isolation (its normal take saved, its short-Stop probe saved nothing). The
// mapping from the old plan ids is pinned by tests/plan-subtests-retained.test.cjs.
const OWN_ACCOUNT_INVARIANTS = Object.freeze([
    ['owner bound', 'owner-bound'],
    ['Start presses within budget', 'start-press-budget'],
    ['no Cloud speech-to-text request', 'no-cloud-stt'],
    ['owned pages closed', 'owned-pages-closed'],
]);
const J1C_OWN = Object.freeze([
    ['J1.c fixture: a normal take saved before the short Stop', 'j1c-fixture-first-take-saved'],
    ['short-stop-no-save', 'short-stop-no-save'],
    ['probe saves isolated', 'probe-saves-isolated'],
    ['no Cloud STT request', 'no-cloud-stt-request'],
    ...OWN_ACCOUNT_INVARIANTS,
]);
const J1D_OWN = Object.freeze([
    ['J1.d fixture: its own three takes saved', 'j1d-fixture-three-takes-saved'],
    ...J1D.map(([step, id]) => [step, id]),
    ['no Cloud STT request', 'no-cloud-stt-request'],
    ...OWN_ACCOUNT_INVARIANTS,
]);

function freezeSuite(rows) {
    const map = new Map();
    for (const [step, id, leg] of rows) {
        if (map.has(step)) throw new Error(`coaching-row-allowlist: duplicate step ${step}`);
        map.set(step, Object.freeze({ id, leg }));
    }
    return map;
}

// J3 and the ordinary journeys (J4–J7): every suite proves ONE leg, so that leg owns every row. The steps are the reviewed
// required and product rows of tests/live/helpers/rwtAcceptance.ts requiredAutomatedRows(suite); J6 strict
// (rwtOneInstance.ts ONE_INSTANCE_SUITE) has no entry there, so its rows are the ones its own writer records. The two-way
// drift guard is tests/unit/nightlyRowAllowlistDrift.test.ts. The same step keeps the same id in every suite.
const FOCUS_COMMON = Object.freeze([
    ['telemetry decodable', 'telemetry-decodable'],
    ['signup-stage telemetry (user class)', 'signup-telemetry-user-class'],
    ['signup-stage telemetry received', 'signup-telemetry-received'],
    ['receipt content-free', 'receipt-content-free'],
    ['journey telemetry (canary class)', 'journey-telemetry-canary-class'],
    ['journey telemetry received', 'journey-telemetry-received'],
    ['sign-in', 'sign-in'],
    ['Focus presentation contract', 'focus-presentation-contract'],
    ['Practice again keeps the saved target', 'practice-again-keeps-the-saved-target'],
    ['coaching request budget', 'coaching-request-budget'],
    ['base_q4 primary', 'model-primary'],
    ['session bears canary claim', 'canary-claim'],
    ['Products → Focus Points', 'products-focus-points'],
    ['no mic on navigation', 'no-mic-on-navigation'],
    ['new-account entitlement', 'new-account-entitlement'],
    ['pace guide', 'pace-guide'],
    ['Head to session', 'head-to-session'],
    ['rail legend', 'rail-legend'],
    ['pending points labelled', 'pending-points-labelled'],
    ['rail before speaking', 'rail-before-speaking'],
    ['model identity', 'model-identity'],
    ['meaning check ready before the recording starts', 'meaning-check-ready-before-start'],
    // PO human test 24 Dec: the download bars on Focus Points' cold first use, against the bytes (rwtDownloadBar.ts, FPJ rows 8–10).
    ['download bar shows only what has arrived, to 100%', 'download-bar-truthful'],
    ['live marker changes', 'live-marker-changes'],
    ['next point marked', 'next-point-marked'],
    ['marker timing vs audio', 'marker-timing-vs-audio'],
    ['no red before Stop', 'no-red-before-stop'],
    ['session saved', 'session-saved'],
    // M3 (nightly audit Dec 23, PM + journey author): 'session saved' is this binding's verdict, and the binding row is required on both legs.
    ['Focus first take saved row is this take', 'focus-first-take-saved-row-is-this-take'],
    // #17 (#2300): the Focus review's delivery detail = the saved take.
    ['Focus delivery signals shown = saved', 'focus-delivery-signals-shown-saved'],
    ['saved exactly once', 'saved-once'],
    ['final point verdicts', 'final-point-verdicts'],
    ['coverage count', 'coverage-count'],
    ['average per point', 'average-per-point'],
    ['final rail colours and words', 'final-rail-colours-and-words'],
    ['persisted verdicts', 'persisted-verdicts'],
    ['Focus coaching rendered', 'focus-coaching-rendered'],
    ['Focus coaching request marked focus_points', 'focus-coaching-request-marked-focus-points'],
    ['Focus coaching request bound to this take', 'focus-coaching-request-bound-to-this-take'],
    ['Focus coaching length', 'focus-coaching-length'],
    ['Focus coaching distinct', 'focus-coaching-distinct'],
    ['Focus coaching makes no omission claim', 'focus-coaching-makes-no-omission-claim'],
    ['Focus coaching invents no name or number', 'focus-coaching-invents-nothing'],
    // #16 (nightly audit Dec 23): its writer is rwtJourney.ts (the journey author's hunk E01).
    ['Focus coaching praises no undetected point', 'focus-coaching-praises-no-undetected-point'],
    ['Focus coaching provenance', 'focus-coaching-provenance'],
    ['Focus coaching within the character ceiling', 'focus-coaching-within-the-character-ceiling'],
    ['Focus coaching refers to an open point', 'focus-coaching-refers-to-an-open-point'],
    ['Focus coaching visible = saved', 'focus-coaching-visible-saved'],
    ['Focus coaching server receipt', 'focus-coaching-server-receipt'],
    ['Products menu opened in the session', 'products-menu-in-session'],
    ['Focus coaching differs between takes', 'focus-coaching-differs-between-takes'],
    ['Focus Back from Progress and reload keep the saved session', 'focus-back-and-reload-keep-session'],
    ['Analytics action', 'analytics-action'],
    ['analytics session detail', 'analytics-session-detail'],
    ['reopen after reload', 'reopen-after-reload'],
    ['analytics detail shows both AI suggestions', 'analytics-both-suggestions'],
    ['saved review is the first block', 'saved-review-first-block'],
    ['"From this session" evidence', 'from-this-session-evidence'],
    ['one practice action', 'one-practice-action'],
    ['Analytics generates no coaching', 'analytics-no-coaching'],
    ['analytics point detail', 'analytics-point-detail'],
    ['Analytics Practice again opens the product', 'analytics-practice-again'],
    ['review Practice again starts after the gate clears', 'review-practice-again-gate'],
    ['repeated take stopped, microphone off', 'repeat-take-stopped'],
    ['saved product marker', 'saved-product-marker'],
    ['next Start', 'next-start'],
    ['next take stopped, microphone off', 'next-take-stopped'],
    ['coverage_evaluation sent', 'coverage-evaluation-sent'],
    ['Focus coaching telemetry sent', 'focus-coaching-telemetry-sent'],
    ['revisit is not a generation', 'revisit-is-not-a-generation'],
    ['inventory events sent', 'inventory-events-sent'],
    ['model download vs setup timing', 'model-download-timing'],
    ['Practice again press → arrival (sent)', 'practice-again-arrival-sent'],
    ['coaching prompt binding', 'coaching-prompt-binding'],
    ['practice privacy choice', 'privacy-choice'],
    ['saved timing matches the take', 'saved-timing-matches-the-take'],
    // Nightly audit Dec 23 (#13). #16's praise row is mapped with its writer (rwtJourney.ts).
    ['Focus detection note names its engine', 'focus-detection-engine'],
    // #14 (#2302): one ordered focus_points_decided event for the first take, with its engine and reason.
    ['Focus points decided: one ordered event for this take', 'focus-points-decided-event'],
    // Nightly audit Dec 24 (M12): no "Add your filler words" control that does nothing.
    ['Focus review shows no dead filler-word control', 'focus-review-no-dead-filler-control'],
]);
const FOCUS_FULL_ONLY = Object.freeze([
    // PO, 26 Dec: a person's coaching-quality question. Named so that the report can list it as reviewed separately; it is no planned check.
    ['human: Focus coaching helps cover the chosen points', 'human-focus-coaching-covers-points'],
    ['no repeat comparison is shown or stored without a target', 'no-comparison-without-a-target'],
    ['a take too short to compare stores no comparison', 'short-take-stores-no-comparison'],
    // Written only when both of J3.a's takes are comparable and linked; otherwise the receipt says why not (rwtAcceptance.ts).
    ['saved and displayed comparison numbers match', 'comparison-numbers-match'],
    ['feedback', 'feedback'],
    ['feedback retention', 'feedback-retention'],
    ['feedback outcome (sent)', 'feedback-outcome-sent'],
    ['Focus New Set', 'focus-new-set'],
    ['Focus Edit', 'focus-edit'],
    ['take after switching products is clean', 'take-after-switching-products-is-clean'],
    ['switching products downloads no model again', 'switching-downloads-no-model-again'],
    ['a point in other words is marked by meaning before Stop', 'reworded-point-marked-by-meaning-live'],
    ['feedback diagnostic chain', 'feedback-diagnostic-chain'],
    ['Focus Edit cancel keeps the set', 'focus-edit-cancel-keeps-the-set'],
    // PO human test 2026-12-27: back to Open Mic from a finished Focus Points take.
    ['Open Mic opens from a finished Focus Points take', 'open-mic-from-finished-focus'],
    ['Open Mic take kept out of Focus', 'open-mic-take-kept-out-of-focus'],
]);
const FOCUS_PARTIAL_ONLY = Object.freeze([
    ['no repeat comparison is shown or stored without a target', 'no-comparison-without-a-target'],
    ['saved and displayed comparison numbers match', 'comparison-numbers-match'],
    ['run-owned cleanup', 'run-owned-cleanup'],
    ['J3.b: repeat take saved and reopened against the fixture', 'repeat-take-saved-and-reopened'],
    ['Focus coaching helps cover the chosen points', 'focus-coaching-helps-cover-the-chosen-points'],
    // R5 (nightly audit Dec 23, PM-accepted): J3.b only, where the fixture has a true miss; J3.a's copy is retired.
    ['not-detected explained', 'not-detected-explained'],
]);
const ORDINARY_BASE = Object.freeze([
    ['telemetry decodable', 'telemetry-decodable'],
    ['signup-stage telemetry (user class)', 'signup-telemetry-user-class'],
    ['signup-stage telemetry received', 'signup-telemetry-received'],
    ['receipt content-free', 'receipt-content-free'],
    ['run-owned cleanup', 'run-owned-cleanup'],
    ['run-owned signup', 'run-owned-signup'],
    ['canary claim in fresh login', 'canary-claim-in-fresh-login'],
    ['coaching request budget', 'coaching-request-budget'],
    ['practice privacy choice', 'privacy-choice'],
]);
const SAVE_RETRY_COMMON = Object.freeze([
    ['completion request altered once', 'completion-request-altered-once'],
    ['recovery banner is truthful', 'recovery-banner-is-truthful'],
    ['no Discard after the save resolves', 'no-discard-after-the-save-resolves'],
    ['Retry Save leaves one saved session', 'retry-save-leaves-one-saved-session'],
    ['Retry Save saved the exact payload once', 'retry-save-saved-the-exact-payload-once'],
    ['completion attempts are the fault and one Retry', 'completion-attempts-are-the-fault-and-one-retry'],
]);
const SAVE_RETRY_REQUEST_LOST_ONLY = Object.freeze([
    ['J4.a: the first save request never reached the server', 'first-save-request-never-reached-server'],
    ['J4.a: Retry Save saved one take for this account only', 'retry-saved-one-take-this-account-only'],
    ['J4.a: one take, nothing after Retry', 'one-take-nothing-after-retry'],
    ['J4.a: cleanup removed the privacy choice', 'cleanup-removed-privacy-choice'],
    ['J4.a: no coaching request left the browser', 'no-coaching-request-left-browser'],
    // Audit Dec 23 (#36): the transcript shown after Retry Save holds the saved words.
    ['J4.a: the review after Retry Save shows the saved transcript', 'review-after-retry-shows-saved-transcript'],
    // Audit Dec 24 (M3): the full transcript opens on the review and holds the saved words.
    ['J4.a: the full transcript opens on the review and holds the saved words', 'full-transcript-opens-holds-saved-words'],
    // Nightly audit Dec 24 (M13): the first Open Mic start states the fillers the app counts.
    ['J4.a: the Open Mic start states the counted filler words', 'open-mic-start-states-counted-fillers'],
]);
const SAVE_RETRY_RESPONSE_LOST_ONLY = Object.freeze([
    ['next take saves only itself', 'next-take-saves-only-itself'],
    ['review reopens the saved take', 'review-reopens-the-saved-take'],
    // Nightly audit Dec 24 (M5): the next take's Open Mic start shows no clarity score or unkept comparison.
    ['the Open Mic start shows no clarity score or unkept comparison', 'open-mic-start-no-clarity-score'],
    ['review reopens the Retry Save take', 'review-reopens-the-retry-save-take'],
    ['J4.b: cleanup removed the privacy choice', 'cleanup-removed-privacy-choice'],
    // Audit Dec 23 (#8): both reopened details show the saved pace and um/uh/ah filler headline.
    ['review reopens the saved take with its saved pace and fillers', 'reopened-saved-take-shows-saved-numbers'],
    ['review reopens the Retry Save take with its saved pace and fillers', 'reopened-retry-save-take-shows-saved-numbers'],
]);
/** J4.b has no readback to settle, so the harness checks its contract names (AHT-06) are required rows of its own receipt. */
const SAVE_RETRY_RESPONSE_LOST_HARNESS = Object.freeze([
    ['Start presses within budget', 'start-press-budget'],
    ['no Cloud speech-to-text request', 'no-cloud-stt'],
    ['owned pages closed', 'owned-pages-closed'],
]);
const PENDING_START = Object.freeze([
    ['cold Start is pending', 'cold-start-is-pending'],
    ['Start transition observed', 'start-transition-observed'],
    ['abandoned Start settles after leaving', 'abandoned-start-settles-after-leaving'],
    ['leaving pending Start releases microphone', 'leaving-pending-start-releases-microphone'],
    ['leaving pending Start creates no session', 'leaving-pending-start-creates-no-session'],
    ['return to Open Mic exposes truthful Start state', 'return-to-open-mic-exposes-truthful-start-state'],
    ['return does not resume abandoned recording', 'return-does-not-resume-abandoned-recording'],
    ['deliberate recovery take saved', 'deliberate-recovery-take-saved'],
]);
const ABANDON_COMMON = Object.freeze([
    ['take is recording before leaving', 'take-is-recording-before-leaving'],
    ['leaving mid-recording releases the microphone', 'leaving-mid-recording-releases-the-microphone'],
    ['return does not resume the abandoned take', 'return-does-not-resume-the-abandoned-take'],
    ['recovery notice is truthful', 'recovery-notice-is-truthful'],
    ['return Start is truthful', 'return-start-is-truthful'],
    ['next take saves only itself', 'next-take-saves-only-itself'],
    ['no Cloud STT request', 'no-cloud-stt-request'],
]);
const ABANDON_NAVIGATE_ONLY = Object.freeze([
    ['leave prompt answered Leave', 'leave-prompt-answered-leave'],
    ['leaving saved the left take', 'leaving-saved-the-left-take'],
    // Audit Dec 23 (#11): the cold first press's own row (was a throw recorded only as scenario execution).
    ['cold first press keeps the mic disabled while the model loads', 'cold-first-press-mic-disabled-while-loading'],
    ['a muted microphone is said on screen and clears when sound returns', 'muted-mic-said-and-clears'],
    ['no sound before recording is said on screen, and recording starts when sound arrives', 'no-sound-before-recording-said-and-recovers'],
    ['a repeat cancelled before recording records nothing and leaves no link', 'repeat-cancelled-before-recording-leaves-nothing'],
]);
const ABANDON_CLOSE_TAB_ONLY = Object.freeze([
    ['left take recovered once, as interrupted, after the tab closed', 'left-take-recovered-once-as-interrupted'],
    ['replacement take appears once as completed in History', 'exact-replacement-completed-history-once'],
    ['late Retry Save after the keep saves its take once', 'late-retry-save-saves-once'],
    ['never-return take keeps nothing past its keep', 'never-return-take-keeps-nothing-past-its-keep'],
    // Audit Dec 23 (#8, #36): the successor's review and its reopened detail show the saved values.
    ['the review of the next take shows its saved words and pace', 'next-take-review-shows-saved-values'],
    ['the next take reopens with its saved transcript, pace and fillers', 'next-take-reopens-with-saved-values'],
    // Audit Dec 24 (M9): the Interrupted item's recovered numbers, and the Progress header leaving it out.
    ['the interrupted take shows its recovered numbers in History and Progress leaves it out', 'interrupted-item-shows-recovered-numbers'],
    // Nightly audit Dec 24 (M4): the reopened detail shows no legacy clarity score by default.
    ['the next take reopens with no default clarity score', 'next-take-reopens-no-default-clarity'],
]);
const ADVERSE_MIC_DENIED = Object.freeze([
    ['blocked microphone is stated truthfully', 'blocked-microphone-is-stated-truthfully'],
    ['no take is saved after the blocked Start', 'no-take-is-saved-after-the-blocked-start'],
    ['no Cloud STT request', 'no-cloud-stt-request'],
    ['after allowing the microphone a take saves', 'after-allowing-the-microphone-a-take-saves'],
    ['the recovered take reopens from Analytics', 'the-recovered-take-reopens-from-analytics'],
    // Audit Dec 23 (#7): the review right after the recovered take saved shows its saved transcript.
    ["the recovered take's review shows its saved transcript", 'recovered-take-review-shows-saved-transcript'],
    ["the recovered take's review shows its saved pace, fillers and length", 'recovered-take-review-shows-saved-numbers'],
]);
const ADVERSE_DOWNLOAD = Object.freeze([
    ['model download failure is stated truthfully', 'model-download-failure-is-stated-truthfully'],
    ['Retry downloads the model and a take saves', 'retry-downloads-the-model-and-a-take-saves'],
    ['no Cloud STT request', 'no-cloud-stt-request'],
    ['the recovered take reopens from Analytics', 'the-recovered-take-reopens-from-analytics'],
    ["the recovered take's review shows its saved transcript", 'recovered-take-review-shows-saved-transcript'],
    ["the recovered take's review shows its saved pace, fillers and length", 'recovered-take-review-shows-saved-numbers'],
]);
// Audit Dec 24 (M15): J7.b alone also presses the coaching-off link on its recovered take's review.
const ADVERSE_DOWNLOAD_FAILS = Object.freeze([...ADVERSE_DOWNLOAD,
    ['the coaching-off link opens Privacy & data showing the saved choice', 'coaching-off-link-opens-saved-choice']]);
const ONE_INSTANCE = Object.freeze([
    ['one-instance enforcement is on for this run', 'enforcement-on-for-this-run'],
    ['a second tab of the same browser is refused at the app boundary', 'second-tab-refused'],
    ['another device is refused at the app boundary', 'other-device-refused'],
    ['Try again while the first browser records is still refused', 'try-again-still-refused'],
    ["the first browser's take saved once", 'first-browser-take-saved-once'],
    ["the first browser's take reopens by id", 'first-browser-take-reopens'],
    ["the other device enters only after the first browser's close is confirmed", 'other-device-enters-after-confirmed-close'],
    ["the first browser's login is revoked on the server, and only that login", 'first-browser-login-revoked-only'],
    ['the other device stays signed in through a normal refresh', 'other-device-survives-refresh'],
    ['scenario execution', 'scenario-execution'],
    ['no Cloud STT request', 'no-cloud-stt-request'],
    // Audit Dec 23 (#8, #34): A's review after Stop shows the saved values; another window keeps consent and the take.
    ["the first browser's review shows its saved words and pace", 'first-browser-review-shows-saved-values'],
    ['another window keeps the privacy choice and the saved take', 'other-window-keeps-choice-and-take'],
    // Audit Dec 24 (M11): Home's "From your last session" band on the other device.
    ['Home names the last take with its saved length and no borrowed advice', 'home-names-last-take'],
]);

// Rows the shared harness records outside the acceptance list, so before these groups a failing one was published only as
// an `unlisted` count (nightly 49570277411: 19 rows). Each suite admits only the rows its own writer calls: every J3–J7 journey
// arms the watchdog, finalizes owned cleanup and runs the parity rows and the receipt's readback binding; only the ordinary
// specs record a scenario row; only the Focus journey records probe isolation, the numeric comparison, `analytics` and the
// feedback fence. Same id as the J1 map where J1 names the same step; a step a suite already maps keeps that suite's entry.
// tests/unit/nightlyRowAllowlistDrift.test.ts keeps every literal row of the shared writers mapped or excluded.
const HARNESS = Object.freeze([
    ['fail-early watchdog', 'fail-early-watchdog'],
    ['journey finalization', 'journey-finalization'],
    ['run-owned cleanup', 'run-owned-cleanup'],
    ['Start presses within budget', 'start-press-budget'],
    ['no Cloud speech-to-text request', 'no-cloud-stt'],
    ['owned pages closed', 'owned-pages-closed'],
    ['readback journey binding', 'readback-journey-binding'],
]);
const ORDINARY_HARNESS = Object.freeze([
    ['scenario execution', 'scenario-execution'],
]);
const FOCUS_HARNESS = Object.freeze([
    ['probe saves isolated', 'probe-saves-isolated'],
    ['analytics', 'analytics'],
    ['feedback fence open', 'feedback-fence-open'],
    ['feedback fence close', 'feedback-fence-close'],
]);

const owned = (leg, ...groups) => freezeSuite(groups.flat().map(([step, id]) => [step, id, leg]));
/** `owned` plus the shared harness rows and the suite kind's own harness rows, skipping any step the suite already maps. */
const ownedWithHarness = (leg, kindHarness, ...groups) => {
    const rows = groups.flat();
    const steps = new Set(rows.map(([step]) => step));
    return owned(leg, rows, [...HARNESS, ...kindHarness].filter(([step]) => !steps.has(step)));
};

/** suite -> Map(exact receipt step -> { id, leg }). Only these suites get diagnostics or mapped execution. */
const ROW_ALLOWLIST = new Map([
    ['open-mic-first-session', freezeSuite(OPEN_MIC)],
    ['focus-points-session', ownedWithHarness('J3.a', FOCUS_HARNESS, FOCUS_COMMON, FOCUS_FULL_ONLY)],
    ['focus-points-partial', ownedWithHarness('J3.b', FOCUS_HARNESS, FOCUS_COMMON, FOCUS_PARTIAL_ONLY)],
]);
/**
 * The ordinary (zero-coaching) dispatches, kept apart from the coaching map: hosted-ordinary-cli.cjs reads only this one.
 * J6 maps only the strict writer's suite; a legacy `abandon-and-two-tabs-take-over` receipt is not a J6 result and gets no ids.
 */
const ORDINARY_ROW_ALLOWLIST = new Map([
    ['short-stop-own-account-j1c', ownedWithHarness('J1.c', ORDINARY_HARNESS, ORDINARY_BASE, J1C_OWN)],
    ['returning-signout-j1d', ownedWithHarness('J1.d', ORDINARY_HARNESS, ORDINARY_BASE, J1D_OWN)],
    ['save-retry-recovery-request-lost', ownedWithHarness('J4.a', ORDINARY_HARNESS, ORDINARY_BASE, SAVE_RETRY_COMMON, SAVE_RETRY_REQUEST_LOST_ONLY)],
    ['save-retry-recovery-response-lost', ownedWithHarness('J4.b', ORDINARY_HARNESS, ORDINARY_BASE, SAVE_RETRY_COMMON, SAVE_RETRY_RESPONSE_LOST_ONLY)],
    ['pending-start-navigation', ownedWithHarness('J5.a', ORDINARY_HARNESS, ORDINARY_BASE, PENDING_START)],
    ['abandon-and-two-tabs-navigate-away', ownedWithHarness('J5.b', ORDINARY_HARNESS, ORDINARY_BASE, ABANDON_COMMON, ABANDON_NAVIGATE_ONLY)],
    ['abandon-and-two-tabs-close-tab', ownedWithHarness('J5.c', ORDINARY_HARNESS, ORDINARY_BASE, ABANDON_COMMON, ABANDON_CLOSE_TAB_ONLY)],
    ['one-instance-strict', ownedWithHarness('J6', ORDINARY_HARNESS, ORDINARY_BASE, ONE_INSTANCE)],
    ['adverse-mic-model-mic-denied', ownedWithHarness('J7.a', ORDINARY_HARNESS, ORDINARY_BASE, ADVERSE_MIC_DENIED)],
    ['adverse-mic-model-download-fails', ownedWithHarness('J7.b', ORDINARY_HARNESS, ORDINARY_BASE, ADVERSE_DOWNLOAD_FAILS)],
    ['adverse-mic-model-offline-mid-download', ownedWithHarness('J7.c', ORDINARY_HARNESS, ORDINARY_BASE, ADVERSE_DOWNLOAD)],
]);
/**
 * Sam 12-17 (subtest-first): the reviewed PRODUCT rows each ordinary suite must show as PASS before its leg's product
 * verdict can pass: the suite's own groups above, never the shared base or harness rows. J6 uses its strict writer's
 * reviewed rows (ONE_INSTANCE), not the older two-tab suite or the failure-only diagnostics; J4.a uses its own receipt
 * contract, not J4.b's reopen rows. A missing required row keeps the product verdict HOLD; an observed FAIL still dominates.
 */
const steps = (...groups) => Object.freeze(groups.flat().map(([step]) => step));
const REQUIRED_PRODUCT_STEPS = new Map([
    ['short-stop-own-account-j1c', steps(J1C_OWN)],
    ['returning-signout-j1d', steps(J1D_OWN)],
    ['save-retry-recovery-request-lost', steps(SAVE_RETRY_COMMON, SAVE_RETRY_REQUEST_LOST_ONLY)],
    ['save-retry-recovery-response-lost', steps(SAVE_RETRY_COMMON, SAVE_RETRY_RESPONSE_LOST_ONLY, SAVE_RETRY_RESPONSE_LOST_HARNESS)],
    ['pending-start-navigation', steps(PENDING_START)],
    ['abandon-and-two-tabs-navigate-away', steps(ABANDON_COMMON, ABANDON_NAVIGATE_ONLY)],
    ['abandon-and-two-tabs-close-tab', steps(ABANDON_COMMON, ABANDON_CLOSE_TAB_ONLY)],
    ['one-instance-strict', steps(ONE_INSTANCE)],
    ['adverse-mic-model-mic-denied', steps(ADVERSE_MIC_DENIED)],
    ['adverse-mic-model-download-fails', steps(ADVERSE_DOWNLOAD_FAILS)],
    ['adverse-mic-model-offline-mid-download', steps(ADVERSE_DOWNLOAD)],
]);
/** The same rows by reviewed id (content-free): suite -> frozen ids, in the same order. */
const REQUIRED_PRODUCT_IDS = new Map([...REQUIRED_PRODUCT_STEPS].map(([suite, list]) => {
    const map = ORDINARY_ROW_ALLOWLIST.get(suite);
    return [suite, Object.freeze(list.map(step => map.get(step).id))];
}));
/**
 * The setup every check of an ordinary leg rests on, by reviewed id: the run's own account signed up, signed in fresh with its canary claim, and
 * made its privacy choice. Published beside the leg's product rows and never among them.
 */
const SETUP_STEPS = Object.freeze({ 'run-owned-signup': 'run-owned signup', 'canary-claim-in-fresh-login': 'canary claim in fresh login', 'privacy-choice': 'practice privacy choice' });
const SETUP_IDS = Object.freeze(Object.keys(SETUP_STEPS));
const VERDICTS = new Set(['FAIL', 'HOLD', 'HUMAN', 'NOT RUN', 'NOT_RUN', 'EXTERNAL']);
const MAX_IDS = 20;
const PUBLISHED_FAILURE_KINDS = new Map([
    ['telemetry-decodable', new Set(['telemetry-undecodable-body', 'telemetry-eventless-body', 'telemetry-no-readable-bodies', 'telemetry-no-events'])],
    ['marker-timing-vs-audio', new Set(['marker-early', 'marker-late', 'marker-out-of-order', 'marker-unspoken', 'marker-not-fully-made',
        'marker-no-live-change', 'marker-multiple-violations'])],
    ...['coaching-prompt-binding', 'first-take-prompt-binding'].map(id => [id, new Set(['binding-generation-mismatch', 'binding-prompt-digest-mismatch',
        'binding-multiple-violations', 'binding-saved-take-changed', 'binding-artifact-refused'])]),
    ['coaching-request-budget', new Set(['claude-answer-without-grant', 'claude-answers-over-cap'])],
    // PO 2026-12-22 (evidence only): which Stop/hold predicate failed the repeated take (rwtSaveHold.ts REPEAT_STOP_FAILURES).
    ['repeat-take-stopped', new Set(require('./repeat-stop-codes.cjs').REPEAT_STOP_FAIL_CODES)],
    ['enforcement-on-for-this-run', new Set(['g0-handoff-not-ready', 'g0-refused-stale-login', 'g0-refused-held-same-login-other-document',
        'g0-refused-held-prior-login', 'g0-refused-held-unseen', 'g0-refused-unclassified', 'g0-trace-incomplete', 'g0-pre-handoff-mismatch', 'g0-handoff-target-mismatch', 'g0-post-handoff-mismatch'])],
    ...['focus-coaching-differs-between-takes', 'coaching-differs-between-takes'].map(id => [id, new Set(['differs-saved-take-changed',
        'differs-binding-fail', 'differs-artifact-refused', 'differs-identical-coaching'])]),
]);
/** The only kinds a HOLD publishes: J6's G0, and which of its own bounded waits ran out. */
const PUBLISHED_HOLD_KINDS = new Map([['enforcement-on-for-this-run', new Set(['g0-body-timeout', 'g0-settle-timeout', 'g0-page-read-timeout'])]]);
const PUBLISHED_FOCUS_ARRIVALS = new Set([
    'focus-arrival-samples-truncated', 'focus-controller-no-arrival-samples', 'focus-controller-arrivals-marker-unobserved',
    'focus-controller-arrival-before-observation', 'focus-controller-arrivals-after-observation',
]);

const LATE_BANDS = new Set(['under-1s', '1-to-3s', '3-to-10s', 'over-10s']);
/** Proven late Focus Points as fixed {point, band} pairs, rebuilt from scratch; anything malformed publishes nothing. */
function latePoints(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 4) return null;
    const ok = value.every((p, i) => Number.isSafeInteger(p?.point) && p.point >= 1 && p.point <= 4 &&
        (i === 0 || p.point > value[i - 1].point) && LATE_BANDS.has(p.band));
    return ok ? value.map(({ point, band }) => ({ point, band })) : null;
}

/**
 * PO 2026-12-25: how fast the live Focus marks and the speech passes were, on every verdict, so a slow computer shows even when the row
 * passes. Whole numbers, point numbers 1-4 and two fixed codes only; rebuilt from scratch, and anything malformed publishes nothing.
 */
const MARK_ROW = 'marker-timing-vs-audio';
const MARK_LEGS = Object.freeze({ 'focus-points-session': 'J3.a', 'focus-points-partial': 'J3.b' });
const MARK_UNSEEN = new Set(['not-observed-before-stop', 'not-observed-within-20s']);
function markerTiming(value) {
    const whole = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high;
    const { passes, medianMs, maxMs, points } = value ?? {};
    if (!whole(passes, 0, 1000) || !Array.isArray(points) || points.length < 1 || points.length > 4) return null;
    if (passes === 0 ? medianMs !== null || maxMs !== null : !whole(medianMs, 0, 300_000) || !whole(maxMs, medianMs, 300_000)) return null;
    const rebuilt = points.map((p, i) => {
        if (!whole(p?.point, 1, 4) || (i > 0 && p.point <= points[i - 1]?.point)) return null;
        if (MARK_UNSEEN.has(p.code)) return { point: p.point, code: p.code };
        return whole(p.fromMs, -300_000, 300_000) && whole(p.toMs, p.fromMs, 300_000) ? { point: p.point, fromMs: p.fromMs, toMs: p.toMs } : null;
    });
    return rebuilt.includes(null) ? null : { passes, medianMs, maxMs, points: rebuilt };
}

/**
 * PO 2026-12-27: how useful J3.b's advice was is reviewed over time and decides nothing, so its measurements are published on every verdict,
 * a PASS included. Fixed words and small counts only; rebuilt from scratch, and anything malformed publishes nothing. `wellFacts` and
 * `nextFacts` say whether a wrong statement was found. `ordinary_detail_not_matched` is the check's known limit, never a proven falsehood.
 */
const QUALITY_ROW = 'focus-coaching-helps-cover-the-chosen-points';
const QUALITY_LEGS = Object.freeze({ 'focus-points-partial': 'J3.b' });
const FACT_VERDICTS = Object.freeze(['PASS', 'FAIL', 'HOLD']);
const PHRASE_QUALITY = Object.freeze(['grounded', 'ordinary_words_for_review', 'ordinary_detail_not_matched', 'thin_link_to_speech', 'not_about_this_speech',
    'name_or_number_not_in_speech', 'transcript_unavailable', 'unsupported_claim', 'contradicted_by_transcript']);
const QUALITY_WORDS = Object.freeze({ openPoint: ['addressed', 'not_addressed', 'unclear'], wellFacts: FACT_VERDICTS, nextFacts: FACT_VERDICTS, well: PHRASE_QUALITY, next: PHRASE_QUALITY });
const QUALITY_COUNTS = Object.freeze(['openPoints', 'pointsAddressed']), QUALITY_OPTIONAL = Object.freeze(['unsaidDetailWords', 'spokenWords']);
function coachingQuality(value) {
    const small = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 9, v = value ?? {};
    if (!Object.entries(QUALITY_WORDS).every(([k, allowed]) => allowed.includes(v[k])) || !QUALITY_COUNTS.every((k) => small(v[k]))) return null;
    const counts = QUALITY_OPTIONAL.filter((k) => v[k] !== undefined);
    return counts.every((k) => small(v[k])) ? Object.fromEntries([...Object.keys(QUALITY_WORDS), ...QUALITY_COUNTS, ...counts].map((k) => [k, v[k]])) : null;
}

/** One non-passing mapped row as published: its reviewed id, verdict and doubly allowlisted diagnostic classes, rebuilt from scratch. */
function publishedDiagnosticRow(name, hit, verdict, row) {
    const kind = row?.failureKind;
    const publishKind = (verdict === 'FAIL' ? PUBLISHED_FAILURE_KINDS : verdict === 'HOLD' ? PUBLISHED_HOLD_KINDS : null)?.get(hit.id)?.has(kind) === true;
    const focusArrival = row?.focusArrival;
    const publishFocusArrival = hit.id === 'marker-timing-vs-audio' &&
        (hit.leg === 'J3.a' || hit.leg === 'J3.b') && (verdict === 'FAIL' || verdict === 'HOLD') &&
        PUBLISHED_FOCUS_ARRIVALS.has(focusArrival);
    const late = publishKind && (hit.leg === 'J3.a' || hit.leg === 'J3.b') && hit.id === 'marker-timing-vs-audio' && ['marker-late', 'marker-multiple-violations'].includes(kind)
        ? latePoints(row?.latePoints) : null;
    // J6 G0 (Dec 18): its capped content-free timeline, re-validated here; FAIL/HOLD only, never on PASS.
    const timeline = hit.id === 'enforcement-on-for-this-run' && (verdict === 'FAIL' || verdict === 'HOLD')
        ? instanceTimeline(row?.timeline) : null;
    const traceGaps = name === 'one-instance-strict' && hit.leg === 'J6' && hit.id === 'enforcement-on-for-this-run'
        && (verdict === 'FAIL' || verdict === 'HOLD') ? instanceTraceGaps(row?.traceGaps) : null;
    // PO 12-20: why a held J1 or J3 check, or any suite's watchdog, is on hold, fixed codes only (hold-codes.cjs), re-checked here.
    const holdCodes = verdict === 'HOLD' && (HOLD_CODE_SUITES.has(name) || hit.id === 'fail-early-watchdog') ? publishedHoldCodes(row?.holdCodes) : null;
    // Run 51690450753: which predicate a download-bar or J1.d row failed or held on, fixed codes only (fail-codes.cjs).
    const codes = verdict === 'FAIL' || verdict === 'HOLD' ? publishedFailCodes(hit.id, row?.failCodes, name) : null;
    return { id: hit.id, verdict, ...(publishKind ? { kind } : {}),
        ...(late ? { latePoints: late } : {}), ...(publishFocusArrival ? { focusArrival } : {}), ...(timeline ? { timeline } : {}), ...(traceGaps ? { traceGaps } : {}),
        ...(holdCodes ? { holdCodes } : {}), ...(codes ? { codes } : {}) };
}

/**
 * Content-free diagnostics for mapped suites: per owner (leg or `shared`), the fixed ids of non-passing rows with a fixed
 * verdict word (at most 20, the rest counted as `truncated`), plus one count of non-passing rows the map does not list. A passing coaching
 * row that recorded a quality finding is named apart, in `qualityFindings` (quality-findings.cjs).
 * Reads `assertion`, `verdict`, and doubly allowlisted diagnostic classes. Never copies reason, detail or evidence.
 *
 * `dispatchSuites` is the publishing dispatch's own `suites` (regression-sequence.cjs: suite -> legs). A suite outside it is
 * skipped, and a mapped row whose owner is neither `shared` nor one of that suite's legs in this dispatch is counted as
 * unlisted, so a receipt can never put another dispatch's ids, or another leg's name, into this disposition.
 */
function rowDiagnostics(suites, { allowlist = ROW_ALLOWLIST, dispatchSuites } = {}) {
    const out = { byOwner: {}, unlisted: 0 };
    const bound = dispatchSuites !== null && typeof dispatchSuites === 'object' ? dispatchSuites : null;
    if (!bound || !(allowlist instanceof Map)) return out;
    const bucket = (owner) => (out.byOwner[owner] ??= { notPassing: [], truncated: 0 });
    for (const suite of Array.isArray(suites) ? suites : []) {
        const name = suite?.suite;
        const legs = typeof name === 'string' && Object.hasOwn(bound, name) && Array.isArray(bound[name]) ? bound[name] : null;
        const map = legs ? allowlist.get(name) : undefined;
        if (!map) continue;
        const assertions = Array.isArray(suite.assertions) ? suite.assertions : [];
        const marks = assertions.filter((row) => typeof row?.assertion === 'string' && map.get(row.assertion)?.id === MARK_ROW);
        const timing = marks.length === 1 && legs.includes(MARK_LEGS[name]) ? markerTiming(marks[0].markerTiming) : null;
        if (timing) bucket(MARK_LEGS[name]).markerTiming = timing;
        const measured = assertions.filter((row) => typeof row?.assertion === 'string' && map.get(row.assertion)?.id === QUALITY_ROW);
        const quality = measured.length === 1 && legs.includes(QUALITY_LEGS[name]) ? coachingQuality(measured[0].coachingQuality) : null;
        if (quality) bucket(QUALITY_LEGS[name]).coachingQuality = quality;
        for (const row of assertions) {
            if (row?.verdict === 'PASS') {
                const hit = typeof row.assertion === 'string' ? map.get(row.assertion) : undefined;
                const codes = hit && legs.includes(hit.leg) ? publishedQualityFindings(hit.id, row.qualityFindings, name) : null;
                if (codes) (bucket(hit.leg).qualityFindings ??= []).push({ id: hit.id, codes });
                continue;
            }
            const verdict = VERDICTS.has(row?.verdict) ? row.verdict : 'FAIL';
            const hit = typeof row?.assertion === 'string' ? map.get(row.assertion) : undefined;
            if (!hit || (hit.leg !== SHARED && !legs.includes(hit.leg))) { out.unlisted += 1; continue; }
            const b = bucket(hit.leg);
            if (b.notPassing.length < MAX_IDS) b.notPassing.push(publishedDiagnosticRow(name, hit, verdict, row));
            else b.truncated += 1;
        }
    }
    return out;
}

/**
 * `diagnostics` read back from an uploaded disposition: the same object, or null unless it is exactly what `rowDiagnostics` can write for
 * this dispatch. Each row is rebuilt by the writer's own function for a suite of the dispatch whose map gives that id to that owner, and must
 * come back identical. A row that appears twice may carry no cause, because the writer gives a cause only to a row recorded once; the one
 * exception is the readback's own row, whose causes come from the readback's verdict file.
 */
const DIAGNOSTIC_FIELDS = Object.freeze({ kind: 'failureKind', latePoints: 'latePoints', focusArrival: 'focusArrival', timeline: 'timeline', traceGaps: 'traceGaps', holdCodes: 'holdCodes', codes: 'failCodes' });
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1000;
/** One leg's coaching findings on passing rows, read back: each row once, that leg's own, with only its listed codes. */
const readFindings = (owner, value, suites, allowlist) => Array.isArray(value) && value.length > 0 && new Set(value.map((r) => r?.id)).size === value.length
    && value.every((r) => exactKeys(r, ['codes', 'id']) && suites.some(([name, legs]) => legs.includes(owner) && publishedQualityFindings(r.id, r.codes, name) !== null
        && [...allowlist.get(name).values()].some((hit) => hit.id === r.id && hit.leg === owner)));
const exactKeys = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && isDeepStrictEqual(Object.keys(v).sort(), keys);
function readDiagnostics(value, { allowlist, dispatchSuites } = {}) {
    if (!(allowlist instanceof Map) || !exactKeys(value, ['byOwner', 'unlisted']) || !count(value.unlisted) || value.byOwner === null || typeof value.byOwner !== 'object') return null;
    const suites = Object.entries(dispatchSuites ?? {}).filter(([name]) => allowlist.has(name));
    for (const [owner, bucket] of Object.entries(value.byOwner)) {
        const timed = bucket !== null && typeof bucket === 'object' && Object.hasOwn(bucket, 'markerTiming');
        if (timed && (!suites.some(([name, legs]) => MARK_LEGS[name] === owner && legs.includes(owner)) || bucket.markerTiming === null || !isDeepStrictEqual(markerTiming(bucket.markerTiming), bucket.markerTiming))) return null;
        const measured = bucket !== null && typeof bucket === 'object' && Object.hasOwn(bucket, 'coachingQuality');
        if (measured && (!suites.some(([name, legs]) => QUALITY_LEGS[name] === owner && legs.includes(owner)) || bucket.coachingQuality === null || !isDeepStrictEqual(coachingQuality(bucket.coachingQuality), bucket.coachingQuality))) return null;
        const found = bucket !== null && typeof bucket === 'object' && Object.hasOwn(bucket, 'qualityFindings');
        if (found && !readFindings(owner, bucket.qualityFindings, suites, allowlist)) return null;
        if (!exactKeys(bucket, [...(measured ? ['coachingQuality'] : []), ...(timed ? ['markerTiming'] : []), 'notPassing', ...(found ? ['qualityFindings'] : []), 'truncated']) || !count(bucket.truncated) || !Array.isArray(bucket.notPassing) || bucket.notPassing.length > MAX_IDS) return null;
        for (const row of bucket.notPassing) {
            if (row === null || typeof row !== 'object' || !VERDICTS.has(row.verdict)) return null;
            const observed = Object.fromEntries(Object.entries(DIAGNOSTIC_FIELDS).map(([published, field]) => [field, row[published]]));
            const own = suites.some(([name, legs]) => (owner === SHARED || legs.includes(owner)) && [...allowlist.get(name).values()]
                .some((hit) => hit.id === row.id && hit.leg === owner && isDeepStrictEqual(publishedDiagnosticRow(name, hit, row.verdict, observed), row)));
            if (!own || (row.id !== 'journey-telemetry-received' && Object.keys(row).some((k) => ['holdCodes', 'codes'].includes(k)) && bucket.notPassing.filter((r) => r?.id === row.id).length > 1)) return null;
        }
    }
    return value;
}

/** Every row's id and verdict without its causes, for a disposition with no room for them (disposition-room.cjs); `keepTiming` keeps J3's times, the measured quality and the coaching findings. */
const bareDiagnostics = (d, keepTiming = false) => ({ ...d, byOwner: Object.fromEntries(Object.entries(d.byOwner).map(([owner, { truncated, notPassing, markerTiming: timing, coachingQuality: quality, qualityFindings: findings }]) =>
    [owner, { truncated, notPassing: notPassing.map(({ id, verdict }) => ({ id, verdict })), ...(keepTiming && timing ? { markerTiming: timing } : {}), ...(keepTiming && quality ? { coachingQuality: quality } : {}), ...(keepTiming && findings ? { qualityFindings: findings } : {}) }])) });
/** True when there is anything to publish; an empty diagnosis adds no key to a disposition. */
const hasDiagnostics = (d) => Object.keys(d.byOwner).length > 0 || d.unlisted > 0;

/** Harness steps by kind: `all` J3–J7 suites, `ordinary` J4–J7 only, `focus` J3 only. */
const HARNESS_STEPS = Object.freeze({
    all: Object.freeze(HARNESS.map(([step]) => step)),
    ordinary: Object.freeze(ORDINARY_HARNESS.map(([step]) => step)),
    focus: Object.freeze(FOCUS_HARNESS.map(([step]) => step)),
});

module.exports = { ROW_ALLOWLIST, ORDINARY_ROW_ALLOWLIST, REQUIRED_PRODUCT_STEPS, REQUIRED_PRODUCT_IDS, SETUP_IDS, SETUP_STEPS, SHARED, HARNESS_STEPS, latePoints, markerTiming, coachingQuality, rowDiagnostics, readDiagnostics, bareDiagnostics, hasDiagnostics };
