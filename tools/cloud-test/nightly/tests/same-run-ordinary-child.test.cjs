"use strict";
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runSameRunOrdinaryChild, inspectTestSource } = require('../same-run-ordinary-child.cjs');
const { DISPATCHES, grepFor } = require('../regression-sequence.cjs');
const file = require.resolve('../same-run-ordinary-child.cjs');
const dig = bytes => createHash('sha256').update(bytes).digest('hex');

const { requiredRows } = require('./settled-files.cjs');
async function useFixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'same-run-compatibility-'));
    t.after(()=>fs.rmSync(cwd,{force:true,recursive:true}));
    const git = (...a) => execFileSync('git',a,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    git('init');
    fs.writeFileSync(path.join(cwd,'contract.txt'),'first test source\n');
    git('add','contract.txt');
    git('-c','user.name=Sam','-c','user.email=sam@local.invalid','commit','-m','fixture deployed');
    const servedSha = git('rev-parse','HEAD');
    fs.writeFileSync(path.join(cwd,'contract.txt'),'reviewed test source\n');
    git('add','contract.txt');
    git('-c','user.name=Sam','-c','user.email=sam@local.invalid','commit','-m','fixture orchestration source');
    const sourceSha = git('rev-parse','HEAD');
    let serving = servedSha;
    let cleanup = true;
    let rawRelease = servedSha;
    const calls = [];
    const server = http.createServer((req,res)=>{
        calls.push({path:req.url, auth:req.headers.authorization});
        res.setHeader('Content-Type','application/json');
        if(req.url==='/served') return res.end(JSON.stringify({allowed:true,state:'SERVED',releaseSha:serving}));
        const d = DISPATCHES.find(d=>`/artifact/${d.id}`===req.url);
        if (!d) {res.statusCode=404;return res.end('{}');}
        const [suite] = Object.keys(d.suites);
        return res.end(JSON.stringify({[`${suite}.receipt.json`]:JSON.stringify({suite,release:rawRelease,meta:{},testStatus:'passed',
            rows:[{step:'run-owned cleanup',verdict:cleanup?'PASS':'FAIL',detail:'fixture cleanup'},
                {step:'bounded product step',verdict:d.id==='J5.b'?'FAIL':'PASS',detail:'fixture result'},...requiredRows(suite,['run-owned cleanup'])]})}));
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const get = async route => (await fetch(`http://127.0.0.1:${server.address().port}${route}`)).json();
    const verified = inspectTestSource({cwd,servedSha,sourceSha});
    function options(dispatchId = 'J5.b') {
        const d = DISPATCHES.find(x=>x.id===dispatchId);
        const identity = { repo:'relativityE/speaksharp',parent:'.github/workflows/nightly-node.yml',child:'.github/workflows/nightly-ordinary-journey.yml',
            event:'schedule',ref:'refs/heads/main',protected:true,attempt:1,runId:126,servedSha,sourceSha,occurrenceDigest:'c'.repeat(64),dispatchId };
        const spec = {spec:d.spec,grep:grepFor(d),consent:d.consent,parentRunner:d.parentRunner??null};
        const reviewedBytes = Buffer.from(JSON.stringify({schema:'nightly-test-source-compatibility/v1',source:verified,dispatchId,spec}));
        return { identity, reviewedBytes, reviewedDigest:dig(reviewedBytes), ports:{
            kind:'disposable-http', discoverServed:()=>get('/served'), readServedSha:async()=>(await get('/served')).releaseSha,
            readSourcePair:identity=>inspectTestSource({cwd,...identity}),
            readAdmission:async(context,reviewedDigest)=>({context,reviewedDigest,boundary:'disposable-http',provider:'no-provider',coachingRequestsMax:0,writes:'run-owned-only'}),
            executeReviewed:async({context, command})=>{
                assert.equal(command[0],'pnpm');
                assert.equal(command[4],d.spec);
                const files = new Map(Object.entries(await get(`/artifact/${d.id}`)));
                return {context,files};
            },
        } };
    }
    return { options, calls, verified, stale:()=>serving=sourceSha, mixed:()=>rawRelease=sourceSha, unclean:()=>cleanup=false };
}
test('pins actual checkout and serves via a no-auth HTTP fixture; failed child does not taint its same-run successor', async t => {
    const f = await useFixture(t);
    const b = await runSameRunOrdinaryChild(f.options('J5.b'));
    const c = await runSameRunOrdinaryChild(f.options('J5.c'));
    assert.equal(b.executed,true);
    assert.equal(b.legs['J5.b'].outcome,'FAIL');
    assert.equal(c.executed,true);
    assert.equal(c.legs['J5.c'].outcome,'PASS');
    assert.equal(b.identity.runId,c.identity.runId);
    assert.notEqual(f.verified.servedSha,f.verified.sourceSha);
    assert.ok(f.calls.every(c=>c.auth===undefined));
});
test('a mismatched pair/grant/attempt blocks before any test; stale and mixed receipts still HOLD', async t => {
    const f = await useFixture(t);
    for (const mutate of [
        o=>o.identity.attempt=2,
        o=>o.ports.readSourcePair=async()=>({...f.verified,gitDiffSha256:'d'.repeat(64)}),
        o=>o.ports.readAdmission=async()=>null,
        o=> { const reviewed=o.ports.readAdmission; o.ports.readAdmission=async(...a)=>({...await reviewed(...a),coachingRequestsMax:1}); },
    ]) {
        const o=f.options(); mutate(o);
        assert.equal((await runSameRunOrdinaryChild(o)).admitted,false);
    }
    assert.ok(!f.calls.some(c=>c.path.startsWith('/artifact')));
    f.unclean();
    assert.match((await runSameRunOrdinaryChild(f.options())).stopped,/cleanup/);
    f.mixed();
    assert.match((await runSameRunOrdinaryChild(f.options())).stopped,/release drift/);
    f.stale();
    assert.equal((await runSameRunOrdinaryChild(f.options())).reason,'same-run-serving-lineage-unverified');
});
test('default CLI refuses and the child requires full-once admission with no direct trigger or write token', () => {
    assert.throws(()=>execFileSync(process.execPath,[file,'--run'],{encoding:'utf8'}), e=>
        e.status===78&&JSON.parse(e.stdout).reason==='same-run-runtime-not-installed');
    const home=path.resolve(__dirname,'../../../../.github/workflows');
    const y=fs.readFileSync(path.join(home,'nightly-ordinary-journey.yml'),'utf8');
    const p=fs.readFileSync(path.join(home,'nightly-node.yml'),'utf8');
    assert.match(y,/^on:\n  workflow_call:/m);
    assert.match(y,/^permissions:\n  contents: read$/m);
    const sequence=['ordinary-j4-a','ordinary-j4-b','ordinary-j5-a','ordinary-j5-b','ordinary-j5-c',
        'ordinary-j6','ordinary-j7-a','ordinary-j7-b','ordinary-j7-c'];
    const calls=[...p.matchAll(/^  (ordinary-[\w-]+):\n    needs: \[([\w, -]+)\]\n    if: \$\{\{ ([^\n]+) \}\}/gm)];
    assert.deepEqual(calls.map(m=>m[1]),sequence);
    // Each leg starts only after every earlier SELECTED job's shared next_safe proof, and only when the issuer's reviewed
    // plan selects it (nightly-job-gates.cjs; nightly-continuation-graph.test.cjs). The issuer sets run_mode only after
    // admission (manual full-once or the enabled schedule).
    const {needsFor,gateFor}=require('../nightly-job-gates.cjs');
    assert.deepEqual(calls.map(m=>m[2]),sequence.map(job=>needsFor(job).join(', ')));
    assert.deepEqual(calls.map(m=>m[3]),sequence.map(gateFor));
    // Layout A (PO 12-22): the ordinary lane starts after J1.e; J6 is out of the lane, at the end of the coaching lane (PO 12-25).
    const previous={'ordinary-j4-a':'trial-j1-e','ordinary-j4-b':'ordinary-j4-a','ordinary-j5-a':'ordinary-j4-b',
        'ordinary-j5-b':'ordinary-j5-a','ordinary-j5-c':'ordinary-j5-b','ordinary-j6':'coaching-j8',
        'ordinary-j7-a':'ordinary-j5-c','ordinary-j7-b':'ordinary-j7-a','ordinary-j7-c':'ordinary-j7-b'};
    // PO 12-25: the order stays (needs), but no ordinary leg waits on another leg's proof: each owns its own account.
    for(const job of sequence){
        assert.ok(needsFor(job).includes(previous[job]),job);
        assert.doesNotMatch(gateFor(job),/needs\.(?!reviewed-browser-issuer\.)[\w-]+\.outputs\./,job);
    }
    assert.match(p,/^        default: preflight$/m);
    // The only schedule is the daily 03:00 UTC cron, and the issuer admits it only when NIGHTLY_SCHEDULE_RUN is enabled.
    assert.deepEqual([...p.matchAll(/^\s*- cron: '([^']+)'$/gm)].map(m => m[1]), ['0 3 * * *']);
    assert.match(p, /^  reviewed-browser-issuer:\n(?:    #[^\n]*\n)*    if: \$\{\{ \(inputs\.mode == 'full-once' \|\| \(github\.event_name == 'schedule' && vars\.NIGHTLY_SCHEDULE_RUN == 'enabled'\)\) && /m);
    assert.match(y,/vars\.NIGHTLY_RUN_OWNED_BROWSER == 'enabled'/);
    assert.match(y,/environment: trusted-main-credentials/);
    assert.match(y,/hosted-ordinary-cli\.cjs/);
    assert.match(y,/path: \$\{\{ runner\.temp \}\}\/nightly-disposition\.json/);
    assert.doesNotMatch(y,/\b(actions|contents): write|workflow_dispatch:|schedule:|cron:/);
    const [head,coaching]=y.split('\n  coaching:');
    // The workflow_call header declares every secret any caller may pass (the coaching grants included); the
    // ordinary job's own body must still never read a provider or billing secret.
    const ordinary=head.slice(head.indexOf('\n  ordinary:'));
    assert.ok(ordinary.startsWith('\n  ordinary:'));
    assert.doesNotMatch(ordinary,/CLAUDE|GEMINI|STRIPE/);
    assert.match(coaching,/hosted-j8-cli[.]cjs --preflight/);
    assert.ok(coaching.indexOf('--preflight')<coaching.indexOf('SUPABASE_SERVICE_ROLE_KEY:'));
});
