'use strict';
// R3 #2176 (#2187): the repeat practises the first take's ONE saved action, never the AI sentence. This oracle derives that
// action itself from the first take's saved, content-free evidence (Open Mic: sessions.next_action_signal; Focus Points: the
// per-point objective_evidence verdicts in point order), with its own copy of the product's words, then checks the shown
// target and the stored open attempt against it, and that the saved evidence still gives the same action after the repeat.
// Neither input is purged by transcript retention, so there is no expiry exception. With no saved action, no target may be
// shown or stored (an invented one is FAIL); the row is HOLD because there is no target to keep.
const crypto=require('node:crypto');
const SAVED_ACTION_CRITERION='repeat_saved_action_v1';
const LEGACY_AI_CRITERION='repeat_cached_instruction_v1';
const PENDING_TEXT='Checking this review’s practice target…';
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const actionHash=(kind,instruction)=>hash([SAVED_ACTION_CRITERION,kind,instruction]);
// frontend/src/contracts/pacePractice.ts and services/review/savedNextAction.ts, restated: the oracle never imports product code.
const PACE={fast:'Slow toward 150 words per minute.',slow:'Lift pace toward 130 words per minute.'};
const SIGNAL_KEYS=['actionCode','comparator','metric','reasonCode','templateVersion','value'];
const VERDICTS=new Set(['detected','not_detected','unavailable']);
/** Open Mic: {kind:'pace',instruction}, null (no pace change asked, or no signal), or 'invalid' (not a saved signal shape). */
function paceAction(signal){
 if(signal===null||signal===undefined)return null;
 if(typeof signal!=='object'||Array.isArray(signal)||Object.keys(signal).sort().join()!==SIGNAL_KEYS.join()||signal.templateVersion!=='rec_v1'||typeof signal.value!=='number'||!Number.isFinite(signal.value))return 'invalid';
 if(signal.metric!=='wpm'||!(signal.value>0))return null;
 if(signal.reasonCode==='PACE_TOO_FAST'&&signal.actionCode==='SLOW_DOWN'&&signal.comparator==='above_target')return{kind:'pace',instruction:PACE.fast};
 if(signal.reasonCode==='PACE_TOO_SLOW'&&signal.actionCode==='SPEED_UP'&&signal.comparator==='below_target')return{kind:'pace',instruction:PACE.slow};
 return null;
}
/** Focus Points: the points saved as not detected, in point order ("Cover point 2 next run."). */
function focusAction(verdicts){
 if(!Array.isArray(verdicts)||verdicts.length===0||verdicts.some(v=>v!==null&&!VERDICTS.has(v)))return 'invalid';
 const missed=verdicts.flatMap((v,i)=>v==='not_detected'?['point '+(i+1)]:[]);
 if(missed.length===0)return null;
 const named=missed.length===1?missed[0]:missed.slice(0,-1).join(', ')+' and '+missed[missed.length-1];
 return{kind:'focus_coverage',instruction:'Cover '+named+' next run.'};
}
/** source: the first take's sessions row ({id,user_id,product,next_action_signal}); verdicts: Focus results in point order. */
function expectedSavedAction({source,verdicts}){
 if(!source)return 'invalid';
 if(source.product==='open_mic')return Object.hasOwn(source,'next_action_signal')?paceAction(source.next_action_signal):'invalid';
 if(source.product==='focus_points')return focusAction(verdicts);
 return 'invalid';
}
/** Phase recording: does what the page showed and stored name `expected` for this owner, source and Focus set? */
function displayedTargetVerdict({expected,raw,shown,ownerId,source,focus}){
 const t=raw&&typeof raw==='object'?raw.repeatTarget:undefined;
 if(expected===null)return t===undefined&&shown===null?{status:'HOLD',reason:'no_saved_action'}:{status:'FAIL',reason:'invented_target'};
 if(shown===null)return{status:'HOLD',reason:'no_target_shown'};
 if(t&&t.criterion===LEGACY_AI_CRITERION)return{status:'FAIL',reason:'legacy_ai_target'};
 const ok=!!t&&raw.userId===ownerId&&raw.sourceSessionId===source.id&&t.version===1&&t.criterion===SAVED_ACTION_CRITERION&&t.product===source.product
  &&t.instructionHash===actionHash(expected.kind,expected.instruction)&&shown===expected.instruction
  &&(!focus?t.focus===undefined:(t.focus?.briefId===focus.briefId&&t.focus?.projectId===focus.projectId&&t.focus?.setHash===focus.setHash));
 return ok?{status:'PASS',reason:'shown_and_stored_saved_action'}:{status:'FAIL',reason:'displayed_target_mismatch'};
}
/** After the repeat: the same take, owner and product, and its saved evidence still gives the same action. */
function savedActionKeptVerdict({before,after,ownerId,expected,afterVerdicts}){
 if(!before||!after||before.id!==after.id||before.user_id!==ownerId||after.user_id!==ownerId||before.product!==after.product)return{status:'FAIL',reason:'owner_take_product_changed'};
 const now=expectedSavedAction({source:after,verdicts:afterVerdicts});
 if(now==='invalid')return{status:'HOLD',reason:'saved_evidence_unreadable_after_repeat'};
 const same=now!==null&&expected!==null&&now.kind===expected.kind&&now.instruction===expected.instruction;
 return same?{status:'PASS',reason:'saved_action_unchanged'}:{status:'FAIL',reason:'saved_action_changed'};
}
module.exports={SAVED_ACTION_CRITERION,LEGACY_AI_CRITERION,PENDING_TEXT,actionHash,expectedSavedAction,displayedTargetVerdict,savedActionKeptVerdict};
