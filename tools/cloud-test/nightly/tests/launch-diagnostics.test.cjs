"use strict";
// 12-12 nightly 48964884535: J1 stopped with "coaching-launched-without-exact-proof" and nothing else. The runner knew
// why (three different reasons collapse into that one), and Playwright's own output was discarded, so the hosted
// artifact could not say which check failed. These tests require the disposition to carry a content-free launch
// diagnosis: the runner's reason slug, whether Playwright spawned, its exit code, timeout, duration and an output
// category. Never raw output, never free text. The stop decision and the top-level `reason` are unchanged.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {runHostedCoaching}=require('../hosted-coaching-entry.cjs');
const {makeCoachingBrowserPort}=require('../hosted-coaching-browser.cjs');
const {coachingPlan}=require('../hosted-coaching-plan.cjs');
const {classifyBrowserOutput}=require('../run-owned-browser.cjs');
const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');

const repo='relativityE/speaksharp',workflow='.github/workflows/nightly-node.yml';
const checkoutSha='a'.repeat(40),servedSha='b'.repeat(40);
const occurrence={repo,workflow,name:'schedule',ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',
    slot:'2026-12-11T03:00:00Z',sha:checkoutSha};
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo,GITHUB_WORKFLOW_REF:repo+'/'+workflow+'@refs/heads/main',
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:'129',GITHUB_SHA:checkoutSha};
const plan=coachingPlan('J3.a');
const reservation={schema:'nightly-coaching-reservation/v1',runId:'129',attempt:1,orchestrationSha:checkoutSha,servedSha,
    slot:occurrence.slot,dispatch:'J3.a',provider:plan.provider,providerGrant:null,claudeLeg:plan.claudeLeg,
    requests:plan.requests,maxOwnedAccounts:1};
const SLUG=/^[a-z][a-z0-9-]{0,79}$/;

function entry(launchBrowser){
    const bytes=Buffer.from(JSON.stringify(reservation));
    return {env,checkoutSha,servedSha,dispatch:'J3.a',ports:{
        readGithub:async()=>({id:129,run_attempt:1,repository:{full_name:repo},head_repository:{full_name:repo},event:'schedule',
            head_branch:'main',head_sha:checkoutSha,path:workflow,status:'in_progress',created_at:'2026-12-11T03:00:01Z'}),
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),isAncestor:async()=>true,
        readServedSha:async()=>servedSha,
        readAuthorization:async()=>({bytes,pinnedDigest:createHash('sha256').update(bytes).digest('hex')}),
        reserve:async()=>true,launchBrowser,launchJ8:launchBrowser,
        settle:async({reservation:r,files})=>({reservation:r,files,telemetryVerified:true}),
    }};
}

async function port(t,{launch,jobEnv={}}={}){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'launch-diagnostics-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const cwd=await fs.mkdtemp(path.join(dir,'checkout-'));
    return makeCoachingBrowserPort({cwd,occurrence,clock:()=>1760000000000,readServedSha:async()=>servedSha,
        verifyGrant:async()=>true,launch,jobEnv:{PATH:'/usr/bin',RUNNER_TEMP:dir,SUPABASE_URL:'https://'+readbackContract.host,
            SUPABASE_SERVICE_ROLE_KEY:'not-real',LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid',...jobEnv}});
}

test('FAIL-FIRST: a Playwright exit without receipts names the runner reason and the launch facts', async t=>{
    const p=await port(t,{launch:async()=>({code:1,drained:true,timedOut:false,spawned:true,outputClass:'test-failed'})});
    const out=await p({plan,reservation});
    assert.equal(out.executed,false);
    assert.equal(out.reason,'run-owned-browser-receipt-unreadable');
    assert.equal(out.launch.spawned,true);
    assert.equal(out.launch.exitCode,1);
    assert.equal(out.launch.outputClass,'test-failed');
    assert.equal(typeof out.launch.ms,'number');
});

test('FAIL-FIRST: exit 2 and a pre-existing test-results folder are told apart', async t=>{
    const p=await port(t,{launch:async()=>({code:2,drained:true,timedOut:false,spawned:true,outputClass:'config-or-module-error'})});
    const out=await p({plan,reservation});
    assert.equal(out.reason,'run-owned-browser-ended-without-proof');
    assert.deepEqual([out.launch.spawned,out.launch.exitCode,out.launch.outputClass],[true,2,'config-or-module-error']);
    let launched=false;
    // A port whose checkout already has test-results/ refuses before launch, and says so.
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'launch-diagnostics-fresh-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const checkout=await fs.mkdtemp(path.join(dir,'checkout-'));
    await fs.mkdir(path.join(checkout,'test-results'));
    const stale=makeCoachingBrowserPort({cwd:checkout,occurrence,clock:()=>1760000000000,readServedSha:async()=>servedSha,
        verifyGrant:async()=>true,launch:async()=>{launched=true;return {code:0,drained:true};},
        jobEnv:{PATH:'/usr/bin',RUNNER_TEMP:dir,SUPABASE_URL:'https://'+readbackContract.host,SUPABASE_SERVICE_ROLE_KEY:'not-real',
            LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid'}});
    const s=await stale({plan,reservation});
    assert.equal(s.reason,'run-owned-browser-checkout-not-fresh');
    assert.equal(s.launch,undefined,'no launch facts when Playwright never spawned');
    assert.equal(launched,false);
});

test('FAIL-FIRST: refusals inside the port itself are named, not silent', async t=>{
    const p=await port(t,{jobEnv:{LIVE_TEST_EMAIL_DOMAIN:'example.com'},launch:async()=>assert.fail('must not launch')});
    assert.equal((await p({plan,reservation})).reason,'coaching-port-email-domain-invalid');
    const g=makeCoachingBrowserPort({cwd:'/tmp',occurrence,readServedSha:async()=>servedSha,verifyGrant:async()=>false,
        jobEnv:{RUNNER_TEMP:'/tmp',LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid'}});
    assert.equal((await g({plan,reservation})).reason,'coaching-port-grant-unverified');
});

test('FAIL-FIRST: the disposition carries launchReason and launch; reason and stop are unchanged', async()=>{
    const out=await runHostedCoaching(entry(async()=>({executed:false,drained:false,reason:'run-owned-browser-receipt-unreadable',
        launch:{spawned:true,exitCode:1,timedOut:false,ms:1834,outputClass:'test-failed'}})));
    assert.equal(out.reason,'coaching-launched-without-exact-proof');
    assert.equal(out.stop,true);
    assert.equal(out.admitted,true);
    assert.equal(out.launchReason,'run-owned-browser-receipt-unreadable');
    assert.deepEqual(out.launch,{spawned:true,exitCode:1,timedOut:false,ms:1834,outputClass:'test-failed'});
});

test('CONFIDENTIALITY: only known slugs, integers and booleans reach the uploaded disposition', async()=>{
    const out=await runHostedCoaching(entry(async()=>({executed:false,drained:false,
        reason:'Error: person@example.com saw "my private transcript"',
        launch:{spawned:'yes',exitCode:1.5,timedOut:false,ms:-3,outputClass:'free text with secrets',stdout:'transcript',token:'x'}})));
    assert.equal(out.launchReason,'unreported');
    assert.deepEqual(out.launch,{spawned:false,exitCode:null,timedOut:false,ms:null,outputClass:'unclassified'});
    assert.ok(!JSON.stringify(out).includes('example.com'));
    assert.ok(!JSON.stringify(out).includes('transcript'));
});

test('CONTROL: a launcher that reports nothing still stops, with unreported diagnostics', async()=>{
    const out=await runHostedCoaching(entry(async()=>undefined));
    assert.deepEqual([out.reason,out.stop,out.launchReason],['coaching-launched-without-exact-proof',true,'unreported']);
    assert.equal(out.launch,undefined);
});

test('output is classified into a fixed category set and never echoed', ()=>{
    const cases=[
        ['Error: No tests found', 'no-tests-found'],
        ["browserType.launch: Executable doesn't exist at /x", 'browser-launch-failed'],
        ['Test timeout of 300000ms exceeded.', 'timeout'],
        ['Error: Cannot find module \'./x\'', 'config-or-module-error'],
        ['BLOCKED_SETUP: SUPABASE_URL is not the approved project', 'blocked-setup'],
        ['  1 failed\n  [deployed-live-chromium] › x', 'test-failed'],
        ['  1 passed (2.1m)', 'test-passed'],
        ['', 'no-output'],
        ['something else entirely person@example.com', 'unclassified'],
    ];
    for(const [text,expected] of cases){
        const c=classifyBrowserOutput(text);
        assert.equal(c,expected,text);
        assert.match(c,SLUG);
    }
});

// Review finding on #2171: Playwright writes config/module load failures to stderr, which was discarded, so the hosted diagnosis
// said "no-output" for exactly the early-launch failure the category exists for. Stderr is now captured privately and classified;
// the raw text still never leaves the runner.
const {spawnRunner}=require('../j8-live-adapters.cjs');
const {makeRunBrowser}=require('../run-owned-browser.cjs');
const stderrOnly="process.stderr.write(\"Error: Cannot find module './missing-config-helper'\\n\");process.exit(1)";

test('FAIL-FIRST: the spawn runner can capture stderr privately and still reports the exit status', async()=>{
    const r=await spawnRunner({stderr:'capture',drain:async()=>true})(process.execPath,['-e',stderrOnly],{env:{PATH:process.env.PATH},
        cwd:process.cwd(),timeout:20_000});
    assert.equal(r.status,1);
    assert.equal(r.drained,true);
    assert.match(r.stderr,/Cannot find module/);
    assert.equal(r.stdout,'');
});

test('FAIL-FIRST: a config or module failure written only to stderr is classified, and no raw output is returned', async()=>{
    const run=makeRunBrowser(spawnRunner({stderr:'capture',drain:async()=>true}));
    const out=await run({args:[process.execPath,'-e',stderrOnly],cwd:process.cwd(),env:{PATH:process.env.PATH},timeout:20_000});
    assert.deepEqual(out,{code:1,drained:true,timedOut:false,spawned:true,outputClass:'config-or-module-error'});
    const fake=makeRunBrowser(async()=>({status:1,drained:true,timedOut:false,stdout:'',stderr:'Error loading config'}));
    assert.equal((await fake({args:['x']})).outputClass,'config-or-module-error');
});

test('CONTROL: the existing stderr modes are unchanged and return no stderr field', async()=>{
    const r=await spawnRunner({stderr:'ignore',drain:async()=>true})(process.execPath,['-e',stderrOnly],{env:{PATH:process.env.PATH},
        cwd:process.cwd(),timeout:20_000});
    assert.equal(r.status,1);
    assert.equal('stderr' in r,false);
    const silent=makeRunBrowser(async()=>({status:1,drained:true,stdout:''}));
    assert.equal((await silent({args:['x']})).outputClass,'no-output');
});

test('END-TO-END: a real stderr-only launch failure reaches the uploaded disposition as a category, never as text', async t=>{
    const sentinel='person@private.invalid said "my private transcript"';
    const script=`process.stderr.write(${JSON.stringify("Error: Cannot find module './x' "+sentinel+"\n")});process.exit(1)`;
    const real=makeRunBrowser(spawnRunner({stderr:'capture',drain:async()=>true}));
    const p=await port(t,{launch:({cwd,env,timeout})=>real({args:[process.execPath,'-e',script],cwd,env,timeout:Math.min(timeout??20_000,20_000)})});
    const portOut=await p({plan,reservation});
    assert.equal(portOut.reason,'run-owned-browser-receipt-unreadable');
    const out=await runHostedCoaching(entry(async()=>portOut));
    assert.deepEqual([out.reason,out.stop,out.launchReason],['coaching-launched-without-exact-proof',true,'run-owned-browser-receipt-unreadable']);
    assert.equal(out.launch.outputClass,'config-or-module-error');
    assert.equal(out.launch.exitCode,1);
    const uploaded=JSON.stringify(out);
    for(const leak of ['private.invalid','transcript','Cannot find module','./x'])assert.ok(!uploaded.includes(leak),leak);
});

// Review finding 2 on #2171: when the runner command cannot be started at all, the diagnosis must say spawned:false,
// not report a silent launched process.
test('FAIL-FIRST: a runner that cannot be started reports spawned:false end to end', async t=>{
    const r=await spawnRunner({stderr:'capture',drain:async()=>true})('pnpm',['--version'],{env:{PATH:'/nonexistent'},
        cwd:process.cwd(),timeout:20_000});
    assert.equal(r.spawned,false);
    assert.equal(r.status,null);
    const run=makeRunBrowser(spawnRunner({stderr:'capture',drain:async()=>true}));
    const direct=await run({args:['pnpm','--version'],cwd:process.cwd(),env:{PATH:'/nonexistent'},timeout:20_000});
    assert.equal(direct.spawned,false);
    const p=await port(t,{launch:({cwd,timeout})=>run({args:['pnpm','--version'],cwd,env:{PATH:'/nonexistent'},timeout:Math.min(timeout??20_000,20_000)})});
    const out=await p({plan,reservation});
    assert.equal(out.executed,false);
    assert.equal(out.launch.spawned,false);
    assert.equal(out.launch.exitCode,null);
});

test('CONTROL: a process that really started reports spawned:true', async()=>{
    const r=await spawnRunner({stderr:'capture',drain:async()=>true})(process.execPath,['-e','process.exit(0)'],{env:{PATH:process.env.PATH},
        cwd:process.cwd(),timeout:20_000});
    assert.equal(r.spawned,true);
    assert.equal(r.status,0);
});
