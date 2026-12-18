"use strict";
const {coachingReadback}=require('./hosted-coaching-readback.cjs');
const {NO_READBACK_STAGE_SUITES}=require('./no-readback-stage.cjs');

const nonEmptyText=v=>typeof v==='string'&&v.length>0;

/**
 * The ordinary legs' settle port: the same independent PostHog readback and finalizer the coaching path uses, run in the
 * protected parent (the browser child never receives the PostHog read credentials), plus the binding rules an ordinary leg needs
 * before it can qualify:
 *   - exactly the dispatch's own suite receipts, each from the served release;
 *   - every receipt binds at least one journey with a non-empty stage list, and reports no missing binding. A receipt with no
 *     binding would otherwise be read back vacuously (nothing asked, nothing contradicted): an unbound or project-wide read
 *     never qualifies a leg.
 * Anything else leaves the receipts exactly as they were and reports telemetryVerified false, so the leg stays HOLD.
 */
/**
 * #9 (J4.a, Sam 16 Dec): the receipts whose run header must name the parent's admitted run, attempt and leg before any provider
 * lookup. A different journey, boot or release does not test a replay from another GitHub run; this does. Only J4.a's suite is
 * listed: every other ordinary receipt reads exactly as before until its producer writes the header in a change of its own.
 */
const RUN_BOUND_SUITES=Object.freeze({'save-retry-recovery-request-lost':{leg:'J4.a',stage:'retry_full_save_receipt'}});
/**
 * Sam's review on 49c66c7d: a correct header is not enough. A run-bound receipt's readback must also be exactly its one
 * declared binding: one journey, exactly the leg's stage, and exactly one non-empty attempt id. Anything else (a wrong or
 * extra stage, a missing, blank or extra attempt id, an extra journey) is unverified before any provider lookup.
 */
function runBoundReceiptMatches(suite,receipt,identity){
    const bound=RUN_BOUND_SUITES[suite];
    if(bound===undefined)return true;
    const meta=receipt?.meta;
    const headerMatches=identity?.dispatchId===bound.leg&&typeof identity.runId==='string'&&Number.isInteger(identity.attempt)&&
        meta!==null&&typeof meta==='object'&&
        meta.nightlyRunId===identity.runId&&meta.nightlyRunAttempt===String(identity.attempt)&&meta.nightlyLeg===identity.dispatchId;
    const journeys=receipt?.readback?.journeys;
    const only=Array.isArray(journeys)&&journeys.length===1?journeys[0]:null;
    // Sam's review on 679baa72: nonblank AND unpadded, so a whitespace or padded id never reaches the provider either.
    const exactId=v=>nonEmptyText(v)&&v.trim()===v;
    const bindingMatches=only!==null&&exactId(only.journeyId)&&Array.isArray(only.stages)&&only.stages.length===1&&
        only.stages[0]===bound.stage&&Array.isArray(only.attemptIds)&&only.attemptIds.length===1&&exactId(only.attemptIds[0]);
    return headerMatches&&bindingMatches;
}
function ordinaryReadback({cwd,env={},inject={},suites}={}){
    const expected=new Set(suites??[]);
    const readback=(inject.readback??coachingReadback)({cwd,env,inject});
    return async ({identity,files})=>{
        const unverified={identity,files,telemetryVerified:false};
        if(!(files instanceof Map)||!nonEmptyText(identity?.servedSha)||expected.size===0)return unverified;
        const receipts=[...files.keys()].filter(name=>name.endsWith('.receipt.json'));
        if(receipts.length!==expected.size||receipts.some(name=>!expected.has(name.slice(0,-'.receipt.json'.length))))return unverified;
        // Sam 12-17: a spec that declares NO provider-readback stage is reported as exactly that, never as a query that
        // returned zero. Only for suites in the REVIEWED config (no-readback-stage.cjs), never from an empty receipt alone,
        // and only when every receipt is from the served release, binds no journey and names no missing binding. A run-bound
        // suite (J4.a) never qualifies. It stays telemetryVerified false: nothing was read.
        const declaresNone=receipts.every(name=>{
            let receipt;
            try{receipt=JSON.parse(files.get(name));}catch{return false;}
            const r=receipt?.readback;
            const suite=name.slice(0,-'.receipt.json'.length);
            return receipt?.release===identity.servedSha&&NO_READBACK_STAGE_SUITES.includes(suite)&&!Object.hasOwn(RUN_BOUND_SUITES,suite)&&
                r!==null&&typeof r==='object'&&Array.isArray(r.journeys)&&r.journeys.length===0&&
                Array.isArray(r.missingBindings??[])&&(r.missingBindings??[]).length===0;
        });
        if(declaresNone)return {...unverified,telemetry:'not-declared'};
        for(const name of receipts){
            let receipt;
            try{receipt=JSON.parse(files.get(name));}catch{return unverified;}
            const bindings=receipt?.readback?.journeys;
            if(receipt?.release!==identity.servedSha||!Array.isArray(bindings)||bindings.length===0||bindings.length>16||
                (receipt.readback.missingBindings??[]).length!==0||
                bindings.some(j=>!nonEmptyText(j?.journeyId)||!Array.isArray(j.stages)||j.stages.length===0))return unverified;
            if(!runBoundReceiptMatches(name.slice(0,-'.receipt.json'.length),receipt,identity))return unverified;
        }
        let settled;
        try{settled=await readback({reservation:{servedSha:identity.servedSha},files:new Map(files)});}catch{return unverified;}
        if(!settled||!(settled.files instanceof Map))return unverified;
        // Every receipt must have been read back and evaluated here: a skipped suite is not a verified one.
        const evaluated=receipts.every(name=>{
            const suite=name.slice(0,-'.receipt.json'.length);
            return typeof settled.files.get(suite+'.automated.json')==='string'&&typeof settled.files.get(suite+'.readback-verdicts.json')==='string';
        });
        return {identity,files:settled.files,telemetryVerified:settled.telemetryVerified===true&&evaluated};
    };
}
module.exports={ordinaryReadback};
