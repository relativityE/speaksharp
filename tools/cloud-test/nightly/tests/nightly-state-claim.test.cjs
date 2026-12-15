"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const {claimHostedNight}=require('../nightly-state-claim.cjs');
const sha=s=>s.repeat(40);
const pinnedRoot=sha('a');
const servedSha=sha('b');
const policyDigest='1'.repeat(64);
const repo='relativityE/speaksharp';
const occurrence={repo,workflow:'.github/workflows/nightly-node.yml',name:'schedule',ref:'refs/heads/main',
    refProtected:true,attempt:1,slot:'2026-12-10T03:00:00Z',runId:'501',sha:sha('c')};

function host({race=false,lost=false,badRoot=false}={}) {
    let head=pinnedRoot,tree;
    const calls=[];
    async function api(m,p,body) {
        calls.push([m,p,body]);
        if (m==='GET'&&p.includes('/ref/heads/')) return {ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:head}};
        if (m==='GET'&&p.includes('/compare/')) return {status:badRoot?'behind':head===pinnedRoot?'identical':'ahead',behind_by:badRoot?1:0,base_commit:{sha:pinnedRoot}};
        if (m==='GET'&&p.includes('/commits/')) return {sha:head,tree:{sha:head===pinnedRoot?sha('d'):sha('e')}};
        if (m==='GET'&&p.includes('/trees/')) return {sha:head===pinnedRoot?sha('d'):sha('e'),tree:head===pinnedRoot?[]:[{path:tree.tree[0].path}],truncated:false};
        if (m==='POST'&&p.endsWith('/trees')) {tree=body; return {sha:sha('e')};}
        if (m==='POST'&&p.endsWith('/commits')) return {sha:sha('f'),parents:[{sha:head}],tree:{sha:sha('e')}};
        if (m==='PATCH') {
            assert.deepEqual(body,{sha:sha('f'),force:false});
            if(race) throw Error('non-fast-forward');
            head=sha('f');
            if(lost) throw Error('lost-response');
            return {};
        }
        assert.fail(`unexpected endpoint ${m} ${p}`);
    }
    return {api,calls};
}
test('the protected issuer persists one claim, then refuses a second run or a different deployment that night',async()=>{
    const h=host();
    const first=await claimHostedNight({occurrence,servedSha,policyDigest,pinnedRoot,api:h.api});
    assert.equal(first.admitted,true);
    assert.equal(first.stateCommit,sha('f'));
    const other=await claimHostedNight({occurrence:{...occurrence,runId:'502'},servedSha:sha('0'),policyDigest,pinnedRoot,api:h.api});
    assert.equal(other.reason,'nightly-slot-already-claimed');
    assert.equal(h.calls.filter(([method])=>method==='PATCH').length,1);
    assert.ok(h.calls.every(([,endpoint])=>!endpoint.includes('cloud-test-state')));
});
test('ambiguous writes and a race never grant execution',async()=>{
    for(const opts of [{race:true},{lost:true}]){
        const h=host(opts);
        const r=await claimHostedNight({occurrence,servedSha,policyDigest,pinnedRoot,api:h.api});
        assert.equal(r.admitted,false);
        assert.equal(r.reason,'nightly-state-claim-not-confirmed');
        assert.equal(h.calls.filter(([method])=>method==='PATCH').length,1);
    }
});
test('unverified current root and non-scheduled attempts cannot write state',async()=>{
    const h=host({badRoot:true});
    const r=await claimHostedNight({occurrence,servedSha,policyDigest,pinnedRoot,api:h.api});
    assert.equal(r.reason,'nightly-state-root-mismatch');
    assert.ok(h.calls.every(([method])=>method==='GET'));
    const bad=await claimHostedNight({occurrence:{...occurrence,attempt:2},servedSha,policyDigest,pinnedRoot,
        api:async()=>assert.fail('invalid attempt should not reach GitHub')});
    assert.equal(bad.admitted,false);
});

function approvedManual(runId='501',createdAt='2026-12-10T13:15:00Z'){
    const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
    const {createHash}=require('node:crypto');
    const nonce='1'.repeat(64),actor={id:12};
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId:actor.id,nonce,
        checkoutSha:occurrence.sha,servedSha,notBefore:new Date(Date.parse(createdAt)-900000).toISOString().replace('.000Z','Z'),
        notAfter:new Date(Date.parse(createdAt)+900000).toISOString().replace('.000Z','Z')}));
    const result=verifyManualOccurrence({
        binding:{...occurrence,runId,checkoutSha:occurrence.sha,servedSha},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:servedSha},
        run:{id:Number(runId),run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',
            head_sha:occurrence.sha,path:occurrence.workflow,repository:{full_name:repo},
            head_repository:{full_name:repo},actor,triggering_actor:actor,created_at:createdAt},
        bytes,digest:createHash('sha256').update(bytes).digest('hex'),now:Date.parse(createdAt)+60000,
    });
    assert.equal(result.admitted,true);return result.occurrence;
}
// PO, 12-15: "we can run manual nightly as many times as we want at any time we want"; the schedule is left alone.
function ledgerHost(){
    const paths=[];let head=pinnedRoot,n=0;const calls=[];
    const commitSha=()=>String(n%10).repeat(40),treeSha=()=>head===pinnedRoot?sha('d'):String((n+5)%10).repeat(40);
    async function api(m,p,body){
        calls.push([m,p,body]);
        if(m==='GET'&&p.includes('/ref/heads/'))return {ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:head}};
        if(m==='GET'&&p.includes('/compare/'))return {status:head===pinnedRoot?'identical':'ahead',behind_by:0,base_commit:{sha:pinnedRoot}};
        if(m==='GET'&&p.includes('/commits/'))return {sha:head,tree:{sha:treeSha()}};
        if(m==='GET'&&p.includes('/trees/'))return {sha:treeSha(),tree:paths.map(path=>({path,type:'blob'})),truncated:false};
        if(m==='POST'&&p.endsWith('/trees')){n+=1;paths.push(body.tree[0].path);return {sha:String((n+5)%10).repeat(40)};}
        if(m==='POST'&&p.endsWith('/commits'))return {sha:commitSha(),parents:[{sha:head}],tree:{sha:String((n+5)%10).repeat(40)}};
        if(m==='PATCH'){head=body.sha;return {};}
        assert.fail(`unexpected endpoint ${m} ${p}`);
    }
    return {api,calls,paths};
}
test('a manual run is its own occurrence: same-date manual runs and the scheduled night each claim once',async()=>{
    const h=ledgerHost();
    const claim=o=>claimHostedNight({occurrence:o,servedSha,policyDigest,pinnedRoot,api:h.api});
    assert.equal((await claim(occurrence)).admitted,true);
    assert.equal((await claim(approvedManual('601'))).admitted,true);
    assert.equal((await claim(approvedManual('602','2026-12-10T01:15:00Z'))).admitted,true,'before 03:00 UTC is any time too');
    assert.deepEqual(h.paths,['occurrence/2026-12-10.json','occurrence/2026-12-10-run-601.json','occurrence/2026-12-10-run-602.json']);
    // Each run still claims once, and the schedule still claims once per date.
    assert.equal((await claim(approvedManual('601'))).reason,'nightly-slot-already-claimed');
    assert.equal((await claim({...occurrence,runId:'502'})).reason,'nightly-slot-already-claimed');
    assert.equal(h.calls.filter(([method])=>method==='PATCH').length,3);
});
test('manually shaped input without a local verifier result cannot reach state',async()=>{
    const manual=approvedManual();
    for(const [candidate,release] of [[{...manual},servedSha],[manual,sha('0')]]){
        const result=await claimHostedNight({occurrence:candidate,servedSha:release,policyDigest,pinnedRoot,
            api:async()=>assert.fail('unverified manual occurrence reached GitHub')});
        assert.equal(result.reason,'nightly-state-scope-unverified');
    }
});
