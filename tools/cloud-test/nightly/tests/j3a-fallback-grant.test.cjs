"use strict";
// Layout A (PO 12-22; Sam's go 01:22Z): how the approved, capped J3.a Claude fallback grant is recognized while Gemini stays
// first. The reviewed scope carries only its digest; the child resolves the value from its protected environment, binds it
// to that digest, and passes it to the J3.a spec alone as RWT_CLAUDE_FALLBACK_GRANT, which the budget row's Claude guard
// reads (cap 4, J3.b's). It never pins the account and never reaches any other leg.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {createHash}=require('node:crypto');
const {additionalNightlyAdmission,bindAdditionalCoachingChild,bindFallbackGrant}=require('../additional-nightly-admission.cjs');
const {buildNightlyAuthorityFiles,FILES}=require('../make-nightly-authority-files.cjs');

const hash=v=>createHash('sha256').update(v).digest('hex');
const GRANT='0b6f3c2e-1d4a-4c8b-9e7f-2a5d8c1b3e4f';
const servedSha='b'.repeat(40), sha='a'.repeat(40);
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'9806',slot:'2026-12-12T03:00:00Z',sha};
const state={admitted:true,stateCommit:'e'.repeat(40),claim:{schema:'speaksharp-nightly-claim/v1',
    slot:occurrence.slot,runId:occurrence.runId,attempt:1,sourceSha:sha,servedSha,policyDigest:'a'.repeat(64)}};
function standing(extra={}){
    return {schema:'nightly-additional-standing/v2',orchestrationSha:sha,servedSha,firstSlot:'2026-12-11T03:00:00Z',
        lastSlot:'2026-12-12T03:00:00Z',maximumSlots:2,claudeGrantDigests:{'J1.b':'c'.repeat(64),'J3.b':'d'.repeat(64)},
        recoveryScope:'first-attempt-exact-nightly-main',
        trialExpiry:{maxOwnedAccounts:1,maxExpiryWrites:1,maxSaveRefusalProbes:1,maxCoachingProbes:1},
        sandbox:{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],
            maxWeeklyCustomers:1,liveCharges:false},...extra};
}
function manifestFor(review){
    const reviewBytes=Buffer.from(JSON.stringify(review));
    const out=additionalNightlyAdmission({state,occurrence,servedSha,reviewBytes,reviewDigest:hash(reviewBytes)});
    return out.admitted?{manifest:out.bytes,manifestDigest:hash(out.bytes)}:null;
}

test('the reviewed scope carries J3.a\'s fallback digest only; the child scope gives it to J3.a and to no other leg', ()=>{
    const m=manifestFor(standing({claudeFallbackDigests:{'J3.a':hash(GRANT)}}));
    assert.ok(m);
    const rows=JSON.parse(m.manifest).coaching;
    assert.deepEqual(rows.map(r=>[r.dispatch,r.fallbackDigest]),[['J1',null],['J3.a',hash(GRANT)],['J3.b',null],['J8',null]]);
    assert.ok(!m.manifest.toString().includes(GRANT),'the value never travels, only its digest');
    // A scope without the field is unchanged and has no fallback grant.
    assert.deepEqual(JSON.parse(manifestFor(standing()).manifest).coaching.map(r=>r.fallbackDigest),[null,null,null,null]);
});

test('a scope that names any other leg, a malformed digest or an extra key is refused before any child runs', ()=>{
    for(const bad of [{'J3.b':hash(GRANT)},{'J3.a':'x'},{'J3.a':hash(GRANT),'J1.b':hash(GRANT)},{},null,'J3.a'])
        assert.equal(manifestFor(standing({claudeFallbackDigests:bad})),null,JSON.stringify(bad));
});

test('the child recognizes the grant only when it matches the reviewed digest, for J3.a only', ()=>{
    const m=manifestFor(standing({claudeFallbackDigests:{'J3.a':hash(GRANT)}}));
    const args={occurrence,servedSha,...m};
    assert.deepEqual(bindFallbackGrant({...args,dispatch:'J3.a',fallbackGrant:GRANT}),{grant:GRANT});
    for(const wrong of [null,'0b6f3c2e-1d4a-4c8b-9e7f-2a5d8c1b3e40',GRANT.toUpperCase(),'not-a-grant'])
        assert.equal(bindFallbackGrant({...args,dispatch:'J3.a',fallbackGrant:wrong}),null,String(wrong));
    // Every other leg has no fallback digest: it runs with none, and refuses one passed to it.
    for(const dispatch of ['J1','J3.b','J8']){
        assert.deepEqual(bindFallbackGrant({...args,dispatch,fallbackGrant:null}),{grant:null},dispatch);
        assert.equal(bindFallbackGrant({...args,dispatch,fallbackGrant:GRANT}),null,dispatch);
    }
    // Gemini stays first: J3.a's reservation is still the Gemini route with no provider grant.
    const exact=bindAdditionalCoachingChild({...args,dispatch:'J3.a'});
    assert.equal(exact.plan.provider,'gemini');
    assert.equal(exact.reservation.providerGrant,null);
});

test('with no reviewed digest, J3.a runs with no fallback grant and refuses a value passed anyway', ()=>{
    const args={occurrence,servedSha,...manifestFor(standing())};
    assert.deepEqual(bindFallbackGrant({...args,dispatch:'J3.a',fallbackGrant:null}),{grant:null});
    assert.equal(bindFallbackGrant({...args,dispatch:'J3.a',fallbackGrant:GRANT}),null);
});

test('authority files: the scope is unchanged by default, and carries the digest only when it is given', ()=>{
    const base={reviewedSource:{servedSha,sourceSha:servedSha,gitDiffSha256:'f'.repeat(64)},orchestrationSha:sha,stateRoot:'e'.repeat(40),
        domain:'tests.example.org',actorId:7,nonce:'9'.repeat(64),notBefore:'2026-12-22T02:00:00Z',notAfter:'2026-12-22T02:30:00Z'};
    const plain=JSON.parse(buildNightlyAuthorityFiles(base).files.get(FILES.scope).toString('utf8'));
    assert.equal(Object.hasOwn(plain,'claudeFallbackDigests'),false);
    const withIt=JSON.parse(buildNightlyAuthorityFiles({...base,claudeFallbackDigests:{'J3.a':hash(GRANT)}}).files.get(FILES.scope).toString('utf8'));
    assert.deepEqual(withIt.claudeFallbackDigests,{'J3.a':hash(GRANT)});
    for(const bad of [{'J3.a':'x'},{'J3.b':hash(GRANT)},{}])
        assert.throws(()=>buildNightlyAuthorityFiles({...base,claudeFallbackDigests:bad}),/claude-fallback-digest-invalid/);
});

test('workflow: J3.a alone receives the fallback secret, and only on its Gemini-first route', ()=>{
    const dir=path.join(__dirname,'..','..','..','..','.github','workflows');
    const node=fs.readFileSync(path.join(dir,'nightly-node.yml'),'utf8');
    const child=fs.readFileSync(path.join(dir,'nightly-ordinary-journey.yml'),'utf8');
    assert.equal([...node.matchAll(/NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT: \$\{\{ secrets\.NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT \}\}/g)].length,1);
    const j3a=node.slice(node.indexOf('\n  coaching-j3-a:\n'),node.indexOf('\n  coaching-j3-b:\n'));
    assert.match(j3a,/NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT/);
    const uses=[...child.matchAll(/^ +NIGHTLY_COACHING_FALLBACK_GRANT: (.+)$/gm)].map(m=>m[1]);
    assert.deepEqual(uses,["${{ steps.coaching-scope.outputs.provider == 'gemini' && inputs.coaching_dispatch == 'J3.a' && secrets.NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT || '' }}"]);
    // It is never a required credential: without it, a Claude answer on J3.a fails closed instead of the leg not starting.
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..','require-credentials-cli.cjs'),'utf8'),/FALLBACK/);
});
