"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {nightlyAttemptIsTerminal}=require('../nightly-recovery-readback.cjs');
const repo='relativityE/speaksharp', path='.github/workflows/nightly-node.yml';
const binding={repository:repo,workflow:repo+'/'+path+'@refs/heads/main',role:'rwt-journey',runId:'129',runAttempt:'1'};
const ended={id:129,run_attempt:1,repository:{full_name:repo},head_repository:{full_name:repo},path,event:'schedule',
    head_branch:'main',head_sha:'a'.repeat(40),status:'completed',conclusion:'cancelled'};
test('both independent readbacks must prove the original first scheduled attempt ended',async()=>{
    const requests=[];
    const ok=await nightlyAttemptIsTerminal(binding,async (url,options)=>{
        requests.push(url);
        assert.equal(options.headers.Authorization,undefined);
        assert.equal(options.redirect,'error');
        return {ok:true,json:async()=>ended};
    });
    assert.equal(ok,true);
    assert.deepEqual(requests,['https://api.github.com/repos/'+repo+'/actions/runs/129/attempts/1',
        'https://api.github.com/repos/'+repo+'/actions/runs/129']);
});
test('no missing, rerun, foreign, interactive, branch or uncompleted identity can recover',async()=>{
    for(const edit of [{run_attempt:2},{head_sha:'b'.repeat(40)},{status:'in_progress'},{event:'workflow_dispatch'},
        {head_repository:{full_name:'foreign/repo'}},{head_branch:'topic'},{path:'.github/workflows/canary.yml'},
        {conclusion:null}]){
        let reads=0;
        assert.equal(await nightlyAttemptIsTerminal(binding,async()=>({ok:true,json:async()=>++reads===1?ended:{...ended,...edit}})),false);
    }
    assert.equal(await nightlyAttemptIsTerminal({...binding,runAttempt:'2'},async()=>assert.fail('rerun read')),false);
    assert.equal(await nightlyAttemptIsTerminal(binding,async()=>({ok:false})),false);
});
