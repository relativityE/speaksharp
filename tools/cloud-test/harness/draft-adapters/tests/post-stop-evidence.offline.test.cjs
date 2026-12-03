'use strict';
// Executes the unchanged real adapter with synthetic external browser/readback/oracle I/O.
// No browser, account, provider, network, credential or admission operation occurs.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const root=path.join(__dirname,'..');
const adapters=require(path.join(root,'source-adapters.cjs'));
const ui=require(path.join(root,'browser-actions.cjs')),readback=require(path.join(root,'browser-readback.cjs'));
const observer=require(path.join(root,'browser-observers.cjs')),presentation=require(path.join(root,'presentation-controls.cjs'));
const focusControls=require(path.join(root,'focus-controls.cjs'));
const repeatProbes=require(path.join(root,'repeat-probes.cjs')),smokeTiming=require(path.join(root,'oracles/pure/smokeTiming.cjs'));
const {createCaseRecorder}=require('../../bundle/harness/case-results.cjs');
const manifest=require(path.join(root,'oracles/pure/fixture-manifest.json')).fixtures;
const {execFileSync}=require('node:child_process');
test('the 5a7 feedback product path is byte-identical to the originally inspected 663 source',()=>{
 const repo=path.resolve(root,'../../../..');
 const historical={
  'frontend/src/services/issueReportService.ts':'807f44d9d38ac4fb5b853b6475d4481f1b68738fbefcd0017dea2e9e1d8b5570',
  'frontend/src/components/IssueReportDialog.tsx':'1b8006e4cdbafbd6810d3dd1c9a4b13fcb5a2b6f2101c36fb60a1b6b45314c95',
  'frontend/src/services/telemetry/feedbackTelemetry.ts':'7b9a09ee584a30e87deb0042a11b769fe7c405030349013c438c560078e2ff39'};
 const current={...historical,
  'frontend/src/components/IssueReportDialog.tsx':'c6258be2c187ada555b4a2c0d509a20098f7607570f2a460053e97cde3c518b0'};
 const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 // An offline product snapshot is not authority to reuse the historical live adapter.
 for(const [file,expected] of Object.entries(historical)){
  for(const ref of ['5a7bf6a1cbd0fb2f4a1c2b363d891c8fcc462bd2','66328703bf47e865b730e229005411e78481d34c']){
   const source=execFileSync('git',['show',`${ref}:${file}`],{cwd:repo,stdio:['ignore','pipe','pipe']});
   assert.equal(digest(source),expected,`historical ${ref}:${file}`);
  }
  assert.equal(digest(fs.readFileSync(path.join(repo,file))),current[file],`current offline product input: ${file}`);
 }
});
async function execute(caseId,{staleOwner=false,coaching502=false,late502=false,unknownCaptureError=false,wrongSavedTake=false,falseFullFocus=false,wrongReopen=false,pcmReceipt=null,objectiveReceipt=null,saveFailure=false,finalWaitFailure=false,successfulCoaching=false,repeatWindowFailure=false,coachingBeginThrows=false,captureStalls=false}={}){
 const fixtureName=caseId==='AHT-01'?'open_mic_tts':caseId==='AHT-02'?'focus_points_tts':'focus_points_partial_tts';
 const fixture=manifest[fixtureName],contract=adapters.CONTRACTS[caseId],seen=[],writes=[],recorded=[];
 const c={caseId,campaignId:'UNIT-ONLY',sourceSha:adapters.SOURCE_SHA,servedSha:adapters.SOURCE_SHA,targetUrl:'https://unit.invalid',requiredAssertions:contract.rows,
  account:{id:'11111111-1111-4111-8111-111111111111',mode:'existing-disposable',preprovisionReceipt:'unit/pre.json',analyticsExclusionReceipt:'unit/analytics.json',dispositionReceipt:'unit/disposition.json',bindingReceiptSha256:'a'.repeat(64),effectiveFeatureAccessApproved:true},
  readback:{origin:'https://unit.invalid',projectRef:'unit',anonKey:'synthetic-public',schemaSha256:'a'.repeat(64),ownerReadApproved:true,rlsReadQualificationReceipt:'unit/rls.json'},
  observerSourceReviewed:true,observerQualificationReceipt:'unit/observer.json',takeCap:contract.takes,startPressCap:contract.startPresses,
  fixture:{name:fixtureName,sha256:fixture.sha256,launchSha256:fixture.sha256,speechDurationMs:Math.round(fixture.speechSeconds*1000)},
  oracleBindings:Object.fromEntries(contract.oracles.map(n=>[n,{sha256:'b'.repeat(64),reviewReceipt:'unit/review.json',module:'unit/'+n+'.cjs'}])),
  privateEvidenceProducers:{'coaching-authority':{reviewed:true}},pdfParser:{package:'pdfjs-dist',version:'4.10.38',sha256:'c'.repeat(64)}};
 if(caseId!=='AHT-01')c.focus={topic:fixture.topic,points:fixture.points,expectedFinal:fixture.expectedFinal,speechWindows:fixture.pointAudioWindows,expectsLive:fixture.pointAudioWindows.map(Boolean),newPoints:[fixture.points[0],fixture.points[1],'A closing promise we never make'],editedPoints:fixture.points.slice(0,3)};
 let closed=false,savedCount=0;const old=[];
 const patch=(o,k,v)=>{old.push([o,k,o[k]]);o[k]=v;};
 const page=Object.assign(new EventEmitter(),{setDefaultTimeout(){},setDefaultNavigationTimeout(){},waitForTimeout:async()=>{},waitForFunction:async()=>{if(finalWaitFailure)throw new Error('synthetic final wait failure');},isClosed:()=>closed,close:async()=>{closed=true;},goto:async()=>{},waitForURL:async()=>{},
  getByText:()=>({first(){return this;},isVisible:async()=>false}),
  getByTestId:id=>({getAttribute:async()=>id.startsWith('focus-point-')?(falseFullFocus?'covered':c.focus.expectedFinal[Number(id.slice(12))]):'ready',waitFor:async()=>{},click:async()=>{},count:async()=>id==='focus-points-rail'?0:1})});
 patch(ui,'login',async()=>true);patch(ui,'openMic',async()=>{});patch(ui,'products',async()=>{});patch(ui,'setupFocus',async()=>{});
 let delayedResponse=null;patch(ui,'start',async()=>seen.push('start'));patch(ui,'stop',async()=>{seen.push('stop');if(coaching502){const request={url:()=>c.readback.origin+'/functions/v1/get-ai-suggestions',method:()=> 'POST',postDataJSON:()=>({sessionId:'take-A',client_attempt:1}),timing:()=>({responseEnd:40})};page.emit('request',request);const response=()=>page.emit('response',{request:()=>request,status:()=>502,headers:()=>({'content-type':'application/json'}),text:async()=>JSON.stringify({error:'AI coaching could not be generated. Please try again.',reason:'provider_timeout'})});if(late502)delayedResponse=response;else response();}});
 patch(ui,'reopen',async()=>{seen.push('reopen');delayedResponse?.();return{before:'d'.repeat(64),after:(wrongReopen?'e':'d').repeat(64)};});
 patch(observer,'install',async()=>{});patch(observer,'mic',async()=>({acquisitions:0,liveTracks:0,recording:false,recorderVisible:false}));patch(observer,'pcmBoundaryBaseline',async()=>({observedAtMs:10,captureIds:[]}));patch(observer,'pcmBoundaries',async()=>pcmReceipt);patch(observer,'objectivePublicationBaseline',async()=>({observedAtMs:10,sequence:0}));patch(observer,'objectivePublication',async()=>objectiveReceipt??{schema:'objective-publication-diagnostic.v1',diagnosticOnly:true,selectionStatus:'passed',selectionCode:'OBJECTIVE_CURRENT_PUBLICATION_SELECTED',validated:true,currentTakeMatched:true,fixtureStatusMatched:true,domStatusMatched:true,countMatched:true,selected:{sequence:1,createdAtMs:20,pointCount:c.focus?.expectedFinal.length??0,coveredCount:0,partialCount:0,missingCount:0,witnessSha256:'a'.repeat(64)}});
 patch(ui,'saved',async()=>{if(saveFailure)throw new Error('synthetic save failure');savedCount++;return savedCount===1?'take-A':'take-B';});
 patch(readback,'sessions',async()=>[...(staleOwner?Array.from({length:24},(_,i)=>({id:'old-'+i,status:'completed'})):[]),...(savedCount===1?[{id:wrongSavedTake?'take-B':'take-A',status:'completed',hasIdempotencyKey:true,transcriptState:'available',transcriptLength:20,transcriptSha256:'d'.repeat(64)}]:savedCount>=2?[{id:'take-A',status:'completed',hasIdempotencyKey:true,transcriptState:'expired',transcriptLength:0,transcriptSha256:null},{id:'take-B',status:'completed',hasIdempotencyKey:true,transcriptState:'available',transcriptLength:20,transcriptSha256:'e'.repeat(64)}]:[])]);
 for(const method of ['openMicReview','beforeFocus','afterFocus'])patch(presentation,method,async()=>[]);
 patch(presentation,'beginFocusLive',async()=>({}));patch(presentation,'freezeFocusLiveDetailed',async()=>({rows:[],observed:null}));patch(presentation,'disposeFocusLive',async()=>{});
 patch(presentation,'group',id=>({id,result:'PASS',facts:{synthetic:true}}));patch(focusControls,'backReload',async()=>[]);
 patch(repeatProbes,'beginRapidRepeat',()=>({}));patch(repeatProbes,'rapidRepeat',async()=>[{id:'rapid-repeat-gate',result:'PASS',facts:{}},{id:'rapid-repeat-release',result:'PASS',facts:{}}]);patch(repeatProbes,'nextStart',async()=>[{id:'next-start',result:'PASS',facts:{}},{id:'next-start-release',result:'PASS',facts:{}}]);patch(repeatProbes,'cancelRapidWindow',async()=>{});
 if(repeatWindowFailure)patch(smokeTiming,'repeatRecordingWindowMs',()=>{throw new Error('synthetic repeat window failure');});
 const oracles=Object.fromEntries(contract.oracles.map(name=>[name,async a=>{seen.push(name+':'+a.phase);if(name==='coaching'&&a.phase==='begin'&&coachingBeginThrows)throw new Error('synthetic observer arming failure; private-content');if(name==='coaching'&&a.phase==='capture'&&captureStalls){seen.push('capture-signal:'+(a.signal?'present':'absent'));return new Promise((_,reject)=>a.signal?.addEventListener('abort',()=>{seen.push('capture-aborted');reject(new Error('observation-cancelled'));},{once:true}));}if(name==='coaching'&&a.phase==='capture'&&!successfulCoaching){const error=Error('synthetic missing saved inputs; private-content');if(!unknownCaptureError)error.code='NOT_RUN';throw error;}return a.phase==='assert'?{observed:true,result:'PASS',contentSafe:true,evidenceRefs:['unit/oracle.json']}:{observed:true};}]));
 try{return {result:await adapters.run(caseId,{context:{newPage:async()=>page,grantPermissions:async()=>{}},guard:{summary:()=>({ledgerUsed:{model:0}})},caseConfig:c,capabilities:{credentials:{email:'synthetic@example.invalid',password:'synthetic-only'},oracles,recordStartPress:async()=>{},writeEvidence:async(name,value)=>{writes.push(value);return name;},recordAssertion:async row=>{recorded.push(row);seen.push('assert:'+row.id);}}}),seen,writes,recorded};}
 finally{for(const [o,k,v]of old.reverse())o[k]=v;}
}
for(const caseId of ['AHT-01','AHT-02','AHT-03'])test(caseId+' retains independent save before a coaching-capture interruption',async()=>{
 const f=await execute(caseId);assert.ok(f.seen.includes('coaching:capture'),JSON.stringify({seen:f.seen,blocker:f.result.blocker}));assert.equal(f.recorded.find(r=>r.id==='saved-once')?.result,'PASS');
 if(caseId!=='AHT-01')assert.equal(f.recorded.find(r=>r.id==='focus-final')?.result,'PASS');
 assert.ok(f.seen.indexOf('assert:saved-once')<f.seen.indexOf('coaching:capture'));
 assert.ok(!JSON.stringify(f.writes).includes('private-content'));
 assert.equal(f.recorded.find(r=>r.id==='review-reopen')?.result,'PASS');
 assert.notEqual(f.recorded.find(r=>r.id==='grounded-coaching')?.result,'PASS');
 assert.equal(f.seen.filter(x=>x==='start').length,1,'no repeat attempted without its coaching prerequisite');
});
test('coaching502 remains one explicit FAIL while saved/reopened/PDF observations survive',async()=>{
 const f=await execute('AHT-01',{coaching502:true});
 for(const id of ['saved-once','review-reopen','pdf-owner-take'])assert.equal(f.recorded.find(r=>r.id===id)?.result,'PASS');
 const grounded=f.recorded.filter(r=>r.id==='grounded-coaching');assert.equal(grounded.length,1);assert.equal(grounded[0].result,'FAIL');
 const recovery=f.writes.find(x=>x.kind==='coaching-recovery-record');assert.equal(recovery.verified,false);assert.deepEqual(recovery.failedRoles,['first']);
 assert.ok(JSON.stringify(f.writes).includes('code-provider_timeout'));
});
test('a correlated502 arriving during reopen cannot be hidden by an earlier capture NOT RUN',async()=>{
 const f=await execute('AHT-01',{coaching502:true,late502:true});assert.equal(f.recorded.find(r=>r.id==='saved-once')?.result,'PASS');assert.equal(f.recorded.find(r=>r.id==='review-reopen')?.result,'PASS');const grounded=f.recorded.filter(r=>r.id==='grounded-coaching');assert.equal(grounded.length,1);assert.equal(grounded[0].result,'FAIL');
});
test('unknown capture failure stays FAIL; no arbitrary message escapes',async()=>{
 const f=await execute('AHT-01',{unknownCaptureError:true});assert.equal(f.recorded.find(r=>r.id==='grounded-coaching')?.result,'FAIL');
 assert.equal(f.recorded.find(r=>r.id==='saved-once')?.result,'PASS');assert.equal(f.recorded.find(r=>r.id==='review-reopen')?.result,'PASS');assert.ok(!JSON.stringify(f.writes).includes('private-content'));
});
test('wrong saved take still fails before coaching capture',async()=>{
 const f=await execute('AHT-01',{wrongSavedTake:true});assert.equal(f.recorded.find(r=>r.id==='saved-once')?.result,'FAIL');assert.equal(f.seen.includes('coaching:capture'),false);
});
test('false full Focus verdict still fails the partial case',async()=>{
 const f=await execute('AHT-03',{falseFullFocus:true});assert.equal(f.recorded.find(r=>r.id==='focus-final')?.result,'FAIL');assert.equal(f.seen.includes('coaching:capture'),false);
});
test('wrong reopened transcript stays FAIL after independent coaching failure',async()=>{
 const f=await execute('AHT-01',{coaching502:true,wrongReopen:true});assert.equal(f.recorded.find(r=>r.id==='review-reopen')?.result,'FAIL');assert.equal(f.recorded.find(r=>r.id==='grounded-coaching')?.result,'FAIL');
});
// coaching failure isolation. A begin (observer arming) throw and a capture that never settles must each leave the take,
// save, reopen and PDF checks running with their real verdicts, and record grounded-coaching once, truthfully; no repeat is attempted.
for(const caseId of ['AHT-01','AHT-02','AHT-03'])test(caseId+' coaching begin throw: one Start, independent rows keep real verdicts, grounded NOT RUN',async()=>{
 const f=await execute(caseId,{coachingBeginThrows:true});
 assert.equal(f.seen.filter(x=>x==='start').length,1,'the first take still runs');
 assert.equal(f.seen.includes('coaching:capture'),false,'no capture without an armed observer');
 for(const id of ['saved-once','review-reopen',...(caseId==='AHT-01'?['pdf-owner-take']:['focus-final'])])assert.equal(f.recorded.find(r=>r.id===id)?.result,'PASS',id);
 const grounded=f.recorded.filter(r=>r.id==='grounded-coaching');assert.equal(grounded.length,1);assert.equal(grounded[0].result,'NOT RUN');
 assert.equal(f.recorded.find(r=>r.id==='same-target-repeat')?.result,'NOT RUN');
 assert.ok(f.writes.some(x=>x.kind==='coaching-begin-interruption'));
 assert.ok(!JSON.stringify(f.writes).includes('private-content'));
 assert.equal(f.result.blocker,'coaching-begin-unavailable');
});
test('a stalled first coaching capture is bounded: reopen and PDF still run with real verdicts, grounded FAIL, no repeat',async()=>{
 const saved=adapters.coachingBounds.firstCaptureMs;adapters.coachingBounds.firstCaptureMs=30;
 try{
  const f=await execute('AHT-01',{captureStalls:true});
  assert.ok(f.seen.includes('capture-signal:present'),'the capture receives an abort signal');
  assert.ok(f.seen.includes('capture-aborted'),'the bound aborts the stalled capture (the real oracle refuses on an aborted signal, oracles/index.cjs captureCoaching)');
  for(const id of ['saved-once','review-reopen','pdf-owner-take'])assert.equal(f.recorded.find(r=>r.id===id)?.result,'PASS',id);
  assert.ok(f.seen.indexOf('coaching:capture')<f.seen.indexOf('reopen'));
  const grounded=f.recorded.filter(r=>r.id==='grounded-coaching');assert.equal(grounded.length,1);assert.equal(grounded[0].result,'FAIL');
  const interruption=f.writes.find(x=>x.kind==='coaching-capture-interruption');assert.deepEqual(interruption.capture,{phase:'capture-bound',cause:'capture-deadline-exceeded'});
  assert.equal(f.seen.filter(x=>x==='start').length,1);
  const f2=await execute('AHT-01',{captureStalls:true,wrongReopen:true});
  assert.equal(f2.recorded.find(r=>r.id==='review-reopen')?.result,'FAIL','a real reopen failure is still reported after a stall');
 }finally{adapters.coachingBounds.firstCaptureMs=saved;}
});
test('the production capture bound sits above the capture readiness wait',()=>{
 assert.equal(adapters.coachingBounds.firstCaptureMs,120000);
 assert.match(fs.readFileSync(path.join(root,'oracles/index.cjs'),'utf8'),/timeout:45000/);
});
test('AHT-01 stale 24-session fixture stops before recording intent',async()=>{
 const f=await execute('AHT-01',{staleOwner:true});
 assert.equal(f.recorded.find(r=>r.id==='fresh-first-session')?.result,'NOT RUN');
 assert.equal(f.seen.includes('start'),false,'a known nonfresh owner must not consume a recording attempt');
});
test('AHT-01 full mode reaches the second Start with the full fixture window',async()=>{
 const f=await execute('AHT-01',{successfulCoaching:true});
 assert.equal(f.seen.filter(x=>x==='start').length,2);
 assert.equal(f.recorded.find(r=>r.id==='same-target-repeat')?.result,'PASS');
 assert.equal(f.recorded.find(r=>r.id==='owned-pages-closed')?.result,'PASS');
});
test('AHT-01 closes its owned page when the full-mode repeat window fails after the second Start',async()=>{
 const f=await execute('AHT-01',{successfulCoaching:true,repeatWindowFailure:true});
 assert.equal(f.seen.filter(x=>x==='start').length,2);
 assert.notEqual(f.recorded.find(r=>r.id==='same-target-repeat')?.result,'PASS');
 assert.equal(f.recorded.find(r=>r.id==='owned-pages-closed')?.result,'PASS');
});

const pcmCapture=(captureId='11111111-1111-4111-8111-111111111111',createdAtMs=20)=>({schema:'speaksharp.pcm-boundaries.v1',captureId,createdAtMs,sampleRateHz:16000,
 format:'Float32LE',meaning:'observed-boundary-inputs-not-proof-of-recognizer-output-or-accepted-focus-points',complete:true,
 workletClosed:true,listenerClosed:true,pendingHashes:0,problems:[],receipts:['worklet_output','listener_delivery','live_decode_input','final_decode_input'].map((domain,ordinal)=>({
  domain,ordinal,samples:4,bytes:16,atMs:ordinal+1,sha256:String(ordinal+1).repeat(64),status:'hashed',lineageComplete:true,
  spans:[{captureId:'11111111-1111-4111-8111-111111111111',start:ordinal*4,samples:4,operations:[domain==='worklet_output'?'worklet':domain==='listener_delivery'?'listener-copy':'utterance-copy']}]
 }))});

const baseline={observedAtMs:10,captureIds:[]};
test('PCM receipt sanitizer emits one bounded current-capture summary and rejects false completeness',()=>{
 const input=pcmCapture();input.privateTranscript='must-not-escape';input.receipts[0].privateAudio='must-not-escape';
 const clean=observer.sanitizePcmBoundaryReceipts([input],{baseline});assert.equal(clean.selectedCapture.validatedComplete,true);assert.equal(clean.selectedCapture.receiptCount,4);
 assert.equal(JSON.stringify(clean).includes('must-not-escape'),false);assert.equal(clean.diagnosticOnly,true);assert.match(clean.selectedCapture.captureDigest,/^[a-f0-9]{64}$/);
 const pending=pcmCapture();pending.receipts.push({...pending.receipts[0],ordinal:4,status:'pending',sha256:null});const pendingSummary=observer.sanitizePcmBoundaryReceipts([pending],{baseline});assert.equal(pendingSummary.selectedCapture.declaredComplete,true);assert.equal(pendingSummary.selectedCapture.validatedComplete,false);assert.equal(pendingSummary.selectedCapture.contradiction,true);assert.equal(pendingSummary.selectedCapture.allReceiptsHashed,false);
 const wrongLineage=pcmCapture();wrongLineage.receipts[0].spans[0].captureId='22222222-2222-4222-8222-222222222222';const lineageSummary=observer.sanitizePcmBoundaryReceipts([wrongLineage],{baseline});assert.equal(lineageSummary.selectedCapture.validatedComplete,false);assert.equal(lineageSummary.selectedCapture.allSpansCurrentCapture,false);
 const nullCoordinate=pcmCapture();nullCoordinate.receipts[0].spans[0].start=null;const coordinateSummary=observer.sanitizePcmBoundaryReceipts([nullCoordinate],{baseline});assert.equal(coordinateSummary.selectedCapture.validatedComplete,false);assert.equal(coordinateSummary.selectedCapture.allSpansHaveCoordinates,false);
 const missing=pcmCapture();missing.receipts.pop();assert.equal(observer.sanitizePcmBoundaryReceipts([missing],{baseline}).selectedCapture.validatedComplete,false);
 const wrongHash=pcmCapture();wrongHash.receipts[0].sha256='not-a-hash';assert.equal(observer.sanitizePcmBoundaryReceipts([wrongHash],{baseline}).selectedCapture.validatedComplete,false);
});

test('PCM diagnostic preserves bounded per-domain PCM and lineage digests without equating domains',()=>{
 const original=observer.sanitizePcmBoundaryReceipts([pcmCapture()],{baseline}).selectedCapture.domains;
 assert.equal(new Set(original.map(x=>x.orderedPcmSha256)).size,4);assert.equal(new Set(original.map(x=>x.orderedLineageSha256)).size,4);
 const pcmChanged=pcmCapture();pcmChanged.receipts[2].sha256='f'.repeat(64);const changed=observer.sanitizePcmBoundaryReceipts([pcmChanged],{baseline}).selectedCapture.domains;
 for(let i=0;i<4;i++){assert.equal(changed[i].orderedPcmSha256===original[i].orderedPcmSha256,i!==2);assert.equal(changed[i].orderedLineageSha256,original[i].orderedLineageSha256);}
 const lineageChanged=pcmCapture();lineageChanged.receipts[1].spans[0].start=99;const relined=observer.sanitizePcmBoundaryReceipts([lineageChanged],{baseline}).selectedCapture.domains;
 for(let i=0;i<4;i++){assert.equal(relined[i].orderedLineageSha256===original[i].orderedLineageSha256,i!==1);assert.equal(relined[i].orderedPcmSha256,original[i].orderedPcmSha256);}
});

test('PCM current capture is bound after the pre-Start baseline and stale or successor captures refuse selection',()=>{
 const old=pcmCapture('22222222-2222-4222-8222-222222222222',5),current=pcmCapture();
 const selected=observer.sanitizePcmBoundaryReceipts([old,current],{baseline:{observedAtMs:10,captureIds:[old.captureId]}});assert.equal(selected.selectionStatus,'passed');assert.equal(selected.selectedCapture.createdAtMs,20);
 assert.equal(observer.sanitizePcmBoundaryReceipts([old],{baseline:{observedAtMs:10,captureIds:[old.captureId]}}).selectionCode,'PCM_CURRENT_CAPTURE_MISSING');
 const successor=pcmCapture('33333333-3333-4333-8333-333333333333',30);assert.equal(observer.sanitizePcmBoundaryReceipts([current,successor],{baseline}).selectionCode,'PCM_CURRENT_CAPTURE_AMBIGUOUS');
});

test('real evidence writer preserves the bounded PCM summary without blocking or truncation',t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pcm-writer-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const recorder=createCaseRecorder({caseId:'AHT-02',sourceSha:'a'.repeat(40),servedSha:'a'.repeat(40),targetUrl:'https://speaksharp-public.vercel.app',requiredAssertions:['focus-final']},dir);
 const diagnostic=observer.sanitizePcmBoundaryReceipts([pcmCapture()],{baseline});const ref=recorder.writeEvidence('pcm.json',{contentSafe:true,caseId:'AHT-02',kind:'pcm-boundary-diagnostic',...diagnostic});const written=JSON.parse(fs.readFileSync(path.join(dir,ref)));
 assert.deepEqual(written.sanitizer,{blockedStrings:0,droppedKeys:0,truncated:0});assert.equal(written.selectedCapture.validatedComplete,true);assert.equal(written.selectedCapture.domains.length,4);
});

test('real evidence writer never receives an invalid nested sample-rate payload',t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pcm-writer-malicious-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const recorder=createCaseRecorder({caseId:'AHT-02',sourceSha:'a'.repeat(40),servedSha:'a'.repeat(40),targetUrl:'https://speaksharp-public.vercel.app',requiredAssertions:['focus-final']},dir);
 const capture=pcmCapture();capture.sampleRateHz={nested:[16000,'must-not-escape']};const diagnostic=observer.sanitizePcmBoundaryReceipts([capture],{baseline});
 const ref=recorder.writeEvidence('pcm-malicious.json',{contentSafe:true,caseId:'AHT-02',kind:'pcm-boundary-diagnostic',...diagnostic});const written=JSON.parse(fs.readFileSync(path.join(dir,ref)));
 assert.equal(written.selectedCapture.sampleRateHz,null);assert.equal(written.selectedCapture.validatedComplete,false);assert.equal(JSON.stringify(written).includes('must-not-escape'),false);assert.deepEqual(written.sanitizer,{blockedStrings:0,droppedKeys:0,truncated:0});
});

test('PCM receipt capture is opt-in and only the selected Focus path enables it',async()=>{
 const args=[];const page={addInitScript:async(_fn,arg)=>args.push(arg)};
 await observer.install(page);await observer.install(page,{pcmBoundaries:true,objectivePublications:true});assert.deepEqual(args,[{pcmBoundaries:false,objectivePublications:false},{pcmBoundaries:true,objectivePublications:true}]);
});

const sha=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const objectiveWitness=(sessionId,statuses,sequence=1,createdAtMs=20)=>({schema:'speaksharp.objective-publication.v1',sequence,createdAtMs,sessionSha256:sha(sessionId),statusChainSha256:sha(JSON.stringify(['speaksharp.objective-publication.statuses.v1',statuses])),pointCount:statuses.length,coveredCount:statuses.filter(x=>x==='covered').length,partialCount:statuses.filter(x=>x==='partial').length,missingCount:statuses.filter(x=>x==='missing').length});
test('objective publication sanitizer binds one post-Start current take to fixture and DOM independently',()=>{
 const statuses=['covered','partial','missing'],baseline={observedAtMs:10,sequence:0},sessionId='take-A';
 const good=observer.sanitizeObjectivePublications([objectiveWitness(sessionId,statuses)],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses});
 assert.equal(good.validated,true);assert.equal(good.currentTakeMatched,true);assert.equal(good.fixtureStatusMatched,true);assert.equal(good.domStatusMatched,true);assert.equal(JSON.stringify(good).includes(sessionId),false);
 const wrongTake=observer.sanitizeObjectivePublications([objectiveWitness('other-take',statuses)],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses});assert.equal(wrongTake.validated,false);assert.equal(wrongTake.currentTakeMatched,false);
 const wrongFixture=observer.sanitizeObjectivePublications([objectiveWitness(sessionId,statuses)],{baseline,sessionId,expectedStatuses:['covered','covered','missing'],domStatuses:statuses});assert.equal(wrongFixture.validated,false);assert.equal(wrongFixture.fixtureStatusMatched,false);assert.equal(wrongFixture.domStatusMatched,true);
 const wrongDom=observer.sanitizeObjectivePublications([objectiveWitness(sessionId,statuses)],{baseline,sessionId,expectedStatuses:statuses,domStatuses:['covered','covered','missing']});assert.equal(wrongDom.validated,false);assert.equal(wrongDom.fixtureStatusMatched,true);assert.equal(wrongDom.domStatusMatched,false);
 const contradictoryCounts={...objectiveWitness(sessionId,statuses),coveredCount:0,partialCount:2};const wrongCounts=observer.sanitizeObjectivePublications([contradictoryCounts],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses});assert.equal(wrongCounts.fixtureStatusMatched,true);assert.equal(wrongCounts.domStatusMatched,true);assert.equal(wrongCounts.countMatched,false);assert.equal(wrongCounts.validated,false);
});
test('objective publication sanitizer refuses stale, successor-ambiguous and malformed witnesses',()=>{
 const statuses=['covered'],sessionId='take-A',baseline={observedAtMs:10,sequence:1},stale=objectiveWitness(sessionId,statuses,1,5),current=objectiveWitness(sessionId,statuses,2,20),successor=objectiveWitness('take-B',statuses,3,30);
 assert.equal(observer.sanitizeObjectivePublications([stale],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses}).selectionCode,'OBJECTIVE_CURRENT_PUBLICATION_MISSING');
 assert.equal(observer.sanitizeObjectivePublications([current,successor],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses}).selectionCode,'OBJECTIVE_CURRENT_PUBLICATION_AMBIGUOUS');
 const malicious={...current,pointCount:{nested:['must-not-escape']}};const failed=observer.sanitizeObjectivePublications([malicious],{baseline,sessionId,expectedStatuses:statuses,domStatuses:statuses});assert.equal(failed.selectionCode,'OBJECTIVE_WITNESS_INVALID');assert.equal(JSON.stringify(failed).includes('must-not-escape'),false);
});
test('Focus final fails closed when current-take objective publication authority is absent',async()=>{
 const f=await execute('AHT-02',{objectiveReceipt:{schema:'objective-publication-diagnostic.v1',diagnosticOnly:true,selectionStatus:'failed',selectionCode:'OBJECTIVE_CURRENT_PUBLICATION_MISSING',witnessCountObserved:0,validated:false}});
 const row=f.recorded.find(r=>r.id==='focus-final');assert.equal(row.result,'FAIL');assert.ok(row.evidenceRefs.includes('aht-02-objective-publication.json'));const evidence=f.writes.find(x=>x.kind==='objective-publication-diagnostic');assert.equal(evidence.validated,false);
});

for(const caseId of ['AHT-02','AHT-03'])test(caseId+' attaches the sanitized PCM diagnostic to focus-final without making the verdict',async()=>{
 const sanitized=observer.sanitizePcmBoundaryReceipts([pcmCapture()],{baseline});const f=await execute(caseId,{pcmReceipt:sanitized});
 const row=f.recorded.find(r=>r.id==='focus-final');assert.equal(row.result,'PASS');assert.ok(row.evidenceRefs.includes(caseId.toLowerCase()+'-pcm-boundaries.json'));
 const evidence=f.writes.find(x=>x.kind==='pcm-boundary-diagnostic');assert.equal(evidence.diagnosticOnly,true);assert.equal(evidence.selectedCapture.validatedComplete,true);
});

test('missing PCM diagnostics create no evidence while malformed identity is retained as a bounded diagnostic failure',async()=>{
 const malformed=observer.sanitizePcmBoundaryReceipts([{schema:'not-accepted',privateAudio:'must-not-escape'}],{baseline});
 const absent=await execute('AHT-03',{pcmReceipt:null});assert.equal(absent.recorded.find(r=>r.id==='focus-final').result,'PASS');assert.equal(absent.writes.some(x=>x.kind==='pcm-boundary-diagnostic'),false);
 const failed=await execute('AHT-03',{pcmReceipt:malformed});assert.equal(failed.recorded.find(r=>r.id==='focus-final').result,'PASS');const evidence=failed.writes.find(x=>x.kind==='pcm-boundary-diagnostic');assert.equal(evidence.selectionStatus,'failed');assert.equal(evidence.selectionCode,'PCM_CAPTURE_IDENTITY_INVALID');assert.equal(JSON.stringify(evidence).includes('must-not-escape'),false);
});

for(const [name,options] of [['save wait', {saveFailure:true}],['final Focus wait',{finalWaitFailure:true}]])test('PCM diagnostic survives '+name+' interruption and remains linked to the failed row',async()=>{
 const diagnostic=observer.sanitizePcmBoundaryReceipts([pcmCapture()],{baseline});const f=await execute('AHT-02',{pcmReceipt:diagnostic,...options});const row=f.recorded.find(r=>r.id==='focus-final');
 assert.equal(row.result,'FAIL');assert.ok(row.evidenceRefs.includes('aht-02-pcm-boundaries.json'));assert.ok(f.writes.some(x=>x.kind==='pcm-boundary-diagnostic'));
});
