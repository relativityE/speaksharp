"use strict";
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const {runHostedTrialCrossing}=require('../hosted-trial-crossing-entry.cjs');
const {fixture,uid}=require('./trial-crossing-fixture.cjs');
const repo='relativityE/speaksharp', workflow='.github/workflows/nightly-node.yml', runId='129';
const servedSha='b'.repeat(40), checkoutSha='a'.repeat(40);
const binding={repository:repo,workflow:repo+'/'+workflow+'@refs/heads/main',runId,runAttempt:'1',role:'rwt-journey'};
const email='rwt-journey-fixture-129@example.test';
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo,GITHUB_WORKFLOW_REF:binding.workflow,
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:runId,GITHUB_SHA:checkoutSha,LIVE_TEST_EMAIL_DOMAIN:'example.test'};
function context({foreign=false,probeDenied=false,unauthorized=false,scaryGrant=false,noCleanup=false,missingAdmission=false}={}){
    const f=fixture({noCleanup});
    const grant={schema:'nightly-run-owned-trial-expiry/v1',runId,attempt:1,slot:'2026-12-11T03:00:00Z',
        orchestrationSha:checkoutSha,servedSha,leg:'J1.e',maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1};
    const fresh=f.ports.signOutThenSignInFresh;
    const ports={...f.ports,
        readGithub:async()=>({id:129,run_attempt:1,repository:{full_name:repo},head_repository:{full_name:repo},
            event:'schedule',head_branch:'main',head_sha:checkoutSha,path:workflow,status:'in_progress',created_at:'2026-12-11T03:03:13Z'}),
        readServedSha:async()=>servedSha,isAncestor:async()=>true,
        readAuthorization:async()=>{
            const bytes=Buffer.from(JSON.stringify({...grant,maxExpiryWrites:scaryGrant?2:1}));
            return {bytes,pinnedDigest:createHash('sha256').update(bytes).digest('hex')};
        },
        readOwnedTarget:async()=>({uid,email,binding}),
        admitRecording:async()=>({...await f.ports.admitRecording(),
            ...(missingAdmission?{}:{serverAdmittedAtMs:997000})}),
        trialEnd:{...f.ports.trialEnd,getUser:async()=>({email,appMetadata:{canary:true,ct_run:foreign?{...binding,runId:'130'}:binding}})},
        reserve:async()=>{f.calls.push(['reserve']);return true;},
        reserveServerProbe:async()=>{f.calls.push(['reserve-probe']);return !probeDenied;},
        expireSessionProbe:async ({name,uid:observed})=>{
            assert.equal(observed,uid);
            f.calls.push(['probe',name]);
            return {status:unauthorized&&name==='coaching'?401:403,providerWorkObserved:false};
        },
        signOutThenSignInFresh:async()=>({...await fresh(),authenticatedUid:uid}),
    };
    return {f,ports,args:{env,checkoutSha,servedSha,ports}};
}
test('one protected expiry write uses the existing oracle, fresh login checks all three refusals, cleanup runs',async()=>{
    const x=context();
    const r=await runHostedTrialCrossing(x.args);
    assert.deepEqual(r,{admitted:true,executed:true,stop:false,cleanupVerified:true,outcome:'PASS',
        rows:{expiryCrossing:'PASS',freshSignIn:'PASS',serverDenied:'PASS'}});
    assert.deepEqual(x.f.calls.filter(([n])=>['expire','probe','reserve-probe','cleanup'].includes(n)).map(([n,id])=>
        n==='probe'?n+':'+id:n),['expire','probe:start','probe:save','reserve-probe','probe:coaching','cleanup']);
    const [, , endedAt]=x.f.calls.find(row=>row[0]==='expire');
    assert.ok(Date.parse(endedAt)>997000&&Date.parse(endedAt)<1000000);
    assert.ok(!JSON.stringify(r).includes(uid));
});
test('foreign accounts and changed authorization cannot expire any account; refusal probe needs separate allocation',async()=>{
    for(const input of [{foreign:true},{scaryGrant:true}]){
        const x=context(input);
        await runHostedTrialCrossing(x.args);
        assert.ok(!x.f.calls.some(([name])=>['expire','probe','admit'].includes(name)));
    }
    const x=context({probeDenied:true});
    const r=await runHostedTrialCrossing(x.args);
    assert.equal(r.outcome,'HOLD');
    assert.equal(r.stop,false);
    assert.deepEqual(x.f.calls.filter(([n])=>n==='probe').map(([,name])=>name),['start','save']);
});
test('a real refusal mismatch is product FAIL but not a global stop; failed cleanup stays HOLD and stops',async()=>{
    assert.equal((await runHostedTrialCrossing()).admitted,false);
    const x=context({unauthorized:true});
    const bad=await runHostedTrialCrossing(x.args);
    assert.equal(bad.outcome,'FAIL');
    assert.equal(bad.stop,false);
    const y=context({noCleanup:true});
    const unclean=await runHostedTrialCrossing(y.args);
    assert.equal(unclean.outcome,'HOLD');
    assert.equal(unclean.stop,true);
});

test('a crossing cannot expire an account until the take’s server admission time is known',async()=>{
    const x=context({missingAdmission:true});
    const r=await runHostedTrialCrossing(x.args);
    assert.equal(r.outcome,'HOLD');
    assert.equal(r.stop,true);
    assert.ok(!x.f.calls.some(([name])=>name==='expire'));
    assert.equal(r.cleanupVerified,true);
});
