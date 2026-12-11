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
