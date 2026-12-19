"use strict";
const {DISPATCHES}=require('./regression-sequence.cjs');

/**
 * Sam 12-17: the REVIEWED configuration of specs that declare no provider-readback stage (rwt-pending-start-navigation,
 * rwt-abandon-and-two-tabs, and the rwtAdverseJourney specs). Telemetry `not-declared` comes only from this list, never
 * from an empty receipt alone: a suite outside it whose bindings are empty stays `unverified`. J4.a's suite is not here.
 */
const NO_READBACK_STAGE_SPECS=Object.freeze(['tests/live/rwt-pending-start-navigation.live.spec.ts',
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts','tests/live/rwt-adverse-mic-denied.live.spec.ts',
    'tests/live/rwt-adverse-mic-model.live.spec.ts']);
const configured=DISPATCHES.filter(d=>NO_READBACK_STAGE_SPECS.includes(d.spec));
const NO_READBACK_STAGE_SUITES=Object.freeze(configured.flatMap(d=>Object.keys(d.suites??{})).sort());
const NO_READBACK_STAGE_LEGS=Object.freeze(configured.flatMap(d=>Object.values(d.suites??{}).flat()).sort());

/**
 * PO 12-19 (terms agreed in review): the FULL-nightly evidence contract of exactly these seven legs. Their journeys promise
 * a saved row, a reopen, a refusal or a recovery, and each is checked directly; none promises that an analytics event was
 * received, so provider telemetry is `not applicable` to them, never verified. Each leg names every product row it must show.
 * This is a reviewed list, not a reading of what a run declared: a leg outside it, or a receipt that does not meet it in full,
 * keeps its strict verdict.
 */
const LEAVE_ROWS=['take-is-recording-before-leaving','leaving-mid-recording-releases-the-microphone','return-does-not-resume-the-abandoned-take',
    'return-start-is-truthful','recovery-notice-is-truthful','next-take-saves-only-itself','no-cloud-stt-request'];
const DOWNLOAD_ROWS=['model-download-failure-is-stated-truthfully','retry-downloads-the-model-and-a-take-saves',
    'the-recovered-take-reopens-from-analytics','no-cloud-stt-request'];
const NO_READBACK_CONTRACT=Object.freeze(Object.fromEntries(Object.entries({
    'J5.a':['cold-start-is-pending','start-transition-observed','abandoned-start-settles-after-leaving','leaving-pending-start-releases-microphone',
        'leaving-pending-start-creates-no-session','return-to-open-mic-exposes-truthful-start-state','return-does-not-resume-abandoned-recording',
        'deliberate-recovery-take-saved'],
    'J5.b':[...LEAVE_ROWS,'leave-prompt-answered-leave','leaving-saved-the-left-take'],
    'J5.c':[...LEAVE_ROWS,'left-take-recovered-once-as-interrupted','exact-replacement-completed-history-once','late-retry-save-saves-once',
        'never-return-take-keeps-nothing-past-its-keep'],
    'J6':['enforcement-on-for-this-run','second-tab-refused','other-device-refused','try-again-still-refused','first-browser-take-saved-once',
        'first-browser-take-reopens','first-browser-login-revoked-only','other-device-enters-after-confirmed-close','other-device-survives-refresh',
        'scenario-execution','no-cloud-stt-request'],
    'J7.a':['blocked-microphone-is-stated-truthfully','no-take-is-saved-after-the-blocked-start','after-allowing-the-microphone-a-take-saves',
        'the-recovered-take-reopens-from-analytics','no-cloud-stt-request'],
    'J7.b':DOWNLOAD_ROWS,
    'J7.c':DOWNLOAD_ROWS,
}).map(([leg,rows])=>[leg,Object.freeze([...rows].sort())])));
const CONTRACT_REASON='product-proven-telemetry-not-applicable';

/**
 * True only when one leg's receipt meets its contract in full: deployed product, executed, verified cleanup, product PASS
 * (which already needs the leg's saved-take and other witnesses), telemetry `not-declared` (a declared readback that did not
 * qualify is `unverified`), held for no other reason, and exactly the contract's rows, every one an observed PASS.
 */
function meetsNoReadbackContract(proof) {
    const rows=Object.hasOwn(NO_READBACK_CONTRACT,proof?.id??'')?NO_READBACK_CONTRACT[proof.id]:null;
    return rows!==null&&proof.scope==='deployed-product'&&proof.executed===true&&proof.cleanupVerified===true&&
        proof.outcome==='HOLD'&&proof.reason==='independent-telemetry-readback-not-proven'&&
        proof.product==='PASS'&&proof.telemetry==='not-declared'&&proof.rows!=null&&
        Object.keys(proof.rows).length===rows.length&&rows.every(r=>Object.hasOwn(proof.rows,r)&&proof.rows[r]==='PASS');
}
module.exports={NO_READBACK_CONTRACT,CONTRACT_REASON,meetsNoReadbackContract,NO_READBACK_STAGE_SPECS,NO_READBACK_STAGE_SUITES,NO_READBACK_STAGE_LEGS};
