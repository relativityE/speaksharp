"use strict";
const {isDeepStrictEqual}=require('node:util');
const REPO='relativityE/speaksharp';
const REF='refs/heads/nightly-regression-state';
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const MAX=8192;

/** Child re-reads the parent's exact, already-reserved occurrence. No write port and no release or provider authority. */
// `preChangeDateKey` reads a manual claim made before manual runs were keyed by run id; only the recovery readback uses it.
async function verifyManualChildClaim({runId,slot,sourceSha,servedSha,stateCommit,read,preChangeDateKey=false}={}){
    if(!/^[1-9]\d{0,15}$/.test(runId??'')||!/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(slot??'')||
        !Number.isFinite(Date.parse(slot))||new Date(slot).toISOString().replace('.000Z','Z')!==slot||
        ![sourceSha,servedSha,stateCommit].every(x=>SHA.test(x??''))||typeof read!=='function'||typeof preChangeDateKey!=='boolean')return false;
    try{
        const base=`/repos/${REPO}`;
        const head=await read(`${base}/git/ref/heads/nightly-regression-state`);
        if(head?.ref!==REF||head.object?.type!=='commit'||head.object.sha!==stateCommit)return false;
        // A manual run's claim is keyed by its own run id (occurrence-key.cjs), never by the date it shares.
        const key=preChangeDateKey?slot.slice(0,10):`${slot.slice(0,10)}-run-${runId}`;
        const file=await read(`${base}/contents/occurrence/${key}.json?ref=${stateCommit}`);
        if(file?.type!=='file'||file.encoding!=='base64'||!Number.isSafeInteger(file.size)||file.size<1||
            file.size>MAX||typeof file.content!=='string'||file.content.length>2*MAX)return false;
        const bytes=Buffer.from(file.content,'base64');
        if(bytes.length!==file.size)return false;
        const claim=JSON.parse(bytes.toString('utf8'));
        return HASH.test(claim?.policyDigest??'')&&isDeepStrictEqual(claim,{
            schema:'speaksharp-nightly-claim/v1',slot,runId,attempt:1,sourceSha,servedSha,policyDigest:claim.policyDigest});
    }catch{return false;}
}
module.exports={verifyManualChildClaim};
