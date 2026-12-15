"use strict";
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {coachingReadback}=require('../hosted-coaching-readback.cjs');
const servedSha='a'.repeat(40);
const reservation={servedSha};
const suite='focus-points-session', id='journey-fixture';
const raw=JSON.stringify({suite,release:servedSha,rows:[{step:'product',verdict:'PASS'}],
    readback:{journeys:[{journeyId:id,stages:['record_start'],attemptIds:['attempt-a']}],missingBindings:[]}});
const files=new Map([[suite+'.receipt.json',raw]]);
async function fixture(t,status=0,bad=false){
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'coaching-readback-fixture-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={PATH:'/usr/bin',RUNNER_TEMP:temp,POSTHOG_PERSONAL_API_KEY:'read-key-fixture',POSTHOG_PROJECT_ID:'1',SUPABASE_SERVICE_ROLE_KEY:'not-passed'};
    const ask=[];
    const inject={
        observer:{qualify:async a=>{ask.push(a);return {status,evidence:{verdict:status===0?'QUALIFIED':'FAIL',
            release_sha:bad?'b'.repeat(40):servedSha,journey_id:id,traffic_type:'canary',
            stages_declared:['record_start'],attempts_declared:['attempt-a']}};}},
        evaluate:async (receipt,readback,{baseEnv})=>{
            assert.equal(baseEnv.SUPABASE_SERVICE_ROLE_KEY,undefined);
            return {suite:receipt.suite,release:servedSha,errors:[],rows:[{step:'product',verdict:readback.journeys[0]?.verdict==='FAIL'?'FAIL':'PASS'}]};
        },
    };
    return {port:coachingReadback({cwd:temp,env,inject}),ask};
}
test('exact independent observer binds the raw and read-back bytes and preserves observed failure',async t=>{
    const f=await fixture(t,3);
    const r=await f.port({reservation,files});
    assert.equal(f.ask.length,1);
    assert.equal(r.telemetryVerified,true);
    assert.equal(r.files.get(suite+'.receipt.json'),raw);
    assert.equal(JSON.parse(r.files.get(suite+'.automated.json')).rows[0].verdict,'FAIL');
    const bad=await fixture(t,0,true);
    assert.equal((await bad.port({reservation,files})).telemetryVerified,false);
});

test('missing or empty independent journey evidence cannot verify telemetry',async t=>{
    const f=await fixture(t);
    const noJourneys=JSON.stringify({...JSON.parse(raw),readback:{journeys:[],missingBindings:[]}});
    for (const input of [new Map(),new Map([[suite+'.receipt.json',noJourneys]]),new Map([
        ['returning-signout-j1d.receipt.json',JSON.stringify({suite:'returning-signout-j1d',release:servedSha})],
    ])]){
        const r=await f.port({reservation,files:input});
        assert.equal(r.telemetryVerified,false);
        assert.deepEqual(r.files,input);
    }
    assert.deepEqual(f.ask,[]);
});
