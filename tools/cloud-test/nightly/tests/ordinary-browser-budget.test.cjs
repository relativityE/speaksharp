"use strict";
// 12-12 run 49002004878: J7.a's Playwright tree was killed by the launcher's flat 450 s default at 452 s, mid-test, before
// the spec's own 1,800 s timeout and run-owned finalizer, so the leg ended without a cleanup proof and the chain stopped.
// These tests pin the full timeout stack, re-derived from source so any drift fails:
//   test body (spec test.setTimeout) -> afterEach finalization (every declared step bound) -> Playwright worker cleanup
//   (project timeout) -> start-up slack  <=  launcher budget;   setup + launcher budget + receipt read + upload  <=  job.
// Playwright 1.57 runs afterEach after a timeout in a slot of max(project timeout, test timeout); the finalization must fit
// that inner slot too. Offline scenario controls (Sam, 12-13): missing denial copy and slow save/reopen end inside the
// budget with cleanup proven, so the chain may continue; a hard kill publishes no proof, so it stops.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const yaml=require('js-yaml');
const {DISPATCHES}=require('../regression-sequence.cjs');
const {ordinaryBrowserCommand}=require('../ordinary-browser-command.cjs');
const {LEGS,STARTUP_SLACK_MS,WORKER_CLEANUP_MS,ordinaryBrowserBudgetMs}=require('../ordinary-browser-budget.cjs');
const {makeRunBrowser}=require('../run-owned-browser.cjs');
const {legProof}=require('../leg-proof.cjs');

const ROOT=path.resolve(__dirname,'../../../..');
const read=rel=>fs.readFileSync(path.join(ROOT,rel),'utf8');
const WORKFLOW='.github/workflows/nightly-ordinary-journey.yml';
const HELPERS='tests/live/helpers/';
// Job phases outside the launcher. On 12-12 checkout + environment setup + credential check took ~80 s, upload 2 s.
const SETUP_ALLOWANCE_MS=5*60_000, POST_LAUNCH_ALLOWANCE_MS=2*60_000;
const num=s=>Number(String(s).replace(/_/g,''));

// ---- source reading -------------------------------------------------------------------------------------------------
/** The text of one call's arguments, split at top level; strings, template literals and comments are skipped safely. */
function callArgs(src,open){
    const args=[];let cur='',depth=1,i=open+1;
    while(i<src.length&&depth>0){
        const c=src[i],n=src[i+1];
        if(c==='/'&&n==='/'){const e=src.indexOf('\n',i);i=e<0?src.length:e;continue;}
        if(c==='/'&&n==='*'){const e=src.indexOf('*/',i+2);i=e<0?src.length:e+2;continue;}
        if(c==='\''||c==='"'||c==='`'){let j=i+1;while(j<src.length&&src[j]!==c){if(src[j]==='\\')j++;j++;}cur+=src.slice(i,j+1);i=j+1;continue;}
        if('([{'.includes(c))depth++;
        if(')]}'.includes(c))depth--;
        if(depth===1&&c===','){args.push(cur.trim());cur='';i++;continue;}
        if(depth>0)cur+=c;
        i++;
    }
    if(depth!==0)throw new Error('unbalanced call');
    if(cur.trim())args.push(cur.trim());
    return args;
}
function exactConst(src,name,file){
    const m=new RegExp(`(?:export )?const ${name} = ([\\d_]+);`).exec(src);
    if(!m)throw new Error(`${file}: ${name} is no longer a plain numeric constant`);
    return num(m[1]);
}
/** The shared finalization constants, each read from its own source; an expression change fails here. */
function sharedConstants(){
    const wd=read(HELPERS+'rwtWatchdog.ts'),ce=read(HELPERS+'rwtCoachingEvidence.ts');
    const edge=exactConst(read('backend/supabase/functions/get-ai-suggestions/providerRetry.ts'),'PROVIDER_BUDGET_MS','providerRetry.ts');
    assert.match(ce,/export const COACHING_SETTLE_BOUND_MS = EDGE_PROVIDER_BUDGET_MS \+ 15_000;/);
    assert.match(wd,/export const FINALIZE_SETTLE_MS = COACHING_SETTLE_BOUND_MS \+ 15_000;/);
    // The model below: a step defaults to FINALIZE_STEP_MS; owned cleanup = optional proof step + one settle.
    assert.match(wd,/async step<T>\(name: string, run: \(alive: \(\) => boolean\) => Promise<T> \| T, ms = FINALIZE_STEP_MS,/);
    assert.match(wd,/if \(proof\) await steps\.step\('run-owned cleanup proof', proof, FINALIZE_CLEANUP_MS\);/);
    assert.match(wd,/cleanup\.settle\(cleanup\.settlement === 'not_started' \? FINALIZE_CLEANUP_MS : CLEANUP_SETTLE_GRACE_MS\)/);
    return {FINALIZE_STEP_MS:exactConst(wd,'FINALIZE_STEP_MS','rwtWatchdog.ts'),
        FINALIZE_CLEANUP_MS:exactConst(wd,'FINALIZE_CLEANUP_MS','rwtWatchdog.ts'),
        FINALIZE_SETTLE_MS:edge+15_000+15_000};
}
/** Worst-case finalization declared in one file: every steps.step bound plus every owned-cleanup settlement. */
function finalizerBoundMs(rel,shared=sharedConstants()){
    const src=read(rel);
    const local=name=>{const m=new RegExp(`const ${name} = ([\\d_]+);`).exec(src);return m?num(m[1]):undefined;};
    let total=0;
    for(const m of src.matchAll(/\bsteps\.step\(/g)){
        const a=callArgs(src,m.index+m[0].length-1);
        if(a.length<2)throw new Error(`${rel}: a steps.step call has no runner`);
        if(a.length<3){total+=shared.FINALIZE_STEP_MS;continue;}
        const v=/^[\d_]+$/.test(a[2])?num(a[2]):shared[a[2]]??local(a[2]);
        if(!Number.isInteger(v)||v<=0)throw new Error(`${rel}: step bound ${a[2]} cannot be resolved`);
        total+=v;
    }
    for(const m of src.matchAll(/\bfinalizeOwnedCleanup\(steps,/g)){
        const a=callArgs(src,m.index+'finalizeOwnedCleanup'.length);
        total+=shared.FINALIZE_CLEANUP_MS*(a.length>=4?2:1);
    }
    return total;
}
const hasFinalizerSteps=rel=>/\bsteps\.step\(|\bfinalizeOwnedCleanup\(steps,/.test(read(rel));
/** Named imports from ./helpers/ files (relative to the importing file). */
function helperImports(rel){
    const src=read(rel),dir=path.posix.dirname(rel),out=[];
    for(const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'(\.{1,2}\/[^']+)'/g)){
        const target=path.posix.normalize(path.posix.join(dir,m[2]))+'.ts';
        if(target.startsWith(HELPERS))out.push({file:target,names:m[1].split(',').map(s=>s.trim().replace(/^type\s+/,'')).filter(Boolean)});
    }
    return out;
}

// Which files hold each leg's finalization. Imported helpers that also contain steps but are NOT this leg's finalizer are
// reviewed here by the exact names imported, so a new finalizer helper (or a new import of one) fails the guard.
const FINALIZER_FILES={
    'tests/live/rwt-j1-own-account.live.spec.ts':['tests/live/rwt-j1-own-account.live.spec.ts',HELPERS+'rwtJ1OwnAccount.ts'],
    'tests/live/rwt-save-retry-recovery.live.spec.ts':['tests/live/rwt-save-retry-recovery.live.spec.ts'],
    'tests/live/rwt-pending-start-navigation.live.spec.ts':['tests/live/rwt-pending-start-navigation.live.spec.ts'],
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts':['tests/live/rwt-abandon-and-two-tabs.live.spec.ts'],
    'tests/live/rwt-adverse-mic-denied.live.spec.ts':['tests/live/rwt-adverse-mic-denied.live.spec.ts',HELPERS+'rwtAdverseJourney.ts'],
    'tests/live/rwt-adverse-mic-model.live.spec.ts':['tests/live/rwt-adverse-mic-model.live.spec.ts',HELPERS+'rwtAdverseJourney.ts'],
};
const REVIEWED_NON_FINALIZER_IMPORTS={
    // The definitions of FinalizationSteps/finalizeOwnedCleanup themselves; modelled by sharedConstants().
    [HELPERS+'rwtWatchdog.ts']:null,
    // J5/J6 reuse only the read-only reopen helper; the adverse finalizer is not registered by these journeys.
    ['tests/live/rwt-abandon-and-two-tabs.live.spec.ts|'+HELPERS+'rwtAdverseJourney.ts']:['reopenSavedTake'],
};
function unreviewedFinalizerImports(spec){
    const files=FINALIZER_FILES[spec];
    if(!files)return ['no reviewed finalizer files for '+spec];
    const gaps=[];
    for(const owner of files)for(const {file,names} of helperImports(owner)){
        if(files.includes(file)||!fs.existsSync(path.join(ROOT,file))||!hasFinalizerSteps(file))continue;
        if(Object.hasOwn(REVIEWED_NON_FINALIZER_IMPORTS,file)&&REVIEWED_NON_FINALIZER_IMPORTS[file]===null)continue;
        const allowed=REVIEWED_NON_FINALIZER_IMPORTS[owner+'|'+file];
        if(!allowed||names.some(n=>!allowed.includes(n)))gaps.push(`${owner} imports ${names.join(',')} from ${file}, which holds finalization steps`);
    }
    return gaps;
}
function specMaxTimeoutMs(spec){
    const all=[...read(spec).matchAll(/test\.setTimeout\(\s*([\d_]+)\s*\)/g)].map(m=>num(m[1]));
    return all.length?Math.max(...all):null;
}
function projectTimeoutMs(){
    const m=/^\s{4}timeout: ([\d_]+),$/m.exec(read('playwright.nightly-deployed.config.ts'));
    if(!m)throw new Error('playwright.nightly-deployed.config.ts: the project timeout is no longer a plain number');
    return num(m[1]);
}
const launchable=()=>DISPATCHES.filter(d=>ordinaryBrowserCommand(d.id)).map(d=>({id:d.id,spec:d.spec}));
function ordinaryJob(){
    const job=yaml.load(read(WORKFLOW)).jobs.ordinary;
    assert.ok(job,'the ordinary job exists');
    return job;
}

/** Everything the budget must hold, measured from source now. */
function measured(){
    const shared=sharedConstants();
    const legs=launchable().map(({id,spec})=>({id,spec,specTimeoutMs:specMaxTimeoutMs(spec),
        finalizerMs:(FINALIZER_FILES[spec]??[]).reduce((n,f)=>n+finalizerBoundMs(f,shared),0),
        importGaps:unreviewedFinalizerImports(spec)}));
    const job=ordinaryJob(),step=job.steps.find(s=>s.id==='test');
    assert.ok(step,'the ordinary test step exists');
    return {legs,table:LEGS,projectTimeoutMs:projectTimeoutMs(),workerCleanupMs:WORKER_CLEANUP_MS,
        jobTimeoutMs:job['timeout-minutes']*60_000,
        stepTimeoutMs:step['timeout-minutes']===undefined?undefined:step['timeout-minutes']*60_000,
        budget:id=>ordinaryBrowserBudgetMs(id)};
}
/** Every reason the timeout stack cannot hold its legs; empty means it can. */
function budgetGaps(m){
    const gaps=[];
    if(m.workerCleanupMs!==m.projectTimeoutMs)gaps.push('worker cleanup '+m.workerCleanupMs+' != project timeout '+m.projectTimeoutMs);
    for(const leg of m.legs){
        const row=m.table[leg.id],budget=m.budget(leg.id);
        gaps.push(...leg.importGaps);
        if(!row||!Number.isInteger(budget)){gaps.push(leg.id+': no budget');continue;}
        if(leg.specTimeoutMs===null)gaps.push(leg.id+': spec sets no test.setTimeout');
        else if(row.specTimeoutMs!==leg.specTimeoutMs)gaps.push(leg.id+': table spec '+row.specTimeoutMs+' != spec '+leg.specTimeoutMs);
        if(row.finalizerMs!==leg.finalizerMs)gaps.push(leg.id+': table finalizer '+row.finalizerMs+' != declared '+leg.finalizerMs);
        // Playwright 1.57: afterEach after a timeout runs in max(project timeout, test timeout).
        if(leg.finalizerMs>Math.max(m.projectTimeoutMs,leg.specTimeoutMs??0))gaps.push(leg.id+': finalization exceeds Playwright\'s afterEach slot');
        const need=leg.specTimeoutMs+leg.finalizerMs+m.workerCleanupMs+STARTUP_SLACK_MS;
        if(!(budget>=need))gaps.push(leg.id+': launcher budget '+budget+' < stack '+need);
    }
    const ids=new Set(m.legs.map(l=>l.id));
    for(const id of Object.keys(m.table))if(!ids.has(id))gaps.push(id+': budget for a leg the ordinary command cannot launch');
    const largest=Math.max(...m.legs.map(l=>m.budget(l.id)??0));
    if(!(m.jobTimeoutMs>=largest+SETUP_ALLOWANCE_MS+POST_LAUNCH_ALLOWANCE_MS))
        gaps.push('job timeout '+m.jobTimeoutMs+' < setup + largest budget '+largest+' + receipt read/upload');
    if(m.stepTimeoutMs!==undefined&&!(m.stepTimeoutMs>=largest))gaps.push('test step timeout '+m.stepTimeoutMs+' < largest budget '+largest);
    return gaps;
}

test('the full timeout stack holds for every launchable ordinary leg, re-derived from source', ()=>{
    const m=measured();
    assert.deepEqual(m.legs.map(l=>l.id),['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c']);
    assert.deepEqual(budgetGaps(m),[]);
    // The values the PR description states (unchanged: M6 is OUT, so the 60 s 'no cloud row' steps stay). G10: J1.c and J1.d's
    // 20-minute test plus their one shared finalization (6 default steps, the page close, the coaching settle, one owned deletion).
    const stated={'J1.c':2_295_000,'J1.d':2_295_000,'J4.a':3_120_000,'J4.b':3_120_000,'J5.a':3_435_000,'J5.b':4_006_500,'J5.c':4_006_500,'J6':4_006_500,
        'J7.a':3_191_000,'J7.b':3_191_000,'J7.c':3_191_000};
    assert.deepEqual(Object.fromEntries(m.legs.map(l=>[l.id,m.budget(l.id)])),stated);
    // Each stated value is exactly the stack re-derived from source (spec timeout + declared finalization + worker cleanup +
    // start-up slack), the same measurement the drift check uses, so the pin and the source cannot disagree.
    assert.deepEqual(Object.fromEntries(m.legs.map(l=>[l.id,l.specTimeoutMs+l.finalizerMs+m.workerCleanupMs+STARTUP_SLACK_MS])),stated);
    assert.equal(m.jobTimeoutMs,75*60_000);
});

test('negative controls: each way the stack can fall short is caught', ()=>{
    const base=measured();
    const gaps=over=>budgetGaps({...base,...over});
    const leg=(id,over)=>base.legs.map(l=>l.id===id?{...l,...over}:l);
    const table=(id,over)=>({...base.table,[id]:{...base.table[id],...over}});
    const budget=(id,ms)=>x=>x===id?ms:base.budget(x);
    // The 12-12 shape: J7.a back on a 450 s launcher.
    assert.ok(gaps({budget:budget('J7.a',450_000)}).some(g=>g.startsWith('J7.a: launcher budget')));
    // The first draft's shape: spec timeout + 120 s does not hold the declared finalization.
    assert.ok(gaps({budget:budget('J7.a',1_920_000)}).some(g=>g.startsWith('J7.a: launcher budget')));
    // A finalizer step is added (declared bound grows) without the table following.
    assert.ok(gaps({legs:leg('J7.b',{finalizerMs:975_000})}).some(g=>g.startsWith('J7.b: table finalizer')));
    // A spec raises its timeout without the table following; a spec loses its timeout.
    assert.ok(gaps({legs:leg('J4.a',{specTimeoutMs:3_600_000})}).some(g=>g.startsWith('J4.a: table spec')));
    assert.ok(gaps({legs:leg('J6',{specTimeoutMs:null})}).some(g=>g.startsWith('J6: spec sets no')));
    // Inner slot: a finalization longer than Playwright's afterEach slot cannot be rescued by a larger outer budget.
    assert.ok(gaps({legs:leg('J5.b',{finalizerMs:1_900_000}),table:table('J5.b',{finalizerMs:1_900_000}),
        budget:budget('J5.b',9_999_999)}).some(g=>g==='J5.b: finalization exceeds Playwright\'s afterEach slot'));
    // Worker cleanup no longer matches the Playwright project timeout.
    assert.ok(gaps({projectTimeoutMs:600_000}).some(g=>g.startsWith('worker cleanup')));
    // A launchable leg with no budget, and a budget for a leg that cannot launch.
    assert.ok(gaps({budget:budget('J5.b',null)}).includes('J5.b: no budget'));
    assert.ok(gaps({table:{...base.table,'J9.z':base.table['J6']}}).some(g=>g.startsWith('J9.z:')));
    // The 20- and 50-minute jobs, and a test step limit below the largest budget.
    assert.ok(gaps({jobTimeoutMs:20*60_000}).some(g=>g.startsWith('job timeout')));
    assert.ok(gaps({jobTimeoutMs:50*60_000}).some(g=>g.startsWith('job timeout')));
    assert.ok(gaps({stepTimeoutMs:60*60_000}).some(g=>g.startsWith('test step timeout')));
    // An unreviewed finalizer import.
    assert.ok(gaps({legs:leg('J7.a',{importGaps:['x imports y']})}).includes('x imports y'));
    // Unknown and prototype names never get a budget.
    for(const id of ['J1','J8','__proto__','constructor','toString','',null,undefined,7])
        assert.equal(ordinaryBrowserBudgetMs(id),null);
});

test('negative controls for the source reader: unresolved bounds and unreviewed finalizer imports fail closed', async t=>{
    const dir=await fsp.mkdtemp(path.join(ROOT,'tests/live/.budget-fixture-'));
    t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
    const rel=f=>path.relative(ROOT,path.join(dir,f));
    await fsp.writeFile(path.join(dir,'unknown.ts'),"await steps.step('x', () => 1, SOME_UNKNOWN_MS);\n");
    assert.throws(()=>finalizerBoundMs(rel('unknown.ts')),/cannot be resolved/);
    // Comments, strings and template literals inside a step do not shift the argument count.
    await fsp.writeFile(path.join(dir,'tricky.ts'),"const LOCAL_MS = 7_000;\n"+
        "await steps.step(`a ${b}, c`, () => { // it's (fine), really\n  return ')'; /* , ) */ }, LOCAL_MS);\n"+
        "await steps.step('d', (alive) => { f(1, 2); });\n"+
        "await finalizeOwnedCleanup(steps, receipt, cleanup, proof);\n");
    assert.equal(finalizerBoundMs(rel('tricky.ts')),7_000+60_000+2*180_000);
    // The current abandon spec's import of the adverse helper is reviewed by name; a new name from it is not.
    assert.deepEqual(unreviewedFinalizerImports('tests/live/rwt-abandon-and-two-tabs.live.spec.ts'),[]);
    const key='tests/live/rwt-abandon-and-two-tabs.live.spec.ts|'+HELPERS+'rwtAdverseJourney.ts';
    const saved=REVIEWED_NON_FINALIZER_IMPORTS[key];
    REVIEWED_NON_FINALIZER_IMPORTS[key]=[];
    try{assert.ok(unreviewedFinalizerImports('tests/live/rwt-abandon-and-two-tabs.live.spec.ts').some(g=>g.includes('rwtAdverseJourney.ts')));}
    finally{REVIEWED_NON_FINALIZER_IMPORTS[key]=saved;}
    assert.deepEqual(unreviewedFinalizerImports('tests/live/not-reviewed.live.spec.ts'),['no reviewed finalizer files for tests/live/not-reviewed.live.spec.ts']);
});

// ---- the hosted ordinary path, end to end through the real launcher wiring --------------------------------------------
const REPO='relativityE/speaksharp',PARENT='.github/workflows/nightly-node.yml';
const sha='a'.repeat(40),servedSha='b'.repeat(40),domain='nightly.example.test';
const hostedEnv={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:REPO,GITHUB_WORKFLOW_REF:`${REPO}/${PARENT}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_RUN_ID:'501',GITHUB_SHA:sha,PATH:'/usr/bin',LIVE_TEST_EMAIL_DOMAIN:domain,
    SUPABASE_URL:'https://'+require('../../harness/draft-adapters/durable-save-oracle.cjs').readbackContract.host,
    SUPABASE_SERVICE_ROLE_KEY:'fixture-key-not-a-secret'};
// Hosted J7.b/c launch only with a take-witness port (hosted-ordinary-entry.cjs, Sam 15 Dec). This fake browser never asks the
// parent to look, so the port's admin is never read.
const {BLOCKED_PHASE_LEGS:WITNESS_PORT_LEGS}=require('../ordinary-take-witness.cjs');
async function witnessPortFor(t,id){
    if(!WITNESS_PORT_LEGS.includes(id))return {};
    const dir=await require('node:fs/promises').mkdtemp(require('node:path').join(require('node:os').tmpdir(),'witness-port-'));
    t.after(()=>require('node:fs/promises').rm(dir,{recursive:true,force:true}));
    return {takeWitness:{stamp:'1765800000000',dir,admin:{from(){throw new Error('the fake browser never asks for a look');}},
        pause:()=>new Promise(r=>setImmediate(r))}};
}
async function input(t,id,launch){
    const cwd=await fsp.mkdtemp(path.join(os.tmpdir(),'ordinary-browser-budget-'));
    t.after(()=>fsp.rm(cwd,{recursive:true,force:true}));
    return {env:hostedEnv,cwd,checkoutSha:sha,servedSha,dispatchId:id,ports:{
        readGithub:async()=>({id:501,run_attempt:1,repository:{full_name:REPO},head_repository:{full_name:REPO},event:'schedule',
            head_branch:'main',head_sha:sha,path:PARENT,status:'in_progress',created_at:'2026-12-12T18:00:00Z'}),
        discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
        isAncestor:async(r,c)=>r===servedSha&&c===sha,readServedSha:async()=>servedSha,
        readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
        reserve:async()=>true,launch,settle:async args=>args,...await witnessPortFor(t,id),
    }};
}
const recordTimeout=seen=>async({timeout})=>{seen.push(timeout);return {code:1,drained:true,spawned:true,timedOut:false,outputClass:'test-failed'};};

test('the launcher passes each leg its own budget, never the 450 s default', async t=>{
    const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
    for(const {id} of launchable()){
        const seen=[];
        await runHostedOrdinary(await input(t,id,recordTimeout(seen)));
        assert.deepEqual(seen,[ordinaryBrowserBudgetMs(id)],id+' launched with its own budget');
    }
});

test('negative control: an ordinary leg with no reviewed budget is refused before any launch', async t=>{
    const budgetPath=require.resolve('../ordinary-browser-budget.cjs');
    const reload=[require.resolve('../run-owned-browser.cjs'),require.resolve('../hosted-ordinary-entry.cjs')];
    const saved=[budgetPath,...reload].map(p=>[p,require.cache[p]]);
    t.after(()=>{for(const [p,m] of saved){if(m)require.cache[p]=m;else delete require.cache[p];}});
    require.cache[budgetPath]={...require.cache[budgetPath],exports:{ordinaryBrowserBudgetMs:()=>null}};
    for(const p of reload)delete require.cache[p];
    const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
    const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
    const seen=[];
    const out=publishOrdinary(await runHostedOrdinary(await input(t,'J7.a',recordTimeout(seen))));
    assert.deepEqual(seen,[],'nothing launched');
    assert.deepEqual([out.reason,out.executed],['run-owned-browser-input-unverified',false]);
});

// Offline scenarios for J7.a. A simulated Playwright run takes `elapsedMs`; like the hosted runner, the process tree is killed
// when that exceeds the launcher's timeout, and otherwise exits 1 with the spec's own receipt (a failed check, cleanup proven).
const J7A=DISPATCHES.find(d=>d.id==='J7.a');
const [J7A_SUITE]=Object.keys(J7A.suites);
function simulated(elapsedMs,{failedRow,receiptEvenIfKilled=false}={}){
    return makeRunBrowser(async(cmd,args,{cwd,timeout})=>{
        const writeReceipt=async()=>{
            const dir=path.join(cwd,'test-results','rwt');
            await fsp.mkdir(dir,{recursive:true});
            await fsp.writeFile(path.join(dir,J7A_SUITE+'.receipt.json'),JSON.stringify({suite:J7A_SUITE,release:servedSha,
                meta:{samePageRecovery:'NOT_EXERCISED'},testStatus:'timedOut',rows:[{step:'receipt content-free',verdict:'PASS'},
                    {step:failedRow??'blocked microphone is stated truthfully',verdict:'FAIL'},{step:'run-owned cleanup',verdict:'PASS'}]}));
        };
        if(elapsedMs>timeout){
            if(receiptEvenIfKilled)await writeReceipt();
            return {status:null,signal:'SIGKILL',timedOut:true,drained:true,spawned:true,stdout:'Test timeout of 1800000ms exceeded.'};
        }
        await writeReceipt();
        return {status:1,drained:true,spawned:true,timedOut:false,stdout:'  1 failed'};
    });
}
async function runJ7a(t,launch){
    const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
    const {publishOrdinary}=require('../hosted-ordinary-cli.cjs');
    const out=publishOrdinary(await runHostedOrdinary(await input(t,'J7.a',launch)));
    const proof=legProof({kind:'ordinary',binding:{runId:'501',attempt:1,orchestrationSha:sha,servedSha,dispatchId:'J7.a'},
        testStep:'failure',bytes:Buffer.from(JSON.stringify(out))});
    return {out,proof};
}
/** J7.a's declared waits, read from the helper; a change to any of them changes the scenarios. */
function j7aWaits(){
    const src=read(HELPERS+'rwtAdverseJourney.ts');
    const denial=/getByText\(MIC_BLOCKED_COPY\)\.first\(\)\.waitFor\(\{ timeout: ([\d_]+) \}\)/.exec(src);
    const save=[...src.matchAll(/'data-session-persisted', 'true', \{ timeout: ([\d_]+) \}/g)].map(m=>num(m[1]));
    const start=src.indexOf('export async function reopenSavedTake(');
    const end=src.indexOf('\n}\n',start);
    const reopen=[...src.slice(start,end).matchAll(/timeout: ([\d_]+)/g)].map(m=>num(m[1]));
    assert.ok(denial&&save.length&&start>0&&reopen.length,'the J7.a waits are readable');
    return {denialMs:num(denial[1]),settleMs:2_000+exactConst(src,'NO_TAKE_SETTLE_MS','rwtAdverseJourney.ts'),
        saveMs:Math.max(...save),reopenMs:reopen.reduce((a,b)=>a+b,0)};
}
/** The longest a scenario can run under Playwright: its body (cut at the spec timeout), the full declared finalization and
 *  Playwright's worker cleanup. */
function worstElapsedMs(bodyMs){
    const {specTimeoutMs,finalizerMs}=LEGS['J7.a'];
    return Math.min(bodyMs,specTimeoutMs)+finalizerMs+WORKER_CLEANUP_MS;
}

test('reproduction: the 12-12 J7.a run (452 s) is killed by the old 450 s budget and fits the new one', async t=>{
    const old=await makeRunBrowser(async(c,a,{timeout})=>452_000>timeout?{status:null,timedOut:true,drained:true,spawned:true}:{status:1,drained:true,spawned:true})({args:['x'],cwd:'/',env:{},timeout:450_000});
    assert.equal(old.timedOut,true);
    const {out,proof}=await runJ7a(t,simulated(452_000));
    assert.deepEqual([out.executed,out.cleanup,proof.nextSafe],[true,'verified',true]);
});

test('scenario: the denial copy never appears; the leg ends inside its budget, cleanup is proven and the chain may continue', async t=>{
    const w=j7aWaits();
    assert.equal(w.denialMs,900_000);
    // The copy wait runs out, then the no-take settle, the slowest save and every reopen wait; Playwright cuts the body at
    // the spec timeout, then the whole declared finalization and the worker cleanup run.
    const elapsed=worstElapsedMs(w.denialMs+w.settleMs+w.saveMs+w.reopenMs);
    assert.ok(elapsed<ordinaryBrowserBudgetMs('J7.a'),'within the launcher budget');
    const {out,proof}=await runJ7a(t,simulated(elapsed));
    assert.deepEqual([out.executed,out.cleanup],[true,'verified']);
    assert.notEqual(out.legs['J7.a'],'PASS','a missing denial copy is never a pass');
    assert.deepEqual(proof,{nextSafe:true,reason:'run-owned-cleanup-verified'});
});

test('scenario: a slow save and reopen at the spec timeout still ends inside the budget with cleanup proven', async t=>{
    const w=j7aWaits();
    // Every save and reopen wait runs to its bound, on top of a full-length body: the worst case is the spec timeout.
    const elapsed=worstElapsedMs(LEGS['J7.a'].specTimeoutMs+w.saveMs+w.reopenMs);
    assert.equal(elapsed,LEGS['J7.a'].specTimeoutMs+LEGS['J7.a'].finalizerMs+WORKER_CLEANUP_MS);
    assert.equal(ordinaryBrowserBudgetMs('J7.a')-elapsed,STARTUP_SLACK_MS,'only the start-up slack remains');
    const {out,proof}=await runJ7a(t,simulated(elapsed,{failedRow:'recovery take saves and reopens'}));
    assert.deepEqual([out.executed,out.cleanup],[true,'verified']);
    assert.notEqual(out.legs['J7.a'],'PASS');
    assert.equal(proof.nextSafe,true);
});

test('scenario: a hard kill publishes no proof and stops the chain, even if a receipt was left behind', async t=>{
    // A process that outlives every declared bound (a hang outside Playwright's control).
    const {out,proof}=await runJ7a(t,simulated(ordinaryBrowserBudgetMs('J7.a')+1,{receiptEvenIfKilled:true}));
    assert.deepEqual([out.executed,out.cleanup,out.reason],[false,'not-run','run-owned-browser-ended-without-proof']);
    assert.deepEqual({timedOut:out.launch.timedOut,outputClass:out.launch.outputClass},{timedOut:true,outputClass:'timeout'});
    assert.deepEqual(proof,{nextSafe:false,reason:'disposition-not-bound-to-this-leg'});
});
