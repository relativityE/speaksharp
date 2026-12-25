"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {makeCoachingBrowserPort}=require('../hosted-coaching-browser.cjs');
const {coachingPlan}=require('../hosted-coaching-plan.cjs');
const {DISPATCHES}=require('../regression-sequence.cjs');
const {createHash}=require('node:crypto');
const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');
const servedSha='a'.repeat(40), sourceSha='b'.repeat(40);
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',slot:'2026-12-11T03:00:00Z',sha:sourceSha};
async function fixture(t,id,approved=true,boundOccurrence=occurrence,manualGemini=false,fallbackGrant=null,omit=[]){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'coaching-browser-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const cwd=await fs.mkdtemp(path.join(dir,'checkout-'));
    const plan=coachingPlan(id,{manualGemini});
    const reservation={schema:'nightly-coaching-reservation/v1',runId:'129',attempt:1,orchestrationSha:sourceSha,servedSha,
        slot:occurrence.slot,dispatch:id,provider:plan.provider,providerGrant:plan.claudeLeg?'c88c231e-9362-46c3-bb30-5715005eb71a':null,
        claudeLeg:plan.claudeLeg,requests:plan.requests,maxOwnedAccounts:1};
    const calls=[];
    const jobEnv={PATH:'/usr/bin',RUNNER_TEMP:dir,SUPABASE_URL:'https://'+readbackContract.host,
        SUPABASE_SERVICE_ROLE_KEY:'not-real',LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid',OTHER_SECRET:'should-not-print'};
    const port=makeCoachingBrowserPort({cwd,jobEnv,occurrence:boundOccurrence,clock:()=>1760000000000,readServedSha:async()=>servedSha,fallbackGrant,
        verifyGrant:async()=>approved,launch:async ({args,env,timeout})=>{
            const record=env.RWT_J1D_RUNNER_ADMISSION?JSON.parse(await fs.readFile(env.RWT_J1D_RUNNER_ADMISSION,'utf8')):null;
            calls.push({args,env,timeout,record});
            const receipt=path.join(cwd,'test-results','rwt');
            await fs.mkdir(receipt,{recursive:true});
            for(const suite of Object.keys(DISPATCHES.find(x=>x.id===id).suites).filter(x=>!omit.includes(x))){
                await fs.writeFile(path.join(receipt,suite+'.receipt.json'),JSON.stringify({
                    suite,release:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'},{step:'run-owned cleanup',verdict:'PASS'}],
                }));
            }
            return {code:1,drained:true};
        }});
    return {plan,reservation,calls,port};
}
test('one J1 job supplies its exact grant and names J1.a\'s run-owned email without exposing unrelated credentials',async t=>{
    const f=await fixture(t,'J1');
    const r=await f.port(f);
    assert.equal(r.executed,true);
    // G10 (Dec 25): J1's one receipt (J1.a, J1.b). J1.d runs on its own account in its own job; the runner's record still
    // fixes J1.a's run-owned email, which is all the J1 spec reads from it.
    assert.equal(r.files.size,1);
    const [{args,env,timeout,record}]=f.calls;
    assert.equal(args.includes(f.plan.spec),true);
    assert.equal(env.RWT_CLAUDE_GRANT,f.reservation.providerGrant);
    assert.equal(env.OTHER_SECRET,undefined);
    assert.equal(timeout,28*60_000);
    assert.equal(record.reusesLeg,'J1.a');
    assert.equal(record.lookupRef,'rwt-journey-open-mic-1760000000000-129@fixture.invalid');
});
test('both protected manual Gemini launches retain the real specs and never forward Claude credentials',async t=>{
    const nonce='c'.repeat(64), actorId=37;
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId,nonce, checkoutSha:sourceSha,
        servedSha,notBefore:occurrence.slot,notAfter:'2026-12-11T04:00:00Z'}));
    const issued=verifyManualOccurrence({binding:{...occurrence,checkoutSha:sourceSha,servedSha},
        run:{id:129,run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',head_sha:sourceSha,
            path:occurrence.workflow,repository:{full_name:occurrence.repo},head_repository:{full_name:occurrence.repo},
            actor:{id:actorId},triggering_actor:{id:actorId},created_at:'2026-12-11T03:02:00Z'},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:servedSha},bytes,
        digest:createHash('sha256').update(bytes).digest('hex'),now:Date.parse('2026-12-11T03:03:00Z')});
    assert.equal(issued.admitted,true);
    for(const id of ['J1','J3.b']){
        const denied=await fixture(t,id,true,{...issued.occurrence},true);
        assert.equal((await denied.port(denied)).executed,false);
        const f=await fixture(t,id,true,issued.occurrence,true);
        assert.equal((await f.port({...f,reservation:{...f.reservation,providerGrant:'unexpected'}})).executed,false);
        assert.equal((await f.port(f)).executed,true);
        assert.equal(f.calls.length,1);
        assert.ok(f.calls[0].args.includes(coachingPlan(id).spec));
        assert.equal(f.calls[0].env.RWT_CLAUDE_GRANT,undefined);
    }
});
test('unreviewed launch gets no account; J3.a cannot inherit a Claude grant or J1.d admission',async t=>{
    const blocked=await fixture(t,'J1',false);
    assert.equal((await blocked.port(blocked)).executed,false);
    assert.equal(blocked.calls.length,0);
    const f=await fixture(t,'J3.a');
    assert.equal((await f.port(f)).executed,true);
    assert.equal(f.calls[0].env.RWT_CLAUDE_GRANT,undefined);
    assert.equal(f.calls[0].record,null);
});

// PO 12-22: a leg's bound Claude fallback grant reaches that leg's spec on its Gemini route only; never a pin.
test('a Gemini-route leg carries its bound Claude fallback grant to the spec; a Claude-route leg refuses one before launch',async t=>{
    const grant='0b6f3c2e-1d4a-4c8b-9e7f-2a5d8c1b3e4f';
    const f=await fixture(t,'J3.a',true,occurrence,false,grant);
    assert.equal(f.plan.provider,'gemini');
    assert.equal((await f.port(f)).executed,true);
    assert.equal(f.calls[0].env.RWT_CLAUDE_FALLBACK_GRANT,grant);
    assert.equal(f.calls[0].env.RWT_CLAUDE_GRANT,undefined,'Gemini stays first: no Claude pin');
    const none=await fixture(t,'J3.a');
    await none.port(none);
    assert.equal(none.calls[0].env.RWT_CLAUDE_FALLBACK_GRANT,undefined);
    // J1 and J3.b on their scheduled Claude route use the pin grant, so a fallback grant is refused before any launch.
    for(const id of ['J1','J3.b']){
        const other=await fixture(t,id,true,occurrence,false,grant);
        const r=await other.port(other);
        assert.deepEqual([r.executed,r.reason],[false,'coaching-port-fallback-grant-unverified'],id);
        assert.equal(other.calls.length,0,id);
    }
});

// Codex P2 on #2312, carried to G10: J1's dispatch has one suite, J1.a's, which proves J1.a and J1.b. Its one receipt is the
// exact set the real browser port hands on.
test('G10: J1\'s one receipt is the whole set, delivered through the real browser port',async t=>{
    const f=await fixture(t,'J1');
    const r=await f.port(f);
    assert.equal(r.executed,true);
    assert.deepEqual([...r.files.keys()],['open-mic-first-session.receipt.json']);
});
test('negative: no receipt at all, or a dispatch\'s one receipt missing, still refuses the set',async t=>{
    const none=await fixture(t,'J1',true,occurrence,false,null,['open-mic-first-session']);
    assert.equal((await none.port(none)).reason,'run-owned-browser-receipt-set-mismatch');
    // A dispatch with no cleanupBy keeps its exact receipt set: J3.a with its one receipt missing refuses.
    const j3a=await fixture(t,'J3.a',true,occurrence,false,null,Object.keys(DISPATCHES.find(x=>x.id==='J3.a').suites));
    assert.equal((await j3a.port(j3a)).reason,'run-owned-browser-receipt-set-mismatch');
});
// G10: the G9 absent-receipt exception (cleanupBy, run-owned-browser.cjs and hosted-coaching-entry.cjs) covered only J1.d on
// J1.a's account. J1.d is its own dispatch now, and no dispatch declares cleanupBy, so the exception cannot fire for any leg:
// every dispatch must hand on its exact receipt set. A dispatch that declares cleanupBy again fails here until it is reviewed.
test('G10: no dispatch declares cleanupBy, so every dispatch needs its exact receipt set at the browser boundary',()=>{
    assert.deepEqual(DISPATCHES.filter(d=>Object.keys(d.cleanupBy??{}).length>0).map(d=>d.id),[]);
    assert.deepEqual(Object.keys(DISPATCHES.find(d=>d.id==='J1').suites),['open-mic-first-session']);
    assert.deepEqual(Object.keys(DISPATCHES.find(d=>d.id==='J1.d').suites),['returning-signout-j1d']);
});
