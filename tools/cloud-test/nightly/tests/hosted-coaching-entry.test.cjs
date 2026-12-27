"use strict";
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const {runHostedCoaching}=require('../hosted-coaching-entry.cjs');
const {coachingPlan}=require('../hosted-coaching-plan.cjs');
const {DISPATCHES}=require('../regression-sequence.cjs');
const repo='relativityE/speaksharp', workflow='.github/workflows/nightly-node.yml';
const checkoutSha='a'.repeat(40), servedSha='b'.repeat(40);
const env={
    GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo,GITHUB_WORKFLOW_REF:repo+'/'+workflow+'@refs/heads/main',
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:'129',GITHUB_SHA:checkoutSha,
};
const { withSettlement } = require('./settled-files.cjs');
function fixture(dispatch,{fail=false,clean=true,untrusted=false}={}){
    const plan=coachingPlan(dispatch);
    const calls=[];
    const launch=async ({reservation})=>{
        calls.push(dispatch==='J8'?'j8-parent':'browser');
        const files=new Map(Object.keys(DISPATCHES.find(r=>r.id===dispatch).suites).map(suite=>[suite+'.receipt.json',
            JSON.stringify({suite,release:servedSha,testStatus:fail?'failed':'passed',rows:[
                {step:'receipt content-free',verdict:untrusted?'FAIL':'PASS'},
                {step:'product assertion',verdict:fail?'FAIL':'PASS'},
                {step:'run-owned cleanup',verdict:clean?'PASS':'FAIL'},
            ]})]));
        return {drained:true,executed:true,reservation,files};
    };
    const ports={
        readGithub:async()=>({id:129,run_attempt:1,repository:{full_name:repo},head_repository:{full_name:repo},event:'schedule',
            head_branch:'main',head_sha:checkoutSha,path:workflow,status:'in_progress',created_at:'2026-12-11T03:00:01Z'}),
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
        isAncestor:async()=>true,readServedSha:async()=>servedSha,
        readAuthorization:async ()=>{
            const bytes=Buffer.from(JSON.stringify({schema:'nightly-coaching-reservation/v1',runId:'129',attempt:1,orchestrationSha:checkoutSha,
                servedSha,slot:'2026-12-11T03:00:00Z',dispatch,provider:plan.provider,
                providerGrant:plan.claudeLeg?'c88c231e-9362-46c3-bb30-5715005eb71a':null,
                claudeLeg:plan.claudeLeg,requests:plan.requests,maxOwnedAccounts:1}));
            return {bytes,pinnedDigest:createHash('sha256').update(bytes).digest('hex')};
        },
        reserve:async()=>{calls.push('reserve');return true;},
        launchBrowser:launch,launchJ8:launch,
        settle:async ({reservation,files})=>({reservation,files:withSettlement(files),telemetryVerified:true}),
    };
    return {args:{env,checkoutSha,servedSha,dispatch,ports},ports,calls};
}
test('ordinary product failures with complete cleanup do not stop subsequent protected coaching dispatches',async()=>{
    const a=fixture('J3.a',{fail:true});
    const b=fixture('J3.b');
    const first=await runHostedCoaching(a.args);
    const second=await runHostedCoaching(b.args);
    assert.equal(first.stop,false);
    assert.equal(first.legs['J3.a'],'FAIL');
    assert.equal(second.legs['J3.b'],'PASS');
    assert.deepEqual(a.calls,['reserve','browser']);
    assert.deepEqual(b.calls,['reserve','browser']);
});
test('cleanup, drain, and confidentiality failures stop; no grant performs no operation',async()=>{
    const a=fixture('J3.a',{clean:false});
    assert.equal((await runHostedCoaching(a.args)).stop,true);
    const b=fixture('J3.a',{untrusted:true});
    assert.equal((await runHostedCoaching(b.args)).reason,'coaching-content-free-receipt-unproven');
    const c=fixture('J8');
    c.ports.launchBrowser=async()=>{throw Error('wrong route');};
    c.ports.launchJ8=async()=>{c.calls.push('j8-parent');throw Error('browser process did not drain');};
    assert.equal((await runHostedCoaching(c.args)).stop,true);
    assert.deepEqual(c.calls,['reserve','j8-parent']);
    const d=fixture('J3.a');
    d.ports.readAuthorization=async()=>null;
    assert.equal((await runHostedCoaching(d.args)).admitted,false);
    assert.deepEqual(d.calls,[]);
    assert.equal((await runHostedCoaching()).reason,'coaching-hosted-ports-not-installed');
});

test('without independent telemetry a clean dispatch is held, not promoted to pass', async()=>{
    const x=fixture('J3.b');
    x.ports.settle=async ({reservation,files})=>({reservation,files,telemetryVerified:false});
    const v=await runHostedCoaching(x.args);
    assert.equal(v.stop,false);
    assert.equal(v.legs['J3.b'],'HOLD');
    assert.equal(v.reason,'independent-telemetry-readback-not-proven');
});

test('#10: the collector carries the J8 runner\'s fixed reason labels into the disposition, closed set only',async()=>{
    const {J8_SUITE}=require('../j8-receipt-mapping.cjs');
    const {J8_RUNNER_LOG}=require('../artifact-files.cjs');
    const run=async summary=>{
        const x=fixture('J8');
        x.ports.launchJ8=async ({reservation})=>({drained:true,executed:true,reservation,files:new Map([
            [J8_SUITE+'.receipt.json',JSON.stringify({suite:J8_SUITE,release:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'}]})],
            [J8_RUNNER_LOG,'J8_RUNNER_RESULT '+JSON.stringify(summary)+'\n']])});
        return runHostedCoaching(x.args);
    };
    const base={exitCode:1,cleanup:'complete',createJournal:'resolved',stepDeadline:'clear'};
    const r=await run({...base,legs:{'J8.a':'FAIL','J8.b':'HOLD','J8.c':'PASS'},
        reasons:{'J8.a':['receipt-step-failed'],'J8.b':['readback-not-final-submit','readback-budget-cut-off'],'J8.c':[]}});
    assert.deepEqual(r.legReasons,{'J8.a':['receipt-step-failed'],'J8.b':['readback-budget-cut-off','readback-not-final-submit']});
    assert.deepEqual(r.legs,{'J8.a':'FAIL','J8.b':'HOLD','J8.c':'PASS'});
    // Unknown labels and free text are dropped; a PASS leg carries none; no labels means no field at all.
    const odd=await run({...base,legs:{'J8.a':'HOLD','J8.b':'PASS','J8.c':'HOLD'},
        reasons:{'J8.a':['free text a@b.example'],'J8.b':['readback-missing'],'J8.c':['not-a-label']}});
    assert.equal(odd.legReasons,undefined);
    assert.ok(!JSON.stringify(odd).includes('example'));
});

// G8 (NOT-RUN-GATES.md): only a refusal strictly before reserve() carries the pre-launch marker. A refused or ambiguous
// reservation and everything after it never does, so next_safe stays false there.
test('G8: refusals before reservation are marked pre-launch; reservation and later refusals never are',async()=>{
    const early=[
        f=>{f.ports.readAuthorization=async()=>null;},
        f=>{f.ports.discoverServed=async()=>({allowed:true,state:'SERVED',releaseSha:checkoutSha});},
        f=>{f.ports.isAncestor=async()=>false;},
        f=>{f.ports.readServedSha=async()=>checkoutSha;},
        f=>{f.ports.discoverServed=async()=>{throw Error('unreadable');};},
    ];
    for(const edit of early){
        const f=fixture('J3.a');
        edit(f);
        const r=await runHostedCoaching(f.args);
        assert.deepEqual([r.admitted,r.executed,r.refusedBeforeLaunch],[false,false,true],String(edit));
        assert.deepEqual(f.calls,[]);
    }
    const late=[
        f=>{f.ports.reserve=async()=>{f.calls.push('reserve');return false;};},
        f=>{f.ports.reserve=async()=>{f.calls.push('reserve');throw Error('ambiguous');};},
        f=>{f.ports.launchBrowser=async()=>{f.calls.push('browser');return {drained:false};};},
        f=>{f.ports.launchBrowser=async()=>{f.calls.push('browser');throw Error('crash');};},
    ];
    for(const edit of late){
        const f=fixture('J3.a');
        edit(f);
        const r=await runHostedCoaching(f.args);
        assert.notEqual(r.refusedBeforeLaunch,true,String(edit));
        assert.ok(f.calls.includes('reserve'));
    }
    const ok=await runHostedCoaching(fixture('J3.a').args);
    assert.equal(ok.refusedBeforeLaunch,undefined);
});

// G9: J1's dispatch with J1.d's receipt missing (J1.a stopped before J1.d's step) and J1.a's cleanup proven: no stop, so J1's
// next_safe is true and the other legs run; J1.d is named not reached so the report can read the run INVALID for it.
test('G10 (was G9): J1\'s dispatch no longer carries J1.d, so J1.a stopping first can never leave J1.d unreached here',async()=>{
    // J1.d runs on its own account in its own job (dispatch J1.d). J1's dispatch scores J1.a and J1.b from its one receipt.
    const f=fixture('J1');
    const r=await runHostedCoaching(f.args);
    assert.equal(r.stop,false,r.reason);
    assert.deepEqual(Object.keys(r.legs).sort(),['J1.a','J1.b']);
    assert.equal(r.notReached,undefined);
    // J1's own receipt missing: nothing proves its account deletion, so the dispatch still stops.
    const g=fixture('J1');
    const launchG=g.ports.launchBrowser;
    g.ports.launchBrowser=async input=>{
        const x=await launchG(input);
        x.files.delete('open-mic-first-session.receipt.json');
        return x;
    };
    assert.equal((await runHostedCoaching(g.args)).stop,true);
});
// Codex P2 on #2312, carried to G10: through the real browser port (makeCoachingBrowserPort → executeRunOwnedBrowser), not an
// injected receipt map. J1's dispatch now has one receipt, J1.a's, which proves J1.a and J1.b; J1.d runs in its own dispatch.
test('G10 through the real browser port: J1\'s one receipt reaches the scorer; no receipt, or a stray J1.d receipt, stops it',async t=>{
    const fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path');
    const {makeCoachingBrowserPort}=require('../hosted-coaching-browser.cjs');
    const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'coaching-entry-port-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const cwd=await fs.mkdtemp(path.join(dir,'checkout-'));
    const occurrence={repo,workflow,name:'schedule',ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',
        slot:'2026-12-11T03:00:00Z',sha:checkoutSha};
    const run=async written=>{
        const f=fixture('J1');
        f.ports.launchBrowser=makeCoachingBrowserPort({cwd,occurrence,readServedSha:async()=>servedSha,verifyGrant:async()=>true,
            clock:()=>1760000000000,jobEnv:{PATH:'/usr/bin',RUNNER_TEMP:dir,SUPABASE_URL:'https://'+readbackContract.host,
                SUPABASE_SERVICE_ROLE_KEY:'not-real',LIVE_TEST_EMAIL_DOMAIN:'fixture.invalid'},
            launch:async()=>{
                const out=path.join(cwd,'test-results','rwt');
                await fs.rm(out,{recursive:true,force:true});
                await fs.mkdir(out,{recursive:true});
                for(const suite of written)await fs.writeFile(path.join(out,suite+'.receipt.json'),JSON.stringify({suite,
                    release:servedSha,testStatus:'failed',rows:[{step:'receipt content-free',verdict:'PASS'},
                        {step:'product assertion',leg:'J1.a',verdict:'FAIL'},{step:'run-owned cleanup',verdict:'PASS'}]}));
                return {code:1,drained:true};
            }});
        return runHostedCoaching(f.args);
    };
    const r=await run(['open-mic-first-session']);
    assert.equal(r.stop,false,r.reason);
    assert.deepEqual(Object.keys(r.legs).sort(),['J1.a','J1.b']);
    assert.equal(r.notReached,undefined);
    assert.equal(r.legs['J1.a'],'FAIL'); // scored from J1.a's own receipt, which the port hands on
    // Negatives: no receipt at all proves no account deletion; a receipt outside the dispatch (J1.d's, now its own dispatch)
    // is refused at the browser boundary. Both stop.
    assert.equal((await run([])).stop,true);
    assert.equal((await run(['open-mic-first-session','returning-signout-j1d'])).stop,true);
});

test('J3.a and J3.b publish their advice only as digests from the one recorded row; anything else publishes nothing',async()=>{
    const run=async(dispatch,rows)=>{
        const x=fixture(dispatch),launch=x.ports.launchBrowser;
        x.ports.launchBrowser=async input=>{
            const out=await launch(input);
            for(const [name,raw] of out.files){const r=JSON.parse(raw);r.rows.push(...rows);out.files.set(name,JSON.stringify(r));}
            return out;
        };
        return runHostedCoaching(x.args);
    };
    const words='0123abcd'.repeat(8),asked='89abcdef'.repeat(8);
    const row=(pairDigest,verdict='PASS',promptSha256=asked)=>({step:'Focus coaching invents no name or number',verdict,evidence:{pairDigest,promptSha256}});
    for(const id of ['J3.a','J3.b'])assert.deepEqual((await run(id,[row(words)])).coachingPair,{pairDigest:words,promptSha256:asked});
    for(const rows of [[],[row(words),row(words)],[row('pause after each point')],[row(null)],[row(words+',pause')],[row(words,'PASS',null)],[row(words,'PASS','the prompt')]])
        assert.equal(Object.hasOwn(await run('J3.a',rows),'coachingPair'),false,JSON.stringify(rows));
    assert.equal(Object.hasOwn(await run('J1',[row(words)]),'coachingPair'),false);
    assert.equal((await run('J3.a',[row(words,'FAIL')])).legs['J3.a'],'FAIL','an invented detail fails the leg');
});
