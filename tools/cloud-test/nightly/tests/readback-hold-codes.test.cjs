"use strict";
// Run 51690450753: a held journey's stage and family codes reach its readback verdict file beside its closed cause, re-checked.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {coachingReadback}=require('../hosted-coaching-readback.cjs');
const servedSha='a'.repeat(40);
const suite='save-retry-recovery-request-lost', id='journey-fixture';
const raw=JSON.stringify({suite,release:servedSha,rows:[{step:'product',verdict:'PASS'}],
    readback:{journeys:[{journeyId:id,stages:['retry_full_save_receipt'],attemptIds:['attempt-a']}],missingBindings:[]}});
async function held(t,answer){
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'readback-hold-codes-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={PATH:'/usr/bin',RUNNER_TEMP:temp,POSTHOG_PERSONAL_API_KEY:'read-key-fixture',POSTHOG_PROJECT_ID:'1'};
    const inject={observer:{qualify:async ()=>({status:1,evidence:null,...answer})},
        evaluate:async (receipt)=>({suite:receipt.suite,release:servedSha,errors:[],rows:[{step:'product',verdict:'PASS'}]})};
    const r=await coachingReadback({cwd:temp,env,inject})({reservation:{servedSha},files:new Map([[suite+'.receipt.json',raw]])});
    return JSON.parse(r.files.get(suite+'.readback-verdicts.json')).journeys[0];
}
test('the held journey keeps its stage and family codes only beside a listed cause, only when they re-check', async t=>{
    const codes=['stage:retry_full_save_receipt:missing-family','family:model_attribution_receipt'];
    assert.deepEqual(await held(t,{cause:'readback-events-missing',causeCodes:codes}),
        {journeyId:id,stages:['retry_full_save_receipt'],verdict:'HOLD',cause:'readback-events-missing',causeCodes:codes});
    assert.equal('causeCodes' in await held(t,{cause:'readback-events-missing',causeCodes:['free text u-123']}),false);
    assert.equal('causeCodes' in await held(t,{cause:'PLANTED',causeCodes:codes}),false,'never without a listed cause');
    assert.equal('causeCodes' in await held(t,{cause:'readback-events-missing',causeCodes:['family:planted_family']}),false,'a well-formed unknown family');
});
