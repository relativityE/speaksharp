"use strict";
// PO 12-22 (split of #2283): how each coaching leg's reviewed, capped Claude fallback grant (J1, J3.a, J3.b, J8) is
// recognized while Gemini stays first. The reviewed scope carries only digests; the child resolves its own leg's value from
// its protected environment, binds it to that leg's digest, and passes it to that leg's spec alone as
// RWT_CLAUDE_FALLBACK_GRANT, which the budget row's Claude guard reads (cap: the lower of 4 and the leg's budget). It never
// pins the account, and a Claude-route leg uses its pin grant instead.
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

const LEGS=['J1','J3.a','J3.b','J8'];
const G={J1:'11111111-1111-4111-8111-111111111111','J3.a':GRANT,'J3.b':'33333333-3333-4333-8333-333333333333',J8:'88888888-8888-4888-8888-888888888888'};
const all=()=>Object.fromEntries(LEGS.map(id=>[id,hash(G[id])]));
// A verified manual full-once occurrence with the pin digests null: every coaching leg is on its Gemini route (today's nightly).
const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
function manualGeminiFirst(){
    const nonce='c'.repeat(64), actorId=37, slot='2026-12-12T03:00:00Z';
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId,nonce,checkoutSha:sha,servedSha,
        notBefore:slot,notAfter:'2026-12-12T04:00:00Z'}));
    const issued=verifyManualOccurrence({binding:{...occurrence,checkoutSha:sha,servedSha},
        run:{id:Number(occurrence.runId),run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',head_sha:sha,
            path:occurrence.workflow,repository:{full_name:occurrence.repo},head_repository:{full_name:occurrence.repo},
            actor:{id:actorId},triggering_actor:{id:actorId},created_at:'2026-12-12T03:02:00Z'},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:servedSha},bytes,digest:hash(bytes),now:Date.parse('2026-12-12T03:03:00Z')});
    assert.equal(issued.admitted,true,'manual fixture');
    return issued.occurrence;
}
function manualManifest(extra={}){
    const occ=manualGeminiFirst();
    const review=standing({claudeGrantDigests:{'J1.b':null,'J3.b':null},maximumSlots:1,firstSlot:occ.slot,lastSlot:occ.slot,...extra});
    const reviewBytes=Buffer.from(JSON.stringify(review));
    const out=additionalNightlyAdmission({state:{...state,claim:{...state.claim,slot:occ.slot,runId:occ.runId}},occurrence:occ,servedSha,
        reviewBytes,reviewDigest:hash(reviewBytes)});
    assert.equal(out.admitted,true,out.reason);
    return {occurrence:occ,servedSha,manifest:out.bytes,manifestDigest:hash(out.bytes)};
}

test('the reviewed scope carries each coaching leg\'s fallback digest; the child scope gives each leg its own, on a Gemini route only', ()=>{
    // Scheduled with pin grants: J1 and J3.b are on their Claude route, so they use the pin grant and get no fallback digest.
    const pinned=manifestFor(standing({claudeFallbackDigests:all()}));
    assert.ok(pinned);
    assert.deepEqual(JSON.parse(pinned.manifest).coaching.map(r=>[r.dispatch,r.fallbackDigest]),
        [['J1',null],['J3.a',hash(G['J3.a'])],['J3.b',null],['J8',hash(G.J8)]]);
    for(const id of LEGS)assert.ok(!pinned.manifest.toString().includes(G[id]),'values never travel, only digests');
    // A scope without the field is unchanged and has no fallback grant.
    assert.deepEqual(JSON.parse(manifestFor(standing()).manifest).coaching.map(r=>r.fallbackDigest),[null,null,null,null]);
});

test('a fallback scope must name exactly the four coaching legs, each a digest or null', ()=>{
    for(const bad of [{'J3.a':hash(GRANT)},{...all(),'J4.a':null},{...all(),J1:'x'},{},null,'J3.a',[hash(GRANT)]])
        assert.equal(manifestFor(standing({claudeFallbackDigests:bad})),null,JSON.stringify(bad));
    assert.ok(manifestFor(standing({claudeFallbackDigests:{...all(),J1:null}})));
});
test('Gemini-first: each leg recognizes only its own grant, bound to its own reviewed digest; Gemini stays first', ()=>{
    const args=manualManifest({claudeFallbackDigests:all()});
    assert.deepEqual(JSON.parse(args.manifest).coaching.map(r=>[r.dispatch,r.fallbackDigest]),LEGS.map(id=>[id,hash(G[id])]));
    for(const id of LEGS){
        assert.deepEqual(bindFallbackGrant({...args,dispatch:id,fallbackGrant:G[id]}),{grant:G[id]},id);
        for(const other of LEGS.filter(x=>x!==id))
            assert.equal(bindFallbackGrant({...args,dispatch:id,fallbackGrant:G[other]}),null,`${id} refuses ${other}'s grant`);
        for(const wrong of [null,G[id].slice(0,-1)+'0','not-a-grant'])
            assert.equal(bindFallbackGrant({...args,dispatch:id,fallbackGrant:wrong}),null,`${id} ${wrong}`);
        // Gemini stays first: the reservation is still the Gemini route with no provider grant.
        const exact=bindAdditionalCoachingChild({...args,dispatch:id});
        assert.deepEqual([exact?.plan.provider,exact?.reservation.providerGrant],['gemini',null],id);
    }
});

test('a leg whose fallback digest is null, or a scope with none, runs with no grant and refuses a value passed anyway', ()=>{
    for(const args of [manualManifest({claudeFallbackDigests:{...all(),'J3.b':null}}),manualManifest()]){
        assert.deepEqual(bindFallbackGrant({...args,dispatch:'J3.b',fallbackGrant:null}),{grant:null});
        assert.equal(bindFallbackGrant({...args,dispatch:'J3.b',fallbackGrant:G['J3.b']}),null);
    }
    // On a Claude route (scheduled with pin grants), J1 and J3.b take no fallback grant even when the scope names one.
    const pinned={occurrence,servedSha,...manifestFor(standing({claudeFallbackDigests:all()}))};
    for(const id of ['J1','J3.b'])assert.equal(bindFallbackGrant({...pinned,dispatch:id,fallbackGrant:G[id]}),null,id);
});

test('authority files: the scope is unchanged by default, and carries the digest only when it is given', ()=>{
    const base={reviewedSource:{servedSha,sourceSha:servedSha,gitDiffSha256:'f'.repeat(64)},orchestrationSha:sha,stateRoot:'e'.repeat(40),
        domain:'tests.example.org',actorId:7,nonce:'9'.repeat(64),notBefore:'2026-12-22T02:00:00Z',notAfter:'2026-12-22T02:30:00Z'};
    const plain=JSON.parse(buildNightlyAuthorityFiles(base).files.get(FILES.scope).toString('utf8'));
    assert.equal(Object.hasOwn(plain,'claudeFallbackDigests'),false);
    const withIt=JSON.parse(buildNightlyAuthorityFiles({...base,claudeFallbackDigests:{...all(),J8:null}}).files.get(FILES.scope).toString('utf8'));
    assert.deepEqual(withIt.claudeFallbackDigests,{...all(),J8:null});
    for(const bad of [{'J3.a':hash(GRANT)},{...all(),J1:'x'},{...all(),'J4.a':null},{J1:null,'J3.a':null,'J3.b':null,J8:null},{}])
        assert.throws(()=>buildNightlyAuthorityFiles({...base,claudeFallbackDigests:bad}),/claude-fallback-digest-invalid/);
});

test('workflow: each coaching leg receives only its own fallback secret, and only on its Gemini-first route', ()=>{
    const dir=path.join(__dirname,'..','..','..','..','.github','workflows');
    const node=fs.readFileSync(path.join(dir,'nightly-node.yml'),'utf8');
    const child=fs.readFileSync(path.join(dir,'nightly-ordinary-journey.yml'),'utf8');
    const blockOf=(job)=>{const i=node.indexOf(`\n  ${job}:\n`);const j=node.slice(i+1).search(/\n  [a-z0-9][\w-]*:\n/);return node.slice(i,i+1+j);};
    const secret={'coaching-j1':'NIGHTLY_J1_CLAUDE_FALLBACK_GRANT','coaching-j3-a':'NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT',
        'coaching-j3-b':'NIGHTLY_J3B_CLAUDE_FALLBACK_GRANT','coaching-j8':'NIGHTLY_J8_CLAUDE_FALLBACK_GRANT'};
    for(const [job,name] of Object.entries(secret)){
        assert.equal([...node.matchAll(new RegExp(`secrets\\.${name}\\b`,'g'))].length,1,name);
        assert.match(blockOf(job),new RegExp(name),job);
    }
    const uses=[...child.matchAll(/^ +NIGHTLY_COACHING_FALLBACK_GRANT: (.+)$/gm)].map(m=>m[1]);
    assert.deepEqual(uses,["${{ steps.coaching-scope.outputs.provider == 'gemini' && (inputs.coaching_dispatch == 'J1' && secrets.NIGHTLY_J1_CLAUDE_FALLBACK_GRANT || inputs.coaching_dispatch == 'J3.a' && secrets.NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT || inputs.coaching_dispatch == 'J3.b' && secrets.NIGHTLY_J3B_CLAUDE_FALLBACK_GRANT) || '' }}"]);
    assert.match(blockOf('coaching-j8'),/^          NIGHTLY_COACHING_FALLBACK_GRANT: \$\{\{ secrets\.NIGHTLY_J8_CLAUDE_FALLBACK_GRANT \}\}$/m);
    // Never a required credential: without it, a Claude answer fails closed instead of the leg not starting.
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..','require-credentials-cli.cjs'),'utf8'),/FALLBACK/);
});
