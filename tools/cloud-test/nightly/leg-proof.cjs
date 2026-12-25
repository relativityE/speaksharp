"use strict";
// One shared answer to "may the next nightly leg start?" (the next_safe contract, pulled forward from #2154).
//
// Every nightly child already writes a content-free disposition and proves its own run-owned cleanup. This
// module is the single place that reads those proofs. The hosted report, the cleanup record and the job-graph gate all use
// it, so a leg can never count as cleaned up in one place and as unsafe in the other. Since PO 12-25 a production leg's
// next_safe no longer stops another leg (each owns its account by construction, nightly-job-gates.cjs); it decides the
// leg's own cleanup record (the next night) and, for the Stripe lane's shared test account, the next Stripe leg.
//
// next_safe is true only when (a) the credentialed test step never started, so nothing could have been
// created, or (b) the leg's own disposition is bound to this exact run, attempt and build and proves its
// cleanup. A failing assertion with proven cleanup is safe; missing, malformed, unbound, unverified or
// unknown evidence is not. Unknown means stop. A coaching refusal bound to this run and marked as made before any
// reservation or launch is (c), the same no-effects fact as (a).
const {isDeepStrictEqual}=require('node:util');
const {DISPATCHES}=require('./regression-sequence.cjs');

const SHA=/^[a-f0-9]{40}$/;
const RUN=/^[1-9]\d{0,15}$/;
const KINDS=Object.freeze(['ordinary','coaching','trial','sandbox-billing','sandbox-deletion']);
const SANDBOX_SCHEMA=Object.freeze({'sandbox-billing':'billing-local-stack-combined/v4','sandbox-deletion':'account-deletion-combined/v1'});

// Only literal phases can leave the receipt reader. Never publish a table suffix or error text.
const CLEANUP_PHASES=new Set(['get_user','recovery_list_users','uid_email_disagreement','non_run_owned',
    'run_binding_mismatch','no_admin','settle_takes','delete_user_unsettled_take','delete_user','post_delete_verify',
    'pre_delete','save_journal_claim','save_journal_resume','save_journal_delete','save_journal_sweep',
    'residue_query','residue_found','residue_unproven','unknown']);
const TABLE_PHASE=/^(pre_delete|save_journal_claim|save_journal_resume|save_journal_delete|save_journal_sweep|residue_query|residue_found|residue_unproven):[a-z_]{1,64}$/;
const cleanupPhase=(v,{receipt=false}={})=>CLEANUP_PHASES.has(v)?v:
    receipt&&typeof v==='string'?(TABLE_PHASE.exec(v)?.[1]??'unknown'):'unknown';
// Diagnostic observation, not a qualified verdict or evidence of cleanup.
const trialObservedStatus=v=>['PASS','FAIL','HOLD'].includes(v)?v:null;
const cleanupReceiptPhase=row=>row?.verdict==='FAIL'?cleanupPhase(row.evidence?.failureStep,{receipt:true}):null;

/** Per-kind cleanup predicates over an already parsed disposition. The report CLI uses these too. */
const cleanupProven=Object.freeze({
    ordinary:d=>d?.cleanup==='verified',
    coaching:d=>d?.stop===false,
    trial:d=>d?.cleanupVerified===true,
    sandbox:d=>[d?.stackStopped,d?.stackDestroyed,d?.stripeFixturesRemoved].every(x=>x==='PASSED'),
});

const ownedLegs=dispatchId=>{
    const owned=DISPATCHES.find(d=>d.id===dispatchId);
    return owned?Object.values(owned.suites).flat():null;
};
/** Cleanup is inferred from the scored legs, so they must be EXACTLY the dispatch's legs: none missing, none foreign. */
function coversExactly(dispatchId,ids){
    const legs=ownedLegs(dispatchId);
    return !!legs&&Array.isArray(ids)&&ids.length===legs.length&&new Set(ids).size===ids.length&&ids.every(id=>legs.includes(id));
}
/** Legs that produced a verdict may be any non-empty subset of the dispatch's legs, never a foreign or repeated leg. */
function withinDispatch(dispatchId,ids){
    const legs=ownedLegs(dispatchId);
    return !!legs&&Array.isArray(ids)&&new Set(ids).size===ids.length&&ids.every(id=>legs.includes(id));
}

function validBinding(b){
    return typeof b?.runId==='string'&&RUN.test(b.runId)&&b.attempt===1&&SHA.test(b.orchestrationSha??'')&&
        (b.servedSha===undefined||SHA.test(b.servedSha));
}

function parse(bytes){
    if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>8192)return null;
    try{const v=JSON.parse(bytes.toString('utf8'));return v&&typeof v==='object'&&!Array.isArray(v)?v:null;}
    catch{return null;}
}

/**
 * @param {object} input
 * @param {string} input.kind one of KINDS
 * @param {{runId:string,attempt:1,orchestrationSha:string,servedSha?:string,dispatchId?:string}} input.binding
 * @param {'success'|'failure'|'cancelled'|'skipped'|string} input.testStep the credentialed step's outcome
 * @param {Buffer|null} input.bytes the disposition or combined receipt the job just wrote
 * @returns {{nextSafe:boolean,reason:string}}
 */
function legProof({kind,binding,testStep,bytes}={}){
    const no=reason=>({nextSafe:false,reason});
    if(!KINDS.includes(kind))return no('unknown-leg-kind');
    if(!validBinding(binding))return no('job-binding-invalid');
    // GitHub records 'skipped' only when the step never started. Every earlier step is read-only or
    // runner-local, and no production or Stripe credential is exposed before it, so nothing was created.
    if(testStep==='skipped')return {nextSafe:true,reason:'credentialed-step-not-started'};
    if(testStep==='cancelled')return no('test-step-cancelled');
    const d=parse(bytes);
    if(!d)return no('disposition-missing-or-malformed');
    const {runId,orchestrationSha,servedSha}=binding;
    switch(kind){
    case 'ordinary':{
        if(typeof binding.dispatchId!=='string'||!SHA.test(servedSha??''))return no('job-binding-invalid');
        const identity={runId,attempt:1,orchestrationSha,servedSha,dispatchId:binding.dispatchId};
        if(d.qualification!=='nightly-only'||d.admitted!==true||d.executed!==true||!isDeepStrictEqual(d.identity,identity)||
            !d.legs||typeof d.legs!=='object'||!coversExactly(binding.dispatchId,Object.keys(d.legs)))
            return no('disposition-not-bound-to-this-leg');
        return cleanupProven.ordinary(d)?{nextSafe:true,reason:'run-owned-cleanup-verified'}:no('run-owned-cleanup-unverified');
    }
    case 'coaching':
    case 'trial':{
        if(!SHA.test(servedSha??''))return no('job-binding-invalid');
        // G8 (NOT-RUN-GATES.md): the coaching producers mark a refusal made strictly before any reservation or launch
        // (hosted-coaching-entry.cjs early(), hosted-j8-cli.cjs refuse()). Nothing was launched and no account was taken, so a
        // refusal bound to this exact run proves no effects, like a credentialed step that never started. Coaching only: the
        // trial and ordinary producers can refuse after their browser ran, so their refusals stay unproven.
        if(kind==='coaching'&&d.refusedBeforeLaunch===true&&d.admitted===false&&d.executed===false){
            return isDeepStrictEqual(d.binding,{runId,attempt:1,orchestrationSha,servedSha})
                ?{nextSafe:true,reason:'refused-before-launch'}:no('disposition-not-bound-to-this-leg');
        }
        if(d.admitted!==true||d.executed!==true||!isDeepStrictEqual(d.binding,{runId,attempt:1,orchestrationSha,servedSha}))
            return no('disposition-not-bound-to-this-leg');
        // The coaching producer sets stop:false only when every expected suite of the dispatch proved its own
        // cleanup (regression-run.cjs scoreDispatch), and that scoring sets a verdict for every leg of every suite.
        // So the scored legs must cover the dispatch exactly; legs with a PASS/FAIL may be any subset of them.
        if(kind==='coaching'&&(d.qualification!=='nightly-only'||!d.legs||typeof d.legs!=='object'||
            !coversExactly(binding.dispatchId,Object.keys(d.legs))||!withinDispatch(binding.dispatchId,d.executedLegs)||
            d.executedLegs.length===0))
            return no('disposition-not-bound-to-this-leg');
        if(kind==='trial'&&(!d.rows||typeof d.rows!=='object'))return no('disposition-not-bound-to-this-leg');
        return cleanupProven[kind](d)?{nextSafe:true,reason:'run-owned-cleanup-verified'}:no('run-owned-cleanup-unverified');
    }
    default:{
        if(d.schema!==SANDBOX_SCHEMA[kind]||d.release!==orchestrationSha||d.stackRun!=='billing-local-stack-'+runId+'-1'||
            (kind==='sandbox-billing'&&(typeof binding.journey!=='string'||d.journey!==binding.journey)))
            return no('disposition-not-bound-to-this-leg');
        return cleanupProven.sandbox(d)?{nextSafe:true,reason:'sandbox-teardown-verified'}:no('sandbox-teardown-unverified');
    }
    }
}

/**
 * G5 (NOT-RUN-GATES.md; review: "A verified local stack failure can be separated from real Stripe residue if the proof is
 * explicit and exact."). The Stripe lane shares ONE Stripe test account; its local stack lives on the leg's own ephemeral
 * runner and is gone with it. So whether the NEXT Stripe leg may start turns on the shared account alone:
 *   - the credentialed stack step never started AND the leg's own account-wide clean precheck succeeded (`stripeCheck`, the
 *     `stripe_account` step's outcome): every step before the stack is a GET-only Stripe check or runner-local, and the key
 *     reaches no process that can write until the Edge functions are served after the stack starts, so nothing was created,
 *     and the precheck itself proved the shared account clean at the start ('stripe-precheck-clean-nothing-started'). A
 *     skipped start proves no new effects, never that the account is clean: a failed, skipped or unknown precheck (a dirty
 *     account, a credential refusal, an unreadable list) is 'stripe-precheck-not-clean' and the next Stripe leg refuses;
 *   - otherwise the leg's own combined receipt, bound to this exact run (schema, release, stackRun
 *     billing-local-stack-<run>-1, and the journey for a billing leg), says its own account-wide residue check passed
 *     (`stripeFixturesRemoved: 'PASSED'`), whatever the stack's teardown proof says ('stripe-fixtures-removed').
 * Anything else (cancelled, missing, malformed, unbound, residue NOT_PROVEN) is 'stripe-residue-unproven': the next Stripe
 * leg refuses. The stack's own teardown proof is unchanged in legProof, so the leg's own cleanup record and the next night's
 * refusal still need it. Sandbox kinds only; null for any other kind.
 */
function stripeProof({kind,binding,testStep,bytes,stripeCheck}={}){
    if(kind!=='sandbox-billing'&&kind!=='sandbox-deletion')return null;
    const no=reason=>({stripeClean:false,reason});
    if(!validBinding(binding))return no('job-binding-invalid');
    if(testStep==='skipped')return stripeCheck==='success'?{stripeClean:true,reason:'stripe-precheck-clean-nothing-started'}
        :no('stripe-precheck-not-clean');
    if(testStep==='cancelled')return no('test-step-cancelled');
    const d=parse(bytes);
    if(!d)return no('disposition-missing-or-malformed');
    if(d.schema!==SANDBOX_SCHEMA[kind]||d.release!==binding.orchestrationSha||d.stackRun!=='billing-local-stack-'+binding.runId+'-1'||
        (kind==='sandbox-billing'&&(typeof binding.journey!=='string'||d.journey!==binding.journey)))
        return no('disposition-not-bound-to-this-leg');
    return d.stripeFixturesRemoved==='PASSED'?{stripeClean:true,reason:'stripe-fixtures-removed'}:no('stripe-residue-unproven');
}

module.exports={legProof,stripeProof,cleanupProven,KINDS,cleanupPhase,cleanupReceiptPhase,trialObservedStatus};
