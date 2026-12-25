"use strict";
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const {coachingPlan,bindCoachingAdmission}=require('../hosted-coaching-plan.cjs');
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',slot:'2026-12-11T03:00:00Z',sha:'a'.repeat(40)};
const servedSha='b'.repeat(40);
const id='J3.b';
function reservation(edit={}){
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-coaching-reservation/v1',runId:'129',attempt:1,
        orchestrationSha:occurrence.sha,servedSha,slot:occurrence.slot,dispatch:id,provider:'claude',
        providerGrant:'c88c231e-9362-46c3-bb30-5715005eb71a',claudeLeg:'J3.b',requests:4,maxOwnedAccounts:1,...edit}));
    return {bytes,pinnedDigest:createHash('sha256').update(bytes).digest('hex')};
}
test('exact selectors account for all seven coaching subtests and keep J8 in its own parent',()=>{
    const rows=['J1','J3.a','J3.b','J8'].map(coachingPlan);
    // G10 (Dec 25): J1.c and J1.d are no longer coaching subtests: they run on their own accounts with no coaching.
    assert.deepEqual(rows.flatMap(x=>x.legs),['J1.a','J1.b','J3.a','J3.b','J8.a','J8.b','J8.c']);
    assert.equal(coachingPlan('J1.c'),null);
    assert.equal(coachingPlan('J1.d'),null);
    assert.deepEqual(rows.map(x=>x.requests),[4,7,4,2]);
    assert.ok(rows.every(x=>x.grep.endsWith('$')));
    assert.equal(rows.at(-1).launcher,'j8-protected-parent');
    assert.equal(coachingPlan('J5.c'),null);
});
test('binding admits only the exact attempt, distinct build, grant, test and request ceiling',()=>{
    const args={occurrence,servedSha,dispatch:id,...reservation()};
    assert.equal(bindCoachingAdmission(args)?.plan.claudeLeg,id);
    for(const edit of [{providerGrant:null},{requests:5},{slot:'2026-12-12T03:00:00Z'},{maxOwnedAccounts:2},{provider:'gemini'},{servedSha:occurrence.sha},
        {claudeLeg:'J1.b'},{recurring:true},{orchestrationSha:servedSha}]){
        assert.equal(bindCoachingAdmission({...args,...reservation(edit)}),null,JSON.stringify(edit));
    }
    assert.equal(bindCoachingAdmission({...args,occurrence:{...occurrence,attempt:2}}),null);
    assert.equal(bindCoachingAdmission({...args,dispatch:'J1'}),null);
    assert.equal(bindCoachingAdmission({...args,pinnedDigest:'d'.repeat(64)}),null);
});
