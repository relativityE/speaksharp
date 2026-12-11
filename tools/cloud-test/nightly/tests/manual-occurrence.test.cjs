"use strict";
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
const sha='a'.repeat(40), release='b'.repeat(40), repo='relativityE/speaksharp';
const file='.github/workflows/nightly-node.yml';
const run={id:400,run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',head_sha:sha,path:file,repository:{full_name:repo},head_repository:{full_name:repo},actor:{id:51},triggering_actor:{id:51},created_at:'2026-12-11T16:50:00Z'};
const approval={schema:'nightly-manual-once/v1',actorId:51,nonce:'c'.repeat(64),checkoutSha:sha,servedSha:release,notBefore:'2026-12-11T16:40:00Z',notAfter:'2026-12-11T17:10:00Z'};
const inputs={mode:'full-once',approval_nonce:approval.nonce,expected_release_sha:release};
const binding={repo,workflow:file,ref:'refs/heads/main',refProtected:true,attempt:1,runId:'400',checkoutSha:sha,servedSha:release};
const verify=(opts={})=>{
 const bytes=Buffer.from(JSON.stringify(opts.approval??approval));
 return verifyManualOccurrence({run,inputs,binding,bytes,digest:createHash('sha256').update(bytes).digest('hex'),now:Date.parse(run.created_at)+5000,...opts});
};
test('first exact protected manual occurrence is authorized, never relabeled schedule',()=>{
 const r=verify();
 assert.equal(r.admitted,true);assert.equal(r.occurrence.name,'workflow_dispatch');
 assert.equal(r.occurrence.slot,'2026-12-11T03:00:00Z');
 assert.equal(r.occurrence.sha,sha);assert.equal(r.servedSha,release);
});
test('read-only preflight can never admit the real children',()=>{
 assert.equal(verify({inputs:{...inputs,mode:'preflight'}}).admitted,false);
});
test('wrong run, forks, retries, and dispatch actor drift are rejected',()=>{
 for(const p of [{id:401},{run_attempt:2},{head_repository:{full_name:'fork/speaksharp'}},{actor:{id:16}},{triggering_actor:{id:16}},{event:'schedule'},{status:'completed'}]){
   assert.equal(verify({run:{...run,...p}}).admitted,false);
 }
});
test('both the served release and source must match immutable approval',()=>{
 assert.equal(verify({binding:{...binding,servedSha:sha}}).admitted,false);
 assert.equal(verify({run:{...run,head_sha:release}}).admitted,false);
 assert.equal(verify({inputs:{...inputs,approval_nonce:'d'.repeat(64)}}).admitted,false);
 assert.equal(verify({digest:'d'.repeat(64)}).admitted,false);
});
test('expired, early, widened or future evidence is refused',()=>{
 assert.equal(verify({now:Date.parse('2026-12-11T17:11:00Z')}).admitted,false);
 assert.equal(verify({now:Date.parse('2026-12-11T16:49:00Z')}).admitted,false);
 assert.equal(verify({approval:{...approval,notBefore:'2026-12-11T14:10:00Z'}}).admitted,false);
 assert.equal(verify({approval:{...approval,allowExtra:true}}).admitted,false);
});
