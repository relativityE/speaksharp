"use strict";
/**
 * PO 12-20: why a held Open Mic (J1) check is on hold, as fixed codes only. A nightly receipt stays private, so without these a
 * HOLD names the check and nothing else. Every code is one of the reviewed names below, each a literal its producer writes
 * (rwtCoachingCollector.ts, rwtCoachingEvidence.ts, rwtCoachingConsistency.ts, rwtInterruptedTakeClaims.ts, rwtNumericActive.ts,
 * rwtHarnessParity.ts, rwtJourney.ts). Any other value becomes `reason-unlisted` and is never copied. Never changes a verdict.
 */
const J1_SUITE='open-mic-first-session';
const UNLISTED='reason-unlisted';
const set=list=>new Set(list);
const TAKE=set(['private_evidence_destination_not_configured','private_evidence_destination_not_absolute',
    'private_evidence_destination_inside_forbidden_tree','collector_synthetic_only','capture_disposed','saved_take_not_witnessed',
    'saved_take_identity_unavailable','saved_evidence_read_timeout','saved_evidence_query_error','shown_witness_after_hold_window',
    'no_successful_generation_observed','saved_prompt_inputs_unavailable','server_authority_readback_unavailable','rendered_pair_unavailable',
    'saved_inputs_query_error','saved_inputs_missing','saved_inputs_expired','saved_inputs_malformed']);
const BINDING=set(['authoritative_prompt_inputs_or_generation_receipt_unavailable','generation_receipt_shape_unavailable']);
const CLAIM=set(['window-not-observed','no-session','not-saved-in-window','owner-read-failed','target-expired','pair-not-saved-in-window',
    'target-inconsistent','nonblank-ambiguous','visible-claim-failed','journey-document-changed','reopen-window-not-isolated','route-not-opened',
    'identity-unread','view-unread','window-changed','visible-after-expiry','transcript-unread','pair-not-saved']);
const NUMERIC=set(['not-observed','unknown','numeric-source-not-run','source-recommendation-unavailable','source-recommendation-evidence-unavailable',
    'linked-attempt-unavailable','latest-attempt-order-ambiguous','completed-comparable-repeat-unavailable','source-evaluation-unavailable',
    'source-evaluation-ineligible-or-incomplete','saved-session-unavailable','numeric-panel-not-settled','numeric-ui-observation-unavailable',
    'source-comparison-evidence-unavailable']);
const ELIGIBILITY=set(['absent','unread','contradictory','ineligible']);
const EXCLUSION=set(['not_completed','too_short','too_few_words','no_transcript','no_clarity_evidence','unverified_attribution','engine_not_comparable','unknown']);
const SIGNAL=set(['saved-signal-unread','saved-signal-none','saved-signal-invalid','saved-signal-without-a-line','saved-signal-usable']);
const DIFFERS=new Map([
    ['two saved coaching pairs are needed to compare','two-saved-pairs-needed'],
    ['the two takes\' saved evidence did not differ, so identical advice proves nothing','saved-evidence-did-not-differ'],
    ['a captured take lacks proven saved-input generation binding','take-binding-unproven'],
    ['the coaching step did not settle','coaching-step-did-not-settle'],
    ['later provider sends were withheld; distinct saved replies are checked in controlled CI','later-sends-withheld'],
]);
const named=(allowed,value,prefix='')=>typeof value==='string'&&allowed.has(value)?prefix+value:UNLISTED;
const READERS=new Map([
    ['coaching prompt binding',e=>e?.reason!==undefined
        ?[named(TAKE,e.reason,['first','repeat'].includes(e.take)?e.take+':':'')]
        :['first','repeat'].filter(t=>e?.[t+'Binding']==='HOLD').map(t=>named(BINDING,e[t+'Reason'],t+':'))],
    ['coaching differs between takes',(e,detail)=>[DIFFERS.get(detail)??UNLISTED]],
    ['interrupted take coaching saved and shown in its saved review',e=>['timing','visible'].filter(c=>e?.[c+'Claim']==='HOLD')
        .map(c=>named(CLAIM,e[c+'Reason'],c+':'))],
    ['saved and displayed comparison numbers match',e=>[named(NUMERIC,e?.reason),
        ...(e?.repeatEligibility===undefined||e.repeatEligibility==='eligible'?[]:[named(ELIGIBILITY,e.repeatEligibility,'repeat:')]),
        ...(typeof e?.repeatExclusions==='string'&&e.repeatExclusions?e.repeatExclusions.split(',').slice(0,8).map(x=>named(EXCLUSION,x,'repeat-excluded:')):[])]],
    ['"From this session" evidence',e=>[named(SIGNAL,e?.savedSignal)]],
]);
/** Every code this module can publish, for the disposition's own re-check. */
const HOLD_CODES=new Set([UNLISTED,...TAKE,...CLAIM,...NUMERIC,...SIGNAL,...DIFFERS.values(),
    ...['first','repeat'].flatMap(t=>[...TAKE,...BINDING].map(v=>t+':'+v)),...['timing','visible'].flatMap(c=>[...CLAIM].map(v=>c+':'+v)),
    ...[...ELIGIBILITY].map(v=>'repeat:'+v),...[...EXCLUSION].map(v=>'repeat-excluded:'+v)]);

/** The codes of one held J1 check, from its single matching receipt row; null for any other suite, check or verdict. */
function observedHoldCodes(row,raw,suite){
    const read=suite===J1_SUITE&&row?.verdict==='HOLD'?READERS.get(row.step):undefined;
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
module.exports={HOLD_CODES,REFUSAL_HOLD_CODES,UNLISTED,observedHoldCodes,publishedHoldCodes};
