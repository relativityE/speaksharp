"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {executeRunOwnedBrowser}=require('../run-owned-browser.cjs');
const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'501',sha:'a'.repeat(40)};
const servedSha='b'.repeat(40);
const suite='abandon-and-two-tabs-navigate-away';
const testCred='synthetic-service-role-for-unit-test';
const domain='nightly.example.test';

async function setup(t) {
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'nightly-ordinary-test-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true}));
    return {occurrence,servedSha,cwd,dispatchId:'J5.b',
        jobEnv:{PATH:'/usr/bin',LIVE_TEST_EMAIL_DOMAIN:domain,SUPABASE_URL:'https://'+readbackContract.host,
            SUPABASE_SERVICE_ROLE_KEY:testCred,UNRELATED_TOKEN:'must not reach child',RWT_PRACTICE_CONSENT:'save_on_coaching_on',
            // The parent's independent readback holds these; the browser child must never receive them.
            POSTHOG_PERSONAL_API_KEY:'parent-only-read-key',POSTHOG_PROJECT_ID:'1',POSTHOG_API_HOST:'https://posthog.invalid'},
        readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
        reserve:async()=>true, readServedSha:async()=>servedSha};
}
async function receipt(cwd,release=servedSha,suiteName=suite) {
    const dir=path.join(cwd,'test-results','rwt');
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,suiteName+'.receipt.json'),JSON.stringify({suite:suiteName,release,
        rows:[{step:'receipt content-free',verdict:'PASS'},{step:'product assertion',verdict:'FAIL'}]}));
}
test('exact reviewed spec receives its run identity and reports a failure receipt without leaking extra env',async t=>{
    const input=await setup(t);
    const calls=[];
    const r=await executeRunOwnedBrowser({...input,reserve:async identity=>{calls.push(['reserve',identity.dispatchId]);return true;},
        launch:async ({args,cwd,env})=>{
            calls.push(['launch',env.GITHUB_RUN_ID]);
            assert.equal(env.EXPECTED_RELEASE_SHA,servedSha);
            assert.equal(env.GITHUB_SHA,occurrence.sha);
            assert.equal(env.RWT_PRACTICE_CONSENT,'save_on');
            assert.equal(env.UNRELATED_TOKEN,undefined);
            assert.deepEqual(Object.keys(env).filter(k=>/POSTHOG/i.test(k)),[]);
            assert.equal(Object.values(env).includes('parent-only-read-key'),false);
            assert.equal(env.SUPABASE_SERVICE_ROLE_KEY,testCred);
            assert.ok(args.includes('--retries=0'));
            await receipt(cwd);
            return {code:1,drained:true};
        }});
    assert.deepEqual(calls,[['reserve','J5.b'],['launch','501']]);
    assert.equal(r.exitCode,1);
    assert.equal(r.admitted,true);
    assert.ok(r.files.has(suite+'.receipt.json'));
    assert.ok(!JSON.stringify(r).includes(testCred));
});
test('no admission, provider scope, URL drift, replay or unsafe checkout launches a browser',async t=>{
    const input=await setup(t);
    let calls=0;
    for(const p of [
        {dispatchId:'J1'},
        {readAdmission:async()=>null},
        {jobEnv:{...input.jobEnv,SUPABASE_URL:'https://outside.example'}},
        {reserve:async()=>false},
        {readServedSha:async()=>null},
        {occurrence:{...occurrence,attempt:2}},
    ]) assert.equal((await executeRunOwnedBrowser({...input,...p,launch:async()=>{calls++;}})).admitted,false);
    await receipt(input.cwd);
    assert.equal((await executeRunOwnedBrowser({...input,launch:async()=>{calls++;}})).reason,'run-owned-browser-checkout-not-fresh');
    assert.equal(calls,0);
});
test('wrong deployed SHA in the only receipt does not produce evidence', async t=>{
    const input=await setup(t);
    const r=await executeRunOwnedBrowser({...input,launch:async ({cwd})=>{await receipt(cwd,'d'.repeat(40));return{code:0,drained:true};}});
    assert.equal(r.admitted,true);
    assert.match(r.reason,/unverified/);
    assert.equal(r.files,null);
});
test('serving drift after launch returns no release-bound evidence', async t=>{
    const input=await setup(t);
    let reads=0;
    const r=await executeRunOwnedBrowser({...input,readServedSha:async()=>++reads===1?servedSha:null,
        launch:async ({cwd})=>{await receipt(cwd);return{code:0,drained:true};}});
    assert.equal(r.admitted,true);
    assert.equal(r.reason,'run-owned-browser-serving-drift');
    assert.equal(r.files,null);
});
test('a valid-looking receipt cannot outrun an unconfirmed browser process tree', async t=>{
    const input=await setup(t);
    const r=await executeRunOwnedBrowser({...input,launch:async ({cwd})=>{
        await receipt(cwd);
        return {code:0,drained:false};
    }});
    assert.equal(r.admitted,true);
    assert.equal(r.reason,'run-owned-browser-process-tree-unverified');
    assert.equal(r.files,null);
});
