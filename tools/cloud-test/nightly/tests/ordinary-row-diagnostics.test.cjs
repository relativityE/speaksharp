"use strict";
// 12-12 shakeout 49002004878: J4.b, J5.a, J5.b, J5.c and J6 published FAIL and J4.a HOLD with no way to tell which check
// failed, and the run's artifacts expired a day later. The ordinary disposition now names a non-passing row of the
// dispatch's own suite by a fixed reviewed id (coaching-row-allowlist.cjs ORDINARY_ROW_ALLOWLIST), never by receipt text.
// Diagnostics only: legs, cleanup, reason, the exit code and the next-leg decision are identical with and without them.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
const {legProof}=require('../leg-proof.cjs');
const {APPROVED_PROJECT_HOST}=require('../approved-admin-origin.cjs');
const {DISPATCHES}=require('../regression-sequence.cjs');
const {coachingPlan}=require('../hosted-coaching-plan.cjs');
const {ROW_ALLOWLIST,ORDINARY_ROW_ALLOWLIST,SETUP_STEPS,SHARED,rowDiagnostics}=require('../coaching-row-allowlist.cjs');
const {collectHostedBrowserDispositions}=require('../collect-hosted-browser-dispositions.cjs');

const REPO='relativityE/speaksharp',WORKFLOW='.github/workflows/nightly-node.yml';
const sha='a'.repeat(40),servedSha='b'.repeat(40),domain='nightly.example.test';
const hostedEnv={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:REPO,GITHUB_WORKFLOW_REF:`${REPO}/${WORKFLOW}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:'501',GITHUB_SHA:sha,PATH:'/usr/bin',LIVE_TEST_EMAIL_DOMAIN:domain,
    SUPABASE_URL:'https://'+APPROVED_PROJECT_HOST,SUPABASE_SERVICE_ROLE_KEY:'fixture-key-not-a-secret'};
// Planted in the receipt's own rows; none of it may reach the published disposition.
const PLANTED=Object.freeze(['PLANTED-DETAIL-7f3a','planted.person@nightly.example.test','PLANTED-QUOTE "say this"','PLANTED-STEP-91c2']);
const ORDINARY=DISPATCHES.filter(d=>d.id!=='J8'&&coachingPlan(d.id)===null);
const suiteOf=id=>Object.keys(DISPATCHES.find(d=>d.id===id).suites)[0];
const base=rows=>[{step:'receipt content-free',verdict:'PASS'},...rows,{step:'run-owned cleanup',verdict:'PASS'}];

// Hosted J7.b/c launch only with a take-witness port (hosted-ordinary-entry.cjs, Sam 15 Dec). This fake browser never asks the
// parent to look, so the port's admin is never read.
const {BLOCKED_PHASE_LEGS:WITNESS_PORT_LEGS}=require('../ordinary-take-witness.cjs');
async function witnessPortFor(t,id){
    if(!WITNESS_PORT_LEGS.includes(id))return {};
    const dir=await require('node:fs/promises').mkdtemp(require('node:path').join(require('node:os').tmpdir(),'witness-port-'));
    t.after(()=>require('node:fs/promises').rm(dir,{recursive:true,force:true}));
    return {takeWitness:{stamp:'1765800000000',dir,admin:{from(){throw new Error('the fake browser never asks for a look');}},
        pause:()=>new Promise(r=>setImmediate(r))}};
}
/** One executed ordinary leg whose browser wrote `rows` (plus the content-free and cleanup rows) for the dispatch's suite. */
async function executed(t,id,rows,{suite=suiteOf(id),meta={}}={}){
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-row-diagnostics-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true}));
    return runHostedOrdinary({env:hostedEnv,cwd,checkoutSha:sha,servedSha,dispatchId:id,ports:{
        readGithub:async()=>({id:501,run_attempt:1,repository:{full_name:REPO},head_repository:{full_name:REPO},event:'schedule',
            head_branch:'main',head_sha:sha,path:WORKFLOW,status:'in_progress',created_at:'2026-12-12T18:00:00Z'}),
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
        isAncestor:async(r,c)=>r===servedSha&&c===sha,readServedSha:async()=>servedSha,
        readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
        reserve:async()=>true,settle:async args=>args,...await witnessPortFor(t,id),
        launch:async({cwd:dir})=>{
            const out=path.join(dir,'test-results','rwt');
            await fs.mkdir(out,{recursive:true});
            const all=base(rows);
            await fs.writeFile(path.join(out,suite+'.receipt.json'),JSON.stringify({suite,release:servedSha,meta,
                testStatus:all.some(r=>r.verdict==='FAIL')?'failed':'passed',rows:all}));
            return {code:all.some(r=>r.verdict==='FAIL')?1:0,drained:true,spawned:true,timedOut:false,outputClass:'test-passed'};
        },
    }});
}
const exitCode=out=>out.executed&&out.cleanup==='verified'?0:78;
const proofOf=(out,id)=>legProof({kind:'ordinary',binding:{runId:'501',attempt:1,orchestrationSha:sha,servedSha,dispatchId:id},
    testStep:'failure',bytes:Buffer.from(JSON.stringify(out))});

test('a failing ordinary row is named by its fixed id and verdict, never by its step text or detail', async t=>{
    const r=await executed(t,'J4.b',[
        {step:'run-owned signup',verdict:'PASS'},
        {step:'Retry Save leaves one saved session',verdict:'FAIL',detail:PLANTED[0],evidence:{who:PLANTED[1]}},
        {step:'next take saves only itself',verdict:'HOLD',detail:`not reached: ${PLANTED[2]}`},
        {step:PLANTED[3],verdict:'FAIL',detail:PLANTED[0]},
    ]);
    const out=publishOrdinary(r,'J4.b');
    assert.deepEqual(out.diagnostics,{byOwner:{'J4.b':{notPassing:[
        {id:'retry-save-leaves-one-saved-session',verdict:'FAIL'},{id:'next-take-saves-only-itself',verdict:'HOLD'}],truncated:0}},unlisted:1});
    assert.deepEqual([out.executed,out.cleanup,out.legs],[true,'verified',{'J4.b':'FAIL'}]);
    const text=JSON.stringify(out);
    for(const p of PLANTED)assert.ok(!text.includes(p),'planted content leaked: '+p.slice(0,8));
    // Control: the planted content really was in what the browser wrote, and the unmapped step is counted, not named.
    assert.ok(JSON.stringify(r.suites).includes(PLANTED[3]),'the scored suites still carry the receipt step text');
    assert.equal(out.diagnostics.unlisted,1);
});

test('diagnostics change nothing else: legs, cleanup, reason, exit code and the next-leg decision are identical', async t=>{
    for(const d of ORDINARY){
        const [suite]=Object.keys(d.suites),[step]=[...ORDINARY_ROW_ALLOWLIST.get(suite).keys()].filter(s=>s!=='receipt content-free'&&s!=='run-owned cleanup');
        for(const verdict of ['PASS','FAIL','HOLD']){
            const r=await executed(t,d.id,[{step,verdict,detail:PLANTED[0]}],{meta:d.id==='J6'?{oneInstance:'STRICT_ENFORCED'}:d.id==='J7.a'?{samePageRecovery:'EXERCISED'}:{}});
            const without=publishOrdinary(r),withIds=publishOrdinary(r,d.id);
            const {diagnostics,...rest}=withIds;
            assert.deepEqual(rest,without,`${d.id} ${verdict}: every other field is unchanged`);
            assert.equal('diagnostics' in without,false,'no dispatch id, no diagnosis');
            assert.equal(diagnostics!==undefined,verdict!=='PASS',`${d.id} ${verdict}: a diagnosis exists only for a non-passing row`);
            assert.equal(exitCode(withIds),exitCode(without));
            assert.deepEqual(proofOf(withIds,d.id),proofOf(without,d.id),`${d.id} ${verdict}: the same next-leg proof`);
        }
    }
});

test('negative control: a mapped row cannot move a leg between HOLD and FAIL', ()=>{
    const suite=suiteOf('J4.a'),step='completion request altered once';
    const held={admitted:true,executed:true,stop:null,legs:{'J4.a':{outcome:'PASS'}},
        suites:[{suite,assertions:[{assertion:step,verdict:'FAIL'}]}]};
    assert.deepEqual(publishOrdinary(held,'J4.a').legs,{'J4.a':'HOLD'},'a failing diagnostic row does not fail a leg the scorer did not fail');
    const failed={...held,legs:{'J4.a':{outcome:'FAIL'}},suites:[{suite,assertions:[{assertion:step,verdict:'PASS'}]}]};
    const out=publishOrdinary(failed,'J4.a');
    assert.deepEqual(out.legs,{'J4.a':'FAIL'});
    assert.equal('diagnostics' in out,false,'and a passing row cannot clear a leg the scorer failed');
});

test('a hostile result is reduced to the fixed shape: only map ids and fixed verdict words survive', ()=>{
    const suite=suiteOf('J5.a');
    const hostile={admitted:true,executed:true,stop:null,legs:{'J5.a':{outcome:'FAIL'}},
        diagnostics:{byOwner:{[PLANTED[0]]:{notPassing:[{id:PLANTED[3],verdict:PLANTED[2]}]}},unlisted:PLANTED[1]},
        suites:[PLANTED[0],null,{suite:PLANTED[3],assertions:[{assertion:'cold Start is pending',verdict:'FAIL'}]},
            {suite,extra:PLANTED[0],assertions:PLANTED[1]},
            {suite,assertions:[null,PLANTED[2],{assertion:{toString:()=>'cold Start is pending'},verdict:'FAIL'},
                {assertion:'cold Start is pending',verdict:PLANTED[2],detail:PLANTED[0],id:PLANTED[3],leg:PLANTED[1]},
                {assertion:'Start transition observed',verdict:'HUMAN',reason:PLANTED[0]}]}]};
    const out=publishOrdinary(hostile,'J5.a');
    assert.deepEqual(out.diagnostics,{byOwner:{'J5.a':{notPassing:[
        {id:'cold-start-is-pending',verdict:'FAIL'},{id:'start-transition-observed',verdict:'HUMAN'}],truncated:0}},unlisted:3});
    for(const p of PLANTED)assert.ok(!JSON.stringify(out).includes(p));
    // Control: an upstream `diagnostics` value is never passed through; without suites there is no key at all.
    assert.equal('diagnostics' in publishOrdinary({...hostile,suites:undefined},'J5.a'),false);
    // Nothing is diagnosed for a leg that did not execute.
    assert.equal('diagnostics' in publishOrdinary({...hostile,executed:false},'J5.a'),false);
});

test('ids are bound to the publishing dispatch: a foreign, unknown or coaching dispatch gets none', ()=>{
    const row=[{assertion:'run-owned signup',verdict:'FAIL'}];
    const result=suite=>({admitted:true,executed:true,stop:null,legs:{},suites:[{suite,assertions:row}]});
    assert.deepEqual(publishOrdinary(result(suiteOf('J5.a')),'J5.a').diagnostics.byOwner['J5.a'].notPassing,[{id:'run-owned-signup',verdict:'FAIL'}]);
    for(const [suite,id] of [[suiteOf('J5.a'),'J4.a'],[suiteOf('J5.a'),'J1'],[suiteOf('J5.a'),'no-such-dispatch'],[suiteOf('J5.a'),undefined],
        ['open-mic-first-session','J1'],['focus-points-session','J3.a'],['__proto__','J5.a'],['constructor','J5.a']]){
        assert.equal('diagnostics' in publishOrdinary(result(suite),id),false,`${suite} under ${id}`);
    }
    // A row whose owner is not a leg of that suite in this dispatch is counted, never named under a foreign leg.
    const foreign=new Map([[suiteOf('J5.a'),new Map([['run-owned signup',Object.freeze({id:'run-owned-signup',leg:'J4.a'})]])]]);
    assert.deepEqual(rowDiagnostics(result(suiteOf('J5.a')).suites,{allowlist:foreign,dispatchSuites:DISPATCHES.find(d=>d.id==='J5.a').suites}),
        {byOwner:{},unlisted:1});
    // No binding, no diagnosis (the reader must say which dispatch it is publishing).
    assert.deepEqual(rowDiagnostics(result(suiteOf('J5.a')).suites,{allowlist:ORDINARY_ROW_ALLOWLIST}),{byOwner:{},unlisted:0});
});

test('J6 maps only the strict writer: a legacy take-over receipt is not a J6 result and gets no ids', async t=>{
    // Sam, 12-18: G0's refusal publishes only the helper's fixed class; its ordered trace and any other value never leave.
    const g0='one-instance enforcement is on for this run';
    const step=(i)=>({op:['open','close','release','handoff','renew'][i%5],status:200,result:i%2?'false':'true',doc:i?'later':'first',login:i?'same':'new'});
    const enc=e=>[e.op,e.status,e.result,e.doc,e.login].join(':');
    const steps=Array.from({length:20},(_,i)=>step(i));
    const trace=steps.map(enc).join(',');
    const clean=steps.slice(-12);
    const run=async(verdict,evidence)=>publishOrdinary(await executed(t,'J6',[{step:g0,verdict,detail:PLANTED[0],evidence}],
        {meta:{oneInstance:'STRICT_ENFORCED'}}),'J6');
    for(const [kind,published] of [['g0-handoff-not-ready',true],['g0-refused-held-same-login-other-document',true],['g0-refused-stale-login',true],['g0-trace-incomplete',true],['g0-pre-handoff-mismatch',true],['g0-handoff-target-mismatch',true],['g0-post-handoff-mismatch',true],[PLANTED[2],false]]){
        const out=await run('FAIL',{mode:'REFUSED',traceA:trace,g0RefusalKind:kind});
        // Bounded (last 12), redacted (only the five fixed words), and the class only from the closed set.
        assert.deepEqual(out.diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL',...(published?{kind}:{}),timeline:clean}]);
        assert.doesNotMatch(JSON.stringify(out),new RegExp(PLANTED.map(p=>p.slice(0,8)).join('|')+'|traceA|open:200'));
    }
    const gaps = {g0FirstDrain:'timeout',g0FinalDrain:'settled',g0TraceOverflow:false,g0UnreadBodies:0,g0UnansweredOpen:0,g0UnansweredRenew:0,
        g0UnansweredClose:0,g0UnansweredRelease:0,g0UnansweredHandoff:0,g0UnansweredAfterLoadSeen:0,g0UnansweredNoLoadSeen:0,g0LeaveTo:'none'};
    // J6 G0 diagnostic (Sam, 20 Dec): a SYNTHETIC two-close shape whose closes saw a sign-in load publishes as is. It is not
    // run 50672132865's navigation history, which is unproven.
    const leftBehind={...gaps,g0UnansweredClose:2,g0UnansweredAfterLoadSeen:2,g0LeaveTo:'signin'};
    assert.deepEqual((await run('FAIL',leftBehind)).diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL',traceGaps:leftBehind}]);
    // Old-shape replay: run 50672132865's receipt predates the leave fields; its exact legacy gap counts still publish unchanged.
    const legacyGaps={g0FirstDrain:'timeout',g0FinalDrain:'timeout',g0TraceOverflow:false,g0UnreadBodies:0,g0UnansweredOpen:0,g0UnansweredRenew:0,
        g0UnansweredClose:2,g0UnansweredRelease:0,g0UnansweredHandoff:0};
    assert.deepEqual((await run('FAIL',legacyGaps)).diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL',traceGaps:legacyGaps}]);
    // A partial extension (one or two of the three leave fields) is rejected, not trimmed back to the legacy shape.
    for (const keep of [['g0UnansweredAfterLoadSeen'],['g0LeaveTo'],['g0UnansweredAfterLoadSeen','g0UnansweredNoLoadSeen'],['g0UnansweredNoLoadSeen','g0LeaveTo']]) {
        const partial={...legacyGaps};
        for (const k of keep) partial[k]=leftBehind[k];
        const out=await run('FAIL',partial);
        assert.equal('traceGaps' in out.diagnostics.byOwner.J6.notPassing[0],false);
    }
    // #2262 review item 4: unanswered closes labelled by transport (direct keepalive vs SDK) publish together, summing to the total.
    const labelled={...leftBehind,g0UnansweredCloseDirect:1,g0UnansweredCloseSdk:1};
    assert.deepEqual((await run('FAIL',labelled)).diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL',traceGaps:labelled}]);
    for (const bad of [{g0UnansweredCloseDirect:2,g0UnansweredCloseSdk:1},{g0UnansweredCloseDirect:1},{g0UnansweredCloseSdk:2},
        {g0UnansweredCloseDirect:-1,g0UnansweredCloseSdk:3},{g0UnansweredCloseDirect:'1',g0UnansweredCloseSdk:1}]) {
        const partial={...leftBehind};
        for (const k of ['g0UnansweredCloseDirect','g0UnansweredCloseSdk']) delete partial[k];
        const out=await run('FAIL',{...partial,...bad});
        assert.equal('traceGaps' in out.diagnostics.byOwner.J6.notPassing[0],false, JSON.stringify(bad));
    }
    // Transport labels on a legacy (no leave fields) receipt are refused, not trimmed.
    assert.equal('traceGaps' in (await run('FAIL',{...legacyGaps,g0UnansweredCloseDirect:2,g0UnansweredCloseSdk:0})).diagnostics.byOwner.J6.notPassing[0],false);
    for (const verdict of ['FAIL','HOLD']) {
        const out=await run(verdict,{...gaps, unknown:PLANTED[2]});
        assert.deepEqual(out.diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict,traceGaps:gaps}]);
        assert.doesNotMatch(JSON.stringify(out),/unknown/);
    }
    for (const invalid of [{g0UnreadBodies:-1},{g0UnreadBodies:1.5},{g0UnreadBodies:'1'},
        {g0UnansweredOpen:25},{g0UnansweredOpen:24,g0UnansweredRenew:2},{g0TraceOverflow:0},
        {g0FirstDrain:PLANTED[2]},{g0FinalDrain:null},
        // The leave fields: closed words only, counts that add up to the unanswered total, `none` exactly when nothing left.
        {g0UnansweredClose:1,g0UnansweredAfterLoadSeen:1,g0LeaveTo:PLANTED[2]},{g0UnansweredClose:1,g0UnansweredAfterLoadSeen:1,g0LeaveTo:'/auth/signin'},{g0UnansweredNoLoadSeen:1},{g0UnansweredClose:1},
        {g0UnansweredClose:1,g0UnansweredAfterLoadSeen:1},{g0UnansweredClose:1,g0UnansweredNoLoadSeen:1,g0LeaveTo:'signin'},
        {g0UnansweredAfterLoadSeen:-1},{g0LeaveTo:undefined}]) {
        const out=await run('FAIL',{...gaps,...invalid});
        assert.equal('traceGaps' in out.diagnostics.byOwner.J6.notPassing[0],false);
    }
    assert.equal('diagnostics' in await run('PASS',gaps),false);
    const projected = traceGaps => rowDiagnostics([{suite:'one-instance-strict',assertions:[
        {assertion:g0,verdict:'FAIL',traceGaps}]}],{allowlist:ORDINARY_ROW_ALLOWLIST,dispatchSuites:DISPATCHES.find(d=>d.id==='J6').suites})
        .byOwner.J6.notPassing[0];
    assert.equal('traceGaps' in projected({...gaps, unknown:PLANTED[2]}),false);
    assert.equal('traceGaps' in projected({...gaps, g0UnreadBodies:null}),false);
    // NOT_SET (HOLD) publishes the timeline without a class; one malformed step drops the whole timeline; PASS publishes nothing.
    assert.deepEqual((await run('HOLD',{traceA:trace})).diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'HOLD',timeline:clean}]);
    // J6 (run 50514741032): a HOLD names which of G0's own waits ran out, from the closed set only; never on a FAIL or PASS, never on another row.
    for(const [wait,published] of [['g0-body-timeout',true],['g0-settle-timeout',true],['g0-page-read-timeout',true],['g0-handoff-not-ready',false],['body_timeout',false],[PLANTED[2],false]]){
        const held=await run('HOLD',{g0Wait:wait});
        assert.deepEqual(held.diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'HOLD',...(published?{kind:wait}:{})}]);
        assert.deepEqual((await run('FAIL',{g0Wait:wait})).diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL'}]);
        assert.equal('diagnostics' in (await run('PASS',{g0Wait:wait})),false);
        const other=publishOrdinary(await executed(t,'J6',[{step:'another device is refused at the app boundary',verdict:'HOLD',detail:PLANTED[0],evidence:{g0Wait:wait}}],
            {meta:{oneInstance:'STRICT_ENFORCED'}}),'J6');
        // This row publishes its own reason codes; a receipt without one says only that, never G0's wait.
        assert.deepEqual(other.diagnostics.byOwner.J6.notPassing,[{id:'other-device-refused',verdict:'HOLD',codes:['code-unlisted']}]);
        // The publisher checks for itself: a kind planted past the reader, on this row or another, is dropped the same way.
        const planted=publishOrdinary({admitted:true,executed:true,stop:null,legs:{J6:{outcome:'HOLD'}},suites:[{suite:'one-instance-strict',assertions:[
            {assertion:g0,verdict:'HOLD',failureKind:wait},{assertion:'another device is refused at the app boundary',verdict:'HOLD',failureKind:wait}]}]},'J6');
        assert.deepEqual(planted.diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'HOLD',...(published?{kind:wait}:{})},
            {id:'other-device-refused',verdict:'HOLD'}]);
        assert.doesNotMatch(JSON.stringify([held,other,planted]),new RegExp(PLANTED.map(p=>p.slice(0,8)).join('|')+'|g0Wait|body_timeout'));
    }
    // Redaction is all-or-nothing: a free word, an extra part or a planted value in any kept step drops the whole timeline.
    for(const bad of [trace+','+enc({...step(1),login:PLANTED[3]}),trace+',open:200:true:first:new:'+PLANTED[1],trace+',open:2000:true:first:new',
        [{...step(0)}]]){
        const out=await run('FAIL',{traceA:bad});
        assert.deepEqual(out.diagnostics.byOwner.J6.notPassing,[{id:'enforcement-on-for-this-run',verdict:'FAIL'}]);
        assert.doesNotMatch(JSON.stringify(out),new RegExp(PLANTED.map(p=>p.slice(0,8)).join('|')));
    }
    assert.equal('diagnostics' in (await run('PASS',{traceA:trace})),false);
    const strict={admitted:true,executed:true,stop:null,legs:{J6:{outcome:'FAIL'}},
        suites:[{suite:'one-instance-strict',assertions:[{assertion:'another device is refused at the app boundary',verdict:'FAIL'}]}]};
    assert.deepEqual(publishOrdinary(strict,'J6').diagnostics,{byOwner:{J6:{notPassing:[{id:'other-device-refused',verdict:'FAIL'}],truncated:0}},unlisted:0});
    const legacy={...strict,suites:[{suite:'abandon-and-two-tabs-take-over',assertions:[
        {assertion:'another device is refused at the app boundary',verdict:'FAIL'},{assertion:'same-browser tab is refused',verdict:'FAIL'}]}]};
    assert.equal('diagnostics' in publishOrdinary(legacy,'J6'),false);
    assert.equal(ORDINARY_ROW_ALLOWLIST.has('abandon-and-two-tabs-take-over'),false);
    assert.deepEqual(Object.keys(DISPATCHES.find(d=>d.id==='J6').suites),['one-instance-strict']);
});

test('the maps are well formed and cover every ordinary dispatch', ()=>{
    const stepIds=new Map();
    for(const [which,allowlist] of [['coaching',ROW_ALLOWLIST],['ordinary',ORDINARY_ROW_ALLOWLIST]]){
        for(const [suite,map] of allowlist){
            const owners=DISPATCHES.filter(d=>Object.hasOwn(d.suites,suite));
            assert.equal(owners.length,1,`${suite} belongs to exactly one dispatch`);
            assert.equal(coachingPlan(owners[0].id)===null,which==='ordinary',`${suite} sits in the ${which} map`);
            const ids=[...map.values()].map(r=>r.id);
            assert.equal(new Set(ids).size,ids.length,`${suite}: ids are unique`);
            for(const [step,{id,leg}] of map){
                assert.match(id,/^[a-z0-9][a-z0-9-]{0,47}$/);
                assert.ok(leg===SHARED||owners[0].suites[suite].includes(leg),`${suite}: ${id} owner ${leg} is a leg of that suite`);
                if(which==='ordinary')assert.deepEqual(owners[0].suites[suite],[leg],`${suite}: one leg owns every row`);
                assert.equal(stepIds.get(step)??id,id,`"${step}" keeps one id in every suite`);
                stepIds.set(step,id);
            }
        }
    }
    assert.deepEqual(ORDINARY.flatMap(d=>Object.keys(d.suites)).sort(),[...ORDINARY_ROW_ALLOWLIST.keys()].sort(),'every ordinary suite is mapped, and nothing else');
    assert.deepEqual(ORDINARY.map(d=>d.id),['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c']);
});

test("a leg's setup rows travel from its own receipt to the collector, each only when it was recorded exactly once as PASS", async t=>{
    const rowsFor=(edit={})=>Object.entries(SETUP_STEPS).flatMap(([id,step])=>(edit[id]??['PASS']).map(verdict=>({step,verdict})));
    const published=async(id,edit)=>publishOrdinary(await executed(t,id,rowsFor(edit),{meta:metaOf(id)}),id);
    const collected=(out,id)=>collectHostedBrowserDispositions({runId:'501',attempt:1,orchestrationSha:sha,servedSha,
        artifacts:new Map([['nightly-disposition-'+id+'-501-1',Buffer.from(JSON.stringify(out))]])}).rows.find(r=>r.id===id).setup;
    const all=Object.fromEntries(Object.keys(SETUP_STEPS).map(id=>[id,'PASS']));
    for(const {id} of ORDINARY){
        const out=await published(id);
        assert.deepEqual(out.setup,all,id);
        assert.deepEqual(collected(out,id),all,id);
        assert.equal(Object.values(out.rows).some(rows=>Object.keys(all).some(k=>Object.hasOwn(rows,k))),false,id);
    }
    for(const id of Object.keys(all))for(const verdicts of [[],['HOLD'],['FAIL'],['PASS','PASS'],['PASS','HOLD']]){
        const {[id]:_,...rest}=all;
        assert.deepEqual((await published('J4.b',{[id]:verdicts})).setup,rest,`${id} ${verdicts}`);
    }
    const out=await published('J4.b');
    for(const setup of [{...all,'run-owned-signup':'HOLD'},{...all,other:'PASS'},['PASS'],'PASS',null])assert.deepEqual(collected({...out,setup},'J4.b'),{},JSON.stringify(setup));
    assert.equal(publishOrdinary({...out,executed:false},'J4.b').setup,undefined);
});

test('worst case stays bounded: at most 20 ids, the rest counted, and the disposition fits the next-leg read', ()=>{
    for(const d of ORDINARY){
        const [suite]=Object.keys(d.suites),steps=[...ORDINARY_ROW_ALLOWLIST.get(suite).keys()];
        const assertions=[...steps,...steps,...Array.from({length:40},(_,i)=>`unmapped ${i}`)].map(assertion=>({assertion,verdict:'NOT RUN'}));
        const out=publishOrdinary({admitted:true,executed:true,stop:null,identity:{runId:'501',attempt:1,orchestrationSha:sha,servedSha,dispatchId:d.id},
            legs:{[d.id]:{outcome:'FAIL'}},suites:[{suite,assertions}]},d.id);
        const b=out.diagnostics.byOwner[d.id];
        assert.equal(b.notPassing.length,20);
        assert.equal(b.truncated,steps.length*2-20);
        assert.equal(out.diagnostics.unlisted,40);
        assert.ok(Buffer.byteLength(JSON.stringify(out))<=8192,`${d.id}: ${Buffer.byteLength(JSON.stringify(out))} bytes`);
    }
});

// Nightly 49570277411 published 19 non-passing J3–J7 rows only as `unlisted`: the shared harness records rows outside the
// acceptance list. Each is now named under the suite's own leg, scoped to the journeys whose writer emits it.
const HARNESS_ROWS=[['fail-early watchdog','fail-early-watchdog'],['journey finalization','journey-finalization'],
    ['Start presses within budget','start-press-budget'],['no Cloud speech-to-text request','no-cloud-stt'],
    ['owned pages closed','owned-pages-closed'],['readback journey binding','readback-journey-binding']];
const ORDINARY_ONLY=[['scenario execution','scenario-execution']];
const FOCUS_ONLY=[['probe saves isolated','probe-saves-isolated'],
    ['analytics','analytics'],['feedback fence open','feedback-fence-open'],['feedback fence close','feedback-fence-close']];
const metaOf=id=>id==='J6'?{oneInstance:'STRICT_ENFORCED'}:id==='J7.a'?{samePageRecovery:'EXERCISED'}:{};

test('a failing shared-harness row is named under its own leg through the real publish path; nothing else changes', async t=>{
    for(const d of ORDINARY){
        const own=[...HARNESS_ROWS,...ORDINARY_ONLY];
        const rows=own.map(([step],i)=>({step,verdict:i%2?'HOLD':'FAIL',detail:PLANTED[0],evidence:{who:PLANTED[1]}}));
        const r=await executed(t,d.id,rows,{meta:metaOf(d.id)});
        const without=publishOrdinary(r),withIds=publishOrdinary(r,d.id);
        const {diagnostics,rows:evaluated,...rest}=withIds;
        const {rows:noRows,...bare}=without;
        assert.deepEqual(diagnostics,{byOwner:{[d.id]:{notPassing:own.map(([,id],i)=>({id,verdict:i%2?'HOLD':'FAIL'})),truncated:0}},unlisted:0},d.id);
        // Sam 12-17 20:02: the evaluated product rows are bound to the dispatch too, and carry only reviewed ids with PASS/FAIL.
        assert.deepEqual(noRows,{},`${d.id}: no dispatch, no evaluated rows`);
        assert.ok(Object.values(evaluated).every(m=>Object.values(m).every(v=>v==='PASS'||v==='FAIL')),d.id);
        // Publication only: legs, cleanup, reason, exit code and the next-leg proof are what they are without any ids.
        assert.deepEqual(rest,bare,`${d.id}: every other field is unchanged`);
        assert.deepEqual(proofOf(withIds,d.id),proofOf(without,d.id),`${d.id}: the same next-leg proof`);
        const text=JSON.stringify(withIds);
        for(const p of [...PLANTED,...own.map(([step])=>step)])assert.ok(!text.includes(p),`${d.id}: raw text leaked: ${p.slice(0,12)}`);
    }
    for(const id of ['J3.a','J3.b']){
        const suite=suiteOf(id),own=[...HARNESS_ROWS,...FOCUS_ONLY];
        const out=rowDiagnostics([{suite,assertions:own.map(([assertion])=>({assertion,verdict:'HOLD',reason:PLANTED[0]}))}],{dispatchSuites:{[suite]:[id]}});
        assert.deepEqual(out,{byOwner:{[id]:{notPassing:own.map(([,rid])=>({id:rid,verdict:'HOLD'})),truncated:0}},unlisted:0},id);
    }
});

test('negative control: a harness row is unlisted outside the journeys that emit it, under the wrong leg, or when dynamic', ()=>{
    // J3-only rows in an ordinary suite, and the ordinary-only scenario row in a J3 suite, are counts, never names.
    const ordinary=rowDiagnostics([{suite:'pending-start-navigation',assertions:FOCUS_ONLY.map(([assertion])=>({assertion,verdict:'FAIL'}))}],
        {allowlist:ORDINARY_ROW_ALLOWLIST,dispatchSuites:{'pending-start-navigation':['J5.a']}});
    assert.deepEqual(ordinary,{byOwner:{},unlisted:FOCUS_ONLY.length});
    const focus=rowDiagnostics([{suite:'focus-points-session',assertions:ORDINARY_ONLY.map(([assertion])=>({assertion,verdict:'FAIL'}))}],
        {dispatchSuites:{'focus-points-session':['J3.a']}});
    assert.deepEqual(focus,{byOwner:{},unlisted:1});
    // The same step published by a dispatch that does not own the suite's leg stays a count.
    const wrongLeg=rowDiagnostics([{suite:'pending-start-navigation',assertions:[{assertion:'fail-early watchdog',verdict:'FAIL'}]}],
        {allowlist:ORDINARY_ROW_ALLOWLIST,dispatchSuites:{'pending-start-navigation':['J4.a']}});
    assert.deepEqual(wrongLeg,{byOwner:{},unlisted:1});
    // A step no map lists, and a dynamic live-take row, stay a count.
    const other=rowDiagnostics([{suite:'pending-start-navigation',assertions:[{assertion:PLANTED[3],verdict:'FAIL'},
        {assertion:'Open Mic live through Stop',verdict:'FAIL'}]}],{allowlist:ORDINARY_ROW_ALLOWLIST,dispatchSuites:{'pending-start-navigation':['J5.a']}});
    assert.deepEqual(other,{byOwner:{},unlisted:2});
});

// Nightly 51804393186: J5.c's watchdog held with every product row PASS, and the published result could not say why.
test('a held watchdog publishes which of its counts were above zero, as fixed codes, and changes nothing else', async t=>{
    const {HOLD_CODES,WATCHDOG_CAUSES,WATCHDOG_COUNTS,observedHoldCodes}=require('../hold-codes.cjs');
    const step='fail-early watchdog',clean=Object.fromEntries(WATCHDOG_COUNTS.map(k=>[k,0]));
    const facts=over=>({...clean,watchedEvents:41,domReads:300,...over});
    const published=async(evidence,verdict='HOLD')=>{
        const r=await executed(t,'J5.c',[{step,verdict,detail:PLANTED[0],evidence}]);
        const out=publishOrdinary(r,'J5.c'),text=JSON.stringify(out);
        for(const p of PLANTED)assert.ok(!text.includes(p),p.slice(0,12));
        assert.equal(out.legs['J5.c'],verdict,'the leg verdict is untouched');
        return out.diagnostics.byOwner['J5.c'].notPassing.find(x=>x.id==='fail-early-watchdog');
    };
    for(const [evidence,codes] of [
        [facts({unprovenPages:1,unprovenCauses:'closed-with-continuation-pending'}),['watchdog:unprovenPages:1','watchdog-page:closed-with-continuation-pending']],
        [facts({unattributedRequests:2,blindBeacons:1}),['watchdog:unattributedRequests:2','watchdog:blindBeacons:1']],
        [facts({releaseUnattested:500}),['watchdog:releaseUnattested:9+']],
        [facts({unidentifiedFailures:1,unresolvedIdentity:1}),['watchdog:unidentifiedFailures:1','watchdog:unresolvedIdentity:1']],
        [facts({watchedEvents:0,domReads:0}),['watchdog:never-observed']],
        // Not explained by the row's own facts, malformed, missing or planted: named as unlisted, never copied.
        [facts({}),['reason-unlisted']],[undefined,['reason-unlisted']],[facts({blindBeacons:PLANTED[1]}),['reason-unlisted']],
        [facts({unprovenPages:1,unprovenCauses:PLANTED[2]}),['watchdog:unprovenPages:1','reason-unlisted']],
        [facts({provenanceConflicts:-1}),['reason-unlisted']],
    ])assert.deepEqual(await published(evidence),{id:'fail-early-watchdog',verdict:'HOLD',holdCodes:codes});
    assert.deepEqual(await published(facts({kind:PLANTED[0]}),'FAIL'),{id:'fail-early-watchdog',verdict:'FAIL'},'a FAIL keeps its own fields');
    // Every count and cause at once still publishes, and a duplicated row names nothing.
    const all={step,verdict:'HOLD',evidence:facts({...Object.fromEntries(WATCHDOG_COUNTS.map(k=>[k,12])),unprovenCauses:[...WATCHDOG_CAUSES].join(',')})};
    const most=observedHoldCodes(all,[all],suiteOf('J5.c'));
    assert.equal(most.length,10);
    assert.ok(most.every(c=>HOLD_CODES.has(c)));
    assert.equal(observedHoldCodes(all,[all,all],suiteOf('J5.c')),null);
    // Another held check of an ordinary suite still names no reason.
    assert.equal(observedHoldCodes({step:'journey finalization',verdict:'HOLD'},[{step:'journey finalization',verdict:'HOLD'}],suiteOf('J5.c')),null);
    // The counts and causes are the watchdog's own, in both directions.
    const live=f=>require('node:fs').readFileSync(path.join(__dirname,'../../../../tests/live/helpers',f),'utf8');
    const record=live('rwtWatchdog.ts').split('async record(receipt')[1];
    const held=[...record.matchAll(/else if \(([^\n]+)\) \{/g)].flatMap(m=>[...m[1].matchAll(/(?:this\.)?(\w+) > 0/g)].map(x=>x[1]));
    assert.deepEqual([...held].sort(),[...WATCHDOG_COUNTS].sort());
    const union=live('rwtDocumentIdentity.ts').match(/export type UnprovenCause = ([^;]+);/)[1];
    assert.deepEqual([...union.matchAll(/'([a-z-]+)'/g)].map(m=>m[1]).sort(),[...WATCHDOG_CAUSES].sort());
});
