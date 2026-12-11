"use strict";
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {readManualAdmissionInput}=require('./manual-admission-input.cjs');

const deny=reason=>({admitted:false,reason});

/** Exact deployment and occurrence must both be read; this helper has no state or effect port. */
async function readIssuerOccurrence({env={},discover,readPinned,readGithub,now,readOccurrence=readHostedOccurrence}={}){
    const manual=env.GITHUB_EVENT_NAME==='workflow_dispatch';
    if(manual&&env.NIGHTLY_KICKOFF_MODE!=='full-once')return deny('nightly-parent-manual-preflight-only');
    let deployed,manualAdmission;
    if(manual){
        deployed=await discover();
        manualAdmission=await readManualAdmissionInput({env,deployed,readPinned,now});
        if(!manualAdmission)return deny('nightly-parent-manual-approval-unavailable');
    }
    const seen=await readOccurrence({env,checkoutSha:env.GITHUB_SHA,readGithub,manualAdmission});
    if(!seen.admitted)return seen;
    deployed??=await discover();
    if(deployed?.allowed!==true||deployed.state!=='SERVED')return deny('nightly-parent-deployed-build-unverified');
    return {...seen,deployed};
}
module.exports={readIssuerOccurrence};
