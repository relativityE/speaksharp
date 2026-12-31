"use strict";
/**
 * PO 12-20: why a held Open Mic (J1) or Focus Points (J3) check is on hold, as fixed codes only. A nightly receipt stays private, so without these a
 * HOLD names the check and nothing else. Every code is one of the reviewed names below, each a literal its producer writes
 * (rwtCoachingCollector.ts, rwtCoachingEvidence.ts, rwtCoachingConsistency.ts, rwtInterruptedTakeClaims.ts, rwtNumericActive.ts,
 * rwtHarnessParity.ts, rwtJourney.ts, rwtFocusTakesDiffer.ts). Any other value becomes `reason-unlisted` and is never copied. Never changes a verdict.
 */
const SUITES=new Set(['open-mic-first-session','focus-points-session','focus-points-partial']);
const UNLISTED='reason-unlisted';
const set=list=>new Set(list);
const TAKE=set(['private_evidence_destination_not_configured','private_evidence_destination_not_absolute',
    'private_evidence_destination_inside_forbidden_tree','collector_synthetic_only','take_fixture_unproven','capture_disposed','saved_take_not_witnessed',
    'saved_take_identity_unavailable','saved_evidence_read_timeout','saved_evidence_query_error','shown_witness_after_hold_window',
    'no_successful_generation_observed','saved_prompt_inputs_unavailable','server_authority_readback_unavailable','rendered_pair_unavailable',
    'saved_inputs_query_error','saved_inputs_missing','saved_inputs_expired','saved_inputs_malformed']);
const BINDING=set(['authoritative_prompt_inputs_or_generation_receipt_unavailable','generation_receipt_shape_unavailable']);
const CLAIM=set(['window-not-observed','no-session','not-saved-in-window','owner-read-failed','target-expired','pair-not-saved-in-window',
    'target-inconsistent','nonblank-ambiguous','visible-claim-failed','journey-document-changed','reopen-window-not-isolated','route-not-opened',
    'identity-unread','view-unread','window-changed','visible-after-expiry','transcript-unread','pair-not-saved',
    // #2272 option B: an expired take showed a saved action, but its saved signal was not read or yields no action to compare.
    'next-action-unverified']);
const NUMERIC=set(['not-observed','unknown','numeric-source-not-run','source-recommendation-unavailable','source-recommendation-evidence-unavailable',
    'linked-attempt-unavailable','latest-attempt-order-ambiguous','completed-comparable-repeat-unavailable','source-evaluation-unavailable',
    'source-evaluation-ineligible-or-incomplete','saved-session-unavailable','numeric-panel-not-settled','numeric-ui-observation-unavailable',
    'source-comparison-evidence-unavailable','filler-methods-differ',
    // rwtHarnessParity.ts numericHoldReason: what the check needs was not read, or the repeat is not linked exactly once.
    'first-take-evaluation-unread','repeat-evaluation-unread','repeat-link-unread','repeat-not-linked','repeat-linked-more-than-once']);
const ELIGIBILITY=set(['absent','unread','contradictory','ineligible']);
const EXCLUSION=set(['not_completed','too_short','too_few_words','no_transcript','no_clarity_evidence','unverified_attribution','engine_not_comparable','unknown']);
const SIGNAL=set(['saved-signal-unread','saved-signal-none','saved-signal-invalid','saved-signal-without-a-line','saved-signal-usable']);
const DIFFERS=new Map([
    ['two saved coaching pairs are needed to compare','two-saved-pairs-needed'],
    ['the two takes\' saved evidence did not differ, so identical advice proves nothing','saved-evidence-did-not-differ'],
    ['a captured take lacks proven saved-input generation binding','take-binding-unproven'],
    ['the coaching step did not settle','coaching-step-did-not-settle'],
    ['later provider sends were withheld; distinct saved replies are checked in controlled CI','later-sends-withheld'],
    ['the Focus coaching step did not settle, so there is no coaching to compare','coaching-step-did-not-settle'],
    ['not exercised: the coaching provider was unavailable (EXTERNAL is not in the Focus scope for this row, so it stays HOLD)','coaching-provider-unavailable'],
    ['two saved takes (the first and the Practice-again take) are needed to compare','two-saved-takes-needed'],
    ['the Practice-again take is not a distinct saved take','repeat-not-a-distinct-take'],
    ['no coaching witness was captured for the takes','no-coaching-witness'],
    // J1.b D2 (PO 2026-12-20): the repeat's scripted change in coached behaviour, unproven (its reason is in SCRIPTED).
    ['the repeat\'s change in coached behaviour was not proven','repeat-behaviour-change-unproven'],
]);
// rwtRetentionSuccession.ts: scriptedChangeVerdict reasons, and retentionSuccessionVerdict reasons for the J1.b retention row.
const SCRIPTED=set(['repeat-audio-device','repeat-audio-mixed','repeat-audio-none','repeat-audio-unknown','filler-totals-unread',
    'behaviour-not-changed','first-coaching-not-on-fillers']);
const RETENTION=set(['takes-not-identified','successor-is-predecessor','before-unreadable','before-identity-mismatch',
    'before-not-before-successor-save','deleted-before-successor-save','before-inconsistent','successor-save-unconfirmed',
    'successor-save-not-observed','after-unreadable','after-identity-mismatch','after-not-after-ack','retained-after-successor-save',
    'after-inconsistent','residue-after-expiry','save-order-unknown']);
/**
 * Nightly 51804393186, J5.c: its watchdog held and the private receipt is gone, so nobody can say why. A held `fail-early watchdog` row of any
 * J3-J7 suite names each count that is above zero (rwtWatchdog.ts `observation`) with that count, capped at 9+, and why a page was unproven.
 * Names and small counts only: no url, page, event or body.
 */
const WATCHDOG='fail-early watchdog',WATCHDOG_COUNTS=['unidentifiedFailures','unresolvedIdentity','unprovenPages','unattributedRequests','provenanceConflicts','releaseUnattested','blindBeacons'];
const WATCHDOG_CAUSES=set(['never-live','source-lost','detach-awaiting-close','continuation-unacknowledged','continuation-refused',
    'continuation-settled-after-close','closed-with-continuation-pending']);
const COUNTS=['1','2','3','4','5','6','7','8','9+'];
const watchdog=e=>{
    // Only J5.c's and J6's rows state `unidentifiedFailures`: a failure that was read but could not be tied to its page.
    const counts=WATCHDOG_COUNTS.map(k=>[k,k==='unidentifiedFailures'?e?.[k]??0:e?.[k]]);
    if(counts.some(([,n])=>!Number.isSafeInteger(n)||n<0))return [UNLISTED];
    const held=counts.filter(([,n])=>n>0).map(([k,n])=>'watchdog:'+k+':'+(n>8?'9+':n));
    const causes=typeof e.unprovenCauses==='string'&&e.unprovenCauses?e.unprovenCauses.split(',').slice(0,8).map(c=>named(WATCHDOG_CAUSES,c,'watchdog-page:')):[];
    if(held.length)return [...held,...causes].slice(0,10);
    return e.domReads===0&&e.watchedEvents===0?['watchdog:never-observed']:[UNLISTED];
};
const {READBACK_HOLD_CAUSES}=require('./j8-receipt-mapping.cjs');
/** The readback settles this row, so its reasons come from the readback's own verdict file, not from the receipt. */
const RECEIVED='journey telemetry received',RECEIVED_CODES=set([...READBACK_HOLD_CAUSES,'readback-result-missing','readback-binding-missing']);
const received=readback=>!Array.isArray(readback?.journeys)?['readback-result-missing']
    :[...(readback.missingBindings?.length?['readback-binding-missing']:[]),...readback.journeys.filter(j=>j?.verdict==='HOLD').map(j=>named(RECEIVED_CODES,j.cause))];
const named=(allowed,value,prefix='')=>typeof value==='string'&&allowed.has(value)?prefix+value:UNLISTED;
/** Both binding rows: the take whose evidence was missing, or each take whose binding was not proven. */
const bindingHold=e=>e?.reason!==undefined
        ?[named(TAKE,e.reason,['first','repeat'].includes(e.take)?e.take+':':'')]
        :['first','repeat'].filter(t=>e?.[t+'Binding']==='HOLD').map(t=>named(BINDING,e[t+'Reason'],t+':'));
const READERS=new Map([
    ['coaching prompt binding',bindingHold],['first take coaching prompt binding',bindingHold],
    ['coaching differs between takes',(e,detail)=>[DIFFERS.get(detail)??UNLISTED,
        ...(DIFFERS.get(detail)==='repeat-behaviour-change-unproven'?[named(SCRIPTED,e?.scripted,'scripted:')]:[])]],
    ['retention expired the earlier take as designed',e=>[named(RETENTION,e?.reason)]],
    // Each take's witness says why it has no saved pair, when that is the reason.
    ['Focus coaching differs between takes',(e,detail)=>[DIFFERS.get(detail)??UNLISTED,...['first','repeat'].flatMap(t=>
        String(e?.[t+'Witness']??'').startsWith('hold:')?[named(TAKE,e[t+'Witness'].slice(5),t+':')]:[])]],
    ['interrupted take coaching saved and shown in its saved review',e=>['timing','visible'].filter(c=>e?.[c+'Claim']==='HOLD')
        .map(c=>named(CLAIM,e[c+'Reason'],c+':'))],
    ['saved and displayed comparison numbers match',e=>[named(NUMERIC,e?.reason),
        ...(e?.repeatEligibility===undefined||e.repeatEligibility==='eligible'?[]:[named(ELIGIBILITY,e.repeatEligibility,'repeat:')]),
        ...(typeof e?.repeatExclusions==='string'&&e.repeatExclusions?e.repeatExclusions.split(',').slice(0,8).map(x=>named(EXCLUSION,x,'repeat-excluded:')):[])]],
    ['"From this session" evidence',e=>[named(SIGNAL,e?.savedSignal)]],
]);
/** Every code this module can publish, for the disposition's own re-check. */
const HOLD_CODES=new Set([UNLISTED,...RECEIVED_CODES,...TAKE,...CLAIM,...NUMERIC,...SIGNAL,...DIFFERS.values(),
    ...['first','repeat'].flatMap(t=>[...TAKE,...BINDING].map(v=>t+':'+v)),...['timing','visible'].flatMap(c=>[...CLAIM].map(v=>c+':'+v)),
    ...[...ELIGIBILITY].map(v=>'repeat:'+v),...[...EXCLUSION].map(v=>'repeat-excluded:'+v),
    ...[...SCRIPTED].map(v=>'scripted:'+v),...RETENTION,'watchdog:never-observed',
    ...WATCHDOG_COUNTS.flatMap(k=>COUNTS.map(n=>'watchdog:'+k+':'+n)),...[...WATCHDOG_CAUSES].map(v=>'watchdog-page:'+v)]);

/** The codes of one held J1 or J3 check, or of any suite's held watchdog, from its single matching receipt row; null for anything else. */
function observedHoldCodes(row,raw,suite,readback){
    if(SUITES.has(suite)&&row?.verdict==='HOLD'&&row.step===RECEIVED)return [...new Set(received(readback))].slice(0,10);
    const read=row?.verdict!=='HOLD'?undefined:row.step===WATCHDOG?watchdog:SUITES.has(suite)?READERS.get(row.step):undefined;
    if(!read)return null;
    const matches=raw.filter(x=>x?.step===row.step);
    if(matches.length!==1||matches[0].verdict!=='HOLD')return null;
    const codes=[...new Set(read(matches[0].evidence,matches[0].detail))];
    return codes.length?codes:[UNLISTED];
}
/** Re-checked at publication: only listed codes, at most ten; anything malformed publishes nothing. */
const publishedHoldCodes=codes=>Array.isArray(codes)&&codes.length>0&&codes.length<=10&&codes.every(c=>HOLD_CODES.has(c))?[...codes]:null;

/** J1.e's own closed hold codes (trial-refusal-receipts.cjs). */
const REFUSAL_HOLD_CODES=Object.freeze(['coaching-answer-unobserved','coaching-answer-unexpected-status','coaching-answer-unbound','coaching-take-unproven']);
module.exports={DIFFERS,HOLD_CODES,HOLD_CODE_SUITES:SUITES,WATCHDOG_CAUSES,WATCHDOG_COUNTS,REFUSAL_HOLD_CODES,UNLISTED,observedHoldCodes,publishedHoldCodes};
