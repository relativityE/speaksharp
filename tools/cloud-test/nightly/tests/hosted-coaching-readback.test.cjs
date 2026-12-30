"use strict";
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {coachingReadback}=require('../hosted-coaching-readback.cjs');
const servedSha='a'.repeat(40);
const reservation={servedSha};
const suite='focus-points-session', id='journey-fixture';
const raw=JSON.stringify({suite,release:servedSha,rows:[{step:'product',verdict:'PASS'}],
    readback:{journeys:[{journeyId:id,stages:['record_start'],attemptIds:['attempt-a']}],missingBindings:[]}});
const files=new Map([[suite+'.receipt.json',raw]]);
async function fixture(t,status=0,bad=false,cause){
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'coaching-readback-fixture-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    const env={PATH:'/usr/bin',RUNNER_TEMP:temp,POSTHOG_PERSONAL_API_KEY:'read-key-fixture',POSTHOG_PROJECT_ID:'1',SUPABASE_SERVICE_ROLE_KEY:'not-passed'};
    const ask=[];
    const inject={
        observer:{qualify:async a=>{ask.push(a);return {status,...(cause?{cause}:{}),evidence:{verdict:status===0?'QUALIFIED':'FAIL',
            release_sha:bad?'b'.repeat(40):servedSha,journey_id:id,traffic_type:'canary',
            stages_declared:['record_start'],attempts_declared:['attempt-a']}};}},
        evaluate:async (receipt,readback,{baseEnv})=>{
            assert.equal(baseEnv.SUPABASE_SERVICE_ROLE_KEY,undefined);
            return {suite:receipt.suite,release:servedSha,errors:[],rows:[{step:'product',verdict:readback.journeys[0]?.verdict==='FAIL'?'FAIL':'PASS'}]};
        },
    };
    return {port:coachingReadback({cwd:temp,env,inject}),ask};
}
test('exact independent observer binds the raw and read-back bytes and preserves observed failure',async t=>{
    const f=await fixture(t,3);
    const r=await f.port({reservation,files});
    assert.equal(f.ask.length,1);
    assert.equal(r.telemetryVerified,true);
    assert.equal(r.files.get(suite+'.receipt.json'),raw);
    assert.equal(JSON.parse(r.files.get(suite+'.automated.json')).rows[0].verdict,'FAIL');
    const bad=await fixture(t,0,true);
    assert.equal((await bad.port({reservation,files})).telemetryVerified,false);
    for(const [cause,kept] of [['readback-events-missing','readback-events-missing'],['PLANTED',undefined]]){
        const held=await (await fixture(t,1,false,cause)).port({reservation,files});
        const [j]=JSON.parse(held.files.get(suite+'.readback-verdicts.json')).journeys;
        assert.deepEqual([j.verdict,j.cause,held.telemetryVerified],['HOLD',kept,false]);
    }
});

test('missing or empty independent journey evidence cannot verify telemetry',async t=>{
    const f=await fixture(t);
    const noJourneys=JSON.stringify({...JSON.parse(raw),readback:{journeys:[],missingBindings:[]}});
    for (const input of [new Map(),new Map([[suite+'.receipt.json',noJourneys]]),new Map([
        ['returning-signout-j1d.receipt.json',JSON.stringify({suite:'returning-signout-j1d',release:servedSha})],
    ])]){
        const r=await f.port({reservation,files:input});
        assert.equal(r.telemetryVerified,false);
        assert.deepEqual(r.files,input);
    }
    assert.deepEqual(f.ask,[]);
});

// PO 12-20, Sam's terms: the two coaching results the PO reads and signs after the run.
test('human-review evidence: only J1 and J3.a, bound to the run and to each other, and nothing at all when a file is missing',async t=>{
    const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
    const {createHash}=require('node:crypto');
    const {REVIEW_SUITES,keepHumanReviewEvidence,reviewDir}=require('../human-review-evidence.cjs');
    const sha=x=>createHash('sha256').update(x).digest('hex');
    const servedSha='b'.repeat(40),binding={runId:'129',attempt:1,orchestrationSha:'a'.repeat(40),servedSha};
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'human-review-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    let n=0;
    // The real files' shape, as the two suites write them.
    const FOCUS_HUMAN={id:'focus_coaching_covers_points',row:'Product 2 row 5',question:'Focus coaching helps cover the chosen points',
        criterion:'both phrases address covering THESE points (placement, signposting or pace) supported by this speech; no invented miss'};
    const HUMAN={'focus-points-session':FOCUS_HUMAN,'open-mic-first-session':{id:'open_mic_coaching_relevant',row:'Product 1 row 5',
        question:'coaching is about this speech',criterion:'each phrase relates to what was said in this take — not generic advice'}};
    // One take's identity, as the test captures it: the request and attempt it sent.
    const take=n=>({requestId:`00000000-0000-4000-8000-00000000000${n}`,attemptId:`10000000-0000-4000-8000-00000000000${n}`});
    const sentRecord=(t,o='answered',status=200)=>[o,status,1,2,3,sha(t.requestId),sha(t.attemptId),1].join('|');
    const expectation=(t,product)=>({requestSha256:sha(t.requestId),attemptSha256:sha(t.attemptId),product,configuredModel:'model-a',outcome:'success'});
    const fixtures={'open-mic-first-session':['open_mic_tts','7f4d6bb6073b580acca4630fef04b74e04279098458782b87598099ae8b19867'],
        'focus-points-session':['focus_points_tts','4157ace0a6f71641fe2920cce0a29bc70d830ab1d269e30e5fd6a688012a99aa']};
    const sheet=suite=>!HUMAN[suite]?'x':[`# RWT human-check worksheet — ${suite}`,'',`Suite: \`${suite}\``,`Deployed SHA: \`${servedSha}\``,
        'Journey ids: `7d6c4787`',`Receipt: \`${suite}.receipt.json\``,'',
        'An automated PASS is not a human check. Fill in Result (PASS or FAIL) and Observer for every row, then run',
        `\`pnpm rwt:finalize -- --receipt ${suite}.receipt.json --worksheet ${suite}.human-worksheet.md\`. Until that step`,'passes, this run is INCOMPLETE.','',
        '| Observation id | Runbook row | Question | Observation needed to decide (pass criterion) | Result (PASS/FAIL) | Observer · date |',
        '|---|---|---|---|---|---|',`| \`${HUMAN[suite].id}\` | ${HUMAN[suite].row} | ${HUMAN[suite].question} | ${HUMAN[suite].criterion} |  |  |`,''].join('\n');
    const product=suite=>suite==='open-mic-first-session'?'open_mic':'focus_points';
    const base0=(suite,dispatch)=>({
        receipt:{meta:{fixture:fixtures[suite][0],fixtureKind:'synthetic',fixtureSha256:fixtures[suite][1],target:'a label',nested:{a:'a free sentence'},coachingPacketRun:'129-1'},sessionId:'a free sentence',
            acceptance:'INCOMPLETE',external:[{step:'x',detail:'a free sentence'}],summary:{pass:1,fail:0},
            readback:{journeys:[{journeyId:'7d6c4787',stages:['session_during'],attemptIds:['a1']}],reportedJourneyIds:[],missingBindings:[]},
            rows:[{step:'session saved',verdict:'PASS',detail:'a free sentence',evidence:{note:'a free sentence'}},
                {step:'a check the finalizer does not name',verdict:'FAIL',detail:'a free sentence'},
                {step:'coaching request budget',verdict:'PASS',detail:'ok',evidence:{exchangeTimeline:[sentRecord(take(1)),sentRecord(take(2))].join(';')}},
                {step:'feedback diagnostic chain',verdict:'HOLD',detail:'ok',evidence:{reasons:'telemetry_not_received',expectedRequestSha256:sha(take(1).requestId),
                    expectedAttemptSha256:sha(take(1).attemptId),expectedProduct:product(suite),expectedConfiguredModel:'model-a',expectedOutcome:'success'}},
                {step:'human: '+HUMAN[suite].question,verdict:'HUMAN',detail:'named human',
                    evidence:{observationId:HUMAN[suite].id,runbookRow:HUMAN[suite].row,passCriterion:HUMAN[suite].criterion,recorded:'pending'}}]},
        readback:{journeys:[{journeyId:'7d6c4787',stages:['session_during'],verdict:'QUALIFIED'}],missingBindings:[],
            coachingDiagnostic:{release:servedSha,verdict:'PASS',reasons:[],expected:expectation(take(1),product(suite))}},
        packet:{run:'129-1',fixture:fixtures[suite][0],points:['Open with the plan'],statuses:['detected'],transcript:'Here is our plan.',transcriptStatus:'read',
            phrases:{well:'You opened with the plan.',next:'Pause after it.'},rubricVersion:'review-only',judgement:dispatch==='J3.a'?'pending':'complete',
            provenance:{requestProduct:product(suite),httpStatus:200,configuredModel:'model-a',observedModel:'model-a',promptSha256:'d'.repeat(64),attempts:'1 success',
                answerSource:'fresh',provider:'google_gemini',...take(1),guardDecision:'kept',preGuardSha256:null},output:{shown:true},scored:[],
            verdicts:[{step:'bot',verdict:'PASS',detail:'a bot opinion',evidence:{}}],
            review:{promptInputs:{transcript:'Here is our plan.',metrics:{wpm:146,filler_counts:{um:0},filler_words:{}},
                promptContext:{transcriptState:'available',focusContext:dispatch==='J3.a'
                    ?{kind:'focus',topic:'Plan',points:[{label:'Open with the plan',verdict:'detected',detectedAtSeconds:3}]}:{kind:'none'}}},
                promptInputsStatus:'exact',recomputedPromptSha256:'d'.repeat(64),preGuard:null,preGuardStatus:'none',providerAnswered:true}},
    });
    async function run(dispatch='J3.a',{receipt={},readback={},packet={},worksheet,drop=[],bindingEdit={},pre,edit,afterCapture=x=>x}={}){
        const suite=REVIEW_SUITES[dispatch]??'focus-points-partial',good=REVIEW_SUITES[dispatch]?base0(suite,dispatch):{};
        worksheet=typeof worksheet==='function'?worksheet(sheet(suite)):sheet(suite);
        const base=path.join(root,String(n++)),env={RUNNER_TEMP:path.join(base,'temp')},cwd=path.join(base,'repo');
        await fs.mkdir(path.join(cwd,'test-results','rwt'),{recursive:true});
        await fs.mkdir(reviewDir(env),{recursive:true});
        const body=edit=>JSON.stringify({suite,release:servedSha,...edit});
        const files=new Map();
        edit?.(good);
        // Capture order: the test writes the packet, then its own receipt names those exact bytes.
        const packetText=body({...good.packet,...packet});
        if(good.receipt)good.receipt.meta.coachingPacketSha256??=sha(packetText);
        if(!drop.includes('receipt'))files.set(suite+'.receipt.json',body({...good.receipt,...receipt}));
        if(!drop.includes('readback'))files.set(suite+'.readback-verdicts.json',body({...good.readback,...readback}));
        if(!drop.includes('worksheet'))await fs.writeFile(path.join(cwd,'test-results','rwt',suite+'.human-worksheet.md'),worksheet);
        if(!drop.includes('packet'))await fs.writeFile(path.join(reviewDir(env),suite+'.coaching-review.json'),afterCapture(packetText));
        const out=path.join(env.RUNNER_TEMP,'nightly-human-review');
        if(pre)await pre(out);
        const result=await keepHumanReviewEvidence({cwd,env,dispatch,binding:{...binding,...bindingEdit},files});
        return {result,names:(await fs.readdir(out).catch(()=>[])).sort(),out,suite,files};
    }
    const pairOf=async out=>JSON.parse(await fs.readFile(path.join(out,'manifest.json'),'utf8')).pairSha256;
    for(const dispatch of ['J1','J3.a']){
        const {result,names,out,suite,files}=await run(dispatch);
        assert.deepEqual(result,{kept:true,reason:'kept',pairSha256:await pairOf(out)});
        assert.deepEqual(names,['manifest.json',...['coaching-review.json','human-worksheet.md','readback-verdicts.json','receipt.json'].map(x=>suite+'.'+x)].sort());
        const m=JSON.parse(await fs.readFile(path.join(out,'manifest.json'),'utf8'));
        assert.deepEqual([m.dispatch,m.suite,m.runId,m.attempt,m.orchestrationSha,m.servedSha],[dispatch,suite,'129',1,binding.orchestrationSha,servedSha]);
        for(const [name,digest] of Object.entries(m.files))assert.equal(digest,sha(await fs.readFile(path.join(out,name))),name);
        assert.equal(m.sources[suite+'.receipt.json'],sha(files.get(suite+'.receipt.json')),'the exact settled receipt bytes');
        const keptText=(await Promise.all(names.map(x=>fs.readFile(path.join(out,x),'utf8')))).join('\n');
        assert.doesNotMatch(keptText,/free sentence|bot opinion|a label|does not name/,'only the closed fields are kept');
        const keptRows=JSON.parse(await fs.readFile(path.join(out,suite+'.receipt.json'),'utf8')).rows;
        assert.deepEqual(keptRows.map(r=>r.verdict),['PASS','FAIL','PASS','HOLD','HUMAN'],'no verdict is dropped or changed');
        // The test's own result is kept only as the receipt has it: a missing or unknown one is left out, never filled in.
        assert.equal('testStatus' in JSON.parse(await fs.readFile(path.join(out,suite+'.receipt.json'),'utf8')),false);
        for(const [testStatus,kept] of [['passed','passed'],['failed','failed'],['timedOut','timedOut'],['interrupted','interrupted'],['skipped','skipped'],
            [null,undefined],['PASS',undefined],['a free sentence',undefined],[true,undefined]]){
            const edited=await run(dispatch,{receipt:{testStatus}});
            assert.equal(JSON.parse(await fs.readFile(path.join(edited.out,suite+'.receipt.json'),'utf8')).testStatus,kept,String(testStatus));
        }
        assert.deepEqual(keptRows[1],{step:'(unnamed check)',verdict:'FAIL',detail:'',evidence:{}});
        assert.equal(m.pairSha256,sha(Object.keys(m.files).sort().map(x=>x+':'+m.files[x]+'\n').join('')));
    }
    // The real saved-input collector always adds this closed eligibility boolean; #1818 can additionally add
    // one of the listed filler-counting marks to saved pause metrics. Both remain evidence-only, not provider output.
    for(const dispatch of ['J1','J3.a']) for(const metrics of [
        {pace_action_words_verified:true},{pace_action_words_verified:false},{pause_metrics:{totalPauses:2,fillerPass:1}},
        {pace_action_words_verified:true,pause_metrics:{totalPauses:2,fillerPass:2}},
        ...[3,4,5].map(fillerPass=>({pause_metrics:{totalPauses:2,fillerPass}})),
    ]){
        const {result,names,out,suite}=await run(dispatch,{edit:g=>Object.assign(g.packet.review.promptInputs.metrics,metrics)});
        assert.deepEqual(result,{kept:true,reason:'kept',pairSha256:await pairOf(out)},dispatch+' exact saved metric shape');
        assert.equal(names.length,5);
        const kept=JSON.parse(await fs.readFile(path.join(out,suite+'.coaching-review.json'),'utf8')).review.promptInputs.metrics;
        for(const [key,value] of Object.entries(metrics))assert.deepEqual(kept[key],value);
    }
    for(const [reason,dispatch,edit] of [
        ['not-a-reviewed-suite','J3.b',{}],['not-a-reviewed-suite','J8',{}],
        ...['receipt','readback','worksheet','packet'].map(x=>['file-missing','J3.a',{drop:[x]}]),
        ['file-not-bound','J3.a',{receipt:{release:'c'.repeat(40)}}],['file-not-bound','J3.a',{readback:{suite:'open-mic-first-session'}}],
        ['file-not-bound','J3.a',{packet:{release:'c'.repeat(40)}}],
        ['input-unverified','J3.a',{bindingEdit:{servedSha:'nope'}}],
        ['private-content','J3.a',{worksheet:x=>x+'someone@example.test\n'}],['private-content','J1',{packet:{transcript:'Bearer abc'}}],
        // Only the one known synthetic recording of each suite, and only the named fields (Sam): anything unexpected keeps nothing.
        ['fixture-not-synthetic','J3.a',{receipt:{meta:{fixture:'focus_points_tts',fixtureKind:'human',fixtureSha256:'(private)'}}}],
        ['fixture-not-synthetic','J1',{receipt:{meta:{fixture:'open_mic_tts',fixtureKind:'synthetic',fixtureSha256:'0'.repeat(64)}}}],
        ['fixture-not-synthetic','J3.a',{packet:{fixture:'focus_points_partial_tts'}}],
        ...[{packet:{note:'x'}},{packet:{review:{promptInputs:null,audio:'x'}}},{packet:{transcript:'x'.repeat(8001)}},{packet:{points:[{label:'x'}]}},
            {packet:{phrases:{well:'x',next:'y',other:'z'}}},{packet:{judgement:undefined}}].map(edit=>['packet-schema-unverified','J3.a',edit]),
        ...[{receipt:{readback:{journeys:[],owner:'x'}}},{receipt:{rows:[]}}].map(edit=>['receipt-projection-unverified','J3.a',edit]),
        ['readback-verdicts-unverified','J3.a',{readback:{extra:true}}],
        ...[g=>{g.packet.review.promptInputs.metrics.pace_action_words_verified='true';},
            g=>{g.packet.review.promptInputs.metrics.pause_metrics={fillerPass:6};},
            g=>{g.packet.review.promptInputs.metrics.pause_metrics={fillerPass:'1'};},
            g=>{g.packet.review.promptInputs.metrics.pause_metrics={fillerPass:1,extra:'x'};}]
            .map(edit=>['packet-schema-unverified','J3.a',{edit}]),
        ...[{worksheet:x=>x+'a free note\n'},{worksheet:x=>x.replace('| Product 2 row 5 |','| Product 9 |')},{worksheet:()=>'# worksheet\n'}]
            .map(edit=>['worksheet-mismatch','J3.a',edit]),
        // Sam's control: a packet of another take on the same release, an earlier run or attempt, or bytes changed after capture.
        ...['J1','J3.a'].flatMap(d=>[
            g=>Object.assign(g.packet.provenance,take(2)),g=>Object.assign(g.packet.provenance,take(3)),
            g=>{g.packet.run='128-1';},g=>{g.packet.run='129-2';g.receipt.meta.coachingPacketRun='129-2';},g=>{delete g.receipt.meta.coachingPacketRun;},
            g=>{g.receipt.meta.coachingPacketSha256='0'.repeat(64);},g=>{g.receipt.meta.coachingPacketSha256=sha('none');},
            g=>{g.readback.coachingDiagnostic.expected=expectation(take(2),g.packet.provenance.requestProduct);},
            g=>{g.readback.coachingDiagnostic.verdict='HOLD';},g=>{g.readback.coachingDiagnostic.release='c'.repeat(40);},
            g=>{g.receipt.rows[3].evidence.expectedRequestSha256=sha(take(2).requestId);},g=>{g.receipt.rows[2].evidence.exchangeTimeline=sentRecord(take(2));},
            g=>{g.receipt.rows[2].evidence.exchangeTimeline=[sentRecord(take(1)),sentRecord(take(1))].join(';');},
            g=>{g.receipt.rows[2].evidence.exchangeTimeline=sentRecord(take(1),'failed','-');},g=>{g.receipt.rows.push({...g.receipt.rows[2]});},
            g=>{g.readback.journeys[0].journeyId='other';},
            g=>{g.readback.coachingDiagnostic.expected.requestSha256=sha(take(2).requestId);},g=>{g.readback.coachingDiagnostic.expected.attemptSha256=sha(take(2).attemptId);},
            g=>{g.receipt.rows[2].evidence.exchangeTimeline=sentRecord({...take(1),attemptId:take(2).attemptId});},
            g=>{g.receipt.rows[3].evidence.expectedAttemptSha256=sha(take(2).attemptId);},
        ].map(edit=>['not-the-same-take',d,{edit}])),
        ['not-the-same-take','J3.a',{afterCapture:x=>x.replace('Pause after it.','Pause before it')}],
        ...[g=>{g.packet.run=null;},g=>{g.packet.provenance=null;},g=>{g.packet.provenance.requestId=null;},g=>{g.packet.output={none:'http_503'};}]
            .map(edit=>['packet-schema-unverified','J3.a',{edit}]),
        ...[g=>{delete g.readback.coachingDiagnostic;},g=>{g.readback.journeys[0].verdict='PASS';}]
            .map(edit=>['readback-verdicts-unverified','J3.a',{edit}]),
        ...[g=>{g.receipt.rows[4].evidence.passCriterion='a free sentence';},g=>{g.receipt.rows[3].evidence.reasons='a free sentence';}]
            .map(edit=>['receipt-projection-unverified','J3.a',{edit}]),
        ['file-too-large','J3.a',{receipt:{pad:'x'.repeat(1024*1024)}}],
        ['unreadable','J3.a',{pre:out=>fs.mkdir(out)}],
    ]){
        const {result,names}=await run(dispatch,edit);
        assert.deepEqual([result,names],[{kept:false,reason},[]],`${dispatch} ${reason} ${Object.keys(edit)}`);
    }
});
