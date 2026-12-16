"use strict";
// 12-12 shakeout 49002004878: J7.a published only "run-owned-browser-ended-without-proof". The CLI elapsed 451.6 s and
// the ordinary path launches Playwright with the 450 s default, but the disposition dropped the launcher's own
// content-free facts, so the cause could not be shown. These tests require the ordinary disposition to carry the same
// launch facts as the coaching path (spawned, exit code, timed out, duration, output category). Never raw output or
// free text. The exit code, cleanup, reason, legs and next-safe decision are unchanged.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
const {makeRunBrowser}=require('../run-owned-browser.cjs');
const {launchDiagnosis}=require('../launch-diagnosis.cjs');
const {legProof}=require('../leg-proof.cjs');
const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');
const {DISPATCHES}=require('../regression-sequence.cjs');

const REPO='relativityE/speaksharp',WORKFLOW='.github/workflows/nightly-node.yml';
const sha='a'.repeat(40),servedSha='b'.repeat(40),domain='nightly.example.test';
const hostedEnv={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:REPO,GITHUB_WORKFLOW_REF:`${REPO}/${WORKFLOW}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:'501',GITHUB_SHA:sha,PATH:'/usr/bin',LIVE_TEST_EMAIL_DOMAIN:domain,
    SUPABASE_URL:'https://'+readbackContract.host,SUPABASE_SERVICE_ROLE_KEY:'fixture-key-not-a-secret'};
// Planted in the browser's own output; none of it may reach the published disposition.
const PLANTED=['PLANTED-STDOUT-DETAIL','planted.person@nightly.example.test','PLANTED-STDERR-QUOTE','fixture-key-not-a-secret'];

async function input(t,id,launch,{reserve=true}={}){
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-launch-facts-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true}));
    return {env:hostedEnv,cwd,checkoutSha:sha,servedSha,dispatchId:id,ports:{
        readGithub:async()=>({id:501,run_attempt:1,repository:{full_name:REPO},head_repository:{full_name:REPO},event:'schedule',
            head_branch:'main',head_sha:sha,path:WORKFLOW,status:'in_progress',created_at:'2026-12-12T18:00:00Z'}),
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
        isAncestor:async(r,c)=>r===servedSha&&c===sha,readServedSha:async()=>servedSha,
        readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
        reserve:async()=>reserve,launch,settle:async args=>args,
    }};
}
// The real launcher wrapper over a fake process runner that is killed at its deadline, as on the hosted runner.
function killedAtDeadline(seen){
    return makeRunBrowser(async(cmd,args,opts)=>{
        seen.timeout=opts.timeout;
        return {status:null,signal:'SIGKILL',timedOut:true,drained:true,spawned:true,
            stdout:`${PLANTED[0]} ${PLANTED[1]}\nTest timeout of 1800000ms exceeded.`,stderr:`"${PLANTED[2]}" ${PLANTED[3]}`};
    });
}
const published=r=>JSON.stringify(publishOrdinary(r));

test('J7.a reproduction: an ordinary leg killed at its deadline says so (budget: ordinary-browser-budget.test.cjs)', async t=>{
    const seen={};
    const r=await runHostedOrdinary(await input(t,'J7.a',killedAtDeadline(seen)));
    // 12-12 ran this leg at the 450 s launcher default; it now launches with its own budget (ordinary-browser-budget.cjs).
    assert.equal(seen.timeout,3_180_000,'J7.a launches with its own budget, not the 450 s default');
    const out=publishOrdinary(r);
    // Unchanged: the same refusal, nothing executed, cleanup not run, no leg bound, so next-safe still stops.
    assert.deepEqual([out.executed,out.cleanup,out.reason,out.legs],[false,'not-run','run-owned-browser-ended-without-proof',{}]);
    // New: the content-free launch facts that tell a wrapper timeout apart from a product failure.
    assert.equal(out.launchReason,'run-owned-browser-ended-without-proof');
    assert.deepEqual({...out.launch,ms:typeof out.launch.ms},
        {spawned:true,exitCode:null,timedOut:true,ms:'number',outputClass:'timeout'});
    const proof=legProof({kind:'ordinary',binding:{runId:'501',attempt:1,orchestrationSha:sha,servedSha,dispatchId:'J7.a'},
        testStep:'failure',bytes:Buffer.from(published(r))});
    assert.equal(proof.nextSafe,false);
});

test('no-content control: browser output, keys and unknown categories never reach the disposition', async t=>{
    const r=await runHostedOrdinary(await input(t,'J7.a',killedAtDeadline({})));
    const text=published(r);
    for(const p of PLANTED)assert.ok(!text.includes(p),'planted content leaked: '+p.slice(0,8));
    assert.ok(Buffer.byteLength(text)<=8192,'within the next-safe read bound');
    // Control: the planted content really was in the browser output the launcher saw.
    const raw=await makeRunBrowser(async()=>({status:1,drained:true,spawned:true,stdout:PLANTED.join(' ')}))({args:['x'],cwd:'/',env:{}});
    assert.equal(raw.outputClass,'unclassified');
    // A launcher that returns free text or extra keys is reduced to the fixed shape.
    const hostile=await runHostedOrdinary(await input(t,'J7.a',async()=>({code:'2; '+PLANTED[0],drained:true,spawned:'yes',
        timedOut:1,outputClass:PLANTED[2],stdout:PLANTED[1],extra:PLANTED[0]})));
    const out=publishOrdinary(hostile);
    assert.deepEqual({...out.launch,ms:typeof out.launch.ms},
        {spawned:false,exitCode:null,timedOut:false,ms:'number',outputClass:'unclassified'});
    for(const p of PLANTED)assert.ok(!JSON.stringify(out).includes(p));
    assert.deepEqual(Object.keys(out.launch).sort(),['exitCode','ms','outputClass','spawned','timedOut']);
});

test('a refusal before launch names the runner reason with no launch facts; a pass publishes neither', async t=>{
    let launched=false;
    const refused=publishOrdinary(await runHostedOrdinary(await input(t,'J7.a',async()=>{launched=true;},{reserve:false})));
    assert.equal(launched,false);
    assert.equal(refused.reason,'run-owned-browser-reservation-refused');
    assert.equal(refused.launchReason,'run-owned-browser-reservation-refused');
    assert.equal('launch' in refused,false);
    const [suite]=Object.keys(DISPATCHES.find(d=>d.id==='J5.c').suites);
    const passed=publishOrdinary(await runHostedOrdinary(await input(t,'J5.c',async({cwd})=>{
        const dir=path.join(cwd,'test-results','rwt');
        await fs.mkdir(dir,{recursive:true});
        await fs.writeFile(path.join(dir,suite+'.receipt.json'),JSON.stringify({suite,release:servedSha,meta:{},testStatus:'passed',
            rows:[{step:'receipt content-free',verdict:'PASS'},{step:'product assertion',verdict:'PASS'},
                {step:'run-owned cleanup',verdict:'PASS'}]}));
        return {code:0,drained:true,spawned:true,timedOut:false,outputClass:'test-passed'};
    })));
    assert.deepEqual([passed.executed,passed.cleanup,passed.legs],[true,'verified',{'J5.c':'HOLD'}]);
    assert.equal('launch' in passed||'launchReason' in passed,false,'an executed leg keeps its existing shape');
});

test('the coaching path keeps the identical diagnosis through the shared module', ()=>{
    assert.deepEqual(launchDiagnosis(null),{launchReason:'unreported'});
    assert.deepEqual(launchDiagnosis({reason:'Not A Slug',launch:{exitCode:2,outputClass:'x'}}),
        {launchReason:'unreported',launch:{spawned:false,exitCode:2,timedOut:false,ms:null,outputClass:'unclassified'}});
});

test('review finding: a slug-shaped planted value is never published as the launch reason', ()=>{
    // Lowercase-and-hyphen text passes a slug pattern, so only the launchers' own reason codes may be published.
    for(const planted of ['fixture-key-not-a-secret','planted-person-nightly-example-test','my-private-transcript']){
        assert.equal(launchDiagnosis({reason:planted}).launchReason,'unreported');
        const out=publishOrdinary({admitted:true,executed:false,reason:'run-owned-browser-ended-without-proof',
            launchReason:planted,launch:{spawned:true,exitCode:null,timedOut:true,ms:1,outputClass:'timeout'}});
        assert.equal(out.launchReason,'unreported');
        assert.ok(!JSON.stringify(out).includes(planted));
    }
    // Control: a real launcher code is still named, including one returned as a direct property (Codex review).
    assert.equal(launchDiagnosis({reason:'j8-interrupted-run-recovery-not-verified'}).launchReason,'j8-interrupted-run-recovery-not-verified');
    assert.equal(launchDiagnosis({reason:'run-owned-browser-ended-without-proof'}).launchReason,'run-owned-browser-ended-without-proof');
});

test('the published reason codes are exactly the codes the launchers can return', ()=>{
    const {LAUNCH_REASONS}=require('../launch-diagnosis.cjs');
    const fsSync=require('node:fs');
    const found=new Set();
    for(const name of ['run-owned-browser.cjs','hosted-coaching-browser.cjs','hosted-j8-launcher.cjs']){
        const src=fsSync.readFileSync(path.join(__dirname,'..',name),'utf8');
        // Both forms a launcher uses: a helper call, refuse('code'), and a direct property, {reason:'code'} (Codex review).
        for(const m of src.matchAll(/(?:\b[A-Za-z]+\(|\breason\s*:\s*)'((?:run-owned|coaching-port|j8)-[a-z0-9-]+)'/g))found.add(m[1]);
    }
    assert.ok(found.size>=30,'the launcher scan found the reason codes');
    assert.deepEqual([...found].filter(r=>!LAUNCH_REASONS.has(r)).sort(),[],'a launcher code is missing from the allowlist');
    assert.deepEqual([...LAUNCH_REASONS].filter(r=>!found.has(r)).sort(),[],'the allowlist names a code no launcher returns');
});
