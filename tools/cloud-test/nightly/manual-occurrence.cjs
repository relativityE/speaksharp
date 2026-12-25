"use strict";
const {createHash}=require('node:crypto');

const REPO='relativityE/speaksharp';
const WORKFLOW='.github/workflows/nightly-node.yml';
const REF='refs/heads/main';
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const utc=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
  &&new Date(value).toJSON()?.replace('.000Z','Z')===value?Date.parse(value):NaN;
const denied=reason=>({admitted:false,reason});
const authorized=new WeakMap();
const expectedFields='actorId,checkoutSha,nonce,notAfter,notBefore,schema,servedSha';
// v2 (Sam 12-17, option B): the same one-run approval plus the selected nightly scope, pinned by the approval digest, so an
// approval for a subset can never be replayed as a full run or the reverse. v1 means the full nightly.
const expectedFieldsV2='actorId,authorizedLegs,checkoutSha,nonce,notAfter,notBefore,schema,selection,servedSha';
const LEG=/^J[1-9](\.[a-z])?$/;
const plainObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** The pinned selection of a v2 approval, or null when it is malformed. Shape only: the selector judges the content. */
function pinnedSelection(approval){
 const {selection,authorizedLegs}=approval;
 // 'failed-legs' (Dec 25): the reviewed diagnostic rerun of one full nightly's failed legs; the selector judges it.
 if(!plainObject(selection)||!['full','named','custom','failed-legs'].includes(selection.mode))return null;
 if(!Array.isArray(authorizedLegs)||authorizedLegs.length===0||authorizedLegs.some(id=>typeof id!=='string'||!LEG.test(id))
    ||new Set(authorizedLegs).size!==authorizedLegs.length)return null;
 return Object.freeze({request:JSON.parse(JSON.stringify(selection)),authorized:[...authorizedLegs]});
}

// Contract only. The workflow must obtain run and protected digest from GitHub independently,
// and atomically reserve this run's own occurrence, consuming the one-use approval in the same commit
// (nightly-state-claim.cjs), before letting a child execute.
function verifyManualOccurrence({run,inputs,binding,bytes,digest,now}={}){
 if(!binding||binding.repo!==REPO||binding.workflow!==WORKFLOW||binding.ref!==REF||binding.refProtected!==true
    ||binding.attempt!==1||!/^[1-9]\d{0,15}$/.test(binding.runId??'')
    ||!SHA.test(binding.checkoutSha??'')||!SHA.test(binding.servedSha??''))return denied('untrusted-source');
 if(!run||!Number.isSafeInteger(run.id)||String(run.id)!==binding.runId||run.run_attempt!==1
    ||run.event!=='workflow_dispatch'||run.status!=='in_progress'||run.head_branch!=='main'
    ||run.head_sha!==binding.checkoutSha||![WORKFLOW,`${WORKFLOW}@${REF}`].includes(run.path)
    ||run.repository?.full_name!==REPO||run.head_repository?.full_name!==REPO)return denied('untrusted-manual-run');
 if(inputs?.mode!=='full-once'||!HASH.test(inputs.approval_nonce??'')||inputs.expected_release_sha!==binding.servedSha)
    return denied('not-a-full-once-dispatch');
 if(!Buffer.isBuffer(bytes)||bytes.length>8192||!HASH.test(digest??'')
    ||createHash('sha256').update(bytes).digest('hex')!==digest)return denied('approval-not-pinned');
 let approval;
 try{approval=JSON.parse(bytes.toString('utf8'));}catch{return denied('approval-unreadable');}
 const keys=approval&&typeof approval==='object'?Object.keys(approval).sort().join(','):'';
 const v1=keys===expectedFields&&approval.schema==='nightly-manual-once/v1';
 const v2=keys===expectedFieldsV2&&approval.schema==='nightly-manual-once/v2';
 const selection=v2?pinnedSelection(approval):null;
 if(!approval||!(v1||(v2&&selection))
    ||!Number.isSafeInteger(approval.actorId)||approval.actorId<1||run.actor?.id!==approval.actorId
    ||run.triggering_actor?.id!==approval.actorId||approval.nonce!==inputs.approval_nonce
    ||approval.checkoutSha!==binding.checkoutSha||approval.servedSha!==binding.servedSha)return denied('approval-binding-mismatch');
 const start=utc(approval.notBefore),end=utc(approval.notAfter),arrived=utc(run.created_at);
 if(![start,end,arrived,now].every(Number.isFinite)||end-start>3600000||arrived<start||now<arrived||now>=end)
    return denied('approval-window-unverified');
 // No time-of-day limit (PO, 12-15): a manual run is its own occurrence (occurrence-key.cjs), so it never competes
 // with the 03:00Z scheduled night for a claim; `slot` only names the UTC date it arrived on.
 const slot=`${run.created_at.slice(0,10)}T03:00:00Z`;
 const occurrence=Object.freeze({
     repo:REPO,workflow:WORKFLOW,ref:REF,refProtected:true,name:'workflow_dispatch',
     attempt:1,runId:binding.runId,sha:binding.checkoutSha,slot,
 });
 authorized.set(occurrence,{servedSha:binding.servedSha,approvalSha256:digest,selection});
 return {admitted:true,servedSha:binding.servedSha,occurrence};
}
function isAuthorizedManualOccurrence(occurrence,servedSha){
 return occurrence?.name==='workflow_dispatch'&&authorized.get(occurrence)?.servedSha===servedSha&&SHA.test(servedSha??'');
}
/** The pinned approval's digest for a verified manual occurrence, or null. The claim consumes it exactly once. */
function manualApprovalDigest(occurrence){
 return occurrence?.name==='workflow_dispatch'&&HASH.test(authorized.get(occurrence)?.approvalSha256??'')
    ?authorized.get(occurrence).approvalSha256:null;
}
/**
 * The selection a verified manual occurrence was approved for: {request, authorized} from a v2 approval, or null for a v1
 * approval (the full nightly). Undefined for anything that is not a verified manual occurrence.
 */
function manualSelection(occurrence){
 if(occurrence?.name!=='workflow_dispatch'||!authorized.has(occurrence))return undefined;
 return authorized.get(occurrence).selection;
}
module.exports={verifyManualOccurrence,isAuthorizedManualOccurrence,manualApprovalDigest,manualSelection};
