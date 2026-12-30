"use strict";
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {test}=require('node:test');
const {reportFromHostedArtifacts}=require('../hosted-nightly-report-cli.cjs');
const {artifactName,COMBINED_FILE,combineRetentionStack}=require('../retention-stack-receipt.cjs');
const {selectionRecord}=require('../nightly-plan.cjs');
const {REQUIRED_PRODUCT_IDS}=require('../coaching-row-allowlist.cjs');
const {stackIdentitySha256}=require('../../../../tests/billing/user-journey/localStackResources.mjs');
const binding={runId:'126',attempt:1,orchestrationSha:'a'.repeat(40),servedSha:'b'.repeat(40)};
async function fixture(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'nightly-report-cli-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const write=async (artifact,file,body)=>{
        const home=path.join(root,artifact);await fs.mkdir(home,{recursive:true});
        await fs.writeFile(path.join(home,file),JSON.stringify(body));
    };
    return {root,write};
}
test('the report survives an ordinary failure, but partial trial and a prereq-only J8 row cannot claim execution',async t=>{
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{binding,executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a','J8.b'],legs:{'J8.a':'FAIL','J8.b':'PASS','J8.c':'HOLD'}});
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:false,cleanupVerified:true,
        rows:{crossing:'PASS',openSession:'FAIL',freshSignIn:'PASS',startRefusal:'PASS',saveRefusal:'FAIL',coachingRefusal:'HOLD'},serverDenied:'HOLD'});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.journeys.length,9);
    assert.equal(v.executed,2);
    assert.equal(v.journeys.find(j=>j.journey==='J8').outcome,'FAIL');
    assert.equal(v.journeys.find(j=>j.journey==='J1').outcome,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.notCounted,'trial-execution-unwitnessed');
    assert.equal(v.supplemental.trialBrowser.openSession,'FAIL');
    assert.equal(v.supplemental.trialBrowser.startRefusal,'PASS');
    assert.equal(v.supplemental.trialBrowser.saveRefusal,'FAIL');
    assert.equal(v.supplemental.trialBrowser.coachingRefusal,'NOT RUN');
});
test('an artifact from a foreign deployment cannot supply a row',async t=>{
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{
        binding:{...binding,servedSha:'c'.repeat(40)},executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a'],legs:{'J8.a':'PASS'}});
    assert.equal((await reportFromHostedArtifacts({root:f.root,binding})).executed,0);
});
test('isolated billing and deletion stay separate from the deployed run and retain cleanup blockers',async t=>{
    const f=await fixture(t);
    const clean={stackStopped:'PASSED',stackDestroyed:'PASSED',stripeFixturesRemoved:'PASSED'};
    const proof={release:binding.orchestrationSha,stackRun:'billing-local-stack-126-1',...clean};
    await f.write('billing-local-stack-conversion-126','billing-local-stack-combined.json',{
        ...proof,schema:'billing-local-stack-combined/v4',journey:'conversion',result:'PASSED',rawReceiptSha256:'d'.repeat(64),
    });
    await f.write('billing-local-stack-paid_account_kept-126','billing-local-stack-combined.json',{
        ...proof,release:binding.servedSha,schema:'billing-local-stack-combined/v4',journey:'paid_account_kept',
        result:'PASSED',rawReceiptSha256:'d'.repeat(64),
    });
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const accounts=[['J1.f','trial_wall','a'],['J7.d','account_page','b']].map(([leg,route,ref])=>({
        accountRef:ref.repeat(64),authUserAbsent:true,closurePhase:'completed',entryReached:true,
        fallbackCleanup:'NOT_RUN',leg,residueVerified:true,retainedData:'PASS',retainedGaps:[],route,
        signInRefused:true,terminalUi:'deleted',verificationObserved:true,
        ownerBound:true,pagesClosed:true,...(leg==='J7.d'?{resignup:'PASS',resignupPath:'admin_create',resignupReasons:[]}:{resignup:'NOT_RUN',resignupPath:'none',resignupReasons:[]}),
    }));
    const deleted=finaliseDeletionReceipt({schema:'account-deletion-local/v4',testedRelease:proof.release,
        stackRun:proof.stackRun,stripeMode:'test',accounts},{journeys:'success',stackStopped:'success',stripeClean:'success'},
    {release:proof.release,stackRun:proof.stackRun});
    await f.write('account-deletion-local-stack-126','account-deletion-combined.json',deleted);
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.executed,0);
    assert.deepEqual(v.plannedExecution.testMode,{required:4,executed:3});
    assert.equal(v.plannedExecution.deployed.executed,0);
    assert.equal(v.plannedExecution.cleanupComplete,false);
    assert.deepEqual(v.supplemental.sandboxRows,[{id:'J2',outcome:'PASS',cleanupVerified:true},
        {id:'J1.f',outcome:'HOLD',cleanupVerified:false},{id:'J7.d',outcome:'HOLD',cleanupVerified:false}]);
    assert.equal(v.journeys.find(j=>j.journey==='J2').subtests[0].sandboxOutcome,'PASS');
    // J5.c's two isolated checks: same stack, same run, judged from their facts. With no live J5.c run they add no row.
    const {renderHostedNightlySummary}=require('../hosted-nightly-report.cjs');
    const outcomes=r=>r.supplemental.closedTabRetention.map(c=>c.outcome);
    assert.deepEqual(outcomes(v),['NOT RUN','NOT RUN']);
    const keep={enforcement:'ON',checkpointKeptBeforeKeep:true,checkpointGoneAfterKeep:true,chargeUnchanged:true,recovered:false};
    const late={...keep,rowOtherwiseUnchanged:true,completedRows:1,transcriptKept:true,historyInterruptedItems:0,closedTabNoticeShown:false,rowsAfterReplay:1};
    const never={...keep,onlyCheckpointChanged:true,transcript:false,completedRows:0,laterNoticeShown:false,laterHistoryInterruptedItems:0,savingOffCheckpoints:0};
    // G12 (Dec 25): they run on their OWN disposable stack in their own job; its combined receipt binds their exact bytes and
    // proves that stack's teardown (retention-stack-receipt.cjs). J2's stack and its teardown no longer decide them.
    const own=new Map();
    let ownSteps={stackStart:'success',checks:'success',stackStop:'success',stackDestroyed:'success'};
    const ownIdentity={schema:'billing-local-stack-identity/v1',project:proof.stackRun,
        database:{container:'c1',volume:`supabase_db_${proof.stackRun}`,systemIdentifier:'1'},
        containers:['c1'],volumes:[`supabase_db_${proof.stackRun}`],networks:['n']};
    // The verifier's own proof names the captured identity by its canonical digest.
    const ownDestroyed={schema:'billing-local-stack-destroyed/v2',project:proof.stackRun,databaseSystemIdentifier:'1',
        identitySha256:stackIdentitySha256(ownIdentity,proof.stackRun),containers:1,volumes:1,networks:1,destroyed:true};
    const put=async(kase,facts,over={})=>{
        const body=JSON.stringify({schema:'closed-tab-retention/v1',
            case:kase,status:'PASS',stage:'finished',facts,release:proof.release,stackRun:proof.stackRun,run:'126',attempt:'1',...over});
        own.set(kase,Buffer.from(body));
        await f.write(artifactName('126'),kase+'.json',JSON.parse(body));
        await f.write(artifactName('126'),COMBINED_FILE,combineRetentionStack({binding,steps:ownSteps,
            files:new Map([...own,['identity',Buffer.from(JSON.stringify(ownIdentity))],['destroyed',Buffer.from(JSON.stringify(ownDestroyed))]])}));
    };
    const judged=async(a,b)=>{await put('late_retry_save',...a);await put('never_return',...b);
        return reportFromHostedArtifacts({root:f.root,binding});};
    const good=await judged([late],[never]);
    assert.deepEqual(outcomes(good),['PASS','PASS']);
    assert.deepEqual(good.journeys,v.journeys,'the isolated checks change no journey row');
    assert.deepEqual(good.plannedExecution,v.plannedExecution);
    assert.match(renderHostedNightlySummary(good),/Retry Save after the one-hour keep saves the take once: PASS/);
    // PO 12-20: they complete J5.c only beside a live run that held exactly those two rows, under the full plan.
    const {plan}=selectionRecord({binding:{state:'MATCH',servedSha:binding.servedSha},checkoutSha:binding.orchestrationSha,input:{runId:'126',attempt:1}});
    await f.write('nightly-plan-126-1','nightly-plan.json',plan);
    const isolated=['late-retry-save-saves-once','never-return-take-keeps-nothing-past-its-keep'];
    const liveRows=REQUIRED_PRODUCT_IDS.get('abandon-and-two-tabs-close-tab').filter(id=>!isolated.includes(id));
    const live={admitted:true,executed:true,identity:{...binding,dispatchId:'J5.c'},qualification:'nightly-only',cleanup:'verified',
        reason:'independent-telemetry-readback-not-proven',legs:{'J5.c':'HOLD'},product:{'J5.c':'HOLD'},telemetry:'not-declared',
        rows:{'J5.c':Object.fromEntries(liveRows.map(id=>[id,'PASS']))},
        diagnostics:{byOwner:{'J5.c':{notPassing:isolated.map(id=>({id,verdict:'HOLD'})),truncated:0}},unlisted:0}};
    const j5c=async (over={},a=[late],b=[never])=>{await f.write('nightly-disposition-J5.c-126-1','nightly-disposition.json',{...live,...over});
        await put('late_retry_save',...a);await put('never_return',...b);
        const r=await reportFromHostedArtifacts({root:f.root,binding,planDigest:plan.digest});
        return r.journeys.find(j=>j.journey==='J5').subtests.find(l=>l.id==='J5.c').outcome;};
    assert.equal(await j5c(),'PASS');
    const held=(notPassing,unlisted=0)=>({diagnostics:{byOwner:{'J5.c':{notPassing,truncated:0}},unlisted}});
    const two=live.diagnostics.byOwner['J5.c'].notPassing;
    for(const [why,...args] of [
        ['a third held row',held([...two,{id:'start-press-budget',verdict:'HOLD'}])],['only one held row',held([two[0]])],
        ['an unlisted held row',held(two,1)],['no diagnostics',{diagnostics:undefined}],['cleanup unproven',{cleanup:'unverified'}],
        ...liveRows.map(id=>[`live row ${id} not observed`,{rows:{'J5.c':Object.fromEntries(liveRows.filter(x=>x!==id).map(x=>[x,'PASS']))}}]),
        ['no live rows',{rows:undefined}],
        ['an isolated row also claimed live',{rows:{'J5.c':{...live.rows['J5.c'],[isolated[0]]:'PASS'}}}],
        ['a live FAIL the diagnostics leave out',{rows:{'J5.c':{...live.rows['J5.c'],[liveRows[0]]:'FAIL'}}}],
        ['an isolated row that failed live',{rows:{'J5.c':{...live.rows['J5.c'],[isolated[1]]:'FAIL'}}}],
        ['the same isolated row held twice',held([two[0],two[0]])],
        ['an unverified readback',{telemetry:'unverified'}],['an isolated check that failed',{},[{...late,rowsAfterReplay:2}]],
        ['another run\'s isolated check',{},[late],[never,{run:'125'}]],
    ])assert.equal(await j5c(...args),'HOLD',why);
    assert.equal(await j5c({legs:{'J5.c':'FAIL'},product:{'J5.c':'FAIL'}}),'FAIL','a live failure is never completed');
    await fs.rm(path.join(f.root,'nightly-disposition-J5.c-126-1'),{recursive:true});
    // A receipt that says PASS over a failing fact is FAIL; unread or foreign evidence is never a pass.
    assert.deepEqual(outcomes(await judged([{...late,rowsAfterReplay:2}],[{...never,savingOffCheckpoints:1}])),['FAIL','FAIL']);
    const {completedRows:_,...unread}=never;
    assert.deepEqual(outcomes(await judged([null,{stage:'replay'}],[unread])),['HOLD','HOLD']);
    assert.deepEqual(outcomes(await judged([late,{stackRun:'billing-local-stack-125-1'}],[never,{attempt:'2'}])),['NOT RUN','NOT RUN']);
    // J2's own teardown failing no longer touches them (they are not on its stack); their own stack's failing does.
    await f.write('billing-local-stack-conversion-126','billing-local-stack-combined.json',{
        ...proof,schema:'billing-local-stack-combined/v4',journey:'conversion',result:'NOT_PROVEN',stackDestroyed:'FAILED',rawReceiptSha256:'d'.repeat(64)});
    assert.deepEqual(outcomes(await judged([late],[never])),['PASS','PASS']);
    ownSteps={...ownSteps,stackDestroyed:'failure'};
    assert.deepEqual(outcomes(await judged([late],[never])),['HOLD','HOLD']);
});

test('a deletion finalizer with no browser receipt contributes no execution credit',async t=>{
    const f=await fixture(t);
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const deleted=finaliseDeletionReceipt(null,{},{
        release:binding.orchestrationSha,stackRun:'billing-local-stack-126-1'});
    assert.deepEqual(deleted.defects['J1.f'],['leg_account_count']);
    await f.write('account-deletion-local-stack-126','account-deletion-combined.json',deleted);
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.deepEqual(v.plannedExecution.testMode,{required:4,executed:0});
    assert.equal(v.journeys.find(j=>j.journey==='J1').plannedOutcome,'NOT RUN');
    assert.equal(v.journeys.find(j=>j.journey==='J7').plannedOutcome,'NOT RUN');
});

test('the identical coaching pair for J3.a and J3.b is named for the quality review and never changes an outcome: digests only, for two different requests',async t=>{
    const f=await fixture(t);
    const {createHash}=require('node:crypto');
    const digest=text=>createHash('sha256').update(text).digest('hex');
    const judged=async(a,b,legs={},asked=[digest('prompt a'),digest('prompt b')])=>{
        for(const [id,pair,promptSha256] of [['J3.a',a,asked[0]],['J3.b',b,asked[1]]])await f.write('nightly-coaching-'+id+'-126-1','nightly-coaching-disposition.json',{binding,executed:true,
            admitted:true,qualification:'nightly-only',stop:false,executedLegs:[id],legs:{[id]:legs[id]??'PASS'},...(pair?{coachingPair:{pairDigest:pair,promptSha256}}:{})});
        const rows=(await reportFromHostedArtifacts({root:f.root,binding})).journeys.find(j=>j.journey==='J3').subtests;
        return ['J3.a','J3.b'].map(id=>{const r=rows.find(x=>x.id===id);return r.outcome+(r.reason.startsWith('coaching-')?':'+r.reason:'');});
    };
    const same=digest('one'),repeated=['PASS','PASS:coaching-repeats-other-speech'],apart='PASS:coaching-not-compared-with-other-speech';
    assert.deepEqual(await judged(same,same),repeated);
    assert.deepEqual(await judged(same,digest('two')),['PASS','PASS'],'CONTROL: different coaching passes');
    assert.deepEqual(await judged(same,null),['PASS',apart],'nothing compared is never read as no repeat');
    assert.deepEqual(await judged(same,'not a digest'),['PASS',apart]);
    assert.deepEqual(await judged(null,same,{'J3.a':'FAIL'}),['FAIL',apart],'a leg that already failed is its own finding');
    for(const own of ['HOLD','FAIL'])assert.deepEqual(await judged(same,same,{'J3.b':own}),['PASS',own],'its own result is untouched');
        for(const asked of [[digest('p'),digest('p')],[digest('p'),null],[undefined,digest('p')],[digest('p'),'not a digest']])
        assert.deepEqual(await judged(same,same,{},asked),['PASS',apart],'equal advice is a repeat only when the two requests are known to differ');
});
test('a deletion the app got wrong is FAIL; one never proven either way stays HOLD',async t=>{
    const f=await fixture(t);
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const {deletionFixture}=require('./deletion-sandbox-fixture.cjs');
    const stackRun='billing-local-stack-126-1';
    const identity={schema:'billing-local-stack-identity/v1',project:stackRun,
        database:{container:'c1',volume:`supabase_db_${stackRun}`,systemIdentifier:'1'},containers:['c1'],volumes:[`supabase_db_${stackRun}`],networks:['n']};
    const destruction={schema:'billing-local-stack-destroyed/v2',project:stackRun,databaseSystemIdentifier:'1',
        identitySha256:stackIdentitySha256(identity,stackRun),containers:1,volumes:1,networks:1,destroyed:true};
    const raw=JSON.parse((await deletionFixture()).files.get('test-results/account-deletion/account-deletion-receipt.json'));
    const judged=async (leg,over,{journeys='failure',stackDestroyed='success'}={})=>{
        const accounts=raw.accounts.map(a=>a.leg===leg?{...a,...over}:a);
        await f.write('account-deletion-local-stack-126','account-deletion-combined.json',finaliseDeletionReceipt(
            {...raw,testedRelease:binding.orchestrationSha,stackRun,accounts},{journeys,stackStopped:'success',stackDestroyed,stripeClean:'success'},
            {release:binding.orchestrationSha,stackRun,identity,destruction}));
        const v=await reportFromHostedArtifacts({root:f.root,binding});
        return v.supplemental.sandboxRows.find(r=>r.id===leg)?.outcome;
    };
    assert.equal(await judged('J1.f',{},{journeys:'success'}),'PASS','CONTROL: a clean deletion passes');
    const both=[{authUserAbsent:false,residueVerified:false,fallbackCleanup:'RAN'},{terminalUi:'refused'},{terminalUi:'deleted_cleanup_unverified'},
        {signInRefused:false},{retainedData:'FAIL'},{residueVerified:false,signInRefused:null}];
    for(const over of both)for(const leg of ['J1.f','J7.d'])assert.equal(await judged(leg,over),'FAIL',leg+JSON.stringify(over));
    assert.equal(await judged('J7.d',{resignup:'FAIL',resignupReasons:['trial_start_changed']}),'FAIL');
    for(const over of [{authUserAbsent:null},{residueVerified:null},{signInRefused:null},{terminalUi:'none'},{retainedData:'UNREAD'},
        {closurePhase:'unread'},{resignup:'FAIL',resignupReasons:['resignup_cleanup_unverified']},
        // The deletion link was never opened, so an account that is still there is not a deletion that failed.
        {verificationObserved:false,authUserAbsent:false,residueVerified:false,signInRefused:false,terminalUi:'none',fallbackCleanup:'RAN'}])
        assert.equal(await judged('J7.d',over),'HOLD',JSON.stringify(over));
    assert.equal(await judged('J7.d',{authUserAbsent:false},{stackDestroyed:'failure'}),'HOLD','teardown not proven');
});

test('the trial and local-stack legs report each planned check from their own receipt, and no leg verdict reads it',async t=>{
    const rowsOf=(v,leg)=>Object.fromEntries(Object.entries(v.supplemental.plannedChecks.legs[leg]).map(([row,r])=>[row.split(':')[1],r.reason??r.result]));
    const report=root=>reportFromHostedArtifacts({root,binding});
    // J2 and J9.a: the journey's own steps, re-scored from the raw receipt.
    const {billingFixture}=require('./billing-sandbox-fixture.cjs');
    const billing=async (leg,journey,over={},skip=[])=>{
        const f=await fixture(t),home=path.join(f.root,'billing-local-stack-'+journey+'-126');
        await fs.mkdir(home,{recursive:true});
        for(const [name,bytes] of billingFixture(leg,{id:126,...over}).files)if(!skip.includes(name))await fs.writeFile(path.join(home,name),bytes);
        return rowsOf(await report(f.root),leg);
    };
    for(const [leg,journey] of [['J2','conversion'],['J9.a','paid_account_kept']]){
        for(const [row,result] of Object.entries(await billing(leg,journey)))assert.equal(result,row==='deployed-webhook-ready'?'release-proof-only':'PASS',leg+row);
        // Without the raw receipt the steps cannot be read, so no row passes even though the combined result says PASSED.
        assert.ok(Object.values(await billing(leg,journey,{},['billing-local-stack-receipt.json'])).every(r=>r!=='PASS'),leg);
    }
    const stopped=await billing('J2','conversion',{failureStage:'checkout_opened'});
    assert.equal(stopped['checkout-opens-for-expired-user'],'check-failed');
    assert.equal(stopped['paid-wall-before-payment'],'PASS','an earlier check keeps its own result');
    for(const later of ['abandoned-checkout-stays-walled','owner-bound','no-cloud-stt'])assert.equal(stopped[later],'row-not-recorded',later);
    // J1.f and J7.d: each account's own raw record, re-scored with its stack's identity and destruction.
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const {deletionFixture,hash}=require('./deletion-sandbox-fixture.cjs');
    const stackRun='billing-local-stack-126-1',identity={schema:'billing-local-stack-identity/v1',project:stackRun,
        database:{container:'c1',volume:`supabase_db_${stackRun}`,systemIdentifier:'1'},containers:['c1'],volumes:[`supabase_db_${stackRun}`],networks:['n']};
    const destruction={schema:'billing-local-stack-destroyed/v2',project:stackRun,databaseSystemIdentifier:'1',
        identitySha256:stackIdentitySha256(identity,stackRun),containers:1,volumes:1,networks:1,destroyed:true};
    const RAW='test-results/account-deletion/account-deletion-receipt.json';
    const raw=JSON.parse((await deletionFixture()).files.get(RAW));
    const deletion=async (leg,over,{journeys='success',stackDestroyed='success',skip=[],swap={},schema}={})=>{
        const f=await fixture(t),home=path.join(f.root,'account-deletion-local-stack-126');
        const own={...raw,testedRelease:binding.orchestrationSha,stackRun,accounts:raw.accounts.map(a=>a.leg===leg?{...a,...over}:a)};
        const combined=finaliseDeletionReceipt(own,{journeys,stackStopped:'success',stackDestroyed,stripeClean:'success'},{release:binding.orchestrationSha,stackRun,identity,destruction});
        const files={[RAW]:{...own,...(schema?{schema}:{})},'account-deletion-combined.json':combined,'billing-local-stack-identity.json':identity,'billing-local-stack-destroyed.json':destruction,...swap};
        await fs.mkdir(path.join(home,path.dirname(RAW)),{recursive:true});
        for(const [name,body] of Object.entries(files))if(!skip.includes(name))await fs.writeFile(path.join(home,name),JSON.stringify(body));
        if(!skip.includes('sha256'))await fs.writeFile(path.join(home,'account-deletion-combined.sha256'),hash(JSON.stringify(combined))+'  account-deletion-combined.json\n');
        const v=await report(f.root);
        return {rows:rowsOf(v,leg),leg:v.supplemental.sandboxRows.find(r=>r.id===leg)?.outcome};
    };
    const none='row-not-recorded',never={'start-press-budget':'leg-never-records','no-cloud-stt':'leg-never-records'};
    for(const [leg,deleted] of [['J1.f','account-delete-from-wall'],['J7.d','account-delete-during-trial']]){
        const rows=(owner,pages,gone)=>({'owner-bound':owner,'owned-pages-closed':pages,...never,[deleted]:gone});
        const checks=async (...args)=>(await deletion(leg,...args)).rows;
        assert.deepEqual(await deletion(leg,{}),{rows:rows('PASS','PASS','PASS'),leg:'PASS'},leg);
        assert.deepEqual(await checks({ownerBound:false}),rows('check-failed','PASS','check-failed'));
        assert.deepEqual(await checks({ownerBound:null}),rows(none,'PASS',none),'a deletion of an account nobody identified is not proven');
        assert.deepEqual(await checks({pagesClosed:false}),rows('PASS','check-failed','PASS'));
        assert.deepEqual(await checks({residueVerified:false}),rows('PASS','PASS','check-failed'));
        assert.deepEqual(await checks({fallbackCleanup:'RAN'}),rows('PASS','PASS',none),'the run\'s own cleanup is never the product\'s');
        for(const unread of [{authUserAbsent:null},{residueVerified:null},{signInRefused:null},{retainedData:'UNREAD'},{retainedData:'GAP',retainedGaps:['public.sessions.user_id']},
            {closurePhase:'unread'},{terminalUi:'none'},{verificationObserved:false,authUserAbsent:false}])assert.deepEqual(await checks(unread),rows('PASS','PASS',none),JSON.stringify(unread));
        assert.deepEqual(await checks({},{journeys:'failure'}),rows(none,none,none),'a failed test step proves nothing');
        assert.deepEqual(await checks({signInRefused:false},{journeys:'failure'}),rows(none,none,'check-failed'),'but a wrong answer it read is still a FAIL');
        assert.deepEqual(await checks({},{stackDestroyed:'failure'}),rows(none,none,none),'teardown not proven');
        // The combined receipt alone, an older or partial raw receipt, or one that does not rescore to it: the leg keeps its verdict, no check passes.
        const {ownerBound:_o,pagesClosed:_p,...v3}=raw.accounts.find(a=>a.leg===leg);
        for(const broken of [{skip:[RAW]},{skip:['billing-local-stack-identity.json']},{skip:['billing-local-stack-destroyed.json']},{skip:['sha256']},{schema:'account-deletion-local/v3'},
            {swap:{[RAW]:null}},{swap:{[RAW]:{...raw,testedRelease:binding.orchestrationSha,stackRun,accounts:[v3,...raw.accounts.filter(a=>a.leg!==leg)]}}},
            {swap:{[RAW]:{...raw,testedRelease:binding.orchestrationSha,stackRun:'billing-local-stack-125-1'}}}]){
            const got=await deletion(leg,{},broken);
            assert.deepEqual(got,{rows:rows(none,none,none),leg:'PASS'},leg+JSON.stringify(broken).slice(0,90));
        }
    }
    const reuse=async over=>(await deletion('J7.d',over)).rows['account-delete-during-trial'];
    assert.equal(await reuse({resignup:'FAIL',resignupReasons:['trial_start_changed']}),'check-failed');
    for(const over of [{resignup:'HOLD',resignupReasons:['unread']},{resignup:'FAIL',resignupReasons:['resignup_cleanup_unverified']},{resignupPath:'none'}])assert.equal(await reuse(over),none);
    // J1.e: the facts sit beside the leg's rows; the same verdict with and without them.
    const {FACT_STEPS}=require('../hosted-trial-browser-cli.cjs');
    const trial=async (facts,cleanupVerified=true)=>{
        const f=await fixture(t);
        await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{binding,admitted:true,executed:true,cleanupVerified,...(facts?{facts}:{}),
            rows:{crossing:'PASS',savedTranscriptMetrics:'PASS',coachingRefusal:'PASS',subscribeBeforeWall:'PASS',
                openSession:'PASS',startRefusal:'PASS',saveRefusal:'PASS',freshSignIn:'PASS',accountActions:'PASS',cleanup:'PASS'}});
        const v=await report(f.root);
        return {rows:rowsOf(v,'J1.e'),leg:v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e').outcome};
    };
    const all=Object.fromEntries(Object.keys(FACT_STEPS).map(k=>[k,'PASS']));
    const clean=await trial(all),plain=await trial(null),bad=await trial({...all,startPresses:'FAIL',saveRefusal:'NOT RUN'});
    assert.ok(Object.values(clean.rows).every(r=>r==='PASS'));
    assert.ok(Object.values(plain.rows).every(r=>r===none));
    assert.deepEqual([clean.leg,plain.leg,bad.leg],['PASS','PASS','PASS']);
    assert.equal(bad.rows['start-press-budget'],'check-failed');
    assert.equal(bad.rows['trial-expired-server-refuses'],none);
    assert.equal(bad.rows['owner-bound'],'PASS');
});

test('J1.e secondary observations cannot count as a trial crossing',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'NOT RUN',openSession:'NOT RUN',freshSignIn:'PASS',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.plannedExecution.deployed.executed,0);
    assert.equal(v.plannedExecution.executionComplete,false);
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,false);
    assert.equal(j1e.outcome,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.freshSignIn,'PASS');
    assert.equal(v.supplemental.trialBrowser.cleanupVerified,true);
});

test('J1.e counts an observed crossing failure as executed, not as passed',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'FAIL',openSession:'NOT RUN',freshSignIn:'NOT RUN',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    assert.equal(v.plannedExecution.deployed.executed,1);
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,true);
    assert.equal(j1e.outcome,'FAIL');
});

test('J1.e Option A scores the actual crossing, refusal, subscribe copy and sign-in evidence',async t=>{
    const f=await fixture(t);
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,
        rows:{crossing:'PASS',savedTranscriptMetrics:'PASS',coachingRefusal:'PASS',subscribeBeforeWall:'PASS',
            openSession:'PASS',startRefusal:'PASS',saveRefusal:'PASS',freshSignIn:'PASS',accountActions:'PASS',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.executed,true);
    assert.equal(j1e.outcome,'PASS');
    assert.deepEqual(v.plannedExecution.deployed,{required:19,executed:1});
});

test('J1.e records generic copy as FAIL and unreached assertions as NOT RUN',async t=>{
    const f=await fixture(t);
    const observedCopy='Your account cannot request a new review right now. Your saved session is unchanged.';
    await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',{
        binding,admitted:true,executed:true,cleanupVerified:true,observedCopy,
        rows:{crossing:'PASS',openSession:'PASS',freshSignIn:'NOT RUN',
            coachingRefusal:'PASS',subscribeBeforeWall:'FAIL',cleanup:'PASS'}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const j1e=v.journeys.find(j=>j.journey==='J1').subtests.find(l=>l.id==='J1.e');
    assert.equal(j1e.outcome,'FAIL');
    assert.equal(v.supplemental.trialBrowser.freshSignIn,'NOT RUN');
    assert.equal(v.supplemental.trialBrowser.observedCopy,observedCopy);
    const {renderHostedNightlySummary}=require('../hosted-nightly-report.cjs');
    assert.match(renderHostedNightlySummary(v),/Subscribe message before payment wall: FAIL/);
    assert.match(renderHostedNightlySummary(v),/Payment wall after sign-in: NOT RUN/);
    const {cleanupReceiptPhase}=require('../leg-proof.cjs');
    const {trialExitCode}=require('../hosted-trial-browser-cli.cjs');
    const secret='provider error token=secret-shaped@example.test';
    assert.equal(cleanupReceiptPhase({verdict:'FAIL',evidence:{failureStep:'residue_query:sessions'}}),'residue_query');
    assert.equal(cleanupReceiptPhase({verdict:'FAIL',detail:secret,evidence:{failureStep:secret}}),'unknown');
    assert.equal(cleanupReceiptPhase({verdict:'PASS',evidence:{failureStep:'delete_user'}}),null);
    for(const [phase,expected] of [['delete_user','delete_user'],[secret,'unknown']]){
        const disposition={binding,admitted:true,executed:true,stop:true,cleanupVerified:false,cleanupFailurePhase:phase,
            observedProduct:{crossing:'PASS',freshSignIn:secret},
            rows:{crossing:'NOT RUN',openSession:'NOT RUN',freshSignIn:'NOT RUN',cleanup:'FAIL'}};
        await f.write('nightly-trial-J1e-126-1','nightly-trial-browser-disposition.json',disposition);
        const out=await reportFromHostedArtifacts({root:f.root,binding});
        assert.equal(out.supplemental.trialBrowser.attempted,true);
        assert.equal(out.supplemental.trialBrowser.cleanupFailurePhase,expected);
        assert.equal(out.supplemental.trialBrowser.cleanupVerified,false);
        assert.deepEqual(out.supplemental.trialBrowser.observedProduct,{crossing:'PASS',freshSignIn:null});
        assert.equal(out.supplemental.trialBrowser.crossing,'NOT RUN');
        assert.equal(out.plannedExecution.deployed.executed,0);
        assert.equal(trialExitCode(disposition),78);
        const summary=renderHostedNightlySummary(out);
        assert.match(summary,/Browser run attempted; expiry crossing did not qualify/);
        assert.ok(summary.includes('Cleanup failure phase: '+expected));
        assert.match(summary,/Expiry crossing observation \(diagnostic only\): PASS/);
        assert.doesNotMatch(summary,/Fresh sign-in observation/);
        assert.ok(!summary.includes(secret)&&!JSON.stringify(out).includes(secret));
    }
});
test('#10: a non-PASS J8 leg names its first fixed reason label; free text and unknown labels never reach the report',async t=>{
    const {J8_REASON_CODES}=require('../j8-receipt-mapping.cjs');
    const SAFE_REASON=/^[a-z][a-z0-9-]{0,79}$/;
    assert.ok(J8_REASON_CODES.every(c=>SAFE_REASON.test(c)));
    const f=await fixture(t);
    await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',{binding,executed:true,admitted:true,qualification:'nightly-only',
        stop:false,executedLegs:['J8.a','J8.b','J8.c'],legs:{'J8.a':'FAIL','J8.b':'HOLD','J8.c':'PASS'},
        legReasons:{'J8.a':['readback-missing','receipt-step-failed'],'J8.b':['free text a@b.example','not-a-label'],'J8.c':['readback-missing']}});
    const v=await reportFromHostedArtifacts({root:f.root,binding});
    const sub=id=>v.journeys.find(j=>j.journey==='J8').subtests.find(s=>s.id===id);
    assert.deepEqual(sub('J8.a').j8Reasons,['receipt-step-failed','readback-missing']);
    assert.equal(sub('J8.b').j8Reasons,undefined);
    assert.equal(sub('J8.c').j8Reasons,undefined);
    assert.deepEqual(['J8.a','J8.b','J8.c'].map(id=>[sub(id).outcome,sub(id).reason]),[
        ['FAIL','receipt-step-failed'],['HOLD','named-browser-check-observed'],['PASS','named-browser-check-observed']]);
    assert.ok(!JSON.stringify(v).includes('example')&&!JSON.stringify(v).includes('not-a-label'));
});

test('report revalidates J8 count-only diagnostics, removes binding, and leaves outcomes unchanged',async t=>{
    const f=await fixture(t);
    const diagnostic={attempted:'unknown',blindBeaconsRun:'not-written',
        legs:Object.fromEntries(['J8.a','J8.b','J8.c'].map(id=>[id,{browser:'not-written',readback:'not-read'}]))};
    const envelope={runId:binding.runId,attempt:1,release:binding.servedSha,diagnostic};
    const base={binding,executed:true,admitted:true,qualification:'nightly-only',stop:false,
        executedLegs:['J8.a','J8.b','J8.c'],legs:{'J8.a':'HOLD','J8.b':'HOLD','J8.c':'HOLD'}};
    for(const [report,expected] of [[{...base,j8Diagnostic:envelope},diagnostic],
        [{...base,j8Diagnostic:{...envelope,attempt:2}},undefined],
        [{...base,j8Diagnostic:{...envelope,diagnostic:{...diagnostic,unknown:'PLANTED'}}},undefined],
        [{...base,executedLegs:[],j8Diagnostic:envelope},undefined],
        [{...base,executedLegs:['J8.a'],j8Diagnostic:envelope},undefined],
        [{...base,binding:{...binding,servedSha:'c'.repeat(40)},j8Diagnostic:envelope},undefined]]){
        await f.write('nightly-coaching-J8-126-1','nightly-j8-disposition.json',report);
        const v=await reportFromHostedArtifacts({root:f.root,binding});
        assert.deepEqual(v.supplemental.j8Telemetry,expected);
        assert.equal(v.journeys.find(j=>j.journey==='J8').subtests[0].outcome,report.executedLegs.length&&report.binding===binding?'HOLD':'NOT RUN');
    }
});

// Nightly audit Dec 23 (sandbox-and-infra): a sandbox leg whose own receipt recorded a product failure, with verified teardown, is
// FAIL; billing-sandbox-receipt.cjs's scorer decides it from the artifact's exact files. Missing or unbound evidence stays HOLD.
test('a recorded sandbox product failure with verified cleanup is FAIL; unverified or unreadable evidence stays HOLD',async t=>{
    const {billingFixture}=require('./billing-sandbox-fixture.cjs');
    const put=async (root,journey,files,skip=[])=>{
        const home=path.join(root,'billing-local-stack-'+journey+'-126');
        await fs.rm(home,{recursive:true,force:true});
        await fs.mkdir(home,{recursive:true});
        for(const [name,bytes] of files)if(!skip.includes(name))await fs.writeFile(path.join(home,name),bytes);
    };
    const sandbox=async (files,skip)=>{
        const f=await fixture(t);
        await put(f.root,'conversion',files,skip);
        return reportFromHostedArtifacts({root:f.root,binding});
    };
    const failed=billingFixture('J2',{failureStage:'hosted_checkout',id:126});
    const combined=JSON.parse(failed.files.get('billing-local-stack-combined.json').toString('utf8'));
    assert.ok(combined.defects.includes('failure_recorded'));
    assert.equal(combined.result,'NOT_PROVEN');
    const v=await sandbox(failed.files);
    assert.deepEqual(v.supplemental.sandboxRows,[{id:'J2',outcome:'FAIL',cleanupVerified:true}]);
    const j2=v.journeys.find(j=>j.journey==='J2');
    assert.equal(j2.subtests[0].sandboxOutcome,'FAIL');
    assert.equal(j2.plannedOutcome,'FAIL');
    // J9.a, the same rule.
    const kept=billingFixture('J9.a',{failureStage:'progress_opens',id:126});
    const f9=await fixture(t);
    await put(f9.root,'paid_account_kept',kept.files);
    assert.deepEqual((await reportFromHostedArtifacts({root:f9.root,binding})).supplemental.sandboxRows,
        [{id:'J9.a',outcome:'FAIL',cleanupVerified:true}]);
    // Teardown not verified: HOLD, never FAIL or PASS.
    const dirty=billingFixture('J2',{failureStage:'hosted_checkout',id:126,cleanup:'failure'});
    assert.deepEqual((await sandbox(dirty.files)).supplemental.sandboxRows,[{id:'J2',outcome:'HOLD',cleanupVerified:false}]);
    // The raw receipt (or any file the scorer reads) missing: the failure cannot be confirmed, so HOLD.
    for(const missing of ['billing-local-stack-receipt.json','billing-local-stack-receipt.sha256','billing-local-stack-identity.json',
        'billing-local-stack-destroyed.json','billing-local-stack-combined.sha256']){
        assert.deepEqual((await sandbox(failed.files,[missing])).supplemental.sandboxRows,[{id:'J2',outcome:'HOLD',cleanupVerified:true}],missing);
    }
    // A raw receipt that no longer matches the combined receipt's digest (re-checksummed to look whole): HOLD.
    const swapped=billingFixture('J2',{failureStage:'hosted_checkout',id:126});
    const other=billingFixture('J2',{failureStage:'checkout_retried',id:126});
    for(const tag of ['receipt.json','receipt.sha256'])swapped.files.set('billing-local-stack-'+tag,other.files.get('billing-local-stack-'+tag));
    assert.deepEqual((await sandbox(swapped.files)).supplemental.sandboxRows,[{id:'J2',outcome:'HOLD',cleanupVerified:true}]);
    // Another run's stack: the combined receipt is not this run's, so the leg adds no row at all.
    const foreign=billingFixture('J2',{failureStage:'hosted_checkout',id:125});
    assert.deepEqual((await sandbox(foreign.files)).supplemental.sandboxRows,[]);
    // A passing receipt still passes (unchanged).
    assert.deepEqual((await sandbox(billingFixture('J2',{id:126}).files)).supplemental.sandboxRows,[{id:'J2',outcome:'PASS',cleanupVerified:true}]);
});
test('one deletion leg selected alone is judged on its own one-leg receipt; any other receipt earns nothing',async t=>{
    const f=await fixture(t);
    const {finaliseDeletionReceipt}=await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const {deletionFixture}=require('./deletion-sandbox-fixture.cjs');
    const stackRun='billing-local-stack-126-1';
    const identity={schema:'billing-local-stack-identity/v1',project:stackRun,
        database:{container:'c1',volume:`supabase_db_${stackRun}`,systemIdentifier:'1'},containers:['c1'],volumes:[`supabase_db_${stackRun}`],networks:['n']};
    const destruction={schema:'billing-local-stack-destroyed/v2',project:stackRun,databaseSystemIdentifier:'1',
        identitySha256:stackIdentitySha256(identity,stackRun),containers:1,volumes:1,networks:1,destroyed:true};
    const raw=JSON.parse((await deletionFixture()).files.get('test-results/account-deletion/account-deletion-receipt.json'));
    const judged=async(leg,ran,legs)=>{
        const {plan}=selectionRecord({binding:{state:'MATCH',servedSha:binding.servedSha},checkoutSha:binding.orchestrationSha,
            input:{request:{mode:'custom',ids:[leg]},authorized:[leg],runId:'126',attempt:1}});
        await f.write('nightly-plan-126-1','nightly-plan.json',plan);
        await f.write('account-deletion-local-stack-126','account-deletion-combined.json',finaliseDeletionReceipt(
            {...raw,testedRelease:binding.orchestrationSha,stackRun,accounts:raw.accounts.filter(a=>ran.includes(a.leg))},
            {journeys:'success',stackStopped:'success',stackDestroyed:'success',stripeClean:'success'},
            {release:binding.orchestrationSha,stackRun,identity,destruction,legs}));
        const v=await reportFromHostedArtifacts({root:f.root,binding,planDigest:plan.digest});
        return v.supplemental.sandboxRows.filter(r=>['J1.f','J7.d'].includes(r.id)).map(r=>[r.id,r.outcome,r.cleanupVerified]);
    };
    for(const [leg,other] of [['J1.f','J7.d'],['J7.d','J1.f']]){
        assert.deepEqual(await judged(leg,[leg],leg),[[leg,'PASS',true]]);
        assert.deepEqual(await judged(leg,[other],other),[],'the other leg\'s receipt');
        assert.deepEqual(await judged(leg,[leg,other],'both'),[],'a receipt for both is not this selection\'s');
    }
});
