'use strict';
// #2187 (Sam's call on review P2: "Keep What went well; omit the independent AI action when a saved action exists").
// Offline controls for the harness ports: the shown next step is the AI's own or this take's saved action, never both,
// and a saved action is accepted only when it is the take's own and the AI's step is absent. Synthetic DOM; no browser.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const shown=require('../oracles/pure/shownNext.cjs');
const {waitCurrentCoaching}=require('../oracles/coaching-readiness.cjs');
const collector=require('../oracles/pure/coachingCollectorSelected.cjs');
const ID='00000000-0000-4000-8000-0000000000a2',OTHER='00000000-0000-4000-8000-0000000000b3';
const norm=t=>t.toLowerCase().replace(/\s+/g,' ').trim();

// A tiny synthetic DOM: enough for the in-page collectors (querySelector(All) by test id, attributes, visibility).
function el(testid,{text='',attrs={},children=[],hidden=false}={}){const n={testid,attrs,children,hidden,get innerText(){return hidden?'':text;},getAttribute:k=>k in attrs?attrs[k]:null,getClientRects:()=>hidden?[]:[{}],
 querySelectorAll(sel){const want=/data-testid="([^"]+)"/.exec(sel)[1];const ready=/data-review-state="([^"]+)"/.exec(sel)?.[1];const out=[];const walk=x=>{for(const c of x.children){if(c.testid===want&&(!ready||c.attrs['data-review-state']===ready))out.push(c);walk(c);}};walk(n);return out;},
 querySelector(sel){return this.querySelectorAll(sel)[0]||null;}};return n;}
function withDom(root,fn){const g=globalThis,prev={document:g.document,getComputedStyle:g.getComputedStyle};g.document={documentElement:root,querySelector:s=>root.querySelector(s)};g.getComputedStyle=e=>({visibility:e.hidden?'hidden':'visible'});try{return fn();}finally{g.document=prev.document;g.getComputedStyle=prev.getComputedStyle;}}
const actionEl=(session=ID,title='Slow toward 150 words per minute')=>el('review-next-action',{attrs:{'data-next-action-session':session},children:[el('review-next-action-title',{text:title})]});
const page=(pairChildren,{persisted=ID}={})=>{const pair=el('ai-suggestions-pair',{children:pairChildren});const card=el('ai-suggestions-card',{attrs:{'data-review-state':'ready'},children:[pair]});const root=el('html',{attrs:{'data-session-persisted-id':persisted,'data-session-persisted':'true'},children:[card]});return {evaluate:async(fn,arg)=>withDom(root,()=>fn(arg))};};

test('shownNext port: classification, agreement and the rendered record match the TS helper',()=>{
 assert.deepEqual(shown.classifyShownNext({aiSteps:[' Pause. '],actions:[]}),{kind:'ai',text:'Pause.'});
 assert.deepEqual(shown.classifyShownNext({aiSteps:[],actions:[{sessionId:ID,title:' Lift. '}]}),{kind:'saved_action',sessionId:ID,title:'Lift.'});
 for(const raw of [{aiSteps:['Pause.'],actions:[{sessionId:ID,title:'Lift.'}]},{aiSteps:[],actions:[{sessionId:ID,title:'Lift.'},{sessionId:ID,title:'Lift.'}]},{aiSteps:[],actions:[{sessionId:null,title:'Lift.'}]},{aiSteps:[],actions:[{sessionId:ID,title:' '}]},{aiSteps:['a','b'],actions:[]}])
  assert.deepEqual(shown.classifyShownNext(raw),{kind:'conflict'});
 assert.equal(shown.shownNextAgrees({kind:'saved_action',sessionId:ID,title:'Lift.'},ID,'Pause.',norm),true);
 assert.equal(shown.shownNextAgrees({kind:'saved_action',sessionId:OTHER,title:'Lift.'},ID,'Pause.',norm),false);
 assert.equal(shown.shownNextAgrees({kind:'ai',text:'Something else.'},ID,'Pause.',norm),false);
 assert.equal(shown.shownNextAgrees({kind:'conflict'},ID,'Pause.',norm),false);
 assert.deepEqual(shown.renderedCoachingOf('gemini_coaching_v1','Clear.',{kind:'saved_action',sessionId:ID,title:'Lift.'},ID),{version:'gemini_coaching_v1',what_worked:'Clear.',next_action_session_id:ID});
 assert.equal(shown.renderedCoachingOf('gemini_coaching_v1','Clear.',{kind:'saved_action',sessionId:OTHER,title:'Lift.'},ID),null);
});
test('readShownNext: an unreadable scope is a conflict, never a pass',async()=>{
 assert.deepEqual(await shown.readShownNext({first(){return this;},evaluate:async()=>{throw Error('detached');}}),{kind:'conflict'});
 assert.deepEqual(await shown.readShownNext({}),{kind:'conflict'});
});
test('live pair read: the AI pair without an action, or "What went well" bound to this take\'s saved action',async()=>{
 assert.deepEqual(await collector.readLiveCoachingPair(page([el('review-what-went-well',{text:'Clear.'}),el('review-try-next',{text:'Pause.'})]),'open_mic'),
  {sessionId:ID,pair:{version:'gemini_coaching_v1',what_worked:'Clear.',what_to_try_next:'Pause.'}});
 assert.deepEqual(await collector.readLiveCoachingPair(page([actionEl(),el('review-what-went-well',{text:'Clear.'})]),'focus_points'),
  {sessionId:ID,pair:{version:'gemini_coaching_focus_v1',what_worked:'Clear.',next_action_session_id:ID}});
 // A hidden AI step is not shown, so the bound action alone stands.
 assert.ok((await collector.readLiveCoachingPair(page([actionEl(),el('review-what-went-well',{text:'Clear.'}),el('review-try-next',{text:'Pause.',hidden:true})]),'open_mic'))?.pair.next_action_session_id===ID);
});
test('live pair read controls: another take\'s action, the AI step beside the action, an empty title or no "What went well" → null',async()=>{
 for(const children of [[actionEl(OTHER),el('review-what-went-well',{text:'Clear.'})],[actionEl(),el('review-what-went-well',{text:'Clear.'}),el('review-try-next',{text:'Pause.'})],[actionEl(ID,''),el('review-what-went-well',{text:'Clear.'})],[actionEl(),actionEl(),el('review-what-went-well',{text:'Clear.'})],[actionEl()]])
  assert.equal(await collector.readLiveCoachingPair(page(children),'open_mic'),null);
});
test('readiness: a bound saved action is ready; one bound to another take never is',async()=>{
 const run=pair=>{let t=0;return waitCurrentCoaching({sessionId:ID,readPair:async()=>pair,readState:async()=>'loading',now:()=>t,sleep:async ms=>{t+=ms;},timeoutMs:600});};
 assert.equal((await run({sessionId:ID,pair:{what_worked:'Clear.',next_action_session_id:ID}})).status,'READY');
 assert.equal((await run({sessionId:ID,pair:{what_worked:'Clear.',next_action_session_id:OTHER}})).status,'TIMEOUT');
 assert.equal((await run({sessionId:ID,pair:{what_worked:' ',next_action_session_id:ID}})).status,'TIMEOUT');
});
test('wiring: the restored review, the detail-page read and the ceiling verdict use the ported helper and the model\'s own pair',()=>{
 const focus=fs.readFileSync(path.join(__dirname,'../focus-controls.cjs'),'utf8'),idx=fs.readFileSync(path.join(__dirname,'../oracles/index.cjs'),'utf8');
 assert.equal((focus.match(/readRestored\(page,before\.coaching,sessionId\)/g)||[]).length,2);
 assert.ok(focus.includes("shownNext.shownNextAgrees(shown,sessionId,pair.what_to_try_next,normalize)"));
 assert.ok(!/getByTestId\('review-try-next'\)/.test(focus+idx),'no direct AI-step read remains');
 assert.ok(idx.includes("shownNext.renderedCoachingOf(product==='focus_points'?'gemini_coaching_focus_v1':'gemini_coaching_v1',well,shown,id)"));
 assert.ok(idx.includes("const ai=x.take.authorityReceipt.ai_suggestions,pair={well:ai.what_worked,next:ai.what_to_try_next};"));
});
