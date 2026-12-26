"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const {readHostedOccurrence} = require('../hosted-occurrence.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const sha = 'a'.repeat(40);
const env = {
    GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:REPO, GITHUB_WORKFLOW_REF:`${REPO}/${WORKFLOW}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule', GITHUB_REF:'refs/heads/main', GITHUB_REF_PROTECTED:'true',
    GITHUB_RUN_ATTEMPT:'1', GITHUB_RUN_ID:'501', GITHUB_SHA:sha,
};
const run = {
    id:501, run_attempt:1, repository:{full_name:REPO}, head_repository:{full_name:REPO}, event:'schedule',
    head_branch:'main', head_sha:sha, path:WORKFLOW, status:'in_progress', created_at:'2026-12-10T03:06:42Z',
};
test('scheduled job is corroborated with GitHub for this exact attempt and source', async () => {
    const seen = [];
    const r = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async p=>{seen.push(p);return run;}});
    assert.deepEqual(seen,['/repos/relativityE/speaksharp/actions/runs/501/attempts/1']);
    assert.deepEqual(r.occurrence,{repo:REPO,workflow:WORKFLOW,name:'schedule',ref:'refs/heads/main',
        refProtected:true,runId:'501',attempt:1,slot:'2026-12-10T03:00:00Z',sha});
});
test('manual, unprotected, reused or external jobs make no GitHub request', async () => {
    for (const extra of [
        {GITHUB_EVENT_NAME:'workflow_dispatch'}, {GITHUB_REF_PROTECTED:'false'}, {GITHUB_RUN_ATTEMPT:'2'},
        {GITHUB_REPOSITORY:'outside/repo'}, {GITHUB_RUN_ID:'501/../../foo'}, {GITHUB_SHA:'b'.repeat(40)},
    ]) {
        const r = await readHostedOccurrence({env:{...env,...extra},checkoutSha:sha,
            readGithub:async()=>assert.fail('untrusted input must not reach GitHub')});
        assert.equal(r.reason,'untrusted-hosted-environment');
    }
});
test('wrong GitHub row, fork, early slot and unreadable metadata fail closed', async () => {
    for (const extra of [
        {run_attempt:2}, {event:'workflow_dispatch'}, {head_sha:'b'.repeat(40)},
        {status:'completed'}, {path:'.github/workflows/canary.yml'}, {head_repository:{full_name:'outside/repo'}},
    ]) {
        const x = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>({...run,...extra})});
        assert.equal(x.reason,'github-attempt-disagrees');
    }
    const early = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>({...run,created_at:'2026-12-10T02:59:59Z'})});
    assert.equal(early.reason,'github-schedule-slot-unverified');
    const unreadable = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>{throw Error('private response details');}});
    assert.deepEqual(unreadable,{admitted:false,reason:'github-attempt-unreadable'});
});
test('one-shot parent corroborates manual metadata without treating it as scheduled', async()=>{
    const {createHash}=require('node:crypto');
    const release='b'.repeat(40),nonce='2'.repeat(64),actor={id:55};
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId:actor.id,nonce,
        checkoutSha:sha,servedSha:release,notBefore:'2026-12-10T03:00:00Z',notAfter:'2026-12-10T03:30:00Z'}));
    const manualAdmission={bytes,digest:createHash('sha256').update(bytes).digest('hex'),servedSha:release,
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:release},now:Date.parse('2026-12-10T03:07:00Z')};
    const seen=[];
    const input={env:{...env,GITHUB_EVENT_NAME:'workflow_dispatch'},checkoutSha:sha,manualAdmission,
        readGithub:async p=>{seen.push(p);return {...run,event:'workflow_dispatch',actor,triggering_actor:actor};}};
    assert.equal((await readHostedOccurrence(input)).occurrence?.name,'workflow_dispatch');
    assert.deepEqual(seen,[`/repos/${REPO}/actions/runs/501/attempts/1`]);
    assert.equal((await readHostedOccurrence({...input,readGithub:async()=>run})).admitted,false);
    assert.equal((await readHostedOccurrence({...input,manualAdmission:{...manualAdmission,inputs:{mode:'preflight'}}})).admitted,false);
});

test('issuer only prepares a protected saved approval in one-shot mode and preserves the schedule order',async()=>{
    const assert=require('node:assert/strict');
    const {readIssuerOccurrence}=require('../issuer-occurrence.cjs');
    const calls=[];
    const dir={env:{GITHUB_EVENT_NAME:'workflow_dispatch',NIGHTLY_KICKOFF_MODE:'preflight'},
        discover:async()=>{calls.push('served');return {allowed:true,state:'SERVED',releaseSha:'b'.repeat(40)};},
        readOccurrence:async ({manualAdmission})=>{calls.push(manualAdmission?'manual':'schedule');return {admitted:true};},
        readPinned:async()=>{calls.push('approval');return Buffer.from('{}');},readGithub:async()=>{},now:1};
    assert.equal((await readIssuerOccurrence(dir)).admitted,false);
    assert.deepEqual(calls,[]);
    const scheduled=await readIssuerOccurrence({...dir,env:{GITHUB_EVENT_NAME:'schedule'}});
    assert.equal(scheduled.admitted,true);
    assert.deepEqual(calls.splice(0),['schedule','served']);
    const bound=await readIssuerOccurrence({...dir,env:{...dir.env,NIGHTLY_KICKOFF_MODE:'full-once',
        NIGHTLY_APPROVAL_NONCE:'c'.repeat(64),NIGHTLY_MANUAL_APPROVAL_SHA256:'d'.repeat(64),
        NIGHTLY_AUTHORITY_COMMIT:'a'.repeat(40),NIGHTLY_EXPECTED_RELEASE_SHA:'b'.repeat(40)}});
    assert.equal(bound.admitted,true);
    assert.deepEqual(calls,['served','approval','manual']);
});
test('manual child requires a matching durable first-attempt reservation and cannot be forged by copying the result', async()=>{
    const {isVerifiedManualRuntime}=require('../hosted-occurrence.cjs');
    const state='c'.repeat(40), served='b'.repeat(40), actor={id:12};
    const claim={schema:'speaksharp-nightly-claim/v1',slot:'2026-12-10T03:00:00Z',runId:'501',
        attempt:1,sourceSha:sha,servedSha:served,policyDigest:'d'.repeat(64)};
    const bytes=Buffer.from(JSON.stringify(claim));
    const readGithub=async p=>p.includes('/actions/')?{...run,event:'workflow_dispatch',actor,triggering_actor:actor}:
        p.includes('/git/')?{ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:state}}:
            {type:'file',encoding:'base64',size:bytes.length,content:bytes.toString('base64')};
    const input={env:{...env,GITHUB_EVENT_NAME:'workflow_dispatch',NIGHTLY_KICKOFF_MODE:'full-once',
        NIGHTLY_MANUAL_STATE_COMMIT:state,NIGHTLY_SERVED_SHA:served},checkoutSha:sha,readGithub};
    const result=await readHostedOccurrence(input);
    assert.equal(result.admitted,true);
    assert.equal(isVerifiedManualRuntime(result.occurrence,served),true);
    assert.equal(isVerifiedManualRuntime({...result.occurrence},served),false);
    assert.equal((await readHostedOccurrence({...input,env:{...input.env,NIGHTLY_MANUAL_STATE_COMMIT:'e'.repeat(40)}})).admitted,false);
});

/** Nightly 51863138126: J8's own step was refused 37 s after the same job's admission step had read the same run as in progress. */
const childInput=(answers,waits=[])=>{
    const state='c'.repeat(40), served='b'.repeat(40), actor={id:12};
    const bytes=Buffer.from(JSON.stringify({schema:'speaksharp-nightly-claim/v1',slot:'2026-12-10T03:00:00Z',runId:'501',
        attempt:1,sourceSha:sha,servedSha:served,policyDigest:'d'.repeat(64)}));
    let reads=0;
    return {count:()=>reads,waits,input:{env:{...env,GITHUB_EVENT_NAME:'workflow_dispatch',NIGHTLY_KICKOFF_MODE:'full-once',
        NIGHTLY_MANUAL_STATE_COMMIT:state,NIGHTLY_SERVED_SHA:served},checkoutSha:sha,wait:async ms=>{waits.push(ms);},
        readGithub:async p=>{
            if(p.includes('/actions/')){
                const extra=answers[Math.min(reads,answers.length-1)]; reads+=1;
                return {...run,event:'workflow_dispatch',actor,triggering_actor:actor,...extra};
            }
            return p.includes('/git/')?{ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:state}}:
                {type:'file',encoding:'base64',size:bytes.length,content:bytes.toString('base64')};
        }}};
};
test('a run GitHub briefly reports as queued between jobs is read again, then admitted',async()=>{
    for(const status of ['queued','waiting','pending','requested']){
        const c=childInput([{status},{status},{}]);
        assert.equal((await readHostedOccurrence(c.input)).admitted,true,status);
        assert.equal(c.count(),3);
        assert.deepEqual(c.waits,[2000,2000]);
    }
});
test('NC: a status that never settles is refused after a bounded number of reads, with its own reason',async()=>{
    const c=childInput([{status:'queued'}]);
    assert.deepEqual(await readHostedOccurrence(c.input),{admitted:false,reason:'github-child-attempt-not-in-progress'});
    assert.equal(c.count(),6);
    assert.equal(c.waits.length,5);
});
test('NC: a finished or unknown status, and any identity that differs, are refused on the first read',async()=>{
    for(const [reason,extra] of [...[{status:'completed'},{status:'something-new'},{status:null}].map(x=>['github-child-attempt-status-refused',x]),
        ...[{status:'queued',head_sha:'b'.repeat(40)},{status:'completed',head_sha:'b'.repeat(40)},{status:'queued',run_attempt:2},{status:'queued',event:'schedule'},
            {status:'queued',triggering_actor:{id:13}},{head_branch:'other'}].map(x=>['github-child-attempt-disagrees',x])]){
        const c=childInput([extra,{}]);
        assert.deepEqual(await readHostedOccurrence(c.input),{admitted:false,reason},JSON.stringify(extra));
        assert.equal(c.count(),1);
        assert.deepEqual(c.waits,[]);
    }
});
test('NC: an identity that changes on a later read is refused at that read',async()=>{
    // The actor and the creation time are each well formed on their own; only the first read says which run this is.
    for(const later of [{head_sha:'b'.repeat(40)},{actor:{id:13},triggering_actor:{id:13}},{created_at:'2026-12-25T23:18:10Z'}]){
        const c=childInput([{status:'queued'},{status:'in_progress',...later},{}]);
        assert.deepEqual(await readHostedOccurrence(c.input),{admitted:false,reason:'github-child-attempt-disagrees'},JSON.stringify(later));
        assert.equal(c.count(),2);
    }
});
