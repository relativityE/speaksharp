"use strict";
const {isDeepStrictEqual}=require('node:util');
const {ALL_LEGS,JOURNEY_IDS}=require('./journey-plan.cjs');
const {REQUIRED}=require('./schedule-node-contract.cjs');
const SHA=/^[a-f0-9]{40}$/;
const VERDICTS=new Set(['PASS','FAIL','HOLD']);
const SCOPES=new Set(['deployed-product','stripe-test-mode-sandbox']);
const SAFE_REASON=/^[a-z][a-z0-9-]{0,79}$/;

/** Project rows from the trusted same-attempt receipt reader. A fixture/sandbox verdict never proves a deployed run. */
function buildHostedNightlyReport({binding,receipts}={}){
    if(typeof binding?.runId!=='string'||!/^[1-9]\d{0,15}$/.test(binding.runId)||binding.attempt!==1||
        !SHA.test(binding.orchestrationSha??'')||!SHA.test(binding.servedSha??'')||
        !Array.isArray(receipts)||receipts.length>2*REQUIRED.length)return null;
    const pins={runId:binding.runId,attempt:1,orchestrationSha:binding.orchestrationSha,servedSha:binding.servedSha};
    const rowsById=new Map();
    for(const row of receipts){
        if(!REQUIRED.includes(row?.id)||!isDeepStrictEqual(row.binding,pins)||!SCOPES.has(row.scope)||
            !VERDICTS.has(row.outcome)||!SAFE_REASON.test(row.reason??'')||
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
            outcome:deployed?(proof.cleanupVerified?proof.outcome:proof.outcome==='FAIL'?'FAIL':'HOLD'):'NOT RUN',
            reason:deployed?(proof.cleanupVerified?proof.reason:'run-owned-cleanup-not-proven'):'sandbox-only-no-deployed-credit',
            ...(!deployed?{sandboxOutcome:proof.outcome}:{}),cleanupVerified:deployed&&proof.cleanupVerified};
    });
    const journeys=JOURNEY_IDS.map(journey=>{
        const subtests=legs.filter(l=>l.journey===journey);
        const required=subtests.filter(l=>l.required);
        const executed=required.filter(l=>l.executed).length;
        const outcome=required.some(l=>l.outcome==='FAIL')?'FAIL':!executed?'NOT RUN':
            executed<required.length?'PARTIAL':required.every(l=>l.outcome==='PASS')?'PASS':'HOLD';
        return {journey,outcome,required:required.length,executed,subtests};
    });
    const executed=legs.filter(l=>l.executed).length;
    return {binding:pins,required:REQUIRED.length,executed,executionComplete:executed===REQUIRED.length,
        cleanupComplete:legs.filter(l=>l.required).every(l=>l.cleanupVerified===true),journeys};
}
module.exports={buildHostedNightlyReport};
