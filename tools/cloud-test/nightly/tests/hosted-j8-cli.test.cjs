"use strict";
const assert=require('node:assert/strict');
const {test,after}=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {hostedJ8Cli}=require('../hosted-j8-cli.cjs');
const {additionalNightlyAdmission}=require('../additional-nightly-admission.cjs');
const {J8_SUITE}=require('../j8-receipt-mapping.cjs');
const {J8_RUNNER_LOG}=require('../artifact-files.cjs');
const {selectionRecord}=require('../nightly-plan.cjs');
const {REQUIRED}=require('../schedule-node-contract.cjs');
const {checkpointSteps}=require('../checkpoint-steps.cjs');
const repo='relativityE/speaksharp',workflow='.github/workflows/nightly-node.yml';
const checkoutSha='a'.repeat(40),servedSha='b'.repeat(40);
const occurrence={repo,workflow,name:'schedule',ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',slot:'2026-12-11T03:00:00Z',sha:checkoutSha};
const {runId,slot}=occurrence;
const d=b=>createHash('sha256').update(b).digest('hex');
/** Made-up grant ids for this fixture's reviewed digests. */
const GRANTS={J1:'00000000-0000-4000-8000-000000000001','J3.b':'00000000-0000-4000-8000-000000000003'};
const temps=[];
after(()=>{for(const dir of temps)fs.rmSync(dir,{recursive:true,force:true});});
/** The issuer's plan as the job downloads it. `request` absent is the full nightly. */
function planInput({request,sourceSha=checkoutSha,served=servedSha,run=runId}={}) {
    const r=selectionRecord({binding:{state:'MATCH',servedSha:served},checkoutSha:sourceSha,
        input:{runId:run,attempt:1,...(request?{request,authorized:[...REQUIRED]}:{})}});
    assert.equal(r.state,'PLANNED',r.reason);
    const RUNNER_TEMP=fs.mkdtempSync(path.join(os.tmpdir(),'hosted-plan-'));
    temps.push(RUNNER_TEMP);
    const dir=path.join(RUNNER_TEMP,'nightly-plan-input','nightly-plan-'+runId+'-1');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'nightly-plan.json'),JSON.stringify(r.plan));
    return {plan:r.plan,env:{RUNNER_TEMP,NIGHTLY_PLAN_DIGEST:r.plan.digest}};
}
function fixture() {
    const approved={schema:'nightly-additional-scope-review/v1',runId,slot,attempt:1,orchestrationSha:checkoutSha,servedSha,
        claudeGrantDigests:{'J1.b':d(GRANTS.J1),'J3.b':d(GRANTS['J3.b'])},recoveryScope:'first-attempt-exact-nightly-main',
        trialExpiry:{maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1},
        sandbox:{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],
            maxWeeklyCustomers:1,liveCharges:false}};
    const claim={schema:'speaksharp-nightly-claim/v1',slot,runId,attempt:1,sourceSha:checkoutSha,servedSha,policyDigest:'e'.repeat(64)};
    const state={admitted:true,stateCommit:'f'.repeat(40),claim};
    const reviewBytes=Buffer.from(JSON.stringify(approved));
    const manifest=additionalNightlyAdmission({occurrence,servedSha,state,reviewBytes,reviewDigest:d(reviewBytes)}).bytes;
    const env={GH_TOKEN:'fixture',NIGHTLY_SERVED_SHA:servedSha,NIGHTLY_ORCHESTRATION_SHA:checkoutSha,
        NIGHTLY_ADDITIONAL_SCOPE_SHA256:d(manifest),NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED:'reviewed',GITHUB_ACTIONS:'true',
        GITHUB_REPOSITORY:repo,GITHUB_WORKFLOW_REF:repo+'/'+workflow+'@refs/heads/main',GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',
        GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:runId,GITHUB_SHA:checkoutSha};
    const calls=[];
    const inject={
        checkout:()=>checkoutSha,readManifest:async()=>manifest,isAncestor:async()=>true,
        release:{
            readGithub:async()=>({id:129,run_attempt:1,repository:{full_name:repo},head_repository:{full_name:repo},event:'schedule',
                head_branch:'main',head_sha:checkoutSha,path:workflow,status:'in_progress',created_at:'2026-12-11T03:00:01Z'}),
            discoverServedRelease:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
            verifyServedRelease:async()=>({allowed:true,releaseSha:servedSha}),
        },
        reserve:async()=>{calls.push('reserve');return true;},
        makeJ8Port:()=>async ({reservation})=>{
            calls.push('launch');
            const receipt={suite:J8_SUITE,release:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'},
                {step:'J8.a: feedback before a take',verdict:'FAIL'},{step:'J8.b: older take',verdict:'PASS'},
                {step:'J8.c: prerequisites',verdict:'HOLD'}]};
            const summary={exitCode:1,legs:{'J8.a':'FAIL','J8.b':'PASS','J8.c':'HOLD'},cleanup:'complete',createJournal:'resolved'};
            const files=new Map([[J8_SUITE+'.receipt.json',JSON.stringify(receipt)],
                [J8_RUNNER_LOG,'J8_RUNNER_RESULT '+JSON.stringify(summary)]]);
            return {executed:true,drained:true,reservation,files};
        },
    };
    return {env,inject,calls};
}
test('preflight cannot reserve or launch and the same attempt returns individual observed outcomes',async()=>{
    const f=fixture();
    const pre=await hostedJ8Cli({...f,preflight:true});
    assert.deepEqual([pre.admitted,pre.executed,f.calls.length],[true,false,0]);
    assert.equal(pre.coachingRoute,'gemini');
    const actual=await hostedJ8Cli({...f,env:{...f.env,...planInput().env}});
    assert.deepEqual(f.calls,['reserve','launch']);
    assert.equal(actual.stop,false);
    assert.deepEqual(actual.executedLegs,['J8.a','J8.b']);
    assert.deepEqual(actual.legs,{'J8.a':'FAIL','J8.b':'PASS','J8.c':'HOLD'});
});
test('the reusable coaching job supplies Claude grants only after exact provider preflight selects Claude',()=>{
    const workflow=require('node:fs').readFileSync(require('node:path').resolve(__dirname,
        '../../../../.github/workflows/nightly-ordinary-journey.yml'),'utf8');
    const coaching=workflow.split('\n  coaching:')[1];
    assert.match(coaching,/id: coaching-scope\s+run: \|[\s\S]*?hosted-j8-cli\.cjs --preflight/);
    const grant=coaching.split('\n').find(line=>line.trim().startsWith('NIGHTLY_COACHING_PROVIDER_GRANT:'));
    for(const dispatch of ['J1','J3.b']){
        assert.ok(grant.includes("steps.coaching-scope.outputs.provider == 'claude' && inputs.coaching_dispatch == '"+dispatch+"'"));
    }
});
test('missing recovery or stale served build refuses before taking a test account',async()=>{
    const f=fixture();
    assert.equal((await hostedJ8Cli({...f,env:{...f.env,NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED:''}})).admitted,false);
    f.inject.release.discoverServedRelease=async()=>({allowed:true,state:'SERVED',releaseSha:checkoutSha});
    assert.equal((await hostedJ8Cli(f)).reason,'j8-served-build-unverified');
    assert.deepEqual(f.calls,[]);
});

// G8: every refusal before reservation carries the pre-launch marker and this run's binding, so next_safe can score it as
// no-effects. A refusal with no readable run binding carries no binding and stays unsafe.
test('G8: refusals before reservation are marked pre-launch and bound to this run; an unbindable one is not',async()=>{
    const f=fixture();
    const binding={runId,attempt:1,orchestrationSha:checkoutSha,servedSha};
    const stale=await hostedJ8Cli({...f,env:{...f.env,NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED:''}});
    assert.deepEqual([stale.admitted,stale.executed,stale.refusedBeforeLaunch,stale.binding],[false,false,true,binding]);
    f.inject.release.discoverServedRelease=async()=>({allowed:true,state:'SERVED',releaseSha:checkoutSha});
    const served=await hostedJ8Cli(f);
    assert.deepEqual([served.reason,served.refusedBeforeLaunch,served.binding],['j8-served-build-unverified',true,binding]);
    const missing=await hostedJ8Cli({...f,env:{...f.env,NIGHTLY_SERVED_SHA:''}});
    assert.equal(missing.refusedBeforeLaunch,true);
    assert.equal(missing.binding,undefined,'no served build: no binding, so next_safe stays false');
    assert.deepEqual(f.calls,[]);
});

// The report counts a person's signed answers only for the exact files this run kept, so the run publishes their digest.
test('a coaching leg publishes the digest of the files it kept for a person to sign, only when it kept them, within the size its readers accept',async()=>{
    const {DISPOSITION_ROOM}=require('../disposition-room.cjs');
    const run=async(review,dispatch='J3.a')=>{
        const f=fixture();
        const env={...f.env,...planInput().env,NIGHTLY_COACHING_DISPATCH:dispatch};
        return hostedJ8Cli({env,inject:{...f.inject,keepReview:async()=>review,
            makeBrowserPort:()=>async({reservation})=>({executed:true,drained:true,reservation,files:new Map([['focus-points-session.receipt.json',
                JSON.stringify({suite:'focus-points-session',release:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'},{step:'run-owned cleanup',verdict:'PASS'}]})]])}),
            readback:()=>async({reservation,files})=>({reservation,files,telemetryVerified:true})}});
    };
    const digest='9'.repeat(64),kept=await run({kept:true,reason:'kept',pairSha256:digest});
    assert.deepEqual([kept.executed,kept.reason,kept.humanReview],[true,'scored-settled-receipts',digest]);
    const rest={...kept};delete rest.humanReview;
    for(const review of [{kept:false,reason:'file-missing'},{kept:false,reason:'x',pairSha256:digest},{kept:true,reason:'kept'},{kept:true,reason:'kept',pairSha256:'not a digest'}])
        assert.deepEqual(await run(review),rest,'nothing else in the disposition changes');
    const added=JSON.stringify({binding:{...kept.binding,runId:'9'.repeat(16)},coachingRoute:'claude',humanReview:digest}).length;
    assert.ok(DISPOSITION_ROOM+added+1<=8192);
});

// Sam, 30 Dec: a missing plan must never widen a selected journey to a whole one.
test('every coaching dispatch reserves and launches nothing without the issuer\'s verified plan for this run and this dispatch',async()=>{
    const attempt=async(dispatch,plan)=>{
        const f=fixture(),seen=[];
        const r=await hostedJ8Cli({env:{...f.env,...plan,NIGHTLY_COACHING_DISPATCH:dispatch,...(GRANTS[dispatch]?{NIGHTLY_COACHING_PROVIDER_GRANT:GRANTS[dispatch]}:{})},inject:{...f.inject,
            ...Object.fromEntries(['makeBrowserPort','makeJ8Port'].map(name=>[name,options=>{
                if((name==='makeJ8Port')===(dispatch==='J8'))seen.push(options.checkpointSteps);
                return async()=>{f.calls.push('launch');return {executed:false};};}]))}});
        return {r,calls:f.calls,seen};
    };
    const check='J3.a::AHT-02:focus-new-set',selected=planInput({request:{mode:'custom',ids:[check]}}),full=planInput();
    const noFile={RUNNER_TEMP:planInput().env.RUNNER_TEMP+'-gone',NIGHTLY_PLAN_DIGEST:full.plan.digest};
    for(const [name,dispatch,plan] of [['no digest','J3.a',{RUNNER_TEMP:selected.env.RUNNER_TEMP}],['empty digest','J3.a',{...selected.env,NIGHTLY_PLAN_DIGEST:''}],
        ['another plan','J3.a',{...selected.env,NIGHTLY_PLAN_DIGEST:full.plan.digest}],['no file','J1',noFile],['no digest, J1','J1',{}],['no digest, J3.b','J3.b',{}],['no digest, J8','J8',{}],['no file, J8','J8',noFile],['a plan without J8','J8',selected.env],
        ['another commit','J3.a',planInput({sourceSha:'d'.repeat(40)}).env],['another served build','J3.a',planInput({served:'d'.repeat(40)}).env],
        ['another run','J3.a',planInput({run:'130'}).env],['a plan that does not launch this dispatch','J1',selected.env]]){
        const {r,calls,seen}=await attempt(dispatch,plan);
        assert.deepEqual([r.reason,r.admitted,r.refusedBeforeLaunch,calls,seen],['coaching-nightly-plan-unverified',false,true,[],[]],name);
    }
    for(const dispatch of ['J1','J3.a','J3.b','J8']){
        const {calls,seen}=await attempt(dispatch,full.env);
        assert.deepEqual([calls,seen],[['reserve','launch'],[undefined]],dispatch+' runs whole on the full plan');
    }
    const {calls,seen}=await attempt('J3.a',selected.env);
    assert.deepEqual([calls,seen],[['reserve','launch'],[checkpointSteps(selected.plan,'J3.a')]]);
    const j8=await attempt('J8',planInput({request:{mode:'custom',ids:['J8.a::AHT-08:fresh-acknowledgment']}}).env);
    assert.deepEqual([j8.calls,j8.seen],[['reserve','launch'],[['J8.a: no coaching before any take']]]);
});

test('J8 stopped before its takes reports J8.b and J8.c as never entered, and only on the journey\'s own word',async()=>{
    const {rowsForLeg}=require('../journey-plan.cjs');
    const run=async(meta,extra=[],bound={'J8.a':'journey-a','J8.b':'','J8.c':''})=>{
        const f=fixture();
        f.inject.makeJ8Port=()=>async({reservation})=>{
            const rows=[{step:'receipt content-free',verdict:'PASS'},{step:'J8.a: no coaching before any take',verdict:'PASS'},
                {step:'J8 leg readback bindings',verdict:'PASS',evidence:bound},...extra];
            const summary={exitCode:78,legs:{'J8.a':'PASS','J8.b':'HOLD','J8.c':'HOLD'},reasons:{'J8.a':[],'J8.b':['leg-not-opened'],'J8.c':['leg-not-opened']},
                rows:{'J8.a':'P'.repeat(rowsForLeg('J8.a').length),'J8.b':'N'.repeat(rowsForLeg('J8.b').length),'J8.c':'N'.repeat(rowsForLeg('J8.c').length)},
                cleanup:'complete',createJournal:'resolved',stepDeadline:'clear'};
            return {executed:true,drained:true,reservation,files:new Map([[J8_SUITE+'.receipt.json',JSON.stringify({suite:J8_SUITE,release:servedSha,meta,rows,
                readback:{journeys:[{journeyId:'journey-a',stages:['share_feedback']}],reportedJourneyIds:[],missingBindings:[]}})],
                [J8_RUNNER_LOG,'J8_RUNNER_RESULT '+JSON.stringify(summary)]])};
        };
        return hostedJ8Cli({...f,env:{...f.env,...planInput({request:{mode:'custom',ids:['J8.a::AHT-08:fresh-acknowledgment']}}).env}});
    };
    const stopped={takesEntered:false,checkpointStoppedBefore:'J8.b — two saved takes'};
    const ok=await run(stopped);
    assert.deepEqual([ok.executedLegs,ok.neverEntered,ok.stop,ok.legs],[['J8.a'],['J8.b','J8.c'],false,{'J8.a':'PASS','J8.b':'HOLD','J8.c':'HOLD'}]);
    for(const [meta,extra,bound] of [[{...stopped,takesEntered:true},[]],[{checkpointStoppedBefore:stopped.checkpointStoppedBefore},[]],[{...stopped,checkpointStoppedBefore:'elsewhere'},[]],
        [stopped,[{step:'J8.b: two saved takes',verdict:'PASS'}]],[stopped,[],{'J8.a':'journey-a','J8.b':'journey-b','J8.c':''}]])
        assert.equal((await run(meta,extra,bound)).neverEntered,undefined,JSON.stringify([meta,extra,bound]));
});
