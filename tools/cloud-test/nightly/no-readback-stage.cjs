"use strict";
const {DISPATCHES}=require('./regression-sequence.cjs');
const {REQUIRED_PRODUCT_STEPS,REQUIRED_PRODUCT_IDS}=require('./coaching-row-allowlist.cjs');

/**
 * Sam 12-17: the REVIEWED configuration of specs that declare no provider-readback stage (rwt-pending-start-navigation,
 * rwt-abandon-and-two-tabs, and the rwtAdverseJourney specs). Telemetry `not-declared` comes only from this list, never
 * from an empty receipt alone: a suite outside it whose bindings are empty stays `unverified`. J4.a's suite is not here.
 */
const NO_READBACK_STAGE_SPECS=Object.freeze(['tests/live/rwt-pending-start-navigation.live.spec.ts',
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts','tests/live/rwt-adverse-mic-denied.live.spec.ts',
    'tests/live/rwt-adverse-mic-model.live.spec.ts',
    // G10 (Dec 25): J1.c and J1.d on their own run-owned accounts declare no readback stage (helpers/rwtJ1OwnAccount.ts).
    'tests/live/rwt-j1-own-account.live.spec.ts']);
/** J4.b binds no journey to read back, but it shares its spec with J4.a, which does. So it is listed by its own id. */
const NO_READBACK_STAGE_DISPATCHES=Object.freeze(['J4.b']);
const configured=DISPATCHES.filter(d=>NO_READBACK_STAGE_SPECS.includes(d.spec)||NO_READBACK_STAGE_DISPATCHES.includes(d.id));
const NO_READBACK_STAGE_SUITES=Object.freeze(configured.flatMap(d=>Object.keys(d.suites??{})).sort());
const NO_READBACK_STAGE_LEGS=Object.freeze(configured.flatMap(d=>Object.values(d.suites??{}).flat()).sort());

/**
 * PO 12-19 (terms agreed in review): the FULL-nightly evidence contract of exactly these legs (J4.b was added 12-20). Their journeys promise
 * a saved row, a reopen, a refusal or a recovery, and each is checked directly; none promises that an analytics event was
 * received, so provider telemetry is `not applicable` to them, never verified. Each leg names every product row it must show.
 * This is a reviewed list, not a reading of what a run declared: a leg outside it, or a receipt that does not meet it in full,
 * keeps its strict verdict.
 */
const LEAVE_ROWS=['take-is-recording-before-leaving','leaving-mid-recording-releases-the-microphone','return-does-not-resume-the-abandoned-take',
    'return-start-is-truthful','recovery-notice-is-truthful','next-take-saves-only-itself','no-cloud-stt-request'];
const DOWNLOAD_ROWS=['model-download-failure-is-stated-truthfully','retry-downloads-the-model-and-a-take-saves',
    'the-recovered-take-reopens-from-analytics','no-cloud-stt-request','recovered-take-review-shows-saved-transcript',
    'recovered-take-review-shows-saved-numbers'];
const NO_READBACK_CONTRACT=Object.freeze(Object.fromEntries(Object.entries({
    // G10 (Dec 25): exactly the reviewed product rows of each leg's own suite (coaching-row-allowlist.cjs J1C_OWN, J1D_OWN).
    'J1.c':[...REQUIRED_PRODUCT_IDS.get('short-stop-own-account-j1c')],
    'J1.d':[...REQUIRED_PRODUCT_IDS.get('returning-signout-j1d')],
    'J4.b':['completion-request-altered-once','recovery-banner-is-truthful','no-discard-after-the-save-resolves','retry-save-leaves-one-saved-session',
        'retry-save-saved-the-exact-payload-once','completion-attempts-are-the-fault-and-one-retry','next-take-saves-only-itself',
        'review-reopens-the-saved-take','review-reopens-the-retry-save-take','cleanup-removed-privacy-choice','start-press-budget','no-cloud-stt','owned-pages-closed',
        'reopened-saved-take-shows-saved-numbers','reopened-retry-save-take-shows-saved-numbers','open-mic-start-no-clarity-score'],
    'J5.a':['cold-start-is-pending','start-transition-observed','abandoned-start-settles-after-leaving','leaving-pending-start-releases-microphone',
        'leaving-pending-start-creates-no-session','return-to-open-mic-exposes-truthful-start-state','return-does-not-resume-abandoned-recording',
        'deliberate-recovery-take-saved'],
    'J5.b':[...LEAVE_ROWS,'leave-prompt-answered-leave','leaving-saved-the-left-take','cold-first-press-mic-disabled-while-loading','muted-mic-said-and-clears','no-sound-before-recording-said-and-recovers','repeat-cancelled-before-recording-leaves-nothing'],
    'J5.c':[...LEAVE_ROWS,'left-take-recovered-once-as-interrupted','exact-replacement-completed-history-once','late-retry-save-saves-once',
        'never-return-take-keeps-nothing-past-its-keep','next-take-review-shows-saved-values','next-take-reopens-with-saved-values',
        'interrupted-item-shows-recovered-numbers','next-take-reopens-no-default-clarity'],
    'J6':['enforcement-on-for-this-run','second-tab-refused','other-device-refused','try-again-still-refused','first-browser-take-saved-once',
        'first-browser-take-reopens','first-browser-login-revoked-only','other-device-enters-after-confirmed-close','other-device-survives-refresh',
        'scenario-execution','no-cloud-stt-request','first-browser-review-shows-saved-values','other-window-keeps-choice-and-take',
        'home-names-last-take'],
    'J7.a':['blocked-microphone-is-stated-truthfully','no-take-is-saved-after-the-blocked-start','after-allowing-the-microphone-a-take-saves',
        'the-recovered-take-reopens-from-analytics','no-cloud-stt-request','recovered-take-review-shows-saved-transcript',
        'recovered-take-review-shows-saved-numbers'],
    // Audit Dec 24 (M15): J7.b alone presses the coaching-off link.
    'J7.b':[...DOWNLOAD_ROWS,'coaching-off-link-opens-saved-choice'],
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

/**
 * PO 2026-12-22 (evidence only): when a contract leg does NOT meet its contract, which part missed, so a HOLD names its gap.
 * `absent`: contract ids not among the leg's evaluated rows (held or never written); `failing`: contract ids evaluated FAIL;
 * `extra`: evaluated ids outside the contract that ARE reviewed row ids (coaching-row-allowlist.cjs REQUIRED_PRODUCT_IDS);
 * `unknownExtra`: how many other keys there were, never their names (Sam's review on 8f66a2d1); `conditions`: the other terms
 * that failed, as closed labels. Only reviewed ids, a count and fixed labels are ever published. Null for a leg outside the
 * contract, or one that meets it. Never a verdict input.
 */
const REVIEWED_ROW_IDS=Object.freeze(new Set([...REQUIRED_PRODUCT_IDS.values()].flat()));
const CONTRACT_GAP_CONDITIONS=Object.freeze(['not-deployed-product','not-executed','cleanup-unverified','outcome-not-hold',
    'reason-not-telemetry-hold','product-not-pass','telemetry-not-not-declared','rows-unreadable']);
function noReadbackContractGap(proof) {
    const contract=Object.hasOwn(NO_READBACK_CONTRACT,proof?.id??'')?NO_READBACK_CONTRACT[proof.id]:null;
    if(contract===null||meetsNoReadbackContract(proof))return null;
    const rows=proof.rows!==null&&typeof proof.rows==='object'&&!Array.isArray(proof.rows)?proof.rows:null;
    const conditions=[
        proof.scope!=='deployed-product'&&'not-deployed-product', proof.executed!==true&&'not-executed',
        proof.cleanupVerified!==true&&'cleanup-unverified', proof.outcome!=='HOLD'&&'outcome-not-hold',
        proof.reason!=='independent-telemetry-readback-not-proven'&&'reason-not-telemetry-hold', proof.product!=='PASS'&&'product-not-pass',
        proof.telemetry!=='not-declared'&&'telemetry-not-not-declared', rows===null&&'rows-unreadable',
    ].filter(Boolean);
    const own=rows??{};
    const outside=Object.keys(own).filter(r=>!contract.includes(r));
    return {absent:contract.filter(r=>!Object.hasOwn(own,r)),failing:contract.filter(r=>own[r]==='FAIL'),
        extra:outside.filter(r=>REVIEWED_ROW_IDS.has(r)).sort(),unknownExtra:outside.filter(r=>!REVIEWED_ROW_IDS.has(r)).length,conditions};
}

/**
 * Sam 12-20: the FULL row inventory the RWT finalizer registers for each no-readback suite (rwtAcceptance.ts requiredAutomatedRows):
 * account, consent, coaching budget and cleanup as well as the product rows. These suites get no settlement, so the scorer checks
 * it here: every row exactly once as PASS, and none of the rows that only a journey with a readback or coaching writes. The one
 * report-only row is also accepted as HOLD. J6's strict suite is not registered there and keeps its reviewed product rows.
 * tests/unit/rwtSharedAcceptance1811.test.ts fails when this copy and the finalizer differ.
 */
const REGISTERED_COMMON=[
    'telemetry decodable', 'signup-stage telemetry (user class)', 'signup-stage telemetry received', 'receipt content-free',
    'run-owned cleanup', 'run-owned signup', 'canary claim in fresh login', 'coaching request budget', 'practice privacy choice'];
const REGISTERED_ROWS=Object.freeze(Object.fromEntries(Object.entries({
    'abandon-and-two-tabs-close-tab':[
        'take is recording before leaving', 'leaving mid-recording releases the microphone', 'return does not resume the abandoned take',
        'recovery notice is truthful', 'return Start is truthful', 'next take saves only itself', 'no Cloud STT request',
        'left take recovered once, as interrupted, after the tab closed', 'replacement take appears once as completed in History',
        'late Retry Save after the keep saves its take once', 'never-return take keeps nothing past its keep',
        'the review of the next take shows its saved words and pace', 'the next take reopens with its saved transcript, pace and fillers',
        'the interrupted take shows its recovered numbers in History and Progress leaves it out',
        'the next take reopens with no default clarity score'],
    'abandon-and-two-tabs-navigate-away':[
        'take is recording before leaving', 'leaving mid-recording releases the microphone', 'return does not resume the abandoned take',
        'recovery notice is truthful', 'return Start is truthful', 'next take saves only itself', 'no Cloud STT request',
        'leave prompt answered Leave', 'leaving saved the left take', 'cold first press keeps the mic disabled while the model loads',
        'a muted microphone is said on screen and clears when sound returns',
        'no sound before recording is said on screen, and recording starts when sound arrives',
        'a repeat cancelled before recording records nothing and leaves no link'],
    'adverse-mic-model-download-fails':[
        'model download failure is stated truthfully', 'Retry downloads the model and a take saves', 'no Cloud STT request',
        'the coaching-off link opens Privacy & data showing the saved choice',
        'the recovered take reopens from Analytics', "the recovered take's review shows its saved transcript", "the recovered take's review shows its saved pace, fillers and length"],
    'adverse-mic-model-mic-denied':[
        'blocked microphone is stated truthfully', 'no take is saved after the blocked Start', 'no Cloud STT request',
        'after allowing the microphone a take saves', 'the recovered take reopens from Analytics', "the recovered take's review shows its saved transcript", "the recovered take's review shows its saved pace, fillers and length"],
    'adverse-mic-model-offline-mid-download':[
        'model download failure is stated truthfully', 'Retry downloads the model and a take saves', 'no Cloud STT request',
        'the recovered take reopens from Analytics', "the recovered take's review shows its saved transcript", "the recovered take's review shows its saved pace, fillers and length"],
    'pending-start-navigation':[
        'cold Start is pending', 'Start transition observed', 'abandoned Start settles after leaving',
        'leaving pending Start releases microphone', 'leaving pending Start creates no session',
        'return to Open Mic exposes truthful Start state', 'return does not resume abandoned recording',
        'deliberate recovery take saved'],
    'save-retry-recovery-response-lost':[
        'completion request altered once', 'recovery banner is truthful', 'no Discard after the save resolves',
        'the Open Mic start shows no clarity score or unkept comparison',
        'Retry Save leaves one saved session', 'next take saves only itself', 'Retry Save saved the exact payload once',
        'review reopens the saved take', 'completion attempts are the fault and one Retry', 'review reopens the Retry Save take',
        'J4.b: cleanup removed the privacy choice',
        'review reopens the saved take with its saved pace and fillers', 'review reopens the Retry Save take with its saved pace and fillers'],
}).map(([suite,rows])=>[suite,Object.freeze([...REGISTERED_COMMON,...rows])])));
const REGISTERED_ABSENT=Object.freeze([
    'journey telemetry (canary class)', 'journey telemetry received', 'feedback diagnostic chain', 'coaching prompt binding']);
const REPORT_ONLY_ROW='signup-stage telemetry received';

/** True only when a no-readback suite's own receipt carries its whole reviewed contract. False for every other suite. */
function ownRowsProven(suite,rows) {
    if(!NO_READBACK_STAGE_SUITES.includes(suite)||!Array.isArray(rows))return false;
    const registered=Object.hasOwn(REGISTERED_ROWS,suite)?REGISTERED_ROWS[suite]:[];
    const required=new Set([...registered,...(REQUIRED_PRODUCT_STEPS.get(suite)??[])]);
    if(required.size===0||rows.some(r=>REGISTERED_ABSENT.includes(r?.step)))return false;
    return [...required].every(step=>{
        const found=rows.filter(r=>r?.step===step);
        return found.length===1&&(found[0].verdict==='PASS'||(step===REPORT_ONLY_ROW&&found[0].verdict==='HOLD'));
    });
}
module.exports={CONTRACT_GAP_CONDITIONS,noReadbackContractGap,REGISTERED_ABSENT,REGISTERED_ROWS,REPORT_ONLY_ROW,ownRowsProven,NO_READBACK_CONTRACT,CONTRACT_REASON,meetsNoReadbackContract,NO_READBACK_STAGE_SPECS,NO_READBACK_STAGE_SUITES,NO_READBACK_STAGE_LEGS};
