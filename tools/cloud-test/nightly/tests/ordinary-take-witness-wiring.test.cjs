"use strict";
// The J4.a take witness through the real launcher, entry and publisher (ordinary-take-witness.cjs has the witness itself).
// What these pin: the parent fixes the one address before the browser starts and finds the account from that alone; the
// handoff happens before the test's cleanup; the witness is carried as evidence only; and with or without it, a leg's
// score, cleanup verdict, reason, exit code and next-leg proof are byte-for-byte the same.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {executeRunOwnedBrowser}=require('../run-owned-browser.cjs');
const {runHostedOrdinary}=require('../hosted-ordinary-entry.cjs');
const {publishOrdinary,takeWitnessPort}=require('../hosted-ordinary-cli.cjs');
const {legProof}=require('../leg-proof.cjs');
const {readbackContract}=require('../../harness/draft-adapters/durable-save-oracle.cjs');
const {READY_FILE,WITNESSED_FILE,WITNESS_SCHEMA,takeWitnessQualifies}=require('../ordinary-take-witness.cjs');

const REPO='relativityE/speaksharp',WORKFLOW='.github/workflows/nightly-node.yml';
const sha='a'.repeat(40),servedSha='b'.repeat(40),domain='nightly.example.test';
const STAMP='1797300000000',RUN='501';
const EMAIL=`rwt-journey-save-retry-request-lost-${STAMP}-${RUN}@${domain}`;
const UID='11111111-aaaa-4bbb-8ccc-000000000001';
const TAKE='22222222-aaaa-4bbb-8ccc-000000000001';
const SUITE='save-retry-recovery-request-lost';
const KEY='fixture-key-not-a-secret';
const occurrence={repo:REPO,workflow:WORKFLOW,name:'schedule',ref:'refs/heads/main',refProtected:true,attempt:1,runId:RUN,sha};
const BINDING={repository:REPO,workflow:`${REPO}/${WORKFLOW}@refs/heads/main`,runId:RUN,runAttempt:'1',role:'rwt-journey'};
const hostedEnv={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:REPO,GITHUB_WORKFLOW_REF:BINDING.workflow,GITHUB_EVENT_NAME:'schedule',
    GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:RUN,GITHUB_SHA:sha,PATH:'/usr/bin',
    LIVE_TEST_EMAIL_DOMAIN:domain,SUPABASE_URL:'https://'+readbackContract.host,SUPABASE_SERVICE_ROLE_KEY:KEY};

/** The database as the parent's read-only client sees it. `accounts` and `takes` are live arrays the fake browser edits. */
function world({accounts=[],takes=[],leases=[],listError=false}={}) {
    const state={accounts,takes,leases,reads:[],writes:0};
    const eq=(rows)=>({eq:async(_c,uid)=>{state.reads.push(rows);return {data:state[rows].filter(r=>r.user_id===uid).map(({user_id,...r})=>{void user_id;return r;}),error:null};}});
    state.admin={
        auth:{admin:{
            listUsers:async({page})=>{state.reads.push('listUsers');return listError?{data:null,error:{message:'x'}}:{data:{users:page===1?state.accounts:[]},error:null};},
            getUserById:async id=>{state.reads.push('getUserById');const user=state.accounts.find(u=>u.id===id);
                return user?{data:{user},error:null}:{data:{user:null},error:{status:404}};},
            deleteUser:async()=>{state.writes+=1;return {error:null};},
        }},
        from:name=>({select:()=>eq(name==='sessions'?'takes':'leases'),update:()=>{state.writes+=1;},delete:()=>{state.writes+=1;},insert:()=>{state.writes+=1;}}),
    };
    return state;
}
const signedUp=email=>({id:UID,email,app_metadata:{ct_run:{...BINDING}}});
const savedTake={id:TAKE,status:'completed',user_id:UID};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function waitFor(file,turns=2000){for(let i=0;i<turns;i+=1){try{await fs.lstat(file);return true;}catch{await tick();}}return false;}

/**
 * A fake J4.a browser. It signs up with the address the launcher's env gives it, saves, hands off (unless told not to),
 * then deletes its account and writes its receipt, in the spec's order.
 */
function browser(state,{handoff=true,save=()=>state.takes.push({...savedTake}),order=[]}={}) {
    return async({cwd,env})=>{
        const email=`rwt-journey-save-retry-request-lost-${env.RWT_NIGHTLY_ACCOUNT_STAMP??'1790000000000'}-${env.GITHUB_RUN_ID}@${env.LIVE_TEST_EMAIL_DOMAIN}`;
        state.accounts.push(signedUp(email)); save();
        if (handoff&&env.RWT_NIGHTLY_HANDOFF_DIR) {
            await fs.writeFile(path.join(env.RWT_NIGHTLY_HANDOFF_DIR,READY_FILE),'',{flag:'wx'});
            order.push('ready');
            order.push(await waitFor(path.join(env.RWT_NIGHTLY_HANDOFF_DIR,WITNESSED_FILE))?'witnessed':'gave-up');
        }
        state.accounts.length=0; state.takes.length=0; order.push('deleted');
        const out=path.join(cwd,'test-results','rwt');
        await fs.mkdir(out,{recursive:true});
        await fs.writeFile(path.join(out,SUITE+'.receipt.json'),JSON.stringify({suite:SUITE,release:servedSha,testStatus:'passed',
            rows:[{step:'receipt content-free',verdict:'PASS'},{step:'run-owned cleanup',verdict:'PASS'}]}));
        state.childEnv=env;
        return {code:0,drained:true,spawned:true,timedOut:false,outputClass:'test-passed'};
    };
}
async function dirs(t) {
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'take-witness-wiring-'));
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'take-witness-handoff-'));
    t.after(()=>Promise.all([cwd,dir].map(d=>fs.rm(d,{recursive:true,force:true}))));
    return {cwd,dir};
}
const launcherInput=(cwd,over={})=>({occurrence,servedSha,cwd,dispatchId:'J4.a',
    jobEnv:{PATH:'/usr/bin',LIVE_TEST_EMAIL_DOMAIN:domain,SUPABASE_URL:hostedEnv.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:KEY},
    readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
    reserve:async()=>true,readServedSha:async()=>servedSha,...over});
const port=(state,dir,over={})=>({stamp:STAMP,dir,admin:state.admin,pause:tick,...over});
const SEALED={schema:WITNESS_SCHEMA,dispatchId:'J4.a',runId:RUN,attempt:1,servedSha,sourceSha:sha,scope:'evidence-only'};

test('the parent fixes the address before the browser starts, looks before the test deletes, and reads only', async t=>{
    const {cwd,dir}=await dirs(t);
    const state=world(), order=[];
    const r=await executeRunOwnedBrowser({...launcherInput(cwd),takeWitness:port(state,dir),launch:browser(state,{order})});
    assert.deepEqual(r.takeWitness,{...SEALED,witness:'verified',reason:'one_saved_take'});
    assert.ok(Object.isFrozen(r.takeWitness));
    // The child got the parent's stamp and the handoff directory, and signed up with exactly the reserved address.
    assert.equal(state.childEnv.RWT_NIGHTLY_ACCOUNT_STAMP,STAMP);
    assert.equal(state.childEnv.RWT_NIGHTLY_HANDOFF_DIR,dir);
    assert.deepEqual(order,['ready','witnessed','deleted']);
    assert.equal(state.writes,0,'the witness never writes');
    assert.deepEqual([r.admitted,r.exitCode,[...r.files.keys()]],[true,0,[SUITE+'.receipt.json']]);
    assert.ok(!JSON.stringify(r.takeWitness).includes(EMAIL)&&!JSON.stringify(r.takeWitness).includes(UID));
    // Evidence only, whatever it says.
    assert.equal(takeWitnessQualifies(r.takeWitness),false);
});

test('NEGATIVE CONTROL: with the witness missing, refused or failing, the launch result is otherwise identical', async t=>{
    const plain=await dirs(t), plainState=world();
    const without=await executeRunOwnedBrowser({...launcherInput(plain.cwd),launch:browser(plainState)});
    assert.equal('takeWitness' in without,false);
    assert.equal(plainState.childEnv.RWT_NIGHTLY_ACCOUNT_STAMP,undefined);
    assert.equal(plainState.childEnv.RWT_NIGHTLY_HANDOFF_DIR,undefined);
    const rest=({takeWitness,launch,...r})=>{void takeWitness;void launch;return {...r,files:[...r.files]};};
    const cases=[
        ['absent','no_handoff',{},{handoff:false}],                                   // the test never asked
        ['refused','owner_unreadable',{listError:true},{}],                           // the parent's listing failed
        ['refused','no_take',{},{save:()=>{}}],                                       // nothing was saved
        ['refused','several_takes',{},{save:function(){this.takes.push({...savedTake},{id:TAKE.replace(/1$/,'2'),status:'completed',user_id:UID});}}],
        ['refused','take_not_saved',{},{save:function(){this.takes.push({...savedTake,status:'failed'});}}],
        ['refused','writer_active',{leases:[{lease_id:'x',user_id:UID}]},{}],        // a recording lease is still held
    ];
    for (const [witness,reason,db,child] of cases) {
        const {cwd,dir}=await dirs(t), state=world(db), order=[];
        const r=await executeRunOwnedBrowser({...launcherInput(cwd),takeWitness:port(state,dir),
            launch:browser(state,{...child,...(child.save?{save:child.save.bind(state)}:{}),order})});
        assert.deepEqual(r.takeWitness,{...SEALED,witness,reason},reason);
        assert.deepEqual(rest(r),rest(without),reason+': every other field is unchanged');
        assert.equal(order.at(-1),'deleted',reason+': the test still cleaned up');
        assert.equal(state.writes,0);
    }
    // A parent whose client throws on every call: the leg still runs and cleans up; the witness is refused.
    const {cwd,dir}=await dirs(t), state=world(), order=[];
    const broken={from:()=>{throw new Error('x');},auth:{admin:{listUsers:async()=>{throw new Error('x');},getUserById:async()=>{throw new Error('x');}}}};
    const r=await executeRunOwnedBrowser({...launcherInput(cwd),takeWitness:port(state,dir,{admin:broken}),launch:browser(state,{order})});
    assert.equal(r.takeWitness.witness,'refused');
    assert.deepEqual(order,['ready','witnessed','deleted']);
    assert.deepEqual(rest(r),rest(without));
});

test('NEGATIVE CONTROL: an account the parent did not reserve is never witnessed', async t=>{
    // The child signs up under another stamp (as if it ignored the parent's): the reserved address has no account.
    const {cwd,dir}=await dirs(t), state=world();
    const stray=async(args)=>{ const run=browser(state); return run({...args,env:{...args.env,RWT_NIGHTLY_ACCOUNT_STAMP:'1797300000001'}}); };
    const r=await executeRunOwnedBrowser({...launcherInput(cwd),takeWitness:port(state,dir),launch:stray});
    assert.deepEqual([r.takeWitness.witness,r.takeWitness.reason],['refused','owner_missing']);
    // The reserved address exists but is bound to another run.
    const b=await dirs(t), other=world();
    const foreign=async({cwd:c,env})=>{
        other.accounts.push({...signedUp(EMAIL),app_metadata:{ct_run:{...BINDING,runId:'502'}}}); other.takes.push({...savedTake});
        await fs.writeFile(path.join(env.RWT_NIGHTLY_HANDOFF_DIR,READY_FILE),''); await waitFor(path.join(env.RWT_NIGHTLY_HANDOFF_DIR,WITNESSED_FILE));
        const out=path.join(c,'test-results','rwt'); await fs.mkdir(out,{recursive:true});
        await fs.writeFile(path.join(out,SUITE+'.receipt.json'),JSON.stringify({suite:SUITE,release:servedSha,rows:[{step:'receipt content-free',verdict:'PASS'}]}));
        return {code:0,drained:true};
    };
    const f=await executeRunOwnedBrowser({...launcherInput(b.cwd),takeWitness:port(other,b.dir),launch:foreign});
    assert.deepEqual([f.takeWitness.witness,f.takeWitness.reason],['refused','owner_unbound']);
});

test('only a leg with a reviewed witness may carry one; a malformed port is refused before any admission or launch', async t=>{
    const {cwd,dir}=await dirs(t), state=world();
    let launched=0, reserved=0;
    const base={...launcherInput(cwd),reserve:async()=>{reserved+=1;return true;},launch:async()=>{launched+=1;return {code:0,drained:true};}};
    for (const bad of [
        {dispatchId:'J4.b',takeWitness:port(state,dir)}, {dispatchId:'J5.b',takeWitness:port(state,dir)}, {dispatchId:'J6',takeWitness:port(state,dir)},
        {takeWitness:port(state,dir,{stamp:'17973'})}, {takeWitness:port(state,dir,{stamp:STAMP+'0'})}, {takeWitness:port(state,'relative')},
        {takeWitness:port(state,dir,{admin:null})}, {takeWitness:port(state,dir,{pause:null})}, {takeWitness:null}, {takeWitness:{}},
    ]) {
        const r=await executeRunOwnedBrowser({...base,...bad});
        assert.deepEqual([r.admitted,r.reason],[false,'run-owned-browser-input-unverified'],JSON.stringify(Object.keys(bad)));
    }
    assert.deepEqual([launched,reserved],[0,0]);
});

const ports=(state,over={})=>({
    readGithub:async()=>({id:501,run_attempt:1,repository:{full_name:REPO},head_repository:{full_name:REPO},event:'schedule',
        head_branch:'main',head_sha:sha,path:WORKFLOW,status:'in_progress',created_at:'2026-12-12T18:00:00Z'}),
    discoverServed:async()=>({allowed:true,state:'SERVED',releaseSha:servedSha}),
    isAncestor:async(r,c)=>r===servedSha&&c===sha,readServedSha:async()=>servedSha,
    readAdmission:async identity=>({...identity,domain,allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1}),
    reserve:async()=>true,settle:async args=>args,launch:browser(state),...over});
const exitCode=out=>out.executed&&out.cleanup==='verified'?0:78;
const proofOf=out=>legProof({kind:'ordinary',binding:{runId:RUN,attempt:1,orchestrationSha:sha,servedSha,dispatchId:'J4.a'},
    testStep:'success',bytes:Buffer.from(JSON.stringify(out))});

test('through the entry and the publisher: a verified witness is published as evidence and the leg stays HOLD', async t=>{
    const {cwd,dir}=await dirs(t), state=world();
    const r=await runHostedOrdinary({env:hostedEnv,cwd,checkoutSha:sha,servedSha,dispatchId:'J4.a',ports:ports(state,{takeWitness:port(state,dir)})});
    assert.equal(r.takeWitness.witness,'verified');
    const out=publishOrdinary(r,'J4.a');
    assert.deepEqual(out.takeWitness,{scope:'evidence-only',witness:'verified',reason:'one_saved_take'});
    assert.deepEqual([out.legs,out.cleanup,out.reason],[{'J4.a':'HOLD'},'verified','independent-telemetry-readback-not-proven']);
    // Control: the same leg with no witness port. Everything but the one evidence field is identical.
    const b=await dirs(t), plain=world();
    const without=publishOrdinary(await runHostedOrdinary({env:hostedEnv,cwd:b.cwd,checkoutSha:sha,servedSha,dispatchId:'J4.a',ports:ports(plain)}),'J4.a');
    // The strict verdict never reads the witness. The separate PRODUCT verdict (Sam 12-17) needs the witness AND every
    // reviewed J4.a product row; this fake receipt records none of them, so it is HOLD either way (nightly-two-verdicts
    // pins the witness and the rows). Everything but the evidence field is identical.
    const {takeWitness,...rest}=out;
    assert.ok(takeWitness);
    assert.deepEqual([out.product,without.product],[{'J4.a':'HOLD'},{'J4.a':'HOLD'}]);
    assert.deepEqual(rest,without);
    assert.equal('takeWitness' in without,false);
    assert.equal(exitCode(out),exitCode(without));
    assert.deepEqual(proofOf(out),proofOf(without),'the same next-leg proof');
});

test('NEGATIVE CONTROL: nothing an upstream result carries can publish a pass, text, or a witness for a leg that did not run', ()=>{
    const ran={admitted:true,executed:true,stop:null,legs:{'J4.a':{outcome:'PASS'}},suites:[],identity:null};
    const PLANTED='planted-7f3a';
    for (const [forged,expected] of [
        [{witness:'verified',reason:'one_saved_take',scope:'evidence-only'},{witness:'verified',reason:'one_saved_take'}],
        [{witness:'verified',reason:'one_saved_take'},{witness:'refused',reason:'reservation_invalid'}],                 // no scope
        [{witness:'verified',reason:'one_saved_take',scope:'qualifying'},{witness:'refused',reason:'reservation_invalid'}],
        [{witness:'verified',reason:'no_take',scope:'evidence-only'},{witness:'refused',reason:'no_take'}],
        [{witness:'refused',reason:PLANTED},{witness:'refused',reason:'reservation_invalid'}],
        [{witness:'refused',reason:'one_saved_take'},{witness:'refused',reason:'reservation_invalid'}],
        [{witness:'absent',reason:'no_handoff',extra:PLANTED},{witness:'absent',reason:'no_handoff'}],
        [{witness:'passed',reason:'owner_missing',detail:PLANTED},{witness:'refused',reason:'owner_missing'}],
        [PLANTED,{witness:'refused',reason:'reservation_invalid'}],
        [null,{witness:'refused',reason:'reservation_invalid'}],
    ]) {
        const out=publishOrdinary({...ran,takeWitness:forged},'J4.a');
        assert.deepEqual(out.takeWitness,{scope:'evidence-only',...expected},JSON.stringify(forged));
        assert.deepEqual(out.legs,{'J4.a':'HOLD'},'a witness never changes the leg');
        assert.ok(!JSON.stringify(out).includes(PLANTED));
    }
    // Not executed, or no witness carried: no field at all.
    assert.equal('takeWitness' in publishOrdinary({admitted:false,executed:false,reason:'x',takeWitness:{witness:'verified'}},'J4.a'),false);
    assert.equal('takeWitness' in publishOrdinary(ran,'J4.a'),false);
});

test('the CLI builds the read-only port for the witnessed legs alone, through the bounded transport, and never throws', async t=>{
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'take-witness-port-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={...hostedEnv,RUNNER_TEMP:temp};
    const made=[];
    const createClient=(url,key,options)=>{made.push({url,key,options});return {from(){},auth:{admin:{}}};};
    for (const id of ['J4.b','J5.a','J5.b','J5.c','J6','J7.a','J8','J1']) assert.equal(await takeWitnessPort(id,env,{createClient}),undefined,id);
    assert.equal(made.length,0);
    // J7.b/c carry the witness too (the blocked-phase zero and the final one take).
    for (const id of ['J7.b','J7.c']) assert.notEqual(await takeWitnessPort(id,env,{createClient}),undefined,id);
    made.length=0;
    let sends=0;
    const p=await takeWitnessPort('J4.a',env,{createClient,now:()=>Number(STAMP),fetchImpl:async()=>{sends+=1;return {ok:true};}});
    assert.equal(p.stamp,STAMP);
    assert.equal(path.dirname(p.dir),temp);
    const st=await fs.lstat(p.dir);
    assert.ok(st.isDirectory()); assert.equal(st.mode&0o777,0o700); assert.deepEqual(await fs.readdir(p.dir),[]);
    assert.deepEqual([made[0].url,made[0].key,made[0].options.auth],['https://'+readbackContract.host,KEY,{persistSession:false,autoRefreshToken:false}]);
    // Every request goes through the bounded transport: a fixed number of sends, then nothing more is sent.
    for (let i=0;i<60;i+=1) await made[0].options.global.fetch('https://'+readbackContract.host+'/x');
    await assert.rejects(()=>made[0].options.global.fetch('https://'+readbackContract.host+'/x'),/ADMIN_ALLOWANCE/);
    assert.equal(sends,60);
    // An origin that is not the approved one, or a client that cannot be built: no port, and the leg runs as before.
    assert.equal(await takeWitnessPort('J4.a',{...env,SUPABASE_URL:'https://outside.example'},{createClient}),undefined);
    assert.equal(await takeWitnessPort('J4.a',env,{createClient:()=>{throw new Error('x');}}),undefined);
    assert.equal(await takeWitnessPort('J4.a',{...env,RUNNER_TEMP:path.join(temp,'missing')},{createClient}),undefined);
});

// Review finding (16 Dec): J7.b/c run TWO witnesses (the blocked-phase zero, then the final one take) through one port. Each can
// need a full listing: at 5,000 users that is 26 pages, one re-read and four table reads = 31 sends, so 62 for both. The port must
// allow both worst cases, and still refuse past that fixed number.
test('J7.b/c ports allow both witness phases a full worst case; a single-witness leg keeps one', async t=>{
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'take-witness-budget-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={...hostedEnv,RUNNER_TEMP:temp};
    const url='https://'+readbackContract.host+'/x';
    const sendsAllowed=async id=>{
        let fetchImpl;
        const made=[];
        const createClient=(u,k,options)=>{made.push(options);return {from(){},auth:{admin:{}}};};
        await takeWitnessPort(id,env,{createClient,fetchImpl:async()=>({ok:true})});
        fetchImpl=made[0].global.fetch;
        let n=0;
        for (;;) { try { await fetchImpl(url); n+=1; } catch (e) { assert.match(String(e?.message??e),/ADMIN_ALLOWANCE/); return n; } }
    };
    const worstOneWitness=50+1+4;                       // account-lookup maxPages, the re-read, two looks of two reads
    for (const id of ['J7.b','J7.c']) {
        const n=await sendsAllowed(id);
        assert.ok(n>=2*31,`${id}: the 5,000-user case needs 62 sends, got ${n}`);
        assert.ok(n>=2*worstOneWitness,`${id}: both witnesses' worst case is ${2*worstOneWitness}, got ${n}`);
        assert.ok(Number.isSafeInteger(n)&&n<=2*60,`${id}: still a fixed, bounded number (${n})`);
    }
    assert.equal(await sendsAllowed('J4.a'),60,'J4.a has one witness and keeps one allowance');
});

// J7.b/c (Sam, 15 Dec): zero takes while the download is blocked, exactly one after recovery. Both phases stay in the contract.
test('J7.b/c publish PASS only with BOTH the blocked-phase zero and the final one take verified', ()=>{
    const seal=(id,witness,reason)=>({schema:WITNESS_SCHEMA,dispatchId:id,runId:RUN,attempt:1,servedSha,sourceSha:sha,scope:'evidence-only',witness,reason});
    for (const id of ['J7.b','J7.c']) {
        const base={admitted:true,executed:true,stop:null,telemetryVerified:true,legs:{[id]:{outcome:'PASS'}},suites:null};
        // J7.c (Sam, 12-18): its blocked claim is the one held offline lease, plus the reconnect clear before Retry.
        const claim=id==='J7.c'?'held_lease_while_offline':'no_take_while_blocked';
        const final=seal(id,'verified','one_saved_take'), zero=seal(id,'verified',claim);
        const extra=id==='J7.c'?{reconnectWitness:seal(id,'verified','lease_cleared_online')}:{};
        const both=publishOrdinary({...base,takeWitness:final,blockedWitness:zero,...extra},id);
        assert.deepEqual([both.legs,both.reason],[{[id]:'PASS'},'scored-settled-receipts'],id);
        assert.deepEqual(both.blockedWitness,{scope:'evidence-only',witness:'verified',reason:claim});
        if (id==='J7.c') {
            assert.deepEqual(both.reconnectWitness,{scope:'evidence-only',witness:'verified',reason:'lease_cleared_online'});
            for (const [name,over] of [['no reconnect look',{reconnectWitness:undefined}],
                ['the lease never cleared',{reconnectWitness:seal(id,'refused','lease_not_cleared')}],
                ['the lease-free zero is not J7.c\'s claim',{blockedWitness:seal(id,'verified','no_take_while_blocked')}],
                ['a J7.b-sealed clear',{reconnectWitness:seal('J7.b','verified','lease_cleared_online')}]]) {
                const out=publishOrdinary({...base,takeWitness:final,blockedWitness:zero,...extra,...over},id);
                assert.deepEqual([out.legs,out.reason],[{[id]:'HOLD'},'saved-take-witness-not-verified'],`${id}: ${name}`);
            }
        }
        for (const [name,over] of [
            ['no blocked-phase look', {takeWitness:final}],
            ['the blocked phase saw a take', {takeWitness:final,blockedWitness:seal(id,'refused','take_while_blocked')}],
            ['the blocked phase was never asked', {takeWitness:final,blockedWitness:seal(id,'absent','no_handoff')}],
            ['the final look in the blocked slot', {takeWitness:final,blockedWitness:final}],
            ['the blocked zero in the final slot', {takeWitness:zero,blockedWitness:zero}],
            ['no final look', {blockedWitness:zero}],
        ]) {
            const out=publishOrdinary({...base,...extra,...over},id);
            assert.deepEqual([out.legs,out.reason],[{[id]:'HOLD'},'saved-take-witness-not-verified'],`${id}: ${name}`);
        }
    }
    // J4.a has no blocked phase: its final witness alone decides, as before.
    const j4={admitted:true,executed:true,stop:null,telemetryVerified:true,legs:{'J4.a':{outcome:'PASS'}},suites:null,
        takeWitness:{...SEALED,witness:'verified',reason:'one_saved_take'}};
    assert.deepEqual(publishOrdinary(j4,'J4.a').legs,{'J4.a':'PASS'});
});
