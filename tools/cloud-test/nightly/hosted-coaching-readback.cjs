"use strict";
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs/promises');
const path=require('node:path');
const {boundReadback,finalizerEvaluate}=require('./j8-nightly-entry.cjs');
const {j8LiveAdapters,spawnRunner}=require('./j8-live-adapters.cjs');
const {READBACK_HOLD_CAUSES}=require('./j8-receipt-mapping.cjs');
const {readbackCodes}=require('./telemetry-refusals.cjs');
const {UNFINALIZED_SUITES}=require('./artifact-files.cjs');
const digest=x=>createHash('sha256').update(x).digest('hex');
const allowed=['PATH','HOME','COREPACK_HOME','POSTHOG_API_HOST','POSTHOG_PERSONAL_API_KEY','POSTHOG_PROJECT_ID'];

/** Reuses the existing independent readback and evaluated row merger; never sends receipt text to a provider. */
function coachingReadback({cwd,env={},inject={}}={}){
    return async ({reservation,files})=>{
        const output=new Map(files);
        let telemetryVerified=!!env.POSTHOG_PERSONAL_API_KEY&&!!env.POSTHOG_PROJECT_ID;
        if(!telemetryVerified||!path.isAbsolute(env.RUNNER_TEMP??''))return {reservation,files:output,telemetryVerified:false};
        let hasSettledJourney=false;
        const baseEnv=Object.fromEntries(allowed.filter(k=>typeof env[k]==='string').map(k=>[k,env[k]]));
        const observer=inject.observer??j8LiveAdapters({repoRoot:cwd,baseEnv,run:spawnRunner({stderr:'ignore'})});
        const workDir=await fs.mkdtemp(path.join(env.RUNNER_TEMP,'nightly-coaching-evaluation-'));
        try{
            for(const [name,raw] of files){
                if(!name.endsWith('.receipt.json')||typeof raw!=='string')continue;
                const receipt=JSON.parse(raw);
                if(receipt.release!==reservation.servedSha||name!==receipt.suite+'.receipt.json')return null;
                if(UNFINALIZED_SUITES.includes(receipt.suite))continue;
                const bindings=receipt?.readback?.journeys;
                if(!Array.isArray(bindings)||bindings.length===0||bindings.length>16){telemetryVerified=false;continue;}
                const readback={suite:receipt.suite,release:receipt.release,journeys:[],missingBindings:receipt.readback.missingBindings??[]};
                if(readback.missingBindings.length)telemetryVerified=false;
                for(const j of bindings){
                    if(!Array.isArray(j.stages)||!Array.isArray(j.attemptIds??[])){telemetryVerified=false;continue;}
                    const ask={release:receipt.release,journeyId:j.journeyId,stages:j.stages,attemptIds:j.attemptIds??[],
                        firstDownload:j.firstDownload===true};
                    const answer=await observer.qualify(ask),p=boundReadback(answer,ask);
                    readback.journeys.push({journeyId:j.journeyId,stages:j.stages,verdict:p.verdict,
                        ...(p.verdict==='HOLD'&&READBACK_HOLD_CAUSES.includes(answer?.cause)?{cause:answer.cause,
                            ...(readbackCodes(answer?.causeCodes)?{causeCodes:readbackCodes(answer.causeCodes)}:{})}:{})});
                    if(p.verdict==='HOLD')telemetryVerified=false;
                }
                const e=receipt.rows?.find(row=>row?.step==='feedback diagnostic chain'&&typeof row.evidence?.expectedRequestSha256==='string')?.evidence;
                if(e){
                    const expectation={requestSha256:e.expectedRequestSha256,attemptSha256:e.expectedAttemptSha256,
                        product:e.expectedProduct,configuredModel:e.expectedConfiguredModel,outcome:e.expectedOutcome};
                    const qualified=bindings.length?await observer.coaching({release:receipt.release,journeyId:bindings[0].journeyId,expectation}):null;
                    if(!qualified||qualified.release!==receipt.release||!isDeepStrictEqual(qualified.expected,expectation)||
                        !['PASS','FAIL'].includes(qualified.verdict))telemetryVerified=false;
                    else readback.coachingDiagnostic=qualified;
                }
                const text=JSON.stringify(readback);
                const evaluation=await (inject.evaluate??finalizerEvaluate)(receipt,readback,{workDir,repoRoot:cwd,baseEnv});
                if(evaluation?.suite!==receipt.suite||evaluation.release!==receipt.release||!Array.isArray(evaluation.rows)||
                    evaluation.errors?.length!==0){telemetryVerified=false;continue;}
                hasSettledJourney ||= readback.journeys.length>0;
                output.set(receipt.suite+'.readback-verdicts.json',text);
                output.set(receipt.suite+'.automated.json',JSON.stringify({...evaluation,receiptSha256:digest(raw),readbackSha256:digest(text)}));
            }
            return {reservation,files:output,telemetryVerified:telemetryVerified&&hasSettledJourney};
        }finally{await fs.rm(workDir,{recursive:true,force:true});}
    };
}
module.exports={coachingReadback};
