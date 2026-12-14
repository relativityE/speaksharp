'use strict';
// OFFLINE ONLY. R3 #2176 (#2187): the repeat target is the first take's saved action, derived by the oracle from saved evidence.
const test=require('node:test'),assert=require('node:assert/strict');const crypto=require('node:crypto');
const sa=require('../oracles/repeat-target-retention.cjs'),{createOracles}=require('../oracles/index.cjs');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const uid='11111111-1111-4111-8111-111111111111',A='22222222-2222-4222-8222-222222222222',B='33333333-3333-4333-8333-333333333333';
const FAST={reasonCode:'PACE_TOO_FAST',actionCode:'SLOW_DOWN',metric:'wpm',value:172,comparator:'above_target',templateVersion:'rec_v1'};
const SLOW={reasonCode:'PACE_TOO_SLOW',actionCode:'SPEED_UP',metric:'wpm',value:104,comparator:'below_target',templateVersion:'rec_v1'};
const ON_TRACK={reasonCode:'ON_TRACK',actionCode:'MAINTAIN',metric:'wpm',value:140,comparator:'within_target',templateVersion:'rec_v1'};
test('Open Mic: the saved pace cue gives the product action words; on track or no cue is no action; a malformed cue is unreadable',()=>{
 assert.deepEqual(sa.expectedSavedAction({source:{product:'open_mic',next_action_signal:FAST}}),{kind:'pace',instruction:'Slow toward 150 words per minute.'});
 assert.deepEqual(sa.expectedSavedAction({source:{product:'open_mic',next_action_signal:SLOW}}),{kind:'pace',instruction:'Lift pace toward 130 words per minute.'});
 assert.equal(sa.expectedSavedAction({source:{product:'open_mic',next_action_signal:ON_TRACK}}),null);
 assert.equal(sa.expectedSavedAction({source:{product:'open_mic',next_action_signal:null}}),null);
 assert.equal(sa.expectedSavedAction({source:{product:'open_mic',next_action_signal:{...FAST,note:'speed up'}}}),'invalid');
 assert.equal(sa.expectedSavedAction({source:{product:'open_mic'}}),'invalid');
});
test('Focus: the points saved as not detected, in point order; none missed is no action; no points or an unknown verdict is unreadable',()=>{
 const f=v=>sa.expectedSavedAction({source:{product:'focus_points'},verdicts:v});
 assert.deepEqual(f(['detected','not_detected']),{kind:'focus_coverage',instruction:'Cover point 2 next run.'});
 assert.equal(f(['not_detected','not_detected','unavailable','not_detected']).instruction,'Cover point 1, point 2 and point 4 next run.');
 assert.equal(f(['not_detected',null,'not_detected']).instruction,'Cover point 1 and point 3 next run.');
 assert.equal(f(['detected',null,'unavailable']),null);
 assert.equal(f([]),'invalid');assert.equal(f(['missed']),'invalid');
});
const focus={briefId:'brief-1',projectId:'proj-1',setHash:hash(['focus_set_v1','proj-1','brief-1','Topic',['One','Two']])};
const raw=(instruction,over={})=>({userId:uid,sourceSessionId:A,repeatTarget:{version:1,criterion:sa.SAVED_ACTION_CRITERION,product:'focus_points',instructionHash:sa.actionHash('focus_coverage',instruction),focus:{...focus},...over}});
const ACTION={kind:'focus_coverage',instruction:'Cover point 2 next run.'},SOURCE={id:A,user_id:uid,product:'focus_points'};
const shown=(r,s,expected=ACTION)=>sa.displayedTargetVerdict({expected,raw:r,shown:s,ownerId:uid,source:SOURCE,focus});
test('the shown and stored saved action of this owner, take and Focus set passes',()=>assert.equal(shown(raw(ACTION.instruction),ACTION.instruction).status,'PASS'));
test('same take and same points, but the wrong action shown and stored, FAILs',()=>{const r=shown(raw('Cover point 1 next run.'),'Cover point 1 next run.');assert.deepEqual(r,{status:'FAIL',reason:'displayed_target_mismatch'});});
test('right words with the wrong stored action, or the right stored action under other words, FAIL',()=>{assert.equal(shown(raw('Cover point 1 next run.'),ACTION.instruction).status,'FAIL');assert.equal(shown(raw(ACTION.instruction),'Speed up and fill the pauses.').status,'FAIL');});
test('the legacy AI-sentence target is its own FAIL',()=>assert.deepEqual(shown(raw('x',{criterion:sa.LEGACY_AI_CRITERION}),'Speed up and fill the pauses.'),{status:'FAIL',reason:'legacy_ai_target'}));
for(const[name,r]of [['another owner',{...raw(ACTION.instruction),userId:'other'}],['another take',{...raw(ACTION.instruction),sourceSessionId:B}],['another product',raw(ACTION.instruction,{product:'open_mic'})],['another brief',raw(ACTION.instruction,{focus:{...focus,briefId:'brief-2'}})],['another set',raw(ACTION.instruction,{focus:{...focus,setHash:'0'.repeat(64)}})],['the pace kind',raw(ACTION.instruction,{instructionHash:sa.actionHash('pace',ACTION.instruction)})],['no stored target',{userId:uid,sourceSessionId:A}]])test('a target bound to '+name+' FAILs',()=>assert.equal(shown(r,ACTION.instruction).status,'FAIL'));
test('no saved action: nothing shown or stored HOLDs; any shown or stored target is invented and FAILs',()=>{
 assert.deepEqual(shown({userId:uid,sourceSessionId:A},null,null),{status:'HOLD',reason:'no_saved_action'});
 assert.deepEqual(shown(raw(ACTION.instruction),null,null),{status:'FAIL',reason:'invented_target'});
 assert.deepEqual(shown(null,'',null),{status:'FAIL',reason:'invented_target'});
});
test('a saved action never shown HOLDs',()=>assert.deepEqual(shown(raw(ACTION.instruction),null),{status:'HOLD',reason:'no_target_shown'}));
test('after the repeat: same take and evidence keeps the action; changed evidence, owner, take or product FAIL; unreadable HOLDs',()=>{
 const before={id:A,user_id:uid,product:'open_mic',next_action_signal:FAST},exp=sa.expectedSavedAction({source:before});
 const k=(after,v)=>sa.savedActionKeptVerdict({before,after,ownerId:uid,expected:exp,afterVerdicts:v}).status;
 assert.equal(k({...before}),'PASS');assert.equal(k({...before,next_action_signal:SLOW}),'FAIL');assert.equal(k({...before,next_action_signal:ON_TRACK}),'FAIL');
 assert.equal(k({...before,user_id:'other'}),'FAIL');assert.equal(k({...before,id:B}),'FAIL');assert.equal(k({...before,product:'focus_points'}),'FAIL');
 assert.equal(k({...before,next_action_signal:{x:1}}),'HOLD');
 const fb={id:A,user_id:uid,product:'focus_points'},fexp=ACTION;const fk=v=>sa.savedActionKeptVerdict({before:fb,after:{...fb},ownerId:uid,expected:fexp,afterVerdicts:v}).status;
 assert.equal(fk(['detected','not_detected']),'PASS');assert.equal(fk(['not_detected','detected']),'FAIL');assert.equal(fk(['detected','detected']),'FAIL');
});
// The oracle itself, through its phases, with an in-memory owner read and page.
function run({product='focus_points',signal=FAST,verdicts=['detected','not_detected'],shownText,stored,after={}}={}){
 const pts=[{id:'p1',user_id:uid,brief_id:'brief-1',sort_order:0,label:'One'},{id:'p2',user_id:uid,brief_id:'brief-1',sort_order:1,label:'Two'}];
 const ev=v=>v.flatMap((x,i)=>x===null?[]:[{id:'e'+i+Math.random(),user_id:uid,session_id:'os-'+(v===verdicts?'A':'X'),brief_point_id:pts[i].id,verdict:x}]);
 const db={sessions:[{id:A,user_id:uid,product,next_action_signal:signal,ai_suggestions:{version:'gemini_coaching_v1',what_to_try_next:'Speed up and fill the pauses.'}}],
  objective_session:[{id:'os-A',user_id:uid,brief_id:'brief-1',source_session_id:A},{id:'os-B',user_id:uid,brief_id:'brief-1',source_session_id:B}],
  objective_brief:[{id:'brief-1',user_id:uid,project_id:'proj-1',event_goal:'Topic'}],objective_brief_point:pts,
  objective_evidence:[...ev(verdicts).map(r=>({...r,session_id:'os-A'})),{id:'eb',user_id:uid,session_id:'os-B',brief_point_id:'p1',verdict:'detected'}],
  progress_recommendations:[]};
 const selects=[];let phase='begin';
 const page={on(){},off(){},waitForTimeout:async()=>{},evaluate:async(fn,arg)=>{
  if(typeof arg==='string')return {present:shownText!==undefined,unavailable:false,text:shownText??null,raw:stored===undefined?null:stored};
  const u=new URL(arg.url),table=u.pathname.split('/').pop();selects.push(table+':'+u.searchParams.get('select'));
  if(phase==='judge'&&table==='sessions')Object.assign(db.sessions[0],after.session||{});
  if(phase==='judge'&&table==='objective_evidence'&&after.verdicts){db.objective_evidence=[...ev(after.verdicts).map(r=>({...r,session_id:'os-A'})),db.objective_evidence.at(-1)];}
  let rs=db[table]||[];for(const[k,v]of u.searchParams)if(!['select','offset','limit','order'].includes(k))rs=rs.filter(r=>String(r[k])===v.replace(/^eq\./,''));
  return {data:rs,error:null};}};
 const c={caseId:product==='open_mic'?'AHT-01':'AHT-02',campaignId:'offline',account:{id:uid},targetUrl:'https://unit.invalid',readback:{origin:'https://unit.invalid',projectRef:'unit',anonKey:'public-unit-key',schemaSha256:'a'.repeat(64),ownerReadApproved:true,rlsReadQualificationReceipt:'private/unit.json'}};
 const written=[];const o=createOracles({context:{newPage:async()=>assert.fail('no extra page before the recommendation read')},caseConfig:c,writeEvidence:async(n,v)=>{written.push(v);return n;}});
 return {async go(){await o.sameTarget({phase:'begin',page,baselineId:A});await o.sameTarget({phase:'recording',page});phase='judge';try{return await o.sameTarget({page,baselineId:A,repeatId:B});}finally{o.dispose?.();}},written,selects};
}
const focusStored=(instruction,over)=>({...raw(instruction,over)});
test('oracle: the shown Focus saved action reaches the progress step (target, kept action and set all pass); AI coaching is never read',async()=>{
 const r=run({shownText:'Cover point 2 next run.',stored:focusStored('Cover point 2 next run.')});
 await assert.rejects(r.go(),/one source recommendation unavailable/);assert.ok(r.selects.every(s=>!s.includes('ai_suggestions')));
});
test('oracle: same take and points with the wrong action shown and stored FAILs',async()=>{
 const r=await run({shownText:'Cover point 1 next run.',stored:focusStored('Cover point 1 next run.')}).go();
 assert.equal(r.result,'FAIL');
});
test('oracle: the AI sentence under the legacy criterion FAILs',async()=>{
 const r=run({shownText:'Speed up and fill the pauses.',stored:focusStored('x',{criterion:sa.LEGACY_AI_CRITERION})});const v=await r.go();
 assert.equal(v.result,'FAIL');assert.equal(r.written.at(-1).facts.displayedRepeatTarget,'legacy_ai_target');
});
test('oracle: every point detected and nothing shown is NOT RUN; a shown target is an invented one and FAILs',async()=>{
 assert.equal((await run({verdicts:['detected','detected']}).go()).result,'NOT RUN');
 assert.equal((await run({verdicts:['detected','detected'],shownText:'Cover point 2 next run.',stored:focusStored('Cover point 2 next run.')}).go()).result,'FAIL');
});
test('oracle: saved results that give another action after the repeat FAIL',async()=>{
 const r=await run({shownText:'Cover point 2 next run.',stored:focusStored('Cover point 2 next run.'),after:{verdicts:['not_detected','detected']}}).go();
 assert.equal(r.result,'FAIL');
});
test('oracle: Open Mic with contrary AI advice still expects the saved pace action',async()=>{
 const stored={userId:uid,sourceSessionId:A,repeatTarget:{version:1,criterion:sa.SAVED_ACTION_CRITERION,product:'open_mic',instructionHash:sa.actionHash('pace','Slow toward 150 words per minute.')}};
 await assert.rejects(run({product:'open_mic',shownText:'Slow toward 150 words per minute.',stored}).go(),/one source recommendation unavailable/);
 assert.equal((await run({product:'open_mic',shownText:'Speed up and fill the pauses.',stored}).go()).result,'FAIL');
});
