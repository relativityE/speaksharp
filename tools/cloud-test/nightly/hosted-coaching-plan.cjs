"use strict";
const {isVerifiedManualRuntime}=require('./hosted-occurrence.cjs');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {CLAUDE_GRANT_ID,DISPATCHES,grepFor} = require('./regression-sequence.cjs');
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const IDS=Object.freeze(['J1','J3.a','J3.b','J8']);

/** Fixed selectors only. J8 reuses its scoped parent runner, never the general browser credential path. */
function coachingPlan(id,{manualGemini=false}={}) {
    if (!IDS.includes(id)) return null;
    const d=DISPATCHES.find(row=>row.id===id);
    return Object.freeze({
        dispatch:id, legs:Object.freeze(Object.values(d.suites).flat()),
        launcher:d.parentRunner?'j8-protected-parent':'protected-browser',
        spec:d.spec, grep:grepFor(d), consent:d.consent,
        provider:d.claudeGrantFor&&!manualGemini?'claude':'gemini', claudeLeg:manualGemini?null:d.claudeGrantFor??null,
        requests:d.coaching,
    });
}

/** One explicitly approved occurrence, bounded calls and one owned account. No recurring grant or network side effects. */
function bindCoachingAdmission({occurrence,servedSha,dispatch,bytes,pinnedDigest}={}) {
    const manual=isVerifiedManualRuntime(occurrence,servedSha);
    const fixed=coachingPlan(dispatch);
    if (!fixed||!SHA.test(servedSha??'')||!SHA.test(occurrence?.sha??'')||
        occurrence?.repo!=='relativityE/speaksharp'||occurrence?.workflow!=='.github/workflows/nightly-node.yml'||
        (occurrence?.name!=='schedule'&&!manual)||occurrence?.ref!=='refs/heads/main'||occurrence?.refProtected!==true||
        occurrence?.attempt!==1||!/^[1-9]\d{0,15}$/.test(occurrence?.runId??'')||
        !/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(occurrence?.slot??'')||
        !Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>8192||!HASH.test(pinnedDigest??'')||
        createHash('sha256').update(bytes).digest('hex')!==pinnedDigest) return null;
    try {
        const x=JSON.parse(bytes.toString('utf8'));
        const plan=coachingPlan(dispatch,{manualGemini:manual&&x.provider==='gemini'});
        const grant=x.providerGrant;
        if (plan.provider==='claude'?!CLAUDE_GRANT_ID.test(grant??''):grant!==null) return null;
        const expected={
            schema:'nightly-coaching-reservation/v1',runId:occurrence.runId,attempt:1,
            orchestrationSha:occurrence.sha,servedSha,slot:occurrence.slot,dispatch,
            provider:plan.provider,providerGrant:grant,claudeLeg:plan.claudeLeg,
            requests:plan.requests,maxOwnedAccounts:1,
        };
        return isDeepStrictEqual(x,expected)?Object.freeze({plan,reservation:Object.freeze(expected)}):null;
    } catch {return null;}
}
function admittedCoachingPlan(dispatch,occurrence,servedSha,provider){
    return coachingPlan(dispatch,{manualGemini:provider==='gemini'&&isVerifiedManualRuntime(occurrence,servedSha)});
}
module.exports={coachingPlan,admittedCoachingPlan,bindCoachingAdmission};
