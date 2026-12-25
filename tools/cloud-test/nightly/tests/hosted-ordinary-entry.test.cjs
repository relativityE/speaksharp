"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {runHostedOrdinary} = require('../hosted-ordinary-entry.cjs');
const {readbackContract} = require('../../harness/draft-adapters/durable-save-oracle.cjs');
const {DISPATCHES} = require('../regression-sequence.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const sha = 'a'.repeat(40);
const servedSha = 'b'.repeat(40);
const domain = 'nightly.example.test';
const hostedEnv = {
    GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:REPO, GITHUB_WORKFLOW_REF:`${REPO}/${WORKFLOW}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule', GITHUB_REF:'refs/heads/main', GITHUB_REF_PROTECTED:'true',
    GITHUB_RUN_ATTEMPT:'1', GITHUB_RUN_ID:'501', GITHUB_SHA:sha, PATH:'/usr/bin', LIVE_TEST_EMAIL_DOMAIN:domain,
    SUPABASE_URL:'https://'+readbackContract.host, SUPABASE_SERVICE_ROLE_KEY:'fixture-key-not-a-secret',
};
const { requiredRows } = require('./settled-files.cjs');
async function fixture(t,id,cleanup='PASS') {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'hosted-browser-entry-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true}));
    const [suite] = Object.keys(DISPATCHES.find(d=>d.id===id).suites);
    const calls=[];
    return {calls, input:{env:hostedEnv,cwd,checkoutSha:sha,servedSha,dispatchId:id,ports:{
        readGithub: async request=>{
            assert.equal(request,'/repos/relativityE/speaksharp/actions/runs/501/attempts/1');
            return {id:501,run_attempt:1,repository:{full_name:REPO},head_repository:{full_name:REPO},event:'schedule',
                head_branch:'main',head_sha:sha,path:WORKFLOW,status:'in_progress',created_at:'2026-12-10T03:07:00Z'};
        },
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
        isAncestor:async (release,checkout)=>release===servedSha&&checkout===sha,
        readServedSha:async()=>servedSha,
        readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
        reserve:async identity=>{calls.push('reserve '+identity.dispatchId);return true;},
        launch:async ({cwd})=>{
            calls.push('browser '+id);
            const dir = path.join(cwd,'test-results','rwt');
            await fs.mkdir(dir,{recursive:true});
            const failed = id==='J5.b';
            await fs.writeFile(path.join(dir,suite+'.receipt.json'),JSON.stringify({suite,release:servedSha,meta:{},
                testStatus:failed?'failed':'passed',rows:[
                    {step:'receipt content-free',verdict:'PASS'},
                    {step:'product assertion',verdict:failed?'FAIL':'PASS'},...requiredRows(suite,['receipt content-free','run-owned cleanup']),
                    {step:'run-owned cleanup',verdict:cleanup},
                ]}));
            return {code:failed?1:0,drained:true};
        },
        settle:async args=>{calls.push('settle '+args.identity.dispatchId);return args;},
    }}};
}

test('hosted boundary composes admission, exact launch and cleanup-aware scoring; ordinary failure preserves next leg',async t=>{
    const b=await fixture(t,'J5.b');
    const c=await fixture(t,'J5.c');
    const before=await runHostedOrdinary(b.input);
    const after=await runHostedOrdinary(c.input);
    assert.equal(before.legs['J5.b'].outcome,'FAIL');
    assert.equal(before.stop,null);
    assert.equal(after.legs['J5.c'].outcome,'PASS');
    assert.equal(before.identity.runId,after.identity.runId);
    assert.deepEqual(b.calls,['reserve J5.b','browser J5.b','settle J5.b']);
});
test('missing installed ports or mismatched source never launches, and unproven cleanup still stops',async t=>{
    const none=await runHostedOrdinary();
    assert.equal(none.reason,'hosted-nightly-ports-not-installed');
    const b=await fixture(t,'J5.b','FAIL');
    const no=await runHostedOrdinary({...b.input,ports:{...b.input.ports,isAncestor:async()=>false}});
    assert.equal(no.reason,'hosted-served-release-unverified');
    assert.deepEqual(b.calls,[]);
    const failed=await runHostedOrdinary(b.input);
    assert.equal(failed.legs['J5.b'].outcome,'FAIL');
    assert.match(failed.stop,/cleanup not proven/);
});

// Sam, 15 Dec: hosted J7.b/c need the take-witness port before any launch; a missing or unusable port launches nothing.
test('hosted J7.b/c: no usable take-witness port means no reservation and no browser launch; other legs are unchanged',async t=>{
    for (const id of ['J7.b','J7.c']) {
        const f=await fixture(t,id);
        const r=await runHostedOrdinary(f.input);
        assert.equal(r.reason,'hosted-take-witness-port-missing',id);
        assert.equal(r.admitted,false,id);
        assert.deepEqual(f.calls,[],id);
        const bad=await fixture(t,id);
        const unusable=await runHostedOrdinary({...bad.input,ports:{...bad.input.ports,takeWitness:{stamp:'x',dir:'relative',admin:null,pause:null}}});
        assert.notEqual(unusable.executed,true,id);
        assert.ok(!bad.calls.some(c=>c.startsWith('browser ')),`${id}: ${bad.calls}`);
    }
    // Control: a leg outside the blocked phase still launches without the port.
    const j5=await fixture(t,'J5.c');
    assert.equal((await runHostedOrdinary(j5.input)).legs['J5.c'].outcome,'PASS');
    assert.deepEqual(j5.calls,['reserve J5.c','browser J5.c','settle J5.c']);
});

test('PO 2026-12-22 (evidence only): the settle port\'s closed refusal labels ride beside telemetryVerified:false, and nothing else moves',async t=>{
    const run=async settled=>{
        const f=await fixture(t,'J5.c');
        f.input.ports.settle=async args=>({...args,...settled});
        return runHostedOrdinary(f.input);
    };
    const bare=await run({telemetryVerified:false});
    const labelled=await run({telemetryVerified:false,telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing'});
    assert.deepEqual([labelled.telemetryRefusal,labelled.telemetryReadbackCause],['readback-not-qualified','readback-events-missing']);
    const {telemetryRefusal:_r,telemetryReadbackCause:_c,...rest}=labelled;
    assert.deepEqual(rest,bare);
    // Run 51690450753: the held stage and family codes ride with the cause, re-checked; free text never does.
    const codes=['stage:retry_full_save_receipt:missing-family','family:model_attribution_receipt'];
    const coded=await run({telemetryVerified:false,telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing',telemetryReadbackCodes:codes});
    assert.deepEqual(coded.telemetryReadbackCodes,codes);
    const {telemetryReadbackCodes:_k,...same}=coded;
    assert.deepEqual(same,labelled);
    assert.equal('telemetryReadbackCodes' in await run({telemetryVerified:false,telemetryRefusal:'readback-not-qualified',
        telemetryReadbackCause:'readback-events-missing',telemetryReadbackCodes:['free text']}),false);
    // Unlisted values, a cause beside another refusal, or any label beside a verified readback are never carried.
    for(const settled of [{telemetryVerified:false,telemetryRefusal:'free text'},{telemetryVerified:false,telemetryRefusal:'binding-empty',telemetryReadbackCause:'readback-events-missing'},
        {telemetryVerified:true,telemetryRefusal:'binding-empty'}]){
        const r=await run(settled);
        assert.equal('telemetryReadbackCause' in r,false,JSON.stringify(settled));
        if(settled.telemetryRefusal!=='binding-empty'||settled.telemetryVerified)assert.equal('telemetryRefusal' in r,false,JSON.stringify(settled));
    }
});

// Review, 25 Dec (run 51690450753): the entry kept J4.a's refusal labels and the publisher dropped them before upload, so the
// collector saw none. Entry -> publisher -> collector, on the real modules; no verdict, query or score moves.
test('J4.a: the readback refusal labels survive entry, publisher and collector; junk, verified and not-declared publish none',async t=>{
    const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
    const {collectHostedBrowserDispositions}=require('../collect-hosted-browser-dispositions.cjs');
    const through=async settled=>{
        const f=await fixture(t,'J4.a');
        f.input.ports.settle=async args=>({...args,...settled});
        const entry=await runHostedOrdinary(f.input);
        const published=publishOrdinary(entry,'J4.a');
        const artifacts=new Map([[`nightly-disposition-J4.a-${entry.identity.runId}-1`,Buffer.from(JSON.stringify(published))]]);
        const row=collectHostedBrowserDispositions({runId:entry.identity.runId,attempt:1,orchestrationSha:entry.identity.orchestrationSha,
            servedSha:entry.identity.servedSha,artifacts}).rows.find(r=>r.id==='J4.a');
        return {published,row};
    };
    const codes=['stage:retry_full_save_receipt:missing-family','family:model_attribution_receipt'];
    const labelled=await through({telemetryVerified:false,telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing',telemetryReadbackCodes:codes});
    assert.deepEqual([labelled.published.telemetryRefusal,labelled.published.telemetryReadbackCause,labelled.published.telemetryReadbackCodes],
        ['readback-not-qualified','readback-events-missing',codes]);
    assert.equal(labelled.row.executed,true);
    assert.deepEqual([labelled.row.telemetryRefusal,labelled.row.telemetryReadbackCause,labelled.row.telemetryReadbackCodes],
        ['readback-not-qualified','readback-events-missing',codes]);
    const bare=await through({telemetryVerified:false});
    const strip=({telemetryRefusal:_a,telemetryReadbackCause:_b,telemetryReadbackCodes:_c,...rest})=>rest;
    assert.deepEqual(strip(labelled.published),bare.published,'nothing else in the upload moves');
    assert.deepEqual(strip(labelled.row),bare.row,'nothing else in the collected row moves');
    assert.equal(labelled.row.outcome,bare.row.outcome);
    const other=await through({telemetryVerified:false,telemetryRefusal:'binding-missing'});
    assert.equal(other.row.telemetryRefusal,'binding-missing');
    assert.equal('telemetryReadbackCause' in other.published,false);
    for(const [label,settled] of [
        ['junk refusal',{telemetryVerified:false,telemetryRefusal:'free text u-123'}],
        ['junk cause',{telemetryVerified:false,telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'free text'}],
        ['a cause beside another refusal',{telemetryVerified:false,telemetryRefusal:'binding-empty',telemetryReadbackCause:'readback-events-missing'}],
        ['verified',{telemetryVerified:true,telemetryRefusal:'binding-empty'}],
        ['not-declared',{telemetryVerified:false,telemetry:'not-declared',telemetryRefusal:'binding-empty'}],
    ]){
        const {published,row}=await through(settled);
        if(label==='junk cause'||label==='a cause beside another refusal'){
            assert.equal('telemetryReadbackCause' in published,false,label);
            assert.equal('telemetryReadbackCause' in row,false,label);
            continue;
        }
        for(const k of ['telemetryRefusal','telemetryReadbackCause','telemetryReadbackCodes']){
            assert.equal(k in published,false,`${label}: ${k}`);
            assert.equal(k in row,false,`${label}: ${k}`);
        }
    }
});
