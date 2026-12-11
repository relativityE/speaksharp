"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {readManualAdmissionInput}=require('../manual-admission-input.cjs');
const sha='1'.repeat(40),hash='2'.repeat(64),bytes=Buffer.from('{}');
const env={GITHUB_EVENT_NAME:'workflow_dispatch',NIGHTLY_KICKOFF_MODE:'full-once',
    NIGHTLY_APPROVAL_NONCE:hash,NIGHTLY_EXPECTED_RELEASE_SHA:sha,NIGHTLY_AUTHORITY_COMMIT:sha,
    NIGHTLY_MANUAL_APPROVAL_SHA256:hash};
const deployed={allowed:true,state:'SERVED',releaseSha:sha};
test('one-run input reads precisely one pinned approval, not paths from dispatch',async()=>{
    const calls=[];
    const result=await readManualAdmissionInput({env,deployed,now:1,
        readPinned:async (...args)=>{calls.push(args);return bytes;}});
    assert.deepEqual(calls,[[sha,'reviewed-nightly-manual-once.json',8192]]);
    assert.deepEqual(result,{inputs:{mode:'full-once',approval_nonce:hash,expected_release_sha:sha},
        bytes,digest:hash,servedSha:sha,now:1});
});
test('preflight, schedule, missing protected pins and drift cannot read approval',async()=>{
    for(const extras of [{NIGHTLY_KICKOFF_MODE:'preflight'},{GITHUB_EVENT_NAME:'schedule'},
        {NIGHTLY_AUTHORITY_COMMIT:'refs/heads/main'},{NIGHTLY_MANUAL_APPROVAL_SHA256:''},
        {NIGHTLY_EXPECTED_RELEASE_SHA:'3'.repeat(40)}]){
        assert.equal(await readManualAdmissionInput({env:{...env,...extras},deployed,now:1,
            readPinned:async()=>assert.fail('unexpected approval read')}),null);
    }
});
