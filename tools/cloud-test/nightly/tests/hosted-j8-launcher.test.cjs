"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {launchJ8,createJ8LaunchPort}=require('../hosted-j8-launcher.cjs');
const {coachingPlan}=require('../hosted-coaching-plan.cjs');
const {DISPATCHES}=require('../regression-sequence.cjs');
const {scoreDispatch}=require('../regression-run.cjs');
const {J8_SUITE}=require('../j8-receipt-mapping.cjs');
const servedSha='a'.repeat(40), orchestrationSha='b'.repeat(40);
async function fixture(t,{badDrain=false,badRelease=false,reused=false,failedCleanup=false,unsafeSummary=false}={}){
    const home=await fs.mkdtemp(path.join(os.tmpdir(),'nightly-j8-fixture-'));
    t.after(()=>fs.rm(home,{recursive:true,force:true}));
    const cwd=await fs.mkdtemp(path.join(home,'checkout-'));
    const plan=coachingPlan('J8');
    const reservation={schema:'nightly-coaching-reservation/v1',runId:'234',attempt:1,orchestrationSha,servedSha,
        dispatch:'J8',provider:'gemini',providerGrant:null,claudeLeg:null,requests:2,maxOwnedAccounts:1,slot:'2026-12-11T03:00:00Z'};
    const jobEnv={PATH:'/usr/bin',RUNNER_TEMP:home,GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'relativityE/speaksharp',
        GITHUB_WORKFLOW_REF:'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
        GITHUB_REF_PROTECTED:'true',GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_SHA:orchestrationSha,
        GITHUB_RUN_ID:'234',GITHUB_RUN_ATTEMPT:'1',SUPABASE_URL:'https://fixture.invalid',
        SUPABASE_SERVICE_ROLE_KEY:'fixture-service-role-not-real',LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid',
        POSTHOG_PERSONAL_API_KEY:'fixture-readback-not-real',POSTHOG_PROJECT_ID:'42',GH_TOKEN:'not-passed',RWT_CLAUDE_GRANT:'not-passed'};
    if(reused)await fs.mkdir(path.join(cwd,'test-results'));
    const observed=[];
    const run=async(command,argv,options)=>{
        observed.push({command,argv,env:options.env,timeout:options.timeout});
        const artifact=path.join(cwd,'test-results','rwt');
        await fs.mkdir(artifact,{recursive:true});
        await fs.writeFile(path.join(artifact,J8_SUITE+'.receipt.json'),JSON.stringify({
            suite:J8_SUITE,release:badRelease?orchestrationSha:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'}],
        }));
        const status=1;
        const summary={exitCode:status,legs:{'J8.a':'FAIL','J8.b':'PASS','J8.c':'PASS'},
            cleanup:failedCleanup?'incomplete':'complete',createJournal:'resolved',stepDeadline:'clear',
            ...(unsafeSummary?{unapproved:'do-not-share'}:{})};
        return {status,drained:!badDrain,stdout:'private line MUST NOT travel\nJ8_RUNNER_RESULT '+JSON.stringify(summary)+'\n'};
    };
    return {input:{plan,reservation,cwd,jobEnv,run,clock:()=>1760000000000},observed};
}
test('J8 reuses the existing protected parent on one exact account, preserving ordinary failures and cleanup',async t=>{
    const f=await fixture(t);
    const result=await launchJ8(f.input);
    assert.equal(result.executed,true);
    assert.equal(result.drained,true);
    assert.equal(f.observed.length,1);
    const call=f.observed[0];
    assert.ok(call.argv[0].endsWith('/scripts/rwt-j8-parent-runner.cjs'));
    assert.equal(call.argv[call.argv.indexOf('--release-sha')+1],servedSha);
    assert.equal(call.env.GITHUB_SHA,orchestrationSha);
    assert.equal(call.env.RWT_PRACTICE_CONSENT,'save_on_coaching_on');
    assert.equal(call.env.GH_TOKEN,undefined);
    assert.equal(call.env.RWT_CLAUDE_GRANT,undefined);
    assert.equal(call.timeout,88*60_000);
    assert.ok(![...result.files.values()].join().includes('private line'));
    const scored=scoreDispatch(DISPATCHES.find(d=>d.id==='J8'),result.files,servedSha);
    assert.equal(scored.stop,null);
    assert.deepEqual([...scored.legs.values()].map(x=>x.outcome),['FAIL','PASS','PASS']);
});
test('wrong run or reused output never launches; wrong build, undrained browser or cleanup never earns credit',async t=>{
    const wrong=await fixture(t);
    wrong.input.jobEnv.GITHUB_RUN_ATTEMPT='2';
    assert.equal((await launchJ8(wrong.input)).executed,false);
    assert.equal(wrong.observed.length,0);
    const reused=await fixture(t,{reused:true});
    assert.equal((await launchJ8(reused.input)).executed,false);
    for(const edits of [{badRelease:true},{badDrain:true},{unsafeSummary:true}]){
        const f=await fixture(t,edits);
        assert.equal((await launchJ8(f.input)).files,undefined);
    }
    const f=await fixture(t,{failedCleanup:true});
    const r=await launchJ8(f.input);
    const scored=scoreDispatch(DISPATCHES.find(d=>d.id==='J8'),r.files,servedSha);
    assert.match(scored.stop,/cleanup not proven/);
    assert.deepEqual([...scored.legs.values()].map(x=>x.outcome),['FAIL','HOLD','HOLD']);
});

test('the credentialed launch port refuses before any work when interrupted recovery cannot be verified',async t=>{
    const f=await fixture(t);
    const {plan,reservation,...deps}=f.input;
    const refused=await createJ8LaunchPort({...deps,verifyRecovery:async()=>false})({plan,reservation});
    assert.equal(refused.reason,'j8-interrupted-run-recovery-not-verified');
    assert.equal(f.observed.length,0);
    const v=await createJ8LaunchPort({...deps,verifyRecovery:async ({workflow,reservation:r})=>
        workflow.endsWith('/nightly-node.yml@refs/heads/main')&&r===reservation})({plan,reservation});
    assert.equal(v.executed,true);
    assert.equal(f.observed.length,1);
});
