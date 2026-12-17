"use strict";
const {isDeepStrictEqual}=require('node:util');
const {ALL_LEGS,JOURNEY_IDS}=require('./journey-plan.cjs');
const {REQUIRED}=require('./schedule-node-contract.cjs');
const SHA=/^[a-f0-9]{40}$/;
const VERDICTS=new Set(['PASS','FAIL','HOLD']);
const SCOPES=new Set(['deployed-product','stripe-test-mode-sandbox']);
const TEST_MODE_IDS=new Set(['J1.f','J2','J7.d','J9.a']);
const expectedScope=id=>TEST_MODE_IDS.has(id)?'stripe-test-mode-sandbox':'deployed-product';
const SAFE_REASON=/^[a-z][a-z0-9-]{0,79}$/;

/** Project rows from the trusted same-attempt receipt reader. A fixture/sandbox verdict never proves a deployed run. */
function buildHostedNightlyReport({binding,receipts}={}){
    if(typeof binding?.runId!=='string'||!/^[1-9]\d{0,15}$/.test(binding.runId)||binding.attempt!==1||
        !SHA.test(binding.orchestrationSha??'')||!SHA.test(binding.servedSha??'')||
        !Array.isArray(receipts)||receipts.length>2*REQUIRED.length)return null;
    const pins={runId:binding.runId,attempt:1,orchestrationSha:binding.orchestrationSha,servedSha:binding.servedSha};
    const rowsById=new Map();
    for(const row of receipts){
        if(!REQUIRED.includes(row?.id)||!isDeepStrictEqual(row.binding,pins)||!SCOPES.has(row.scope)||row.scope!==expectedScope(row.id)||
            (!VERDICTS.has(row.outcome)&&!(row.id==='J1.e'&&row.outcome==='NOT RUN'))||!SAFE_REASON.test(row.reason??'')||
            typeof row.executed!=='boolean'||typeof row.cleanupVerified!=='boolean') continue;
        if(rowsById.has(row.id))rowsById.set(row.id,null); // Duplicate claims never add credit.
        else rowsById.set(row.id,row);
    }
    const legs=ALL_LEGS.map(({id,journey})=>{
        if(!REQUIRED.includes(id))return {id,journey,required:false,executed:false,outcome:'NOT RUN',reason:'post-mvp-live-paid-excluded'};
        const proof=rowsById.get(id);
        if(!proof?.executed)return {id,journey,required:true,executed:false,outcome:'NOT RUN',
            reason:proof===null?'duplicate-same-attempt-receipts':'no-exact-hosted-execution-receipt'};
        const deployed=proof.scope==='deployed-product';
        return {id,journey,required:true,scope:proof.scope,executed:deployed,
            outcome:deployed?(proof.cleanupVerified?proof.outcome:proof.outcome==='FAIL'?'FAIL':id==='J1.e'?'NOT RUN':'HOLD'):'NOT RUN',
            reason:deployed?(proof.cleanupVerified?proof.reason:'run-owned-cleanup-not-proven'):'sandbox-only-no-deployed-credit',
            ...(!deployed?{sandboxOutcome:proof.outcome}:{}),cleanupVerified:deployed&&proof.cleanupVerified};
    });
    // Track execution in the prescribed lane without granting deployed-product
    // credit to sandbox runs or converting partial observations into execution.
    const plannedFor=id=>{
        const proof=rowsById.get(id);
        if(!proof?.executed)return null;
        return {outcome:proof.cleanupVerified||proof.outcome==='FAIL'?proof.outcome:id==='J1.e'?'NOT RUN':'HOLD',
            cleanupVerified:proof.cleanupVerified};
    };
    const journeys=JOURNEY_IDS.map(journey=>{
        const subtests=legs.filter(l=>l.journey===journey);
        const required=subtests.filter(l=>l.required);
        const executed=required.filter(l=>l.executed).length;
        const outcome=required.some(l=>l.outcome==='FAIL')?'FAIL':!executed?'NOT RUN':
            executed<required.length?'PARTIAL':required.every(l=>l.outcome==='PASS')?'PASS':'HOLD';
        const planned=required.map(l=>plannedFor(l.id)).filter(Boolean);
        const plannedOutcome=planned.some(p=>p.outcome==='FAIL')?'FAIL':!planned.length?'NOT RUN':
            planned.length<required.length?'PARTIAL':planned.every(p=>p.outcome==='PASS')?'PASS':'HOLD';
        return {journey,outcome,required:required.length,executed,subtests,plannedOutcome,plannedExecuted:planned.length};
    });
    const executed=legs.filter(l=>l.executed).length;
    const deployedIds=REQUIRED.filter(id=>!TEST_MODE_IDS.has(id));
    const testIds=REQUIRED.filter(id=>TEST_MODE_IDS.has(id));
    const lane=ids=>({required:ids.length,executed:ids.filter(id=>plannedFor(id)).length});
    const deployed=lane(deployedIds),testMode=lane(testIds);
    const plannedCount=deployed.executed+testMode.executed;
    const plannedExecution={required:REQUIRED.length,executed:plannedCount,
        executionComplete:plannedCount===REQUIRED.length,
        cleanupComplete:REQUIRED.every(id=>plannedFor(id)?.cleanupVerified===true),deployed,testMode};
    return {binding:pins,required:REQUIRED.length,executed,executionComplete:executed===REQUIRED.length,
        cleanupComplete:legs.filter(l=>l.required).every(l=>l.cleanupVerified===true),journeys,plannedExecution};
}
function renderHostedNightlySummary(report){
    const {plannedExecution:p,journeys}=report;
    const header=`**${p.executed}/${p.required} checks executed** (${p.deployed.executed}/${p.deployed.required} deployed, ${p.testMode.executed}/${p.testMode.required} Stripe TEST). Cleanup: ${p.cleanupComplete?'verified':'not fully verified'}.`;
    const trial=report.supplemental?.trialBrowser;
    const details=[
        ['crossing','Crossing take saved once'],['savedTranscriptMetrics','Transcript and metrics saved'],
        ['coachingRefusal','Coaching refused before provider work or saving'],['subscribeBeforeWall','Subscribe message before payment wall'],
        ['openSession','Payment wall after finishing'],['startRefusal','New take start refused'],['saveRefusal','New save refused'],
        ['freshSignIn','Payment wall after sign-in'],['accountActions','Billing, deletion and sign-out available'],
        ['cleanup','Run-owned cleanup verified'],
    ];
    return [header,'','| Journey | Verdict | Executed in planned scope |','| --- | --- | --- |',
        ...journeys.map(j=>`| ${j.journey} | ${j.plannedOutcome} | ${j.plannedExecuted}/${j.required} |`),
        '', '### J1.e — trial expires during a take',
        ...details.map(([key,label])=>`- ${label}: ${['PASS','FAIL'].includes(trial?.[key])?trial[key]:'NOT RUN'}`),
        ...(trial?.observedCopy&&trial.subscribeBeforeWall==='FAIL'?[`- Observed copy: “${trial.observedCopy}”`]:[])].join('\n');
}
module.exports={buildHostedNightlyReport,renderHostedNightlySummary};
