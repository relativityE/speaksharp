"use strict";
/**
 * G12 (NOT-RUN-GATES.md, Dec 25; reviewed design: its own disposable non-Stripe fixture is sound in principle if stack binding, teardown and
 * cost are proved, and the 23-leg count is kept): J5.c's two isolated checks (a Retry Save after the one-hour keep; a take nobody comes
 * back to) run on their OWN disposable local stack, in their own job beside J1, never on J2's stack after J2. A J2 that did not
 * run, or whose Stripe pre-check refused, no longer leaves them unrun.
 *
 * This module is the one combined receipt of that job and the report's one reader of it:
 *  - `combineRetentionStack` (the job's last step): binds the two retention receipts (by their exact bytes' sha256) to this
 *    run, attempt, commit and served build, to this job's own stack identity (captured after start by
 *    tests/billing/user-journey/localStackResources.mjs, unchanged) and to that stack's destruction proof. Teardown is PASSED
 *    only when the checked stop and the destruction step succeeded AND the proof names exactly the captured stack.
 *  - `readRetentionStack` (the nightly report): the two checks, each NOT RUN unless its receipt is this run's and its bytes are
 *    the ones the combined receipt names, and HOLD unless this stack's own teardown is proven.
 * No Stripe key, no provider key and no production credential exist in that job; the combined receipt says so in fixed words.
 * Content-free: digests, closed labels, counts, run ids. Never a receipt's text.
 */
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const {constants}=require('node:fs');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {stackIdentitySha256}=require('../../../tests/billing/user-journey/localStackResources.mjs');

const SCHEMA='nightly-retention-stack-combined/v1';
const RETENTION_SCHEMA='closed-tab-retention/v1';
const IDENTITY_SCHEMA='billing-local-stack-identity/v1';
const DESTROYED_SCHEMA='billing-local-stack-destroyed/v2';
/** The job's artifact (one per run; attempt 1 only) and the files in it. */
const artifactName=runId=>`nightly-retention-stack-${runId}-1`;
const COMBINED_FILE='nightly-retention-stack-combined.json';
const CASES=Object.freeze(['late_retry_save','never_return']);
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const RUN=/^[1-9]\d{0,15}$/;
const STEP=new Set(['success','failure','cancelled','skipped']);
const MAX=65536;
const sha256=b=>createHash('sha256').update(b).digest('hex');
/** The stack project this run's job gives its stack: the same run-unique shape every disposable stack uses, on its own runner. */
const stackRunOf=(runId,attempt)=>`billing-local-stack-${runId}-${attempt}`;
/** The captured identity's canonical digest, as the destruction verifier computes it (localStackResources.mjs); null if unreadable. */
function canonicalIdentityDigest(identity,project){
    try{return stackIdentitySha256(identity,project);}catch{return null;}
}

function parse(bytes){
    if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>MAX)return null;
    try{return JSON.parse(bytes.toString('utf8'));}catch{return null;}
}

/**
 * The combined receipt, from the job's own files and step outcomes. Pure. `files`: name → Buffer for identity, destroyed and the
 * two case receipts (absent when not written). `steps`: GitHub's own outcomes of stack start, the checks, the checked stop and
 * the destruction proof. Every missing or unbound input is a named defect and the result NOT_PROVEN; nothing is inferred.
 */
function combineRetentionStack({binding,files,steps}={}){
    const defects=[];
    const okBinding=RUN.test(binding?.runId??'')&&binding.attempt===1&&SHA.test(binding.orchestrationSha??'')&&SHA.test(binding.servedSha??'');
    if(!okBinding)defects.push('binding_invalid');
    const stackRun=okBinding?stackRunOf(binding.runId,binding.attempt):null;
    const step=k=>STEP.has(steps?.[k])?steps[k]:'unknown';
    const identityBytes=files?.get?.('identity');
    const identity=parse(identityBytes);
    const identityBound=identity?.schema===IDENTITY_SCHEMA&&identity.project===stackRun&&Array.isArray(identity.containers)&&
        Array.isArray(identity.volumes)&&Array.isArray(identity.networks)&&typeof identity.database?.systemIdentifier==='string';
    if(!identityBound)defects.push('stack_identity_unbound');
    const destroyedBytes=files?.get?.('destroyed');
    const destroyed=parse(destroyedBytes);
    const destroyedBound=identityBound&&destroyed?.schema===DESTROYED_SCHEMA&&destroyed.project===stackRun&&destroyed.destroyed===true&&
        destroyed.startup===undefined&&destroyed.databaseSystemIdentifier===identity.database.systemIdentifier&&
        destroyed.containers===identity.containers.length&&destroyed.volumes===identity.volumes.length&&
        destroyed.networks===identity.networks.length&&DIGEST.test(destroyed.identitySha256??'')&&
        // The proof must name exactly the captured stack: equal counts are not enough (two stacks can share them), so its digest
        // must be the captured identity's own canonical digest.
        destroyed.identitySha256===canonicalIdentityDigest(identity,stackRun);
    const stackStopped=step('stackStop')==='success'?'PASSED':'NOT_PROVEN';
    const stackDestroyed=step('stackDestroyed')==='success'&&destroyedBound?'PASSED':'NOT_PROVEN';
    if(stackStopped!=='PASSED')defects.push('stack_stop_unproven');
    if(stackDestroyed!=='PASSED')defects.push('stack_destruction_unproven');
    const receipts={};
    for(const kase of CASES){
        const bytes=files?.get?.(kase);
        const r=parse(bytes);
        const bound=r?.schema===RETENTION_SCHEMA&&r.case===kase&&okBinding&&r.release===binding.orchestrationSha&&
            r.stackRun===stackRun&&r.run===binding.runId&&r.attempt===String(binding.attempt);
        receipts[kase]=bound?sha256(bytes):null;
        if(!bound)defects.push(`${kase}_receipt_unbound`);
    }
    const teardown=stackStopped==='PASSED'&&stackDestroyed==='PASSED'?'PASSED':'NOT_PROVEN';
    return {schema:SCHEMA,leg:'J5.c',scope:'disposable-local-stack',stripe:'none',provider:'none',productionAccounts:0,
        ...(okBinding?{binding:{runId:binding.runId,attempt:binding.attempt,orchestrationSha:binding.orchestrationSha,servedSha:binding.servedSha}}:{}),
        stackRun,stackStarted:step('stackStart')==='success'?'PASSED':'NOT_PROVEN',checksStep:step('checks'),
        stackIdentitySha256:identityBound?sha256(identityBytes):null,destructionSha256:destroyedBound?sha256(destroyedBytes):null,
        stackStopped,stackDestroyed,teardown,receipts,defects,result:defects.length===0?'PASSED':'NOT_PROVEN'};
}

async function exactFile(dir,file){
    try{
        const f=await fsp.open(path.join(dir,file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>MAX)return null;
            const bytes=await f.readFile();
            return bytes.length===st.size?bytes:null;
        }finally{await f.close();}
    }catch{return null;}
}

/**
 * The report's read of the job's artifact (`root/<artifact>/...`). Each case: `bound` (its receipt is this run's, on this stack,
 * and its exact bytes are the ones the combined receipt names), its parsed receipt when bound, and `cleanupVerified` (this
 * stack's own teardown PASSED in a combined receipt bound to the same run). Never reads J2's stack or anything of Stripe.
 */
async function readRetentionStack(root,binding){
    const dir=path.join(root??'',artifactName(binding?.runId));
    let combined=null;
    try{if(fs.lstatSync(dir).isDirectory())combined=parse(await exactFile(dir,COMBINED_FILE));}catch{combined=null;}
    const runBound=combined?.schema===SCHEMA&&isDeepStrictEqual(combined.binding,{runId:binding?.runId,attempt:binding?.attempt,
        orchestrationSha:binding?.orchestrationSha,servedSha:binding?.servedSha})&&combined.stackRun===stackRunOf(binding.runId,binding.attempt)&&
        combined.stripe==='none'&&combined.provider==='none';
    const cleanupVerified=runBound&&combined.teardown==='PASSED'&&combined.stackStopped==='PASSED'&&combined.stackDestroyed==='PASSED'&&
        DIGEST.test(combined.stackIdentitySha256??'')&&DIGEST.test(combined.destructionSha256??'');
    const cases={};
    for(const kase of CASES){
        const bytes=runBound?await exactFile(dir,kase+'.json'):null;
        const named=runBound&&DIGEST.test(combined.receipts?.[kase]??'');
        const bound=!!bytes&&named&&sha256(bytes)===combined.receipts[kase];
        cases[kase]={bound,receipt:bound?parse(bytes):null,cleanupVerified};
    }
    return {artifact:artifactName(binding?.runId),runBound,cleanupVerified,cases};
}

if(require.main===module){
    // Usage (the job's last step): retention-stack-receipt.cjs <dir> with identity.json, destroyed.json and the two case files in it;
    // step outcomes and the binding from the environment only, as quoted values (never interpolated into shell).
    const dir=process.argv[2];
    const files=new Map();
    for(const [key,file] of [['identity','billing-local-stack-identity.json'],['destroyed','billing-local-stack-destroyed.json'],
        ...CASES.map(k=>[k,k+'.json'])]){
        try{const b=fs.readFileSync(path.join(dir,file));if(b.length<=MAX)files.set(key,b);}catch{/* absent: a named defect */}
    }
    const e=process.env;
    const out=combineRetentionStack({
        binding:{runId:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT==='1'?1:null,orchestrationSha:e.NIGHTLY_ORCHESTRATION_SHA,servedSha:e.NIGHTLY_SERVED_SHA},
        files,steps:{stackStart:e.STACK_START,checks:e.CHECKS,stackStop:e.STACK_STOPPED,stackDestroyed:e.STACK_DESTROYED}});
    process.stdout.write(JSON.stringify(out)+'\n');
    // The checks' own verdicts are judged by the report from their facts; this step fails only when teardown is unproven.
    process.exitCode=out.teardown==='PASSED'?0:1;
}
module.exports={SCHEMA,CASES,COMBINED_FILE,artifactName,stackRunOf,combineRetentionStack,readRetentionStack};
