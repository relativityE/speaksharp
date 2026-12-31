"use strict";

const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {isAuthorizedManualOccurrence}=require('./manual-occurrence.cjs');
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const DOMAIN=/^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,16}$/;
// G10 (Dec 25): J1.c and J1.d each have their own run-owned account and no coaching, so they take this path too.
const IDS=Object.freeze(['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c']);
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const refuse=reason=>({admitted:false,reason});

/**
 * Prepare the read-only browser child artifacts in the protected parent.
 * Reviewed pairs bind exact test bytes and commands; a matching deployment is not
 * standing authority. Prepares only the eleven no-coaching paths, never a full
 * 23-subtest acceptance or provider grant.
 */
async function prepareBrowserAuthority({occurrence,servedSha,approvedPolicy,approvedDigest,source,
    reviewedSource=source,commandFor,claim,reviewedPairs}={}) {
    if (!Buffer.isBuffer(approvedPolicy)||approvedPolicy.length>8192||!DIGEST.test(approvedDigest??'')||
        hash(approvedPolicy)!==approvedDigest||!SHA.test(servedSha??'')||!SHA.test(occurrence?.sha??'')||
        (occurrence?.name!=='schedule'&&!isAuthorizedManualOccurrence(occurrence,servedSha))||occurrence?.ref!=='refs/heads/main'||occurrence.refProtected!==true||
        occurrence.attempt!==1||!/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(occurrence.slot??'')||
        !/^[1-9]\d{0,15}$/.test(occurrence.runId??'')||typeof commandFor!=='function'||typeof claim!=='function')
        return refuse('nightly-parent-policy-unverified');
    let scope;
    try{scope=JSON.parse(approvedPolicy.toString('utf8'));}catch{return refuse('nightly-parent-policy-unverified');}
    if (!DOMAIN.test(scope?.domain??'')||!SHA.test(scope?.stateRoot??'')||!isDeepStrictEqual(scope,{
        schema:'nightly-browser-standing-policy/v1',repository:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',
        stateRoot:scope.stateRoot,domain:scope.domain,allowed:IDS,coachProvider:'none',maxCreatesPerLeg:1,
    })||occurrence.repo!==scope.repository||occurrence.workflow!==scope.workflow)
        return refuse('nightly-parent-policy-scope-mismatch');
    if (!isDeepStrictEqual(source,{servedSha,sourceSha:occurrence.sha,gitDiffSha256:source?.gitDiffSha256})||
        !DIGEST.test(source.gitDiffSha256??'')||reviewedSource?.servedSha!==servedSha||
        !SHA.test(reviewedSource?.sourceSha??'')||!DIGEST.test(reviewedSource.gitDiffSha256??'')||
        !isDeepStrictEqual(Object.keys(reviewedPairs??{}).sort(),[...IDS].sort()))
        return refuse('nightly-parent-test-compatibility-missing');
    const entries=[];
    for (const id of IDS) {
        const command=commandFor(id);
        const raw=reviewedPairs[id];
        let pair;
        try{
            if(!command||!Buffer.isBuffer(raw)||raw.length>8192) return refuse('nightly-parent-test-compatibility-missing');
            pair=JSON.parse(raw.toString('utf8'));
        }catch{return refuse('nightly-parent-test-compatibility-missing');}
        if (!isDeepStrictEqual(pair,{schema:'nightly-browser-spec-pair/v1',...reviewedSource,dispatchId:id,command}))
            return refuse('nightly-parent-test-compatibility-mismatch');
        entries.push([id,Buffer.from(JSON.stringify({schema:'nightly-browser-spec-pair/v1',...source,dispatchId:id,command}))]);
    }
    let state;
    try{state=await claim({occurrence,servedSha,policyDigest:approvedDigest,pinnedRoot:scope.stateRoot});}
    catch{return refuse('nightly-parent-state-claim-unverified');}
    // Name the claim's own refusal, so the run page says which step of the reservation failed.
    if (state?.admitted===false&&/^nightly-(?:state|slot|approval)-[a-z-]{1,64}$/.test(state.reason??'')) return refuse(state.reason);
    if (state?.admitted!==true||!SHA.test(state.stateCommit??'')||!isDeepStrictEqual(state.claim,{
        schema:'speaksharp-nightly-claim/v1',slot:occurrence.slot,runId:occurrence.runId,attempt:1,
        sourceSha:occurrence.sha,servedSha,policyDigest:approvedDigest,
    }))
        return refuse('nightly-parent-state-claim-unverified');
    const files=new Map(entries.map(([id,pair])=>{
        const pairDigest=hash(pair);
        const reservation=Buffer.from(JSON.stringify({
            schema:'nightly-run-owned-browser-reservation/v1',runId:occurrence.runId,attempt:1,orchestrationSha:occurrence.sha,
            servedSha,dispatchId:id,domain:scope.domain,allowedWrites:'run-owned-account-only',
            coachProvider:'none',maxCreates:1,testPairSha256:pairDigest,
        }));
        return [id,{reservation,testCompatibility:pair,occurrenceDigest:hash(reservation),pairDigest}];
    }));
    return {admitted:true,stateCommit:state.stateCommit,scope:'ordinary-no-coaching-only',files};
}
module.exports={prepareBrowserAuthority};
