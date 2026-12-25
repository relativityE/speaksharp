"use strict";
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { ALL_LEGS } = require('../journey-plan.cjs');
const { runFixtureCarrier } = require('../schedule-fixture-carrier.cjs');
const { billingFixture } = require('./billing-sandbox-fixture.cjs');
const { deletionFixture } = require('./deletion-sandbox-fixture.cjs');
const { disposable } = require('./trial-crossing-fixture.cjs');
const sha = 'a'.repeat(40);
const slot = '2026-12-11T03:00:00Z';
const required = ALL_LEGS.map(l => l.id).filter(id => id !== 'J9.b');
const sandbox = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
const special = new Set(['J1.e', ...sandbox]);
function setup({ mismatch, noBilling, failure } = {}) {
    const calls = [];
    const issued = [];
    let claims = 0;
    const port = data => async (context, leg) => {
        calls.push(leg);
        issued.push(context);
        const use = leg === mismatch ? { ...context, slot: '2026-12-10T03:00:00Z' } : context;
        return { context: use, data: await data(leg) };
    };
    const fixture = {
        kind: 'in-process-disposable', trial: port(() => disposable().args), deletion: port(() => deletionFixture()),
        billing: noBilling ? null : port(leg => billingFixture(leg, failure === leg ? { failureStage: 'hosted_checkout' } : {})),
        regular: Object.fromEntries(required.filter(id => !special.has(id)).map(id => [id,
            port(() => ({ outcome: id === 'J5.b' ? 'FAIL' : 'PASS', reason: id === 'J5.b' ? 'synthetic-record-failed' : 'synthetic-record-passed',
                cleanupVerified: true, assertions: [{ id: 'fixture-step', outcome: id === 'J5.b' ? 'FAIL' : 'PASS', reason: 'fixture-observation' }] }))])),
    };
    const policyBytes = Buffer.from(JSON.stringify({ mode: 'offline-disposable-contract', slot, sha,
        adapters: required.map(id => ({ id, mode: sandbox.has(id) ? 'stripe-test-mode-sandbox' : 'disposable-fixture' })) }));
    return { calls, issued, claims: () => claims, args: { fixture, event: { name: 'schedule', ref: 'refs/heads/main', attempt: 1, slot, sha },
        policyBytes, pinnedPolicyDigest: createHash('sha256').update(policyBytes).digest('hex'),
        viewRelease: async () => ({ served: sha, main: sha }), claimOccurrence: async () => ++claims === 1 } };
}
test('one carrier invokes the real trial, deletion and billing scorers in a same-identity nine-row fail-through replay', async () => {
    const f = setup();
    const r = await runFixtureCarrier(f.args);
    assert.equal(r.proofScope, 'offline-disposable-contract');
    assert.equal(r.completed, required.length);
    assert.equal(r.journeys.length, 9);
    assert.equal(r.stop, null);
    const rows = Object.fromEntries(r.journeys.flatMap(j => j.subtests).map(s => [s.id, s]));
    assert.equal(rows['J5.b'].outcome, 'FAIL');
    assert.equal(rows['J5.c'].outcome, 'PASS');
    assert.equal(rows['J9.a'].outcome, 'PASS');
    assert.equal(rows['J9.b'].outcome, 'NOT RUN');
    assert.equal(rows['J1.e'].assertions.length, 3);
    assert.equal(rows.J2.assertions.length, 15);
    assert.equal(rows['J9.a'].assertions.length, 13);
    assert.equal(f.calls.filter(s => s === 'J1.f+J7.d').length, 1);
    assert.ok(f.issued.every(context => context === f.issued[0] && context.releaseSha === sha && context.slot === slot));
});
test('cross-occurrence receipt on a real adapter holds and no subsequent port is used', async () => {
    const f = setup({ mismatch: 'J2' });
    const r = await runFixtureCarrier(f.args);
    assert.equal(r.stop, 'adapter-evidence-unverified');
    assert.equal(r.journeys[1].subtests[0].outcome, 'HOLD');
    assert.equal(r.journeys[2].subtests[0].outcome, 'NOT RUN');
    assert.equal(f.calls.at(-1), 'J2');
});
test('no TEST adapter means no occurrence claim and zero side effects', async () => {
    const f = setup({ noBilling: true });
    assert.deepEqual(await runFixtureCarrier(f.args), {admitted:false,reason:'required-adapter-missing-or-unapproved'});
    assert.deepEqual(f.calls, []);
    assert.equal(f.claims(), 0);
});
test('explicit sandbox product failure with verified teardown does not abort later journeys', async () => {
    const f = setup({ failure: 'J2' });
    const r = await runFixtureCarrier(f.args);
    assert.equal(r.journeys[1].subtests[0].outcome, 'FAIL');
    assert.equal(r.journeys[1].subtests[0].assertions.find(a => a.id === 'hosted_checkout').outcome, 'FAIL');
    assert.equal(r.journeys[1].subtests[0].assertions.find(a => a.id === 'first_invoice').outcome, 'NOT RUN');
    assert.equal(r.journeys[8].subtests[0].outcome, 'PASS');
    assert.equal(r.completed, required.length);
    assert.equal(r.stop, null);
});

const { DISPATCHES } = require('../regression-sequence.cjs');
const { wiringManifest } = require('../schedule-ordinary-bridge.cjs');
const { withSettlement, requiredRows } = require('./settled-files.cjs');
const { UNFINALIZED_SUITES } = require('../artifact-files.cjs');
function ordinaryFiles(dispatchId) {
    const readbacks = new Set(['open-mic-first-session', 'focus-points-session', 'focus-points-partial']);
        const d = DISPATCHES.find(item => item.id === dispatchId);
        const files = new Map();
        for (const suite of Object.keys(d.suites)) {
            const rows = [{ step:'run-owned cleanup',verdict:'PASS',detail:'synthetic cleanup' },
                { step:'product step',verdict: dispatchId==='J5.b'?'FAIL':'PASS',detail:'synthetic product observation' }];
            // G10: J1.c and J1.d get no settlement, so their own receipts carry their whole required-row contract.
            if (UNFINALIZED_SUITES.includes(suite)) rows.splice(1, 1, ...requiredRows(suite, ['run-owned cleanup']).map(r => r.step === 'short-stop-no-save'
                ? { ...r, evidence:{leg:'J1.c',stopPressedWhileRecording:true} } : r));
            if (d.parentRunner) {
                rows.push(...['J8.a', 'J8.b', 'J8.c'].map(leg => ({ step:`${leg}: observed`,verdict:'PASS',detail:'synthetic' })));
                files.set('j8-runner.result.log', `J8_RUNNER_RESULT ${JSON.stringify({ exitCode:0,
                    legs:{'J8.a':'PASS','J8.b':'PASS','J8.c':'PASS'},cleanup:'complete',createJournal:'resolved' })}\n`);
            }
            files.set(`${suite}.receipt.json`,JSON.stringify({ suite,release:sha,meta:{oneInstance:'STRICT_ENFORCED',samePageRecovery:'EXERCISED'},rows,
                readback:{ journeys:readbacks.has(suite)?[{journeyId:'j-1',stages:['session_during']}]:[],missingBindings:[] },testStatus:'passed' }));
            if (readbacks.has(suite)) files.set(`${suite}.readback-verdicts.json`,JSON.stringify({
                suite,release:sha,journeys:[{journeyId:'j-1',verdict:'QUALIFIED'}],missingBindings:[] }));
        }
    return withSettlement(files);
}
test('same carrier goes through existing ordinary receipt scorer and each actual exact dispatch descriptor', async () => {
    const f = setup();
    delete f.args.fixture.regular;
    const invoked = [];
    f.args.fixture.ordinaryArtifact = async (context, dispatchId) => {
        invoked.push(dispatchId);
        return { context, dispatchId, files: ordinaryFiles(dispatchId) };
    };
    const result = await runFixtureCarrier(f.args);
    assert.equal(result.stop, null, JSON.stringify(invoked));
    assert.equal(result.completed,23);
    assert.deepEqual(invoked,DISPATCHES.map(d=>d.id));
    const all = Object.fromEntries(result.journeys.flatMap(j=>j.subtests).map(s=>[s.id,s]));
    assert.equal(all['J5.b'].outcome,'FAIL');
    assert.equal(all['J5.b'].assertions[0].outcome,'FAIL');
    assert.equal(all['J9.a'].outcome,'PASS');
    assert.equal(all['J8.c'].assertions[0].outcome,'PASS');
    assert.deepEqual(all['J1.a'].assertions,[]);
    // G10: J1.c scored from its own receipt, which holds its own short Stop as one of its rows.
    assert.ok(all['J1.c'].assertions.some(a=>a.id==='short-stop-no-save' && a.outcome==='PASS'));
    assert.equal(all['J1.c'].outcome,'PASS');
    assert.equal(all['J1.d'].outcome,'PASS');
});
test('wiring manifest is nine rows, tracks all 23 required plus one explicit exclusion and identifies each missing port', () => {
    const manifest = wiringManifest();
    assert.equal(manifest.length,9);
    const rows = manifest.flatMap(j=>j.subtests);
    assert.equal(rows.filter(l=>l.scope==='ordinary').length,18);
    assert.equal(rows.filter(l=>l.scope==='special').length,5);
    assert.deepEqual(rows.filter(l=>l.scope==='excluded').map(l=>l.id),['J9.b']);
    assert.ok(rows.every(l => l.entrypoint && l.missing));
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createScheduledOrdinaryTransport } = require('../schedule-ordinary-transport.cjs');
const { WORKFLOW_PATH, REPO } = require('../regression-live-executor.cjs');
function transportFixture(t, options = {}) {
    const f = setup();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(),'nightly-scheduled-transport-'));
    t.after(() => fs.rmSync(workDir,{recursive:true,force:true}));
    const requests = [];
    const dispatched = new Map();
    const routeScope = Buffer.from(JSON.stringify({ mode:'offline-disposable-contract',repository:REPO,
        workflow:WORKFLOW_PATH,releaseSha:sha,slot,attempt:1,dispatches:DISPATCHES.map(d=>d.id),provider:'stub-only' }));
    const args = { event:f.args.event,workDir,authorization:routeScope,pinnedScopeDigest:createHash('sha256').update(routeScope).digest('hex'),
        ports: { kind:'in-process-disposable', readServed:async () => options.stale ? 'b'.repeat(40) : sha,
            finalize:async () => ({code:0}), settle:async () => ({code:0}), sleep:async () => {},
            async gh(argv) {
                requests.push(argv);
                if (argv[0] === 'api' && argv[1].endsWith('/git/ref/heads/main')) return {code:0,stdout:options.mainSha ?? sha};
                if (argv[0] === 'workflow' && argv[1] === 'run') {
                    const d = DISPATCHES[dispatched.size];
                    assert.ok(argv.includes(`diagnostic_release_sha=${sha}`));
                    assert.ok(argv.includes(`diagnostic_dast_spec=${d.spec}`));
                    const id = String(200 + dispatched.size);
                    if (options.duplicate && dispatched.size) return {code:0,stdout:`https://github.com/${REPO}/actions/runs/200`};
                    dispatched.set(id, d.id);
                    return {code:0,stdout:`https://github.com/${REPO}/actions/runs/${id}`,stderr:''};
                }
                if (argv[0] === 'api' && argv[1].includes('/actions/runs/')) {
                    const id = argv[1].split('/').at(-1);
                    assert.ok(dispatched.has(id));
                    return {code:0,stdout: JSON.stringify({id:options.foreign ? 999 : Number(id), path:WORKFLOW_PATH,
                        head_branch:'main',head_sha:options.orchestrationSha ?? sha,event:'workflow_dispatch',run_attempt:options.attempt ?? 1,status:'completed',
                        conclusion:dispatched.get(id)==='J5.b'?'failure':'success'})};
                }
                if (argv[0] === 'run' && argv[1] === 'download') {
                    const id = argv[2], dir = argv[argv.indexOf('-D')+1];
                    const d = dispatched.get(id);
                    assert.ok(d);
                    assert.equal(argv[argv.indexOf('-n')+1],d==='J8'?'rwt-j8-runner-attempt-1':'rwt-receipts-attempt-1');
                    for (const [name, bytes] of ordinaryFiles(d)) fs.writeFileSync(path.join(dir,name),bytes);
                    return {code:0,stdout:''};
                }
                throw new Error('unexpected fixture gh command');
            } } };
    return { ...f, transportArgs:args, requests, dispatched };
}
test('parent carrier exercises existing GitHub transport and exact-attempt child reads end to end offline', async t => {
    const f = transportFixture(t);
    const route = createScheduledOrdinaryTransport(f.transportArgs);
    assert.equal(route.admitted,true);
    f.args.fixture.ordinaryArtifact = route.ordinaryArtifact;
    const r = await runFixtureCarrier(f.args);
    assert.equal(r.stop,null);
    assert.equal(r.completed,23);
    assert.equal(r.journeys[4].subtests[1].outcome,'FAIL');
    assert.equal(r.journeys[4].subtests[2].outcome,'PASS');
    assert.equal(r.journeys[8].subtests[0].outcome,'PASS');
    assert.deepEqual([...f.dispatched.values()],DISPATCHES.map(d=>d.id));
    assert.equal(f.requests.filter(a=>a[0]==='run'&&a[1]==='download').length,15); // G10: J1.c and J1.d are their own dispatches
});
test('denied or cross-occurrence authorization sends no calls; stale release sends no mutation', async t => {
    const f = transportFixture(t,{stale:true});
    assert.equal(createScheduledOrdinaryTransport({...f.transportArgs,authorization:null}).admitted,false);
    assert.equal(createScheduledOrdinaryTransport({...f.transportArgs,ports:{...f.transportArgs.ports,kind:'hosted'}}).admitted,false);
    const route = createScheduledOrdinaryTransport(f.transportArgs);
    await assert.rejects(route.ordinaryArtifact({releaseSha:sha,slot:'other',attempt:1},'J1'),/occurrence mismatch/);
    assert.deepEqual(f.requests,[]);
    await assert.rejects(route.ordinaryArtifact({releaseSha:sha,slot,attempt:1},'J1'),/release mismatch/);
    assert.equal(f.dispatched.size,0);
});
test('wrong child id or attempt stops before any artifact read or following dispatch', async t => {
    for (const options of [{foreign:true},{attempt:2}]) {
        const f = transportFixture(t,options);
        f.args.fixture.ordinaryArtifact = createScheduledOrdinaryTransport(f.transportArgs).ordinaryArtifact;
        const r = await runFixtureCarrier(f.args);
        assert.equal(r.stop,'adapter-evidence-unverified');
        assert.equal(f.dispatched.size,1);
        assert.equal(f.requests.filter(a=>a[0]==='run'&&a[1]==='download').length,0);
        assert.equal(r.journeys[8].subtests[0].outcome,'NOT RUN');
    }
});

test('a reused child run id is rejected before a second download', async t => {
    const f = transportFixture(t,{duplicate:true});
    f.args.fixture.ordinaryArtifact = createScheduledOrdinaryTransport(f.transportArgs).ordinaryArtifact;
    const r = await runFixtureCarrier(f.args);
    assert.equal(r.stop,'adapter-evidence-unverified');
    assert.equal(f.requests.filter(a=>a[0]==='run'&&a[1]==='download').length,1);
    assert.equal(f.requests.filter(a=>a[0]==='workflow'&&a[1]==='run').length,2);
});

const { execFileSync } = require('node:child_process');
const { PLANNED_PARENT, runScheduledNodeParent } = require('../scheduled-node-parent.cjs');
function parentBoundary(f, edit = {}) {
    const calls = [];
    const runId = 500;
    const occurrence = { repo:REPO,workflow:PLANNED_PARENT,name:'schedule',ref:'refs/heads/main',
        refProtected:true,attempt:1,slot,sha,runId,...edit.occurrence };
    const transportBytes = Buffer.from(JSON.stringify({...JSON.parse(f.transportArgs.authorization),
        orchestrationSha: occurrence.sha }));
    const authority = { scope:'offline-disposable-contract',providerScope:'stub-only',billingScope:'stripe-test-mode-sandbox',
        requiredLegs:required, slot, sha, runId, orchestrationSha:occurrence.sha, policyBytes:f.args.policyBytes,policyDigest:f.args.pinnedPolicyDigest,
        transportBytes,transportDigest:createHash('sha256').update(transportBytes).digest('hex'), ...edit.authority };
    const boundary = { kind:'sandbox-fixture', readOccurrence:async()=>{calls.push('occurrence');return occurrence;},
        readRelease:async()=>{calls.push('release');return edit.release ?? { served:sha,main:sha };},
        discoverTrustedServed:async()=>edit.trust ?? { allowed:true,state:'SERVED',releaseSha:sha },
        readReviewedAdmission:async()=>{calls.push('review');return authority;},
        bindFixtureTransport:async()=>{calls.push('bind');return { fixture:{...f.args.fixture,...edit.fixture},
            ordinaryPorts:f.transportArgs.ports,workDir:f.transportArgs.workDir,weeklyFixtureTransport:edit.weeklyFixtureTransport };},
        claimOccurrence:async record=>{calls.push('claim');assert.deepEqual(record,{repo:REPO,workflow:PLANNED_PARENT,slot});return f.args.claimOccurrence();} };
    return {boundary,calls};
}

test('default CLI ignores flags and environment and exits visibly with zero production dispatch', () => {
    assert.throws(() => execFileSync(process.execPath,[require.resolve('../scheduled-node-parent.cjs'),'--run','--ack','NIGHTLY-J1-J9-LIVE'],
        { encoding:'utf8',env:{...process.env,GITHUB_EVENT_NAME:'schedule',NIGHTLY_ENABLED:'true'} }),
    e => e.status === 78 && JSON.parse(e.stdout).reason === 'scheduled-node-production-admission-not-installed' &&
        JSON.parse(e.stdout).dispatched === false);
});
test('one exact approved parent fixture runs all 23 leg bindings and reports an ordinary child failure', async t => {
    const f = transportFixture(t);
    const { boundary,calls } = parentBoundary(f);
    const r = await runScheduledNodeParent(boundary);
    assert.equal(r.runId,500);
    assert.equal(r.proofScope,'offline-disposable-contract');
    assert.equal(r.completed,23);
    assert.equal(r.journeys.length,9);
    assert.equal(r.journeys[4].subtests[1].outcome,'FAIL');
    assert.equal(r.journeys[4].subtests[2].outcome,'PASS');
    assert.equal(r.journeys[8].subtests[0].outcome,'PASS');
    assert.deepEqual(calls.slice(0,5),['occurrence','release','review','bind','release']);
    assert.equal(f.requests.filter(a=>a[0]==='workflow'&&a[1]==='run').length,15); // G10: J1.c and J1.d are their own dispatches
});
test('wrong parent, unprotected ref, stale served, wrong reviewed scope or missing adapter denies without touch', async t => {
    const f = transportFixture(t);
    for (const [edit,reason,bound] of [
        [{occurrence:{workflow:'.github/workflows/cloud-test-live.yml'}},'scheduled-node-occurrence-unverified',false],
        [{occurrence:{refProtected:false}},'scheduled-node-occurrence-unverified',false],
        [{release:{served:'b'.repeat(40),main:sha}},'scheduled-node-release-unverified',false],
        [{trust:{allowed:false,state:'HOLD',releaseSha:sha}},'scheduled-node-release-unverified',false],
        [{authority:{orchestrationSha:'b'.repeat(40)}},'scheduled-node-exact-admission-missing',false],
        [{authority:{providerScope:'real'}},'scheduled-node-exact-admission-missing',false],
        [{authority:{requiredLegs:required.slice(1)}},'scheduled-node-exact-admission-missing',false],
        [{authority:{transportDigest:'0'.repeat(64)}},'scheduled-node-exact-admission-missing',false],
        [{authority:{runId:501}},'scheduled-node-exact-admission-missing',false],
        [{fixture:{trial:null}},'scheduled-node-required-transport-missing',true],
    ]) {
        const { boundary,calls } = parentBoundary(f,edit);
        assert.deepEqual(await runScheduledNodeParent(boundary),{admitted:false,reason,dispatched:false});
        assert.equal(calls.includes('bind'),bound);
        assert.equal(calls.includes('claim'),false);
    }
    assert.deepEqual(f.requests,[]);
});

const { bindWeeklyQualification, COMMAND, PHASES } = require('../weekly-billing-single-account.cjs');
function weeklyBoundary({ childEdit = {}, policyEdit = {} } = {}) {
    const context = { repo:REPO,workflow:PLANNED_PARENT,releaseSha:sha,parentRunId:500,slot,attempt:1 };
    const policyBytes = Buffer.from(JSON.stringify({ schema:'nightly-weekly-billing-admission/v1', context,billingMode:'test',
        execution:'fixture-only',childWorkflow:PLANNED_PARENT,childJob:'weekly-billing-single-account',command:COMMAND,
        legs:['J2','J9.a'],...policyEdit }));
    const digest = createHash('sha256').update(policyBytes).digest('hex');
    const stdout = Buffer.from(JSON.stringify({result:'PASSED',mode:'test',livemode:false,phases:PHASES})+'\n');
    const call = [];
    const transport = { kind:'in-process-disposable', async execute(input) {
        call.push(input);
        assert.deepEqual(input.command,COMMAND);
        assert.equal(input.billingMode,'test');
        return {context,job:'weekly-billing-single-account',workflow:PLANNED_PARENT,childRunId:500,childAttempt:1,checkoutSha:sha,
            billingMode:'test',status:'completed',conclusion:'success',exitCode:0,stdout,stdoutDigest:createHash('sha256').update(stdout).digest('hex'),...childEdit};
    } };
    return {context,policyBytes,digest,transport,call};
}
test('the default-off parent binds one shared weekly child after admission without passing either base leg', async t => {
    const f = transportFixture(t);
    const w = weeklyBoundary();
    const {boundary} = parentBoundary(f, {authority:{weekly:{policyBytes:w.policyBytes,digest:w.digest}},weeklyFixtureTransport:w.transport});
    const r = await runScheduledNodeParent(boundary);
    assert.equal(r.completed,23);
    assert.equal(r.sharedBillingQualification.outcome,'PASS');
    assert.equal(r.sharedBillingQualification.countsAsBaseLegEvidence,false);
    assert.equal(r.sharedBillingQualification.countsAsDeployedExecution,false);
    assert.deepEqual(r.sharedBillingQualification.sharedBy,['J2','J9.a']);
    assert.equal(w.call.length,1);
});
test('both owners read exactly one shared result; wrong authority, stale child, live or failed cleanup refuses', async () => {
    const bind = w => bindWeeklyQualification({context:w.context,policyBytes:w.policyBytes,pinnedDigest:w.digest,transport:w.transport});
    const w = weeklyBoundary();
    const route = bind(w);
    const [a,b] = await Promise.all([route.read('J2'),route.read('J9.a')]);
    assert.strictEqual(a,b);
    assert.equal(w.call.length,1);
    assert.equal((await route.read('J9.b')).outcome,'HOLD');
    for (const edit of [{childRunId:501},{childAttempt:2},{checkoutSha:'b'.repeat(40)},{billingMode:'live'},
        {exitCode:1,conclusion:'failure'},{stdoutDigest:'0'.repeat(64)}]) {
        assert.equal((await bind(weeklyBoundary({childEdit:edit})).read('J2')).outcome,'HOLD');
    }
    const unapproved = weeklyBoundary({policyEdit:{billingMode:'live'}});
    assert.equal(bind(unapproved).admitted,false);
    assert.deepEqual(unapproved.call,[]);
});
test('staged exact command is identical to existing Monday runner; no second scripted billing path', () => {
    const y = fs.readFileSync(path.resolve(__dirname,'../../../../.github/workflows/canary.yml'),'utf8');
    assert.ok(y.replace(/\\\s*\n\s*/g,' ').replace(/\s+/g,' ').includes(COMMAND.join(' ')));
    const q = fs.readFileSync(path.resolve(__dirname,'../../../../scripts/billing-qualification/qualify.ts'),'utf8');
    assert.ok(q.includes('const out = await runBillingQualification'));
    assert.ok(q.includes('result: out.result, mode: "test", livemode: false, phases: out.phases'));
});

test('the parent rejects a second occurrence across real SQLite store reopen without rerunning any child', async t => {
    const {openDisposableOccurrenceStore} = require('../disposable-occurrence-store.cjs');
    const f = transportFixture(t);
    const w = parentBoundary(f);
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(),'nightly-parent-sql-'));
    t.after(() => fs.rmSync(dbDir,{recursive:true,force:true}));
    const dbPath = path.join(dbDir,'occurrence.sqlite');
    const first = openDisposableOccurrenceStore(dbPath);
    try {
        const report = await runScheduledNodeParent({...w.boundary,claimOccurrence:first.claimOccurrence});
        assert.equal(report.completed,23);
    } finally { first.close(); }
    const calls = f.requests.length;
    const reopened = openDisposableOccurrenceStore(dbPath);
    try {
        const replay = await runScheduledNodeParent({...w.boundary,claimOccurrence:reopened.claimOccurrence});
        assert.equal(replay.admitted,false);
        assert.equal(replay.reason,'occurrence-already-claimed-or-unavailable');
        assert.equal(f.requests.length,calls);
    } finally { reopened.close(); }
});

test('ordinary scheduled parent tests pinned trusted serving SHA through J9 while main advances', async t => {
    const orchestrationSha = 'c'.repeat(40), latestMain = 'd'.repeat(40);
    const f = transportFixture(t,{mainSha:latestMain,orchestrationSha});
    const { boundary } = parentBoundary(f,{occurrence:{sha:orchestrationSha},release:{served:sha,main:latestMain}});
    const r = await runScheduledNodeParent(boundary);
    assert.deepEqual(r.releaseBinding,{policy:'trusted-nightly',servedSha:sha,orchestrationSha});
    assert.equal(r.stop,null);
    assert.equal(r.completed,23);
    assert.equal(r.journeys[4].subtests[1].outcome,'FAIL');
    assert.equal(r.journeys[8].subtests[0].outcome,'PASS');
    assert.equal(f.dispatched.size,15); // G10: J1.c and J1.d are their own dispatches
});

test('older deployed SHA never qualifies evidence from a different child orchestration SHA', async t => {
    const orchestrationSha = 'c'.repeat(40), foreignSha = 'd'.repeat(40);
    const f = transportFixture(t,{orchestrationSha:foreignSha});
    const { boundary } = parentBoundary(f,{occurrence:{sha:orchestrationSha},release:{served:sha,main:foreignSha}});
    const r = await runScheduledNodeParent(boundary);
    assert.equal(r.stop,'adapter-evidence-unverified');
    assert.equal(f.dispatched.size,1);
    assert.equal(f.requests.filter(a=>a[0]==='run'&&a[1]==='download').length,0);
});
