"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {prepareBrowserAuthority}=require('../make-browser-authority.cjs');
const sha=x=>x.repeat(40);
const hash=x=>createHash('sha256').update(x).digest('hex');
// G10 (Dec 25): J1.c and J1.d on their own run-owned accounts are ordinary (no-coaching) legs too: eleven paths.
const IDS=['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c'];
const repo='relativityE/speaksharp';
const workflow='.github/workflows/nightly-node.yml';
const source={servedSha:sha('a'),sourceSha:sha('b'),gitDiffSha256:'c'.repeat(64)};
const occurrence={repo,workflow,name:'schedule',ref:'refs/heads/main',refProtected:true,attempt:1,
    runId:'501',slot:'2026-12-10T03:00:00Z',sha:source.sourceSha};
function input(){
    let claims=0;
    const commandFor=id=>['fake-local-only',id];
    const approvedPolicy=Buffer.from(JSON.stringify({schema:'nightly-browser-standing-policy/v1',repository:repo,workflow,
        stateRoot:sha('c'),domain:'fixture.example.test',allowed:IDS,coachProvider:'none',maxCreatesPerLeg:1}));
    return {occurrence,servedSha:source.servedSha,approvedPolicy,approvedDigest:hash(approvedPolicy),source,commandFor,
        reviewedPairs:Object.fromEntries(IDS.map(id=>[id,Buffer.from(JSON.stringify({schema:'nightly-browser-spec-pair/v1',...source,dispatchId:id,command:commandFor(id)}))])),
        claim:async ({policyDigest})=>{claims++;return {admitted:true,stateCommit:sha('d'),claim:{schema:'speaksharp-nightly-claim/v1',
            slot:occurrence.slot,runId:occurrence.runId,attempt:1,sourceSha:source.sourceSha,servedSha:source.servedSha,policyDigest}};},
        claims:()=>claims};
}
test('one durable claim issues eleven distinct attempt-and-spec-bound child authorizations', async()=>{
    const i=input();
    const got=await prepareBrowserAuthority(i);
    assert.equal(got.admitted,true);
    assert.equal(got.files.size,11);
    assert.equal(i.claims(),1);
    assert.ok(!got.files.has('J2'));
    const first=got.files.get('J5.b'),next=got.files.get('J5.c');
    assert.equal(first.pairDigest,hash(first.testCompatibility));
    assert.notEqual(first.occurrenceDigest,next.occurrenceDigest);
    assert.equal(JSON.parse(first.reservation).coachProvider,'none');
    assert.equal(JSON.parse(first.reservation).runId,'501');
});
test('a changed pairing or absent policy does not reserve the slot; unproved state does not emit private runtime grants',async()=>{
    const i=input();
    assert.equal((await prepareBrowserAuthority({...i,approvedDigest:'d'.repeat(64)})).admitted,false);
    assert.equal((await prepareBrowserAuthority({...i,reviewedPairs:{...i.reviewedPairs,'J5.b':i.reviewedPairs['J5.c']}})).admitted,false);
    assert.equal(i.claims(),0);
    const state=await prepareBrowserAuthority({...i,claim:async()=>({admitted:true,stateCommit:sha('d')})});
    assert.equal(state.admitted,false);
    assert.equal(state.files,undefined);
});
test('an exact corroborated one-shot can reserve the same eleven ordinary children; a copied shape cannot',async()=>{
    const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
    const nonce='e'.repeat(64),actorId=42;
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId,nonce,checkoutSha:source.sourceSha,
        servedSha:source.servedSha,notBefore:'2026-12-10T03:00:00Z',notAfter:'2026-12-10T04:00:00Z'}));
    const result=verifyManualOccurrence({
        binding:{...occurrence,runId:'501',checkoutSha:source.sourceSha,servedSha:source.servedSha},
        run:{id:501,run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',
            head_sha:source.sourceSha,path:workflow,repository:{full_name:repo},head_repository:{full_name:repo},
            created_at:'2026-12-10T03:01:00Z',actor:{id:actorId},triggering_actor:{id:actorId}},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:source.servedSha},bytes,
        digest:hash(bytes),now:Date.parse('2026-12-10T03:02:00Z'),
    });
    assert.equal(result.admitted,true);
    const i=input();
    assert.equal((await prepareBrowserAuthority({...i,occurrence:{...result.occurrence}})).admitted,false);
    assert.equal(i.claims(),0);
    const issued=await prepareBrowserAuthority({...i,occurrence:result.occurrence});
    assert.equal(issued.admitted,true);
    assert.equal(issued.files.size,11);
    assert.equal(i.claims(),1);
    assert.ok(!issued.files.has('J2'));
});
