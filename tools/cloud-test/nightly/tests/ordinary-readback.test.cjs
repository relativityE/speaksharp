"use strict";
// The ordinary legs' independent readback (ordinary-readback.cjs) and the only path from it to a published PASS
// (hosted-ordinary-cli.cjs publishOrdinary, collect-hosted-browser-dispositions.cjs). Fixture-only: no provider is called.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {ordinaryReadback}=require('../ordinary-readback.cjs');
const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
const {collectHostedBrowserDispositions}=require('../collect-hosted-browser-dispositions.cjs');

const servedSha='a'.repeat(40);
const identity={runId:'1',attempt:1,orchestrationSha:'b'.repeat(40),servedSha,dispatchId:'J4.a'};
const suite='save-retry-recovery-request-lost';
const journeyId='journey-fixture-j4a';
const receipt=(over={})=>JSON.stringify({suite,release:servedSha,rows:[{step:'product',verdict:'PASS'}],
    readback:{journeys:[{journeyId,stages:['session_saved'],attemptIds:['attempt-a']}],missingBindings:[]},...over});
const filesOf=(raw=receipt(),extra=[])=>new Map([[suite+'.receipt.json',raw],...extra]);

async function fixture(t,{status=0,evidence={},env:envOver={}}={}){
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-readback-fixture-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={PATH:'/usr/bin',RUNNER_TEMP:temp,POSTHOG_PERSONAL_API_KEY:'read-key-fixture',POSTHOG_PROJECT_ID:'1',
        SUPABASE_SERVICE_ROLE_KEY:'not-passed',...envOver};
    const asks=[];
    const inject={
        observer:{qualify:async a=>{asks.push(a);return {status,evidence:{verdict:status===0?'QUALIFIED':'FAIL',release_sha:servedSha,
            journey_id:a.journeyId,traffic_type:'canary',stages_declared:a.stages,attempts_declared:a.attemptIds,...evidence}};}},
        evaluate:async (r,readback,{baseEnv})=>{
            // The protected readback process receives only the PostHog read names, never the service-role key.
            assert.equal(baseEnv.SUPABASE_SERVICE_ROLE_KEY,undefined);
            return {suite:r.suite,release:servedSha,errors:[],rows:[{step:'product',verdict:readback.journeys[0]?.verdict==='FAIL'?'FAIL':'PASS'}]};
        },
    };
    return {port:ordinaryReadback({cwd:temp,env,inject,suites:[suite]}),asks};
}

test('a bound journey read back as QUALIFIED verifies the leg and keeps the raw receipt byte-identical',async t=>{
    const f=await fixture(t);
    const r=await f.port({identity,files:filesOf()});
    assert.equal(r.telemetryVerified,true);
    assert.deepEqual(r.identity,identity);
    assert.equal(r.files.get(suite+'.receipt.json'),receipt());
    assert.equal(typeof r.files.get(suite+'.automated.json'),'string');
    assert.deepEqual(f.asks.map(a=>[a.release,a.journeyId]),[[servedSha,journeyId]]);
});

test('an unbound receipt never qualifies: no journey, a missing binding or an empty stage list asks nothing and stays unverified',async t=>{
    for(const readback of [{journeys:[],missingBindings:[]},{journeys:[{journeyId,stages:['session_saved'],attemptIds:[]}],missingBindings:['session_saved']},
        {journeys:[{journeyId,stages:[],attemptIds:[]}],missingBindings:[]},{journeys:[{journeyId:'',stages:['session_saved']}],missingBindings:[]},
        undefined]){
        const f=await fixture(t);
        const r=await f.port({identity,files:filesOf(receipt({readback}))});
        assert.equal(r.telemetryVerified,false,JSON.stringify(readback));
        assert.equal(f.asks.length,0,'nothing is asked of the provider for an unbound receipt');
        assert.equal(r.files.has(suite+'.automated.json'),false);
    }
});

test('a wrong run or take binding stays unverified: another release, another journey or other stages in the provider answer',async t=>{
    for(const evidence of [{release_sha:'c'.repeat(40)},{journey_id:'journey-from-another-run'},{stages_declared:['other_stage']},
        {attempts_declared:['attempt-from-another-take']},{traffic_type:'production'}]){
        const f=await fixture(t,{evidence});
        assert.equal((await f.port({identity,files:filesOf()})).telemetryVerified,false,JSON.stringify(evidence));
    }
    // A receipt from another release is refused before any read.
    const f=await fixture(t);
    const r=await f.port({identity,files:filesOf(receipt({release:'c'.repeat(40)}))});
    assert.equal(r.telemetryVerified,false);
    assert.equal(f.asks.length,0);
});

test('only the dispatch\'s own suite: a missing or extra receipt stays unverified',async t=>{
    const f=await fixture(t);
    assert.equal((await f.port({identity,files:new Map()})).telemetryVerified,false);
    const extra=filesOf(receipt(),[['focus-points-session.receipt.json',receipt({suite:'focus-points-session'})]]);
    assert.equal((await f.port({identity,files:extra})).telemetryVerified,false);
    assert.equal(f.asks.length,0);
});

test('no PostHog read credentials, or a provider HOLD, leaves the leg unverified',async t=>{
    const none=await fixture(t,{env:{POSTHOG_PERSONAL_API_KEY:undefined}});
    assert.equal((await none.port({identity,files:filesOf()})).telemetryVerified,false);
    const held=await fixture(t,{status:2});
    assert.equal((await held.port({identity,files:filesOf()})).telemetryVerified,false);
});

const entry=(legs,{stop=null,telemetryVerified}={})=>({admitted:true,executed:true,qualification:'nightly-only',identity,stop,legs,suites:[],
    ...(telemetryVerified===undefined?{}:{telemetryVerified})});

test('publish: PASS only for a scored PASS with verified cleanup and a verified readback; FAIL is never upgraded or hidden',()=>{
    const pass={'J4.a':{outcome:'PASS'}};
    assert.deepEqual(pick(publishOrdinary(entry(pass,{telemetryVerified:true}),'J4.a')),[{'J4.a':'PASS'},'verified','scored-settled-receipts']);
    // Negative controls: each missing condition keeps the same scored PASS at HOLD.
    assert.deepEqual(pick(publishOrdinary(entry(pass),'J4.a')),[{'J4.a':'HOLD'},'verified','independent-telemetry-readback-not-proven']);
    assert.deepEqual(pick(publishOrdinary(entry(pass,{telemetryVerified:false}),'J4.a')),[{'J4.a':'HOLD'},'verified','independent-telemetry-readback-not-proven']);
    assert.deepEqual(pick(publishOrdinary(entry(pass,{telemetryVerified:'true'}),'J4.a')),[{'J4.a':'HOLD'},'verified','independent-telemetry-readback-not-proven']);
    assert.deepEqual(pick(publishOrdinary(entry(pass,{stop:'cleanup not proven',telemetryVerified:true}),'J4.a')),
        [{'J4.a':'HOLD'},'unverified','cleanup-or-receipt-unverified']);
    assert.deepEqual(pick(publishOrdinary(entry({'J4.a':{outcome:'HOLD'}},{telemetryVerified:true}),'J4.a')),
        [{'J4.a':'HOLD'},'verified','scored-settled-receipts']);
    assert.deepEqual(pick(publishOrdinary(entry({'J4.a':{outcome:'FAIL'}},{telemetryVerified:true}),'J4.a')).slice(0,1),[{'J4.a':'FAIL'}]);
    assert.deepEqual(pick(publishOrdinary(entry({'J4.a':{outcome:'FAIL'}}),'J4.a')).slice(0,1),[{'J4.a':'FAIL'}]);
});
function pick(out){return [out.legs,out.cleanup,out.reason];}

test('collector: PASS only when the job published PASS for exactly this leg on its verified readback',()=>{
    const runId='1',attempt=1,orchestrationSha='b'.repeat(40);
    const binding={runId,attempt,orchestrationSha,servedSha};
    const disposition=(legs,reason)=>Buffer.from(JSON.stringify({qualification:'nightly-only',admitted:true,executed:true,
        identity:{runId,attempt,orchestrationSha,servedSha,dispatchId:'J4.a'},cleanup:'verified',reason,legs}));
    const row=bytes=>collectHostedBrowserDispositions({...binding,artifacts:new Map([[`nightly-disposition-J4.a-${runId}-1`,bytes]])}).rows.find(r=>r.id==='J4.a');
    const pass=row(disposition({'J4.a':'PASS'},'scored-settled-receipts'));
    assert.deepEqual([pass.outcome,pass.reason],['PASS','scored-settled-receipts']);
    // Negative controls: the same PASS without the readback reason, or for another leg, stays HOLD.
    assert.equal(row(disposition({'J4.a':'PASS'},'independent-telemetry-readback-not-proven')).outcome,'HOLD');
    assert.equal(row(disposition({'J4.a':'PASS','J4.b':'PASS'},'scored-settled-receipts')).outcome,'HOLD');
    assert.equal(row(disposition({'J4.a':'FAIL'},'scored-settled-receipts')).outcome,'FAIL');
});
