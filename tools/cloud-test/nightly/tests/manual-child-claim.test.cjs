"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {verifyManualChildClaim}=require('../manual-child-claim.cjs');
const sha=c=>c.repeat(40), runId='123';
const repo='relativityE/speaksharp', sourceSha=sha('a'),servedSha=sha('b'),stateCommit=sha('c');
const slot='2026-12-11T03:00:00Z';
const claim={schema:'speaksharp-nightly-claim/v1',slot,runId,attempt:1,sourceSha,servedSha,policyDigest:'d'.repeat(64)};
const payload=bytes=>({type:'file',encoding:'base64',size:bytes.length,content:bytes.toString('base64')});
const args={runId,slot,sourceSha,servedSha,stateCommit};
test('child reads the exact reserved slot from the bound immutable commit and current ledger',async()=>{
    const paths=[];
    const r=await verifyManualChildClaim({...args,read:async path=>{
        paths.push(path);
        return paths.length===1?{ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:stateCommit}}:
            payload(Buffer.from(JSON.stringify(claim)));
    }});
    assert.equal(r,true);
    assert.deepEqual(paths,[`/repos/${repo}/git/ref/heads/nightly-regression-state`,
        `/repos/${repo}/contents/occurrence/2026-12-11-run-123.json?ref=${stateCommit}`]);
});
test('child denies missing state, changed release, replay, wrong date, and invalid file body',async()=>{
    for(const c of [null,{...claim,attempt:2},{...claim,servedSha:sha('e')},{...claim,runId:'124'}]){
        let reads=0;
        const ok=await verifyManualChildClaim({...args,read:async()=>++reads===1?
            {ref:'refs/heads/nightly-regression-state',object:{type:'commit',sha:stateCommit}}:
            (c?payload(Buffer.from(JSON.stringify(c))):null)});
        assert.equal(ok,false);
    }
    assert.equal(await verifyManualChildClaim({...args,slot:'2026-02-30T03:00:00Z',
        read:async()=>assert.fail('invalid slot cannot reach read')}),false);
});
