"use strict";

const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const FILE='reviewed-nightly-manual-once.json';
const MAX_BYTES=8192;

/** Wire only from a protected environment and an independent served-build read. No admission is granted here. */
async function readManualAdmissionInput({env={},deployed,readPinned,now}={}){
    const {NIGHTLY_KICKOFF_MODE:mode,NIGHTLY_APPROVAL_NONCE:approval_nonce,
        NIGHTLY_EXPECTED_RELEASE_SHA:expected_release_sha,NIGHTLY_AUTHORITY_COMMIT:pin,
        NIGHTLY_MANUAL_APPROVAL_SHA256:digest}=env;
    if(env.GITHUB_EVENT_NAME!=='workflow_dispatch'||mode!=='full-once'||!HASH.test(approval_nonce??'')||
        !SHA.test(expected_release_sha??'')||!SHA.test(pin??'')||!HASH.test(digest??'')||
        deployed?.allowed!==true||deployed.state!=='SERVED'||deployed.releaseSha!==expected_release_sha||
        typeof readPinned!=='function'||!Number.isFinite(now))return null;
    try{
        const bytes=await readPinned(pin,FILE,MAX_BYTES);
        if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>MAX_BYTES)return null;
        return {inputs:{mode,approval_nonce,expected_release_sha},bytes,digest,servedSha:deployed.releaseSha,now};
    }catch{return null;}
}
module.exports={readManualAdmissionInput};
