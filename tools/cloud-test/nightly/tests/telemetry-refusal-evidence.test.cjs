"use strict";
// PO 2026-12-22 (evidence only): J4.a's readback refusal and J6's contract gap are published as closed labels, and nothing
// they add changes a verdict. Fixture-only: no provider is called.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {ordinaryReadback}=require('../ordinary-readback.cjs');
const {TELEMETRY_REFUSALS,READBACK_CAUSES}=require('../telemetry-refusals.cjs');
const {collectHostedBrowserDispositions}=require('../collect-hosted-browser-dispositions.cjs');
const {NO_READBACK_CONTRACT,CONTRACT_GAP_CONDITIONS,meetsNoReadbackContract,noReadbackContractGap}=require('../no-readback-stage.cjs');

const servedSha='a'.repeat(40);
const identity={runId:'1',attempt:1,orchestrationSha:'b'.repeat(40),servedSha,dispatchId:'J4.a'};
const suite='save-retry-recovery-request-lost';
const runMeta={nightlyRunId:'1',nightlyRunAttempt:'1',nightlyLeg:'J4.a'};
const receipt=(over={})=>JSON.stringify({suite,release:servedSha,meta:runMeta,rows:[{step:'product',verdict:'PASS'}],
    readback:{journeys:[{journeyId:'j',stages:['retry_full_save_receipt'],attemptIds:['a']}],missingBindings:[]},...over});
const filesOf=(raw=receipt(),extra=[])=>new Map([[suite+'.receipt.json',raw],...extra]);
const settledWith=({verified,verdicts,evaluated=true})=>({files})=>{
    const out=new Map(files);
    if(evaluated){out.set(suite+'.automated.json','{}');out.set(suite+'.readback-verdicts.json',JSON.stringify(verdicts??{journeys:[]}));}
    return {files:out,telemetryVerified:verified};
};
const port=(readback,suites=[suite])=>ordinaryReadback({cwd:'/tmp',env:{},inject:{readback:()=>async input=>readback(input)},suites});

test('every refusal is one closed label beside the same telemetryVerified:false', async () => {
    const ok=settledWith({verified:true});
    const cases=[
        ['input-unbound',()=>port(ok)({identity,files:null})],
        ['input-unbound',()=>port(ok,[])({identity,files:filesOf()})],
        ['suite-set-mismatch',()=>port(ok,['other'])({identity,files:filesOf()})],
        ['receipt-unreadable',()=>port(ok)({identity,files:filesOf('{')})],
        ['release-mismatch',()=>port(ok)({identity,files:filesOf(receipt({release:'c'.repeat(40)}))})],
        ['binding-empty',()=>port(ok)({identity,files:filesOf(receipt({readback:{journeys:[],missingBindings:[]}}))})],
        ['binding-missing',()=>port(ok)({identity,files:filesOf(receipt({readback:{journeys:[{journeyId:'j',stages:['retry_full_save_receipt'],attemptIds:['a']}],missingBindings:['x']}}))})],
        ['binding-malformed',()=>port(ok)({identity,files:filesOf(receipt({readback:{journeys:[{journeyId:'',stages:['s']}],missingBindings:[]}}))})],
        ['run-header-mismatch',()=>port(ok)({identity,files:filesOf(receipt({meta:{...runMeta,nightlyRunId:'2'}}))})],
        ['run-binding-mismatch',()=>port(ok)({identity,files:filesOf(receipt({readback:{journeys:[{journeyId:'j',stages:['other'],attemptIds:['a']}],missingBindings:[]}}))})],
        ['readback-threw',()=>port(()=>{throw new Error('x');})({identity,files:filesOf()})],
        ['readback-unsettled',()=>port(()=>null)({identity,files:filesOf()})],
        ['suite-not-evaluated',()=>port(settledWith({verified:true,evaluated:false}))({identity,files:filesOf()})],
        ['readback-not-qualified',()=>port(settledWith({verified:false}))({identity,files:filesOf()})],
    ];
    for(const [label,run] of cases){
        const r=await run();
        assert.equal(r.telemetryVerified,false,label);
        assert.equal(r.telemetryRefusal,label,label);
        assert.ok(TELEMETRY_REFUSALS.includes(r.telemetryRefusal));
    }
    // A verified readback carries no refusal, exactly as before.
    const v=await port(ok)({identity,files:filesOf()});
    assert.equal(v.telemetryVerified,true);
    assert.equal('telemetryRefusal' in v,false);
});

test('a not-qualified readback carries the readback\'s own closed cause, and nothing else', async () => {
    const held=cause=>port(settledWith({verified:false,verdicts:{journeys:[{journeyId:'j',stages:['s'],verdict:'HOLD',cause}]}}))({identity,files:filesOf()});
    for(const cause of READBACK_CAUSES.filter(c=>c!=='readback-unqualified'))
        assert.equal((await held(cause)).telemetryReadbackCause,cause);
    assert.equal((await held('free text with an id 123')).telemetryReadbackCause,'readback-unqualified');
    assert.equal((await held(undefined)).telemetryReadbackCause,'readback-unqualified');
    // Only on readback-not-qualified.
    assert.equal('telemetryReadbackCause' in (await port(settledWith({verified:true,evaluated:false}))({identity,files:filesOf()})),false);
});

const disposition=(over={})=>({qualification:'nightly-only',admitted:true,executed:true,
    identity:{runId:'7',attempt:1,orchestrationSha:'b'.repeat(40),servedSha,dispatchId:'J4.a'},
    stop:false,legs:{'J4.a':'HOLD'},product:{'J4.a':'PASS'},reason:'independent-telemetry-readback-not-proven',
    cleanup:{plan:'complete'},...over});
const collect=d=>{
    const artifacts=new Map([['nightly-disposition-J4.a-7-1',Buffer.from(JSON.stringify(d))]]);
    return collectHostedBrowserDispositions({runId:'7',attempt:1,orchestrationSha:'b'.repeat(40),servedSha,artifacts}).rows.find(r=>r.id==='J4.a');
};

test('the disposition passes on only closed refusal labels, and the row is otherwise identical', () => {
    const base=collect(disposition());
    const labelled=collect(disposition({telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing'}));
    assert.equal(labelled.telemetryRefusal,'readback-not-qualified');
    assert.equal(labelled.telemetryReadbackCause,'readback-events-missing');
    const {telemetryRefusal:_a,telemetryReadbackCause:_b,...rest}=labelled;
    assert.deepEqual(rest,base);
    for(const bad of [{telemetryRefusal:'user@example.com'},{telemetryRefusal:'run-header-mismatch',telemetryReadbackCause:'readback-events-missing'},
        {telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'free text'}]){
        const r=collect(disposition(bad));
        assert.equal(r.outcome,base.outcome);
        if(bad.telemetryRefusal==='user@example.com')assert.equal('telemetryRefusal' in r,false);
        assert.equal('telemetryReadbackCause' in r,false);
    }
});

const proofOf=(id,over={})=>({id,scope:'deployed-product',executed:true,cleanupVerified:true,outcome:'HOLD',
    reason:'independent-telemetry-readback-not-proven',product:'PASS',telemetry:'not-declared',
    rows:Object.fromEntries(NO_READBACK_CONTRACT[id].map(r=>[r,'PASS'])),...over});

test('a contract leg that misses names its gap in reviewed ids and fixed labels; one that meets it has none', () => {
    const full=proofOf('J6');
    assert.equal(meetsNoReadbackContract(full),true);
    assert.equal(noReadbackContractGap(full),null);
    assert.equal(noReadbackContractGap({...full,id:'J4.a'}),null,'J4.a is not a contract leg');
    const {['scenario-execution']:_held,...ten}=full.rows;
    const gap=noReadbackContractGap({...full,rows:ten});
    assert.deepEqual(gap,{absent:['scenario-execution'],failing:[],extra:[],unknownExtra:0,conditions:[]});
    assert.deepEqual(noReadbackContractGap({...full,rows:{...full.rows,'no-cloud-stt-request':'FAIL'}}).failing,['no-cloud-stt-request']);
    assert.deepEqual(noReadbackContractGap({...full,rows:{...full.rows,'start-press-budget':'PASS'}}).extra,['start-press-budget']);
    const conditions=noReadbackContractGap({...full,scope:'stripe-test-mode-sandbox',executed:false,cleanupVerified:false,outcome:'FAIL',
        reason:'browser-assertion-failed',product:'HOLD',telemetry:'unverified',rows:null}).conditions;
    assert.deepEqual(conditions,[...CONTRACT_GAP_CONDITIONS]);
    assert.ok(conditions.every(c=>CONTRACT_GAP_CONDITIONS.includes(c)));
    // Sam's review on 8f66a2d1: only REVIEWED row ids are ever echoed as extra; any other key, however well formed, is a count.
    for(const key of ['Has Spaces@x','looks-like-a-reviewed-id','user-1234-take']){
        const g=noReadbackContractGap({...full,rows:{...full.rows,[key]:'PASS'}});
        assert.deepEqual([g.extra,g.unknownExtra],[[],1],key);
        assert.doesNotMatch(JSON.stringify(g),new RegExp(key.replace(/[^\w]/g,'.')));
    }
    assert.deepEqual(noReadbackContractGap({...full,rows:{...full.rows,'start-press-budget':'PASS','made-up':'PASS','other':'FAIL'}}).unknownExtra,2);
});

// Sam's review on 8f66a2d1: the evidence-only change refuses exactly what the prior path refused. This is the prior verdict
// predicate, copied as it stood on main, run over the same receipt shapes as the new path.
test('the readback refuses exactly what it refused before: parity with the prior predicate', async () => {
    const nonEmptyText=v=>typeof v==='string'&&v.length>0;
    const priorRefuses=(raw)=>{
        let r;
        try{r=JSON.parse(raw);}catch{return true;}
        const bindings=r?.readback?.journeys;
        return r?.release!==servedSha||!Array.isArray(bindings)||bindings.length===0||bindings.length>16||
            (r.readback.missingBindings??[]).length!==0||
            bindings.some(j=>!nonEmptyText(j?.journeyId)||!Array.isArray(j.stages)||j.stages.length===0);
    };
    const one={journeyId:'j',stages:['retry_full_save_receipt'],attemptIds:['a']};
    const shapes=[
        receipt(),receipt({release:'c'.repeat(40)}),receipt({readback:null}),receipt({readback:{journeys:[one]}}),
        receipt({readback:{journeys:[one],missingBindings:null}}),receipt({readback:{journeys:[one],missingBindings:''}}),
        receipt({readback:{journeys:[one],missingBindings:{}}}),receipt({readback:{journeys:[one],missingBindings:{length:0}}}),
        receipt({readback:{journeys:[one],missingBindings:'x'}}),receipt({readback:{journeys:[one],missingBindings:[]}}),
        receipt({readback:{journeys:[one],missingBindings:['retry']}}),receipt({readback:{journeys:[],missingBindings:[]}}),
        receipt({readback:{journeys:Array.from({length:17},()=>one),missingBindings:[]}}),
        receipt({readback:{journeys:[{...one,journeyId:''}],missingBindings:[]}}),receipt({readback:{journeys:[{...one,stages:[]}],missingBindings:[]}}),
        '{',
    ];
    const ok=settledWith({verified:true});
    for(const raw of shapes){
        const r=await port(ok)({identity,files:filesOf(raw)});
        // The run-bound header/binding check comes after the prior predicate and is unchanged; a shape the prior predicate
        // passed is judged by it exactly as before.
        if(priorRefuses(raw))assert.equal(r.telemetryVerified,false,raw);
        else assert.notEqual(['receipt-unreadable','release-mismatch','binding-empty','binding-missing','binding-malformed'].includes(r.telemetryRefusal),true,raw);
    }
});

// Run 51690450753: J4.a held on its readback and the retained artifacts could not say which stage or family. These codes are
// the readback line's own stage and family names, never an id, a count or a reason's text.
const {readbackHoldCodes,EVIDENCE_PREFIX}=require('../j8-live-adapters.cjs');
const {readbackCodes}=require('../telemetry-refusals.cjs');
const line=o=>`noise\n${EVIDENCE_PREFIX}${JSON.stringify({gate:'TELEMETRY-READBACK-COMPLETENESS',release_sha:servedSha,journey_id:'j',boot_id:'boot-1',
    traffic_type:'canary',stages_declared:['retry_full_save_receipt'],attempts_declared:['att-1'],required_families:['telemetry_positive_control','account_identified','model_attribution_receipt'],
    verdict:'HOLD',missing:[],stage_reasons:[],duplicate_families:[],...o})}\n`;

test('readback hold codes: the declared stage that held, the required family that was missing or doubled; nothing else', () => {
    const at={release:servedSha,journeyId:'j',stages:['retry_full_save_receipt'],attemptIds:['att-1']};
    assert.deepEqual(readbackHoldCodes(line({missing:['model_attribution_receipt'],
        stage_reasons:['retry_full_save_receipt: missing required family model_attribution_receipt']}),1,at),
        ['stage:retry_full_save_receipt:missing-family','family:model_attribution_receipt']);
    assert.deepEqual(readbackHoldCodes(line({stage_reasons:['retry_full_save_receipt: the receipt names another take u-123']}),1,at),
        ['stage:retry_full_save_receipt:invariant'], 'an invariant miss names the stage, never the reason text');
    assert.deepEqual(readbackHoldCodes(line({duplicate_families:['session_saved'],missing:['session_saved']}),1,at),['family:session_saved','duplicate:session_saved']);
    for(const planted of [{missing:['PLANTED','a-b-c','not_required_family']},{stage_reasons:['other_stage: PLANTED']},{duplicate_families:['PLANTED']}])
        assert.equal(readbackHoldCodes(line(planted),1,at),null,JSON.stringify(planted));
    assert.equal(readbackHoldCodes(line({missing:['model_attribution_receipt']}),0,at),null,'only a held line');
    assert.equal(readbackHoldCodes(line({missing:['model_attribution_receipt'],release_sha:'f'.repeat(40)}),1,at),null,'another release');
    assert.equal(readbackHoldCodes(line({missing:['model_attribution_receipt'],journey_id:'other'}),1,at),null,'another journey');
    assert.equal(readbackCodes(['family:session_saved','family:session_saved']),null,'distinct only');
    assert.equal(readbackCodes(['free text']),null);
    const {READBACK_FAMILIES}=require('../telemetry-refusals.cjs');
    assert.equal(readbackCodes(READBACK_FAMILIES.slice(0,13).map(f=>`family:${f}`)),null,'at most twelve');
});

// Review, 25 Dec: a closed vocabulary, not a shape, and the line bound to the exact ask, at collection and at publication.
test('readback hold codes: unknown but well-formed names and a line declaring another ask publish nothing', () => {
    const at={release:servedSha,journeyId:'j',stages:['retry_full_save_receipt'],attemptIds:['att-1']};
    const missing={missing:['model_attribution_receipt'],stage_reasons:['retry_full_save_receipt: missing required family model_attribution_receipt']};
    assert.ok(readbackHoldCodes(line(missing),1,at),'control: the governed names publish');
    // Regex-valid names the governed vocabularies do not hold.
    for(const o of [{missing:['planted_family'],required_families:['planted_family']},{duplicate_families:['planted_family']},
        {stages_declared:['planted_stage'],stage_reasons:['planted_stage: missing required family session_saved']}])
        assert.equal(readbackHoldCodes(line(o),1,{...at,stages:o.stages_declared??at.stages}),null,JSON.stringify(o));
    for(const c of [['family:planted_family'],['duplicate:feedback_submit'],['stage:planted_stage:invariant'],['stage:share_feedback:planted'],
        ['family:session_saved:extra'],['stage:share_feedback'],['other:session_saved']])
        assert.equal(readbackCodes(c),null,JSON.stringify(c));
    // The line must declare exactly the stages and attempts that were asked for.
    for(const [label,ask] of [['another stage list',{...at,stages:['share_feedback']}],['an extra stage',{...at,stages:['retry_full_save_receipt','share_feedback']}],
        ['another attempt',{...at,attemptIds:['att-2']}],['no attempt',{...at,attemptIds:[]}],['attempts unset',{...at,attemptIds:undefined}],
        ['stages unset',{...at,stages:undefined}]])
        assert.equal(readbackHoldCodes(line(missing),1,ask),null,label);
    assert.equal(readbackHoldCodes(line({...missing,traffic_type:'user'}),1,at),null,'another traffic class');
    // Never any reason text, id or count.
    const coded=readbackHoldCodes(line({stage_reasons:['retry_full_save_receipt: the receipt names take u-123 twice (2)']}),1,at);
    assert.deepEqual(coded,['stage:retry_full_save_receipt:invariant']);
    assert.doesNotMatch(JSON.stringify(coded),/u-123|\(2\)|names/);
});

test('the ordinary readback, the disposition and the entry carry those codes beside the cause, and nothing else moves', async () => {
    const held=(causeCodes)=>port(settledWith({verified:false,verdicts:{journeys:[{journeyId:'j',stages:['s'],verdict:'HOLD',cause:'readback-events-missing',
        ...(causeCodes?{causeCodes}:{})}]}}))({identity,files:filesOf()});
    const codes=['stage:retry_full_save_receipt:missing-family','family:model_attribution_receipt'];
    const r=await held(codes);
    assert.deepEqual([r.telemetryRefusal,r.telemetryReadbackCause,r.telemetryReadbackCodes],['readback-not-qualified','readback-events-missing',codes]);
    assert.equal('telemetryReadbackCodes' in await held(['free text']),false);
    assert.equal('telemetryReadbackCodes' in await held(undefined),false);
    const base=collect(disposition({telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing'}));
    const coded=collect(disposition({telemetryRefusal:'readback-not-qualified',telemetryReadbackCause:'readback-events-missing',telemetryReadbackCodes:codes}));
    assert.deepEqual(coded.telemetryReadbackCodes,codes);
    const {telemetryReadbackCodes:_c,...rest}=coded;
    assert.deepEqual(rest,base);
    for(const bad of [['free text'],codes.concat(codes),'family:x',['family:planted_family'],['stage:planted_stage:invariant']])
        assert.equal('telemetryReadbackCodes' in collect(disposition({telemetryRefusal:'readback-not-qualified',
            telemetryReadbackCause:'readback-events-missing',telemetryReadbackCodes:bad})),false,JSON.stringify(bad));
    assert.equal('telemetryReadbackCodes' in collect(disposition({telemetryRefusal:'binding-empty',telemetryReadbackCodes:codes})),false,
        'only beside readback-not-qualified');
});
