"use strict";
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {test}=require('node:test');
const {reportFromHostedArtifacts}=require('../hosted-nightly-report-cli.cjs');
const binding={runId:'126',attempt:1,orchestrationSha:'a'.repeat(40),servedSha:'b'.repeat(40)};
async function fixture(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'nightly-report-cli-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const write=async (artifact,file,body)=>{
        const home=path.join(root,artifact);await fs.mkdir(home,{recursive:true});
        await fs.writeFile(path.join(home,file),JSON.stringify(body));
    };
    return {root,write};
}
test('the report survives an ordinary failure, but partial trial and a prereq-only J8 row cannot claim execution',async t=>{
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{binding,executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a','J8.b'],legs:{'J8.a':'FAIL','J8.b':'PASS','J8.c':'HOLD'}});
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:false,cleanupVerified:true,
        rows:{crossing:'PASS',openSession:'FAIL',freshSignIn:'PASS',startRefusal:'PASS',saveRefusal:'FAIL',coachingRefusal:'HOLD'},serverDenied:'HOLD'});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.journeys.length,9);
    assert.equal(v.executed,2);
    assert.equal(v.journeys.find(j=>j.journey==='J8').outcome,'FAIL');
    assert.equal(v.journeys.find(j=>j.journey==='J1').outcome,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.notCounted,'trial-execution-unwitnessed');
    assert.equal(v.supplemental.trialBrowser.openSession,'FAIL');
    assert.equal(v.supplemental.trialBrowser.startRefusal,'PASS');
    assert.equal(v.supplemental.trialBrowser.saveRefusal,'FAIL');
    assert.equal(v.supplemental.trialBrowser.coachingRefusal,'NOT RUN');
});
test('an artifact from a foreign deployment cannot supply a row',async t=>{
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{
        binding:{...binding,servedSha:'c'.repeat(40)},executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a'],legs:{'J8.a':'PASS'}});
    assert.equal((await reportFromHostedArtifacts({root:f.root,binding})).executed,0);
});
test('isolated billing and deletion stay separate from the deployed run and retain cleanup blockers',async t=>{
    const f=await fixture(t);
    const clean={stackStopped:'PASSED',stackDestroyed:'PASSED',stripeFixturesRemoved:'PASSED'};
    const proof={release:binding.orchestrationSha,stackRun:'billing-local-stack-126-1',...clean};
    await f.write('billing-local-stack-conversion-126','billing-local-stack-combined.json',{
        ...proof,schema:'billing-local-stack-combined/v4',journey:'conversion',result:'PASSED',rawReceiptSha256:'d'.repeat(64),
    });
    await f.write('billing-local-stack-paid_account_kept-126','billing-local-stack-combined.json',{
        ...proof,release:binding.servedSha,schema:'billing-local-stack-combined/v4',journey:'paid_account_kept',
        result:'PASSED',rawReceiptSha256:'d'.repeat(64),
    });
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const accounts=[['J1.f','trial_wall','a'],['J7.d','account_page','b']].map(([leg,route,ref])=>({
        accountRef:ref.repeat(64),authUserAbsent:true,closurePhase:'completed',entryReached:true,
        fallbackCleanup:'NOT_RUN',leg,residueVerified:true,retainedData:'PASS',retainedGaps:[],route,
        signInRefused:true,terminalUi:'deleted',verificationObserved:true,
    }));
    const deleted=finaliseDeletionReceipt({schema:'account-deletion-local/v2',testedRelease:proof.release,
        stackRun:proof.stackRun,stripeMode:'test',accounts},{journeys:'success',stackStopped:'success',stripeClean:'success'},
    {release:proof.release,stackRun:proof.stackRun});
    await f.write('account-deletion-local-stack-126','account-deletion-combined.json',deleted);
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.executed,0);
    assert.deepEqual(v.plannedExecution.testMode,{required:4,executed:3});
    assert.equal(v.plannedExecution.deployed.executed,0);
    assert.equal(v.plannedExecution.cleanupComplete,false);
    assert.deepEqual(v.supplemental.sandboxRows,[{id:'J2',outcome:'PASS',cleanupVerified:true},
        {id:'J1.f',outcome:'HOLD',cleanupVerified:false},{id:'J7.d',outcome:'HOLD',cleanupVerified:false}]);
    assert.equal(v.journeys.find(j=>j.journey==='J2').subtests[0].sandboxOutcome,'PASS');
    // J5.c's two isolated checks: same stack, same run, judged from their facts, and never a J5.c row.
    const {renderHostedNightlySummary}=require('../hosted-nightly-report.cjs');
    const outcomes=r=>r.supplemental.closedTabRetention.map(c=>c.outcome);
    assert.deepEqual(outcomes(v),['NOT RUN','NOT RUN']);
    const keep={enforcement:'ON',checkpointKeptBeforeKeep:true,checkpointGoneAfterKeep:true,chargeUnchanged:true,recovered:false};
    const late={...keep,rowOtherwiseUnchanged:true,completedRows:1,transcriptKept:true,historyInterruptedItems:0,closedTabNoticeShown:false,rowsAfterReplay:1};
    const never={...keep,onlyCheckpointChanged:true,transcript:false,completedRows:0,laterNoticeShown:false,laterHistoryInterruptedItems:0,savingOffCheckpoints:0};
    const put=(kase,facts,over={})=>f.write('billing-local-stack-closed-tab-retention-126',kase+'.json',{schema:'closed-tab-retention/v1',
        case:kase,status:'PASS',stage:'finished',facts,release:proof.release,stackRun:proof.stackRun,run:'126',attempt:'1',...over});
    const judged=async(a,b)=>{await put('late_retry_save',...a);await put('never_return',...b);
        return reportFromHostedArtifacts({root:f.root,binding});};
    const good=await judged([late],[never]);
    assert.deepEqual(outcomes(good),['PASS','PASS']);
    assert.deepEqual(good.journeys,v.journeys,'the isolated checks change no journey row');
    assert.deepEqual(good.plannedExecution,v.plannedExecution);
    assert.match(renderHostedNightlySummary(good),/Retry Save after the one-hour keep saves the take once: PASS/);
    // A receipt that says PASS over a failing fact is FAIL; unread or foreign evidence is never a pass.
    assert.deepEqual(outcomes(await judged([{...late,rowsAfterReplay:2}],[{...never,savingOffCheckpoints:1}])),['FAIL','FAIL']);
    const {completedRows:_,...unread}=never;
    assert.deepEqual(outcomes(await judged([null,{stage:'replay'}],[unread])),['HOLD','HOLD']);
    assert.deepEqual(outcomes(await judged([late,{stackRun:'billing-local-stack-125-1'}],[never,{attempt:'2'}])),['NOT RUN','NOT RUN']);
    await f.write('billing-local-stack-conversion-126','billing-local-stack-combined.json',{
        ...proof,schema:'billing-local-stack-combined/v4',journey:'conversion',result:'NOT_PROVEN',stackDestroyed:'FAILED',rawReceiptSha256:'d'.repeat(64)});
    assert.deepEqual(outcomes(await judged([late],[never])),['HOLD','HOLD']);
});

test('a deletion finalizer with no browser receipt contributes no execution credit',async t=>{
    const f=await fixture(t);
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const deleted=finaliseDeletionReceipt(null,{},{
        release:binding.orchestrationSha,stackRun:'billing-local-stack-126-1'});
    assert.deepEqual(deleted.defects['J1.f'],['leg_account_count']);
    await f.write('account-deletion-local-stack-126','account-deletion-combined.json',deleted);
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.deepEqual(v.plannedExecution.testMode,{required:4,executed:0});
    assert.equal(v.journeys.find(j=>j.journey==='J1').plannedOutcome,'NOT RUN');
    assert.equal(v.journeys.find(j=>j.journey==='J7').plannedOutcome,'NOT RUN');
});

test('J1.e secondary observations cannot count as a trial crossing',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'NOT RUN',openSession:'NOT RUN',freshSignIn:'PASS',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.plannedExecution.deployed.executed,0);
    assert.equal(v.plannedExecution.executionComplete,false);
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,false);
    assert.equal(j1e.outcome,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.freshSignIn,'PASS');
    assert.equal(v.supplemental.trialBrowser.cleanupVerified,true);
});

test('J1.e counts an observed crossing failure as executed, not as passed',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'FAIL',openSession:'NOT RUN',freshSignIn:'NOT RUN',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.plannedExecution.deployed.executed,1);
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,true);
    assert.equal(j1e.outcome,'FAIL');
});

test('J1.e Option A scores the actual crossing, refusal, subscribe copy and sign-in evidence',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'PASS',savedTranscriptMetrics:'PASS',coachingRefusal:'PASS',subscribeBeforeWall:'PASS',
            openSession:'PASS',startRefusal:'PASS',saveRefusal:'PASS',freshSignIn:'PASS',accountActions:'PASS',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,true);
    assert.equal(j1e.outcome,'PASS');
    assert.deepEqual(v.plannedExecution.deployed,{required:19,executed:1});
});

test('J1.e records generic copy as FAIL and unreached assertions as NOT RUN',async t=>{
    const f=await fixture(t);
    const observedCopy='Your account cannot request a new review right now. Your saved session is unchanged.';
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,observedCopy,
        rows:{crossing:'PASS',openSession:'PASS',freshSignIn:'NOT RUN',
            coachingRefusal:'PASS',subscribeBeforeWall:'FAIL',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.outcome,'FAIL');
    assert.equal(v.supplemental.trialBrowser.freshSignIn,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.observedCopy,observedCopy);
    const {renderHostedNightlySummary}=require('../hosted-nightly-report.cjs');
    assert.match(renderHostedNightlySummary(v),/Subscribe message before payment wall: FAIL/);
    assert.match(renderHostedNightlySummary(v),/Payment wall after sign-in: NOT RUN/);
    const {cleanupReceiptPhase}=require('../leg-proof.cjs');
    const {trialExitCode}=require('../hosted-trial-browser-cli.cjs');
    const secret='provider error token=secret-shaped@example.test';
    assert.equal(cleanupReceiptPhase({verdict:'FAIL',evidence:{failureStep:'residue_query:sessions'}}),'residue_query');
    assert.equal(cleanupReceiptPhase({verdict:'FAIL',detail:secret,evidence:{failureStep:secret}}),'unknown');
    assert.equal(cleanupReceiptPhase({verdict:'PASS',evidence:{failureStep:'delete_user'}}),null);
    for(const [phase,expected] of [['delete_user','delete_user'],[secret,'unknown']]){
        const disposition={binding,admitted:true,executed:true,stop:true,cleanupVerified:false,cleanupFailurePhase:phase,
            observedProduct:{crossing:'PASS',freshSignIn:secret},
            rows:{crossing:'NOT RUN',openSession:'NOT RUN',freshSignIn:'NOT RUN',cleanup:'FAIL'}};
        await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',disposition);
        const out=await reportFromHostedArtifacts({root:f.root,binding});
        assert.equal(out.supplemental.trialBrowser.attempted,true);
        assert.equal(out.supplemental.trialBrowser.cleanupFailurePhase,expected);
        assert.equal(out.supplemental.trialBrowser.cleanupVerified,false);
        assert.deepEqual(out.supplemental.trialBrowser.observedProduct,{crossing:'PASS',freshSignIn:null});
        assert.equal(out.supplemental.trialBrowser.crossing,'NOT RUN');
        assert.equal(out.plannedExecution.deployed.executed,0);
        assert.equal(trialExitCode(disposition),78);
        const summary=renderHostedNightlySummary(out);
        assert.match(summary,/Browser run attempted; expiry crossing did not qualify/);
        assert.ok(summary.includes('Cleanup failure phase: '+expected));
        assert.match(summary,/Expiry crossing observation \(diagnostic only\): PASS/);
        assert.doesNotMatch(summary,/Fresh sign-in observation/);
        assert.ok(!summary.includes(secret)&&!JSON.stringify(out).includes(secret));
    }
});
test('#10: a non-PASS J8 leg names its first fixed reason label; free text and unknown labels never reach the report',async t=>{
    const {J8_REASON_CODES}=require('../j8-receipt-mapping.cjs');
    const SAFE_REASON=/^[a-z][a-z0-9-]{0,79}$/;
    assert.ok(J8_REASON_CODES.every(c=>SAFE_REASON.test(c)));
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{binding,executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a','J8.b','J8.c'],legs:{'J8.a':'FAIL','J8.b':'HOLD','J8.c':'PASS'},
        legReasons:{'J8.a':['readback-missing','receipt-step-failed'],'J8.b':['free text a@b.example','not-a-label'],'J8.c':['readback-missing']}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const sub=id=>v.journeys.find(j=>j.journey==='J8').subtests.find(s=>s.id===id);
    assert.deepEqual(['J8.a','J8.b','J8.c'].map(id=>[sub(id).outcome,sub(id).reason]),[
        ['FAIL','receipt-step-failed'],['HOLD','named-browser-check-observed'],['PASS','named-browser-check-observed']]);
    assert.ok(!JSON.stringify(v).includes('example')&&!JSON.stringify(v).includes('not-a-label'));
});
