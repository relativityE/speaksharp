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
const {rowsForLeg}=require('../journey-plan.cjs');
/** One letter per plan row that says what each leg's verdict says: the first row carries a verdict that is not PASS. */
const lettersFor=legs=>Object.fromEntries(Object.entries(legs).map(([id,v])=>[id,({FAIL:'F',HOLD:'H'}[v]??'P')+'P'.repeat(rowsForLeg(id).length-1)]));
const servedSha='a'.repeat(40), orchestrationSha='b'.repeat(40);
async function fixture(t,{badDrain=false,badRelease=false,reused=false,failedCleanup=false,unsafeSummary=false,summaryEdit=x=>x,diagnosticLines=''}={}){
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
        const summary=summaryEdit({exitCode:status,legs:{'J8.a':'FAIL','J8.b':'PASS','J8.c':'PASS'},
            reasons:{'J8.a':['receipt-step-failed'],'J8.b':[],'J8.c':[]},
            cleanup:failedCleanup?'incomplete':'complete',createJournal:'resolved',stepDeadline:'clear',
            ...(unsafeSummary?{unapproved:'do-not-share'}:{})});
        // Letters follow the edited verdicts unless a test sets (or drops) them itself.
        if(!Object.hasOwn(summary,'rows'))summary.rows=lettersFor(summary.legs);
        return {status,drained:!badDrain,stdout:'private line MUST NOT travel\nJ8_RUNNER_RESULT '+JSON.stringify(summary)+'\n'+diagnosticLines};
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

test('#10: each J8 leg\'s fixed reason labels travel parent -> launcher -> disposition, and nothing else does',async t=>{
    const J8=DISPATCHES.find(d=>d.id==='J8');
    const held=s=>({...s,exitCode:78,legs:{'J8.a':'FAIL','J8.b':'HOLD','J8.c':'HOLD'},
        reasons:{'J8.a':['receipt-step-failed'],'J8.b':['readback-not-final-submit'],'J8.c':['readback-budget-cut-off']}});
    const f=await fixture(t,{summaryEdit:held});
    f.input.run=(orig=>async(...a)=>({...(await orig(...a)),status:78}))(f.input.run);
    const r=await launchJ8(f.input);
    const scored=scoreDispatch(J8,r.files,servedSha);
    assert.deepEqual([...scored.legs.values()].map(x=>x.reason),['J8 parent runner: FAIL (receipt-step-failed)',
        'J8 parent runner: HOLD (readback-not-final-submit)','J8 parent runner: HOLD (readback-budget-cut-off)']);
    // Unproven cleanup still STOPS, and each leg keeps its labels beside the blocker.
    const c=await fixture(t,{failedCleanup:true,summaryEdit:held});
    c.input.run=(orig=>async(...a)=>({...(await orig(...a)),status:78}))(c.input.run);
    const stopped=scoreDispatch(J8,(await launchJ8(c.input)).files,servedSha);
    assert.match(stopped.stop,/cleanup not proven/);
    assert.match(stopped.legs.get('J8.a').reason,/^J8 parent runner: FAIL \(receipt-step-failed\); cleanup not proven/);
    assert.match(stopped.legs.get('J8.b').reason,/^stopped: cleanup not proven.*; J8 parent runner: HOLD \(readback-not-final-submit\)$/);
    // The scorer also reads the standalone RC artifact, which never passed the launcher: a free-text verdict beside a valid label
    // under unproven cleanup is shown only as a normalized HOLD, never as its text; unknown labels are dropped.
    const rcFiles=new Map((await launchJ8((await fixture(t,{failedCleanup:true})).input)).files);
    const {J8_RUNNER_LOG}=require('../artifact-files.cjs');
    rcFiles.set(J8_RUNNER_LOG,'J8_RUNNER_RESULT '+JSON.stringify({exitCode:78,cleanup:'incomplete',createJournal:'resolved',stepDeadline:'clear',
        legs:{'J8.a':'HOLD','J8.b':'see a@b.example for details','J8.c':'HOLD'},
        reasons:{'J8.a':['not-a-label'],'J8.b':['readback-missing','free text here'],'J8.c':[]}})+'\n');
    const rc=scoreDispatch(J8,rcFiles,servedSha);
    assert.match(rc.stop,/cleanup not proven/);
    assert.equal(rc.legs.get('J8.b').reason,'stopped: cleanup not proven: the parent runner reported cleanup incomplete; J8 parent runner: HOLD (readback-missing)');
    assert.equal(rc.legs.get('J8.a').reason,'stopped: cleanup not proven: the parent runner reported cleanup incomplete');
    assert.ok(![...rc.legs.values()].some(v=>/example|free text|not-a-label/.test(v.reason)));
    // The launcher refuses any reasons that are not exactly the closed labels, in order, none on a PASS leg and some on every other.
    for(const [name,edit] of Object.entries({
        'missing':s=>{const {reasons,...rest}=s;return rest;},
        'free text':s=>({...s,reasons:{...s.reasons,'J8.a':['the account a@b.example was not deleted']}}),
        'unknown label':s=>({...s,reasons:{...s.reasons,'J8.a':['do-not-share']}}),
        'label on a PASS leg':s=>({...s,reasons:{...s.reasons,'J8.b':['readback-missing']}}),
        'no label on a FAIL leg':s=>({...s,reasons:{...s.reasons,'J8.a':[]}}),
        'out of order':s=>({...s,reasons:{...s.reasons,'J8.a':['readback-missing','receipt-step-failed']}}),
        'duplicated':s=>({...s,reasons:{...s.reasons,'J8.a':['receipt-step-failed','receipt-step-failed']}}),
        'extra leg':s=>({...s,reasons:{...s.reasons,'J8.d':[]}}),
        'not a list':s=>({...s,reasons:{...s.reasons,'J8.a':'receipt-step-failed'}}),
    })){
        const bad=await fixture(t,{summaryEdit:edit});
        const out=await launchJ8(bad.input);
        assert.deepEqual({name,files:out.files,reason:out.reason},{name,files:undefined,reason:'j8-parent-summary-unverified'});
    }
});

test('each J8 check travels as one letter to the planned-check report, and letters that disagree with a leg are refused',async t=>{
    const P=require('../planned-checks.cjs'),J8=DISPATCHES.find(d=>d.id==='J8');
    const checksOf=scored=>P.readChecks('J8',P.publishedChecks(P.dispatchChecks({dispatchId:'J8',suites:scored.suites})));
    const rows={...lettersFor({'J8.a':'PASS','J8.b':'PASS','J8.c':'PASS'}),'J8.a':'PPF'+'HN'+'P'.repeat(rowsForLeg('J8.a').length-5)};
    const good=scoreDispatch(J8,(await launchJ8((await fixture(t,{summaryEdit:s=>({...s,rows})})).input)).files,servedSha),checks=checksOf(good);
    assert.deepEqual(checks['J8.a'].slice(0,6).map(r=>r.reason??r.result),['PASS','PASS','check-failed','check-held','leg-not-executed','PASS']);
    assert.ok(['J8.b','J8.c'].every(leg=>checks[leg].length===rowsForLeg(leg).length&&checks[leg].every(r=>r.result==='PASS')));
    // Evidence only: the legs' own verdicts are the same without the letters.
    assert.deepEqual([...good.legs.values()].map(x=>x.outcome),['FAIL','PASS','PASS']);
    // Past an unproven cleanup no check passes, and a failed one stays failed.
    const dirty=checksOf(scoreDispatch(J8,(await launchJ8((await fixture(t,{failedCleanup:true,summaryEdit:s=>({...s,rows})})).input)).files,servedSha));
    assert.ok(Object.values(dirty).flat().every(r=>r.result!=='PASS'));
    assert.equal(dirty['J8.a'][2].result,'FAIL');
    const bad={'missing':undefined,'not an object':'PPP','a leg missing':{'J8.a':rows['J8.a'],'J8.b':rows['J8.b']},'an extra leg':{...rows,'J8.d':'P'},
        'one letter short':{...rows,'J8.c':rows['J8.c'].slice(1)},'an unknown letter':{...rows,'J8.c':'X'+rows['J8.c'].slice(1)},
        'a FAIL leg with no failed row':{...rows,'J8.a':'P'.repeat(rows['J8.a'].length)},'a PASS leg with a held row':{...rows,'J8.b':'H'+rows['J8.b'].slice(1)}};
    for(const [name,value] of Object.entries(bad)){
        const out=await launchJ8((await fixture(t,{summaryEdit:s=>({...s,rows:value})})).input);
        assert.deepEqual({name,files:out.files,reason:out.reason},{name,files:undefined,reason:'j8-parent-summary-unverified'});
        // The standalone artifact never passed the launcher: the same letters give no check a result there either.
        const files=new Map((await launchJ8((await fixture(t)).input)).files),{J8_RUNNER_LOG}=require('../artifact-files.cjs');
        const sum=JSON.parse(files.get(J8_RUNNER_LOG).slice('J8_RUNNER_RESULT '.length));
        files.set(J8_RUNNER_LOG,'J8_RUNNER_RESULT '+JSON.stringify({...sum,rows:value})+'\n');
        assert.ok(Object.values(checksOf(scoreDispatch(J8,files,servedSha))).flat().every(r=>r.reason==='row-not-recorded'),name);
    }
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

test('optional J8 diagnostic accepts one bound, complete closed line and never changes scoring',async t=>{
    const diagnostic={attempted:'unknown',blindBeaconsRun:'not-written',
        legs:Object.fromEntries(['J8.a','J8.b','J8.c'].map(id=>[id,{browser:'not-written',readback:'not-read'}]))};
    const envelope={runId:'234',attempt:1,release:servedSha,diagnostic};
    const line=value=>'J8_TELEMETRY_DIAGNOSTIC '+JSON.stringify(value)+'\n';
    for(const [diagnosticLines,approved] of [[line(envelope),true],[line({...envelope,runId:'235'}),false],
        [line({...envelope,release:orchestrationSha}),false],[line(envelope)+line(envelope),false],
        [line({...envelope,diagnostic:{...diagnostic,legs:{'J8.a':diagnostic.legs['J8.a']}}}),false],
        [line({...envelope,diagnostic:{...diagnostic,raw:'PLANTED'}}),false]]){
        const f=await fixture(t,{diagnosticLines});
        const result=await launchJ8(f.input);
        assert.equal(result.drained,true);
        assert.deepEqual(result.j8Diagnostic,approved?envelope:undefined);
        assert.equal([...result.files.values()].some(text=>text.includes('TELEMETRY_DIAGNOSTIC')),false);
        assert.deepEqual([...scoreDispatch(DISPATCHES.find(d=>d.id==='J8'),result.files,servedSha).legs.values()].map(x=>x.outcome),['FAIL','PASS','PASS']);
    }
});

// PO 12-22: J8's bound Claude fallback grant reaches the J8 parent's environment (and so its spec); J8 stays Gemini-first.
test('J8 passes its bound fallback grant to the parent, refuses a malformed one, and passes none by default',async t=>{
    const grant='88888888-8888-4888-8888-888888888888';
    const f=await fixture(t);
    assert.equal((await launchJ8({...f.input,fallbackGrant:grant})).executed,true);
    assert.equal(f.observed[0].env.RWT_CLAUDE_FALLBACK_GRANT,grant);
    assert.equal(f.observed[0].env.RWT_CLAUDE_GRANT,undefined,'never a Claude pin');
    const plain=await fixture(t);
    await launchJ8(plain.input);
    assert.equal(plain.observed[0].env.RWT_CLAUDE_FALLBACK_GRANT,undefined);
    const bad=await fixture(t);
    const r=await launchJ8({...bad.input,fallbackGrant:'not-a-grant'});
    assert.deepEqual([r.executed,r.reason],[false,'j8-protected-launch-inputs-unverified']);
    assert.equal(bad.observed.length,0);
});

test('J8 gets the steps it may stop after only when some were named, and an unusable list launches nothing',async t=>{
    const f=await fixture(t),steps=['J8.a: no coaching before any take'];
    assert.equal((await launchJ8({...f.input,checkpointSteps:steps})).executed,true);
    assert.equal(f.observed[0].env.RWT_CHECKPOINT_STEPS,JSON.stringify(steps));
    const plain=await fixture(t);
    await launchJ8({...plain.input,jobEnv:{...plain.input.jobEnv,RWT_CHECKPOINT_STEPS:'["from the job"]'}});
    assert.equal(plain.observed[0].env.RWT_CHECKPOINT_STEPS,undefined,'never taken from the job');
    for(const checkpointSteps of [[],'x',{}]){
        const bad=await fixture(t);
        assert.deepEqual([(await launchJ8({...bad.input,checkpointSteps})).reason,bad.observed.length],['j8-protected-launch-inputs-unverified',0]);
    }
});
