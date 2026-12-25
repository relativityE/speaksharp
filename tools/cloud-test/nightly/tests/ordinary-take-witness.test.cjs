"use strict";
// J4.a (Retry Save after a lost request) claims "exactly one take saved". The browser test checks that itself; nothing
// outside the test did. These tests pin the parent's own witness of that one claim, read before the test deletes its
// account: the owner is found from the parent's reservation (never from anything the child wrote), the take state must be
// at rest (no lease, every take terminal, identical on two reads), and only then is "one saved take" verified.
// Every way it can fall short is `refused` with a fixed reason; it never deletes, closes or changes anything.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {
    CEILING_MS, HANDOFF_POLL_MS, REQUEST_DEADLINE_MS, SETTLE_PAUSE_MS, READY_FILE, WITNESSED_FILE, WITNESS_LABELS, WITNESS_REASONS, WITNESS_SCHEMA, reservedOwner, sealTakeWitness, takeWitnessQualifies, watchTakeHandoff,
    witnessOneSavedTake, witnessNoTakeWhileBlocked, witnessHeldLeaseWhileOffline, startLeaseDigest, witnessLeaseClearedAfterReconnect,
    RECONNECT_FILE, RECONNECT_REFUSED_FILE, RECONNECT_WITNESSED_FILE, BLOCKED_FILE, BLOCKED_REFUSED_FILE, BLOCKED_WITNESSED_FILE, BLOCKED_PHASE_LEGS,
}=require('../ordinary-take-witness.cjs');

const RUN='49300000001';
const DOMAIN='rwt.example.org';
const BINDING=Object.freeze({repository:'relativityE/speaksharp',
    workflow:'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',runId:RUN,runAttempt:'1',role:'rwt-journey'});
const STAMP='1797300000000';
const EMAIL=`rwt-journey-save-retry-request-lost-${STAMP}-${RUN}@${DOMAIN}`;
const UID='11111111-aaaa-4bbb-8ccc-000000000001';
const SECRET='leak-5c1e77';
const RESERVED=Object.freeze({email:EMAIL,prefix:'rwt-journey-',binding:BINDING});
const account=(over={})=>({id:UID,email:EMAIL,app_metadata:{ct_run:{...BINDING}},...over});
const take=(n,status='completed')=>({id:`22222222-aaaa-4bbb-8ccc-00000000000${n}`,status});

/** A scripted admin client. `takes`/`leases` may be arrays of answers, one per read; the last repeats. */
function fakeAdmin({users=[account()],reread,takes=[[take(1)]],leases=[[]],listError=false,takesError=null,leasesError=null,hang=null}={}) {
    const calls=[];
    const next=(list)=>list.length>1?list.shift():list[0];
    const takeAnswers=[...takes], leaseAnswers=[...leases];
    const table=(name)=>({select:(cols)=>({eq:async(col,val)=>{
        calls.push(`${name}.select(${cols}).eq(${col})`);
        if (hang===name) return new Promise(()=>{});
        if (name==='sessions') { if (takesError) return {data:null,error:{code:takesError,message:SECRET}}; return {data:next(takeAnswers),error:null}; }
        if (leasesError) return {data:null,error:{code:leasesError,message:SECRET}};
        return {data:next(leaseAnswers),error:null};
    }})});
    const admin={
        auth:{admin:{
            listUsers:async({page,perPage})=>{
                calls.push('listUsers');
                if (hang==='listUsers') return new Promise(()=>{});
                if (listError) return {data:null,error:{message:SECRET}};
                return {data:{users:page===1?users:[]},error:null};
            },
            getUserById:async(id)=>{
                calls.push('getUserById');
                if (hang==='getUserById') return new Promise(()=>{});
                if (reread!==undefined) return reread;
                const user=users.find(u=>u.id===id);
                return user?{data:{user},error:null}:{data:{user:null},error:{status:404,message:SECRET}};
            },
            deleteUser:async()=>{ calls.push('deleteUser'); return {data:null,error:null}; },
        }},
        from:(name)=>{
            const t=table(name);
            return {...t,update:()=>{calls.push(`${name}.update`);return t;},delete:()=>{calls.push(`${name}.delete`);return t;},insert:()=>{calls.push(`${name}.insert`);return t;}};
        },
    };
    return {admin,calls};
}
const witness=(opts,over={})=>{
    const f=fakeAdmin(opts);
    return witnessOneSavedTake({admin:f.admin,reserved:RESERVED,pause:async()=>{},requestDeadlineMs:50,...over}).then(result=>({result,calls:f.calls}));
};
const writes=(calls)=>calls.filter(c=>/update|delete|insert|deleteUser/.test(c));

test('one saved take at rest is verified, with reads only and nothing the child wrote', async()=>{
    const {result,calls}=await witness();
    assert.deepEqual(result,{witness:'verified',reason:'one_saved_take',takes:1,leases:0});
    assert.deepEqual(writes(calls),[]);
    // Listing, the re-read by id, then takes and leases twice.
    assert.deepEqual(calls,['listUsers','getUserById',
        'sessions.select(id,status).eq(user_id)','active_recording_lease.select(lease_id,started_at,heartbeat_at).eq(user_id)',
        'sessions.select(id,status).eq(user_id)','active_recording_lease.select(lease_id,started_at,heartbeat_at).eq(user_id)']);
});

test('the reasons are a closed, frozen list and every refusal uses one of them', ()=>{
    assert.ok(Object.isFrozen(WITNESS_REASONS));
    assert.deepEqual([...WITNESS_REASONS],['one_saved_take','reservation_invalid','owner_unreadable','owner_missing','owner_ambiguous',
        'owner_not_run_owned','owner_reread_failed','owner_mismatch','owner_unbound','takes_unreadable','leases_unreadable',
        'writer_active','state_moved','no_take','several_takes','take_not_saved','deadline','handoff_invalid',
        'no_take_while_blocked','take_while_blocked','held_lease_while_offline','lease_cleared_online',
        'lease_not_held','lease_moved','lease_not_cleared','lease_unbound']);
    for (const reason of WITNESS_REASONS) assert.match(reason,/^[a-z_]{1,24}$/);
});

test('NEGATIVE CONTROL: every shortfall is refused by name, and nothing is ever written or deleted', async()=>{
    const other={...BINDING,runId:'49300000002'};
    const cases=[
        // The owner comes from the parent's reservation and must be exactly one bound account.
        ['owner_unreadable',{listError:true}],
        ['owner_missing',{users:[]}],
        ['owner_missing',{users:[account({email:EMAIL.replace(STAMP,'1797300000001')})]}],
        ['owner_ambiguous',{users:[account(),account({id:'11111111-aaaa-4bbb-8ccc-000000000002'})]}],
        ['owner_unreadable',{users:[account({id:''})]}],
        ['owner_reread_failed',{reread:{data:{user:null},error:{status:500,message:SECRET}}}],
        ['owner_reread_failed',{reread:{data:{user:null},error:null}}],
        ['owner_mismatch',{reread:{data:{user:account({email:`rwt-journey-other-${STAMP}-${RUN}@${DOMAIN}`})},error:null}}],
        ['owner_mismatch',{reread:{data:{user:account({id:'11111111-aaaa-4bbb-8ccc-000000000009'})},error:null}}],
        ['owner_unbound',{users:[account({app_metadata:{}})]}],
        ['owner_unbound',{users:[account({app_metadata:{ct_run:other}})]}],
        ['owner_unbound',{users:[account({app_metadata:{ct_run:{...BINDING,runAttempt:'2'}}})]}],
        ['owner_unbound',{users:[account({app_metadata:{ct_run:{...BINDING,extra:SECRET}}})]}],
        ['owner_unbound',{users:[account({app_metadata:{ct_run:{runId:RUN}}})]}],
        // Each read must answer with a list.
        ['takes_unreadable',{takesError:'42501'}],
        ['takes_unreadable',{takes:[null]}],
        ['takes_unreadable',{takes:[[{id:SECRET}]]}],
        ['takes_unreadable',{takes:[[take(1)],null]}],
        ['leases_unreadable',{leasesError:'42501'}],
        ['leases_unreadable',{leases:['x']}],
        // The finalization boundary is proven from the database, not from a marker: no writer may be left.
        ['writer_active',{leases:[[{lease_id:SECRET}]]}],
        ['writer_active',{takes:[[take(1,'active')]]}],
        ['writer_active',{takes:[[take(1),take(2,'active')]]}],
        ['writer_active',{takes:[[take(1,'paused')]]}],
        ['state_moved',{takes:[[take(1)],[take(1),take(2)]]}],
        ['state_moved',{takes:[[take(1,'failed')],[take(1,'completed')]]}],
        ['state_moved',{takes:[[],[take(1)]]}],
        ['writer_active',{leases:[[],[{lease_id:'x'}]]}],
        // The claim itself: exactly one take, saved.
        ['no_take',{takes:[[]]}],
        ['several_takes',{takes:[[take(1),take(2)]]}],
        ['take_not_saved',{takes:[[take(1,'failed')]]}],
    ];
    for (const [reason,opts] of cases) {
        const {result,calls}=await witness(opts);
        assert.deepEqual({reason,witness:result.witness,got:result.reason},{reason,witness:'refused',got:reason},JSON.stringify(opts));
        assert.deepEqual(writes(calls),[],reason);
        assert.ok(!JSON.stringify(result).includes(SECRET),reason);
        assert.ok(WITNESS_REASONS.includes(result.reason));
    }
});

test('a read that never answers is refused at its deadline; the witness cannot outlast its own ceiling', async()=>{
    for (const hang of ['listUsers','getUserById','sessions','active_recording_lease']) {
        const started=Date.now();
        const {result}=await witness({hang},{requestDeadlineMs:20});
        assert.deepEqual({hang,...result},{hang,witness:'refused',reason:'deadline',takes:null,leases:null});
        assert.ok(Date.now()-started<1000);
    }
    // The overall ceiling refuses before another request is started.
    let clock=0;
    const {result,calls}=await witness({}, {now:()=>(clock+=400),ceilingMs:1000});
    assert.equal(result.reason,'deadline');
    assert.ok(calls.length<6);
});

test('the second look happens after the pause, and a pause that throws refuses', async()=>{
    const order=[];
    const f=fakeAdmin();
    const result=await witnessOneSavedTake({admin:f.admin,reserved:RESERVED,requestDeadlineMs:50,
        pause:async(ms)=>{order.push(`pause:${ms}:${f.calls.length}`);}});
    assert.equal(result.witness,'verified');
    assert.deepEqual(order,['pause:3000:4']);
    const broken=await witnessOneSavedTake({admin:fakeAdmin().admin,reserved:RESERVED,requestDeadlineMs:50,pause:async()=>{throw new Error(SECRET);}});
    assert.deepEqual(broken,{witness:'refused',reason:'deadline',takes:null,leases:null});
});

test('the reservation fixes the owner before the child runs: leg label, parent stamp, run and domain', ()=>{
    const owner=reservedOwner({label:'save-retry-request-lost',stamp:STAMP,runId:RUN,attempt:'1',domain:DOMAIN,
        repository:BINDING.repository,workflow:BINDING.workflow});
    assert.deepEqual(owner,{email:EMAIL,prefix:'rwt-journey-',binding:BINDING});
    assert.ok(Object.isFrozen(owner)&&Object.isFrozen(owner.binding));
    for (const bad of [{label:''},{label:'Save Retry'},{label:'a@b'},{stamp:'17973'},{stamp:'x'.repeat(13)},{runId:'0'},{runId:'abc'},
        {attempt:'0'},{attempt:'x'},{domain:'example'},{domain:'a b.org'},{repository:'x'},{workflow:'nightly-node.yml'}]) {
        assert.equal(reservedOwner({label:'save-retry-request-lost',stamp:STAMP,runId:RUN,attempt:'1',domain:DOMAIN,
            repository:BINDING.repository,workflow:BINDING.workflow,...bad}),null,JSON.stringify(bad));
    }
});

test('an invalid reservation is refused before any request', async()=>{
    for (const reserved of [null,{},{...RESERVED,email:'x'},{...RESERVED,prefix:''},{...RESERVED,binding:{runId:RUN}},
        {...RESERVED,email:`someone-${STAMP}-${RUN}@${DOMAIN}`}]) {
        const f=fakeAdmin();
        const result=await witnessOneSavedTake({admin:f.admin,reserved,pause:async()=>{},requestDeadlineMs:50});
        assert.deepEqual(result,{witness:'refused',reason:'reservation_invalid',takes:null,leases:null});
        assert.deepEqual(f.calls,[]);
    }
});

test('the sealed witness is bound to the run, attempt, leg and build, and carries nothing else', ()=>{
    const identity={dispatchId:'J4.a',runId:RUN,attempt:1,servedSha:'a'.repeat(40),sourceSha:'b'.repeat(40)};
    const sealed=sealTakeWitness(identity,{witness:'verified',reason:'one_saved_take',takes:1,leases:0});
    assert.deepEqual(sealed,{schema:WITNESS_SCHEMA,...identity,scope:'evidence-only',witness:'verified',reason:'one_saved_take'});
    assert.ok(Object.isFrozen(sealed));
    // No handoff, or a parent that never produced a result: absent, never verified.
    assert.deepEqual(sealTakeWitness(identity,null),{schema:WITNESS_SCHEMA,...identity,scope:'evidence-only',witness:'absent',reason:'no_handoff'});
    // A forged or malformed result cannot become verified, and cannot smuggle text.
    for (const forged of [{witness:'verified',reason:SECRET},{witness:'verified',reason:'no_take'},{witness:'verified'},
        {witness:'passed',reason:'one_saved_take'},{witness:'refused',reason:'one_saved_take'},{witness:'refused',reason:SECRET},'verified',7]) {
        const out=sealTakeWitness(identity,forged);
        assert.equal(out.witness,'refused');
        assert.equal(out.reason,'reservation_invalid');
        assert.ok(!JSON.stringify(out).includes(SECRET));
    }
    for (const bad of [{dispatchId:'J9'},{runId:'x'},{attempt:0},{servedSha:'abc'},{sourceSha:''}]) {
        assert.equal(sealTakeWitness({...identity,...bad},{witness:'verified',reason:'one_saved_take',takes:1,leases:0}),null);
    }
});

test('NEGATIVE CONTROL (review): an early signal sees one saved take, then a later write lands, so a verified witness never qualifies a leg', async()=>{
    // Two stable looks prove the state at those looks, not that the browser has finished writing. Here both looks see the one
    // completed take and no lease, and a second take is written afterwards: the witness had already said `verified`.
    const answers=[[take(1)],[take(1)],[take(1),take(2)]];
    const f=fakeAdmin({takes:answers});
    const early=await witnessOneSavedTake({admin:f.admin,reserved:RESERVED,pause:async()=>{},requestDeadlineMs:50});
    assert.deepEqual(early,{witness:'verified',reason:'one_saved_take',takes:1,leases:0});
    const later=await f.admin.from('sessions').select('id,status').eq('user_id',UID);
    assert.equal(later.data.length,2);
    // So the witness is evidence only: nothing built from it may count a leg as passed, whatever it says.
    const identity={dispatchId:'J4.a',runId:RUN,attempt:1,servedSha:'a'.repeat(40),sourceSha:'b'.repeat(40)};
    const sealed=sealTakeWitness(identity,early);
    assert.equal(sealed.scope,'evidence-only');
    for (const candidate of [sealed,early,{...sealed,scope:'qualifying'},{...sealed,qualifies:true},{witness:'verified'},null,undefined,'verified']) {
        assert.equal(takeWitnessQualifies(candidate),false);
    }
});

const VERIFIED=Object.freeze({witness:'verified',reason:'one_saved_take',takes:1,leases:0});
const tmp=()=>fs.mkdtemp(path.join(os.tmpdir(),'take-witness-'));
const exists=async(file)=>fs.lstat(file).then(()=>true,()=>false);

test('the handoff: the parent looks once on `ready`, then releases the test with `witnessed`', async()=>{
    const dir=await tmp();
    let looks=0, polls=0;
    const result=await watchTakeHandoff({dir,done:()=>false,witness:async()=>{looks+=1;return VERIFIED;},
        wait:async()=>{polls+=1;if(polls===3)await fs.writeFile(path.join(dir,READY_FILE),'');}});
    assert.deepEqual(result,VERIFIED);
    assert.equal(looks,1);
    assert.equal((await fs.lstat(path.join(dir,WITNESSED_FILE))).size,0);
    assert.deepEqual(WITNESS_LABELS,{'J4.a':'save-retry-request-lost','J7.b':'adverse-download-fails','J7.c':'adverse-offline-mid-download'});
    assert.deepEqual([...BLOCKED_PHASE_LEGS],['J7.b','J7.c']);
});

test('NEGATIVE CONTROL: no handoff, a bad `ready`, a failing parent, each is named and none holds the test', async()=>{
    // The browser ends with no `ready`: no handoff, the parent never looks, and nothing is written.
    let dir=await tmp(), looks=0, over=false;
    let result=await watchTakeHandoff({dir,done:()=>over,witness:async()=>{looks+=1;return VERIFIED;},wait:async()=>{over=true;}});
    assert.equal(result,null); assert.equal(looks,0); assert.equal(await exists(path.join(dir,WITNESSED_FILE)),false);
    // `ready` with content, as a link, or as a directory is not a request: refused, never looked at, and the test is released.
    for (const plant of [
        async d=>fs.writeFile(path.join(d,READY_FILE),'verified'),
        async d=>{await fs.writeFile(path.join(d,'x'),'');await fs.symlink(path.join(d,'x'),path.join(d,READY_FILE));},
        async d=>fs.mkdir(path.join(d,READY_FILE)),
    ]) {
        dir=await tmp(); looks=0; await plant(dir);
        result=await watchTakeHandoff({dir,done:()=>false,witness:async()=>{looks+=1;return VERIFIED;},wait:async()=>{}});
        assert.deepEqual(result,{witness:'refused',reason:'handoff_invalid',takes:null,leases:null});
        assert.equal(looks,0); assert.equal(await exists(path.join(dir,WITNESSED_FILE)),true);
    }
    // A parent whose look throws still releases the test.
    dir=await tmp(); await fs.writeFile(path.join(dir,READY_FILE),'');
    result=await watchTakeHandoff({dir,done:()=>false,witness:async()=>{throw new Error(SECRET);},wait:async()=>{}});
    assert.deepEqual(result,{witness:'refused',reason:'deadline',takes:null,leases:null});
    assert.equal(await exists(path.join(dir,WITNESSED_FILE)),true);
    // A `witnessed` the test planted itself does nothing: the result is still the parent's own.
    dir=await tmp(); await fs.writeFile(path.join(dir,READY_FILE),''); await fs.writeFile(path.join(dir,WITNESSED_FILE),'');
    result=await watchTakeHandoff({dir,done:()=>false,witness:async()=>({witness:'refused',reason:'no_take',takes:0,leases:0}),wait:async()=>{}});
    assert.equal(result.reason,'no_take');
    // Unusable inputs are refused before anything is read.
    for (const bad of [{dir:'relative'},{witness:null},{done:null},{wait:null}]) {
        assert.equal((await watchTakeHandoff({dir:await tmp(),witness:async()=>VERIFIED,done:()=>true,wait:async()=>{},...bad})).reason,'handoff_invalid');
    }
});

test('the parent stops before the test stops waiting, even on a slow listing (review)', async()=>{
    // A timer can look up to 1 ms early, so each lower limit sits at least 10 ms under the time it proves.
    // Real timers, scaled down: a 300 ms ceiling over reads that each take 80 ms. A listing of full pages never ends, so only
    // the ceiling can stop it; a request already in flight at the ceiling is cut there, not at its own 250 ms deadline.
    const slow=(ms,answer)=>()=>new Promise(resolve=>setTimeout(()=>resolve(answer()),ms));
    const fullPage=()=>({data:{users:Array.from({length:200},(_,i)=>({id:`u${i}`,email:`other-${i}@${DOMAIN}`}))},error:null});
    for (const [name,admin] of [
        ['a listing that never ends',{from(){},auth:{admin:{listUsers:slow(80,fullPage),getUserById:async()=>null}}}],
        ['one request that outlives the ceiling',{from(){},auth:{admin:{listUsers:slow(5000,fullPage),getUserById:async()=>null}}}],
    ]) {
        const started=performance.now();
        const result=await witnessOneSavedTake({admin,reserved:RESERVED,pause:async()=>{},requestDeadlineMs:250,ceilingMs:300});
        const elapsed=performance.now()-started;
        assert.deepEqual(result,{witness:'refused',reason:name.startsWith('a listing')?'deadline':'deadline',takes:null,leases:null},name);
        assert.ok(elapsed>=240&&elapsed<300+120,`${name}: ended at ${elapsed} ms, within the 300 ms ceiling plus timer slack`);
    }
    // A request already in flight at the ceiling is cut AT the ceiling, not at its own later deadline: the first page takes
    // 150 ms, the second never answers, each request may take 600 ms and the ceiling is 300 ms. Cut at the ceiling it ends near
    // 300 ms; left to its own deadline it would end near 750 ms.
    {
        let page=0;
        const admin={from(){},auth:{admin:{getUserById:async()=>null,
            listUsers:()=>(page++===0?slow(150,fullPage)():new Promise(()=>{}))}}};
        const started=performance.now();
        const result=await witnessOneSavedTake({admin,reserved:RESERVED,pause:async()=>{},requestDeadlineMs:600,ceilingMs:300});
        const elapsed=performance.now()-started;
        assert.deepEqual([result.reason,page],['deadline',2]);
        assert.ok(elapsed>=280&&elapsed<520,`in-flight request: ended at ${elapsed} ms, at the 300 ms ceiling and well before 750 ms`);
    }
    // The settle pause is started only when it fits. The clock is set by the listing: with 2 s left of a 10 s ceiling the 3 s
    // pause is refused and never started; with 4 s left it runs once and the witness completes.
    for (const [at,reason,pauses] of [[8_000,'deadline',0],[6_000,'one_saved_take',1]]) {
        let paused=0, clock=0;
        const f=fakeAdmin();
        const list=f.admin.auth.admin.listUsers;
        f.admin.auth.admin.listUsers=async(paging)=>{ clock=at; return list(paging); };
        const r=await witnessOneSavedTake({admin:f.admin,reserved:RESERVED,requestDeadlineMs:50,ceilingMs:10_000,
            now:()=>clock,pause:async()=>{paused+=1;}});
        assert.deepEqual([r.reason,paused],[reason,pauses],`listing ends at ${at} ms`);
    }
    // The shipped numbers: the parent's ceiling, plus one poll before it notices `ready`, ends inside the test's wait; the
    // test's wait ends inside its step bound; and the step bound is what the launcher budget counts.
    const fs2=require('node:fs'),root=path.resolve(__dirname,'../../../..');
    const num=(file,re)=>Number(re.exec(fs2.readFileSync(path.join(root,file),'utf8'))[1].replace(/_/g,''));
    const testWait=num('tests/live/helpers/rwtParentWitness.ts',/export const PARENT_WITNESS_POLL_MS = ([\d_]+);/);
    const stepBound=num('tests/live/rwt-save-retry-recovery.live.spec.ts',/const PARENT_WITNESS_STEP_MS = ([\d_]+);/);
    assert.deepEqual([CEILING_MS,HANDOFF_POLL_MS,testWait,stepBound],[35_000,250,40_000,45_000]);
    assert.ok(CEILING_MS+2*HANDOFF_POLL_MS<testWait&&testWait<stepBound);
    assert.ok(REQUEST_DEADLINE_MS<CEILING_MS&&SETTLE_PAUSE_MS<CEILING_MS);
    const spec=fs2.readFileSync(path.join(root,'tests/live/rwt-save-retry-recovery.live.spec.ts'),'utf8');
    assert.equal(spec.split("if (j4a) await steps.step('J4.a parent witness', (alive) => awaitParentTakeWitness({ alive }), PARENT_WITNESS_STEP_MS);").length,2,'one step, J4.a only');
    assert.ok(spec.indexOf("steps.step('owned pages closed'")<spec.indexOf("'J4.a parent witness'")&&spec.indexOf("'J4.a parent witness'")<spec.indexOf('finalizeOwnedCleanup(steps,'),
        'after every owned page is closed, before the owned cleanup');
});

// J7.b/c (Sam, 15 Dec): a server-side, run-owned zero before recovery may start. Telemetry only corroborates.
const LEASE='3f6c1d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const blockedWitness=(opts,over={},fn=witnessNoTakeWhileBlocked)=>{
    const f=fakeAdmin(opts);
    return fn({admin:f.admin,reserved:RESERVED,pause:async()=>{},requestDeadlineMs:50,...over}).then(result=>({result,calls:f.calls}));
};
test('J7.b/c blocked phase: no take and no lease on both looks is verified, with reads only', async()=>{
    const {result,calls}=await blockedWitness({takes:[[]]});
    assert.deepEqual(result,{witness:'verified',reason:'no_take_while_blocked',takes:0,leases:0});
    assert.deepEqual(writes(calls),[]);
    assert.equal(calls.filter(c=>c.startsWith('sessions')).length,2);
    // J7.c (Sam, 12-18): offline, the one pre-download lease held unchanged across both looks; after reconnect, none.
    const held=[{lease_id:LEASE,started_at:'2026-12-18T12:00:00Z',heartbeat_at:'2026-12-18T12:00:00Z'}];
    // Exact attempt binding (Sam, 12-18): verified only when the row's id hashes to this Start's digest.
    const digest=startLeaseDigest(RESERVED.binding,LEASE);
    assert.equal(digest,require('node:crypto').createHash('sha256').update(`${RESERVED.binding.runId}:${RESERVED.binding.runAttempt}:${LEASE}`).digest('hex'));
    const offline=await blockedWitness({takes:[[]],leases:[held]},{leaseDigest:digest},witnessHeldLeaseWhileOffline);
    assert.deepEqual(offline.result,{witness:'verified',reason:'held_lease_while_offline',takes:0,leases:1});
    for (const [name,over] of [['no digest (count + owner only)',{}],['another Start\'s digest',{leaseDigest:'0'.repeat(64)}],
        ['a malformed digest',{leaseDigest:digest.toUpperCase()}],['the id itself, not its digest',{leaseDigest:LEASE}],
        ['the id bare, unbound to run and attempt',{leaseDigest:require('node:crypto').createHash('sha256').update(LEASE).digest('hex')}],
        ['the same id under another attempt',{leaseDigest:startLeaseDigest({...RESERVED.binding,runAttempt:'2'},LEASE)}]]) {
        const r=(await blockedWitness({takes:[[]],leases:[held]},over,witnessHeldLeaseWhileOffline)).result;
        assert.deepEqual([r.witness,r.reason],['refused','lease_unbound'],name);
    }
    assert.deepEqual(writes(offline.calls),[]);
    assert.equal(JSON.stringify(offline.result).includes(LEASE),false,'the lease id stays in memory');
    const cleared=await blockedWitness({takes:[[]]},{},witnessLeaseClearedAfterReconnect);
    assert.deepEqual(cleared.result,{witness:'verified',reason:'lease_cleared_online',takes:0,leases:0});
    assert.deepEqual(writes(cleared.calls),[]);
});
test('NEGATIVE CONTROL: J7.b/c blocked phase refuses any take, any lease and every owner shortfall', async()=>{
    for (const [name,opts,reason] of [
        ['a saved take already', {takes:[[take(1)]]}, 'take_while_blocked'],
        ['a failed take already', {takes:[[take(1,'failed')]]}, 'take_while_blocked'],
        ['an open take already', {takes:[[take(1,'active')]]}, 'take_while_blocked'],
        ['a take lands between the looks', {takes:[[],[take(1,'active')]]}, 'take_while_blocked'],
        ['a take seen on the first look and gone by the second', {takes:[[take(1,'active')],[]]}, 'take_while_blocked'],
        ['a recording lease', {takes:[[]],leases:[[{lease_id:'x'}]]}, 'writer_active'],
        ['a lease appears between the looks', {takes:[[]],leases:[[],[{lease_id:'x'}]]}, 'writer_active'],
        ['the owner is missing', {users:[],takes:[[]]}, 'owner_missing'],
        ['the owner is unbound', {users:[account({app_metadata:{}})],takes:[[]]}, 'owner_unbound'],
        ['takes unreadable', {takes:[[]],takesError:'42501'}, 'takes_unreadable'],
    ]) {
        const {result,calls}=await blockedWitness(opts);
        assert.equal(result.witness,'refused',name);
        assert.equal(result.reason,reason,name);
        assert.deepEqual(writes(calls),[],name);
        assert.equal(JSON.stringify(result).includes(SECRET),false,name);
    }
    // J7.c (Sam, 12-18): only the exact held lease, unchanged, with no take; never an arbitrary writer. Then it must clear.
    const row=(over={})=>({lease_id:LEASE,started_at:'2026-12-18T12:00:00Z',heartbeat_at:'2026-12-18T12:00:00Z',...over});
    for (const [name,opts,reason,fn] of [
        ['offline: no lease at all', {takes:[[]]}, 'lease_not_held', witnessHeldLeaseWhileOffline],
        ['offline: the lease is gone by the second look', {takes:[[]],leases:[[row()],[]]}, 'lease_not_held', witnessHeldLeaseWhileOffline],
        ['offline: a second lease', {takes:[[]],leases:[[row(),row({lease_id:SECRET})]]}, 'writer_active', witnessHeldLeaseWhileOffline],
        ['offline: the lease was renewed between looks', {takes:[[]],leases:[[row()],[row({heartbeat_at:'2026-12-18T12:00:05Z'})]]}, 'lease_moved', witnessHeldLeaseWhileOffline],
        ['offline: a new holder replaced it', {takes:[[]],leases:[[row()],[row({lease_id:'4f6c1d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f'})]]}, 'lease_moved', witnessHeldLeaseWhileOffline],
        ['offline: a malformed lease row', {takes:[[]],leases:[[{lease_id:SECRET}]]}, 'lease_moved', witnessHeldLeaseWhileOffline],
        ['offline: a take with the lease', {takes:[[take(1,'active')]],leases:[[row()]]}, 'take_while_blocked', witnessHeldLeaseWhileOffline],
        ['reconnect: the lease is still held', {takes:[[]],leases:[[row()]]}, 'lease_not_cleared', witnessLeaseClearedAfterReconnect],
        ['reconnect: a lease reappears', {takes:[[]],leases:[[],[row()]]}, 'lease_not_cleared', witnessLeaseClearedAfterReconnect],
        ['reconnect: a take before Retry', {takes:[[take(1)]]}, 'take_while_blocked', witnessLeaseClearedAfterReconnect],
        ['reconnect: the owner is unbound', {users:[account({app_metadata:{}})],takes:[[]]}, 'owner_unbound', witnessLeaseClearedAfterReconnect],
    ]) {
        const {result,calls}=await blockedWitness(opts,{},fn);
        assert.equal(result.witness,'refused',name);
        assert.equal(result.reason,reason,name);
        assert.deepEqual(writes(calls),[],name);
        assert.equal(/3f6c1d2e|4f6c1d2e/.test(JSON.stringify(result))||JSON.stringify(result).includes(SECRET),false,name);
    }
});
test('the blocked-phase handoff uses its own file pair, and an unknown pair is refused before anything is read', async()=>{
    const dir=await tmp();
    let looks=0, polls=0;
    const verified={witness:'verified',reason:'no_take_while_blocked',takes:0,leases:0};
    const result=await watchTakeHandoff({dir,done:()=>false,files:{ready:BLOCKED_FILE,witnessed:BLOCKED_WITNESSED_FILE},
        witness:async()=>{looks+=1;return verified;},
        wait:async()=>{polls+=1;if(polls===2)await fs.writeFile(path.join(dir,BLOCKED_FILE),'');}});
    assert.deepEqual(result,verified); assert.equal(looks,1);
    assert.equal(await exists(path.join(dir,BLOCKED_WITNESSED_FILE)),true);
    assert.equal(await exists(path.join(dir,WITNESSED_FILE)),false,'the final handoff is untouched');
    // A final `ready` is not a blocked-phase request, and a mismatched or unknown pair is refused.
    const other=await tmp(); await fs.writeFile(path.join(other,READY_FILE),'');
    let over=false;
    assert.equal(await watchTakeHandoff({dir:other,done:()=>over,files:{ready:BLOCKED_FILE,witnessed:BLOCKED_WITNESSED_FILE},
        witness:async()=>{looks+=1;return verified;},wait:async()=>{over=true;}}),null);
    for (const files of [{ready:READY_FILE,witnessed:BLOCKED_WITNESSED_FILE},{ready:'../x',witnessed:'y'},null]) {
        assert.deepEqual(await watchTakeHandoff({dir,done:()=>false,files,witness:async()=>{looks+=1;return verified;},wait:async()=>{}}),
            {witness:'refused',reason:'handoff_invalid',takes:null,leases:null});
    }
    assert.equal(looks,1);
});
test('sealing the blocked-phase claim: only J7.b/c, only its own verified shape', ()=>{
    const id={dispatchId:'J7.b',runId:RUN,attempt:1,servedSha:'a'.repeat(40),sourceSha:'b'.repeat(40)};
    const ok={witness:'verified',reason:'no_take_while_blocked',takes:0,leases:0};
    assert.equal(sealTakeWitness(id,ok,'no_take_while_blocked').witness,'verified');
    assert.equal(sealTakeWitness(id,ok,'no_take_while_blocked').reason,'no_take_while_blocked');
    assert.equal(sealTakeWitness({...id,dispatchId:'J4.a'},ok,'no_take_while_blocked'),null,'J4.a has no blocked phase');
    assert.equal(sealTakeWitness(id,ok,'something_else'),null);
    // The final claim's verified shape never seals the blocked claim, and the other way round.
    assert.equal(sealTakeWitness(id,{witness:'verified',reason:'one_saved_take',takes:1,leases:0},'no_take_while_blocked').witness,'refused');
    assert.equal(sealTakeWitness(id,ok).witness,'refused');
    assert.equal(sealTakeWitness(id,{...ok,takes:1},'no_take_while_blocked').witness,'refused');
    assert.equal(sealTakeWitness(id,{witness:'refused',reason:'no_take_while_blocked'},'no_take_while_blocked').reason,'reservation_invalid');
    assert.equal(sealTakeWitness(id,null,'no_take_while_blocked').witness,'absent');
    // J7.c (Sam, 12-18): its blocked claim is the held lease, then the reconnect clear; neither seals for any other leg.
    const c={...id,dispatchId:'J7.c'};
    const heldOk={witness:'verified',reason:'held_lease_while_offline',takes:0,leases:1};
    const clearOk={witness:'verified',reason:'lease_cleared_online',takes:0,leases:0};
    assert.equal(sealTakeWitness(c,heldOk,'held_lease_while_offline').witness,'verified');
    assert.equal(sealTakeWitness(c,clearOk,'lease_cleared_online').witness,'verified');
    assert.equal(sealTakeWitness(c,ok,'no_take_while_blocked'),null,'J7.c no longer claims a lease-free blocked phase');
    assert.equal(sealTakeWitness(id,heldOk,'held_lease_while_offline'),null,'J7.b never accepts a held lease');
    assert.equal(sealTakeWitness(id,clearOk,'lease_cleared_online'),null,'J7.b has no reconnect look');
    assert.equal(sealTakeWitness(c,{...heldOk,leases:0},'held_lease_while_offline').witness,'refused');
    assert.equal(sealTakeWitness(c,{...heldOk,leases:2},'held_lease_while_offline').witness,'refused');
    assert.equal(sealTakeWitness(c,{...clearOk,leases:1},'lease_cleared_online').witness,'refused');
    assert.equal(sealTakeWitness(c,{witness:'refused',reason:'lease_not_cleared'},'lease_cleared_online').reason,'lease_not_cleared');
});

// Sam, 15 Dec: the test must not start recovery when the parent's zero is refused. The blocked answer says which.
test('blocked phase: a refused or failing look answers `blocked-refused`, never `blocked-witnessed`; the final pair is unchanged', async()=>{
    for (const [name,look] of [
        ['a take already', async()=>({witness:'refused',reason:'take_while_blocked',takes:1,leases:0})],
        ['a lease', async()=>({witness:'refused',reason:'writer_active',takes:0,leases:1})],
        ['the look throws', async()=>{throw new Error('x');}],
        ['a forged verified with the wrong shape', async()=>({witness:'Verified'})],
    ]) {
        const dir=await tmp(); await fs.writeFile(path.join(dir,BLOCKED_FILE),'');
        await watchTakeHandoff({dir,done:()=>false,files:{ready:BLOCKED_FILE,witnessed:BLOCKED_WITNESSED_FILE},witness:look,wait:async()=>{}});
        assert.equal(await exists(path.join(dir,BLOCKED_REFUSED_FILE)),true,name);
        assert.equal(await exists(path.join(dir,BLOCKED_WITNESSED_FILE)),false,name);
    }
    // A bad `blocked` request is refused too.
    const bad=await tmp(); await fs.writeFile(path.join(bad,BLOCKED_FILE),'x');
    await watchTakeHandoff({dir:bad,done:()=>false,files:{ready:BLOCKED_FILE,witnessed:BLOCKED_WITNESSED_FILE},witness:async()=>({witness:'verified'}),wait:async()=>{}});
    assert.deepEqual((await fs.readdir(bad)).sort(),[BLOCKED_FILE,BLOCKED_REFUSED_FILE]);
    // The final handoff still answers `witnessed` whatever the result (it only says the parent looked).
    const fin=await tmp(); await fs.writeFile(path.join(fin,READY_FILE),'');
    await watchTakeHandoff({dir:fin,done:()=>false,witness:async()=>({witness:'refused',reason:'no_take'}),wait:async()=>{}});
    assert.deepEqual((await fs.readdir(fin)).sort(),[READY_FILE,WITNESSED_FILE]);
    // J7.c reconnect look (Sam, 12-18): its own gated pair; refused answers `reconnected-refused`, verified `reconnected-witnessed`.
    const rfiles={ready:RECONNECT_FILE,witnessed:RECONNECT_WITNESSED_FILE};
    for (const [look,answer] of [[async()=>({witness:'refused',reason:'lease_not_cleared',takes:0,leases:1}),RECONNECT_REFUSED_FILE],
        [async()=>({witness:'verified',reason:'lease_cleared_online',takes:0,leases:0}),RECONNECT_WITNESSED_FILE]]) {
        const rd=await tmp(); await fs.writeFile(path.join(rd,RECONNECT_FILE),'');
        await watchTakeHandoff({dir:rd,done:()=>false,files:rfiles,witness:look,wait:async()=>{}});
        assert.deepEqual((await fs.readdir(rd)).sort(),[RECONNECT_FILE,answer].sort());
    }
    assert.deepEqual(await watchTakeHandoff({dir:fin,done:()=>false,files:{ready:RECONNECT_FILE,witnessed:BLOCKED_WITNESSED_FILE},
        witness:async()=>({witness:'verified'}),wait:async()=>{}}),{witness:'refused',reason:'handoff_invalid',takes:null,leases:null});
    // J7.c digest (PO/Sam, 12-18): only the opted-in blocked request may carry exactly one lowercase sha256; the witness receives it,
    // or null when the request is empty (missing -> its own lease_unbound). Malformed or extra input is refused unread.
    const bfiles={ready:BLOCKED_FILE,witnessed:BLOCKED_WITNESSED_FILE};
    const D='a'.repeat(64);
    for (const [name,content,carriesDigest,expect] of [
        ['the digest reaches the witness',D,true,D],['missing: empty request',``,true,null],
        ['malformed: not lowercase hex','A'.repeat(64),true,'invalid'],['extra: a trailing newline',D+'\n',true,'invalid'],
        ['extra: two digests',D+D,true,'invalid'],['J7.b never carries one',D,false,'invalid']]) {
        const dd=await tmp(); await fs.writeFile(path.join(dd,BLOCKED_FILE),content);
        let got='unread';
        const r=await watchTakeHandoff({dir:dd,done:()=>false,files:bfiles,carriesDigest,wait:async()=>{},
            witness:async(d)=>{got=d;return {witness:'verified',reason:'held_lease_while_offline',takes:0,leases:1};}});
        if (expect==='invalid') {
            assert.deepEqual([r.reason,got],['handoff_invalid','unread'],name);
            assert.equal(await exists(path.join(dd,BLOCKED_REFUSED_FILE)),true,name);
        } else {
            assert.equal(got,expect,name);
            assert.equal(await exists(path.join(dd,BLOCKED_FILE)),expect===null,name+' (consumed fingerprint removed)');
        }
    }
    for (const files of [{ready:READY_FILE,witnessed:WITNESSED_FILE},rfiles]) {
        assert.equal((await watchTakeHandoff({dir:fin,done:()=>false,files,carriesDigest:true,wait:async()=>{},
            witness:async()=>VERIFIED})).reason,'handoff_invalid','only the blocked request may opt in');
    }
});
