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
test('an ended manual attempt is recoverable only with its exact authoritative slot claim',async()=>{
    const actor={id:69}, stateCommit='b'.repeat(40), date='2026-12-11',servedSha='c'.repeat(40);
    const manual={...ended,event:'workflow_dispatch',created_at:date+'T15:00:00Z',actor,triggering_actor:actor};
    const claim={schema:'speaksharp-nightly-claim/v1',runId:binding.runId,attempt:1,slot:date+'T03:00:00Z',
        sourceSha:ended.head_sha,servedSha,policyDigest:'d'.repeat(64)};
    const adapter=(row,grant)=>async(url)=>{
        if(url.includes('/actions/runs/'))return {ok:true,json:async()=>row};
        if(url.endsWith('/git/ref/heads/nightly-regression-state'))return {ok:true,
            json:async()=>({ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:stateCommit}})};
        if(url.endsWith('/contents/occurrence/'+date+'-run-'+binding.runId+'.json?ref='+stateCommit)){
            const bytes=Buffer.from(JSON.stringify(grant));
            return {ok:true,json:async()=>({type:'file',encoding:'base64',size:bytes.length,content:bytes.toString('base64')})};
        }
        return {ok:false};
    };
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter(manual,claim)),true);
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter(manual,{...claim,runId:'130'})),false);
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter({...manual,status:'in_progress'},claim)),false);
});

test('a manual run claimed before run-keyed records is still recovered from its date key, exactly; never another run\'s', async()=>{
    const actor={id:69}, stateCommit='b'.repeat(40), date='2026-12-11',servedSha='c'.repeat(40);
    const manual={...ended,event:'workflow_dispatch',created_at:date+'T15:00:00Z',actor,triggering_actor:actor};
    const claim={schema:'speaksharp-nightly-claim/v1',runId:binding.runId,attempt:1,slot:date+'T03:00:00Z',
        sourceSha:ended.head_sha,servedSha,policyDigest:'d'.repeat(64)};
    const adapter=(key,grant)=>async(url)=>{
        if(url.includes('/actions/runs/'))return {ok:true,json:async()=>manual};
        if(url.endsWith('/git/ref/heads/nightly-regression-state'))return {ok:true,
            json:async()=>({ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:stateCommit}})};
        if(url.endsWith('/contents/occurrence/'+key+'.json?ref='+stateCommit)){
            const bytes=Buffer.from(JSON.stringify(grant));
            return {ok:true,json:async()=>({type:'file',encoding:'base64',size:bytes.length,content:bytes.toString('base64')})};
        }
        return {ok:false};
    };
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter(date,claim)),true,'the pre-change date key');
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter(date,{...claim,runId:'130'})),false,'the date key holds another run');
    assert.equal(await nightlyAttemptIsTerminal(binding,adapter(date+'-run-130',{...claim,runId:'130'})),false,'another run\'s own key');
});
