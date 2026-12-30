"use strict";
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {buildHostedNightlyReport}=require('./hosted-nightly-report.cjs');
const {J5C_ISOLATED_ROWS,collectHostedBrowserDispositions}=require('./collect-hosted-browser-dispositions.cjs');
const {ordinaryBrowserCommand}=require('./ordinary-browser-command.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {cleanupProven,cleanupPhase,trialObservedStatus}=require('./leg-proof.cjs');
const {J8_REASON_CODES}=require('./j8-receipt-mapping.cjs');
const {projectTelemetryEnvelope}=require('./j8-telemetry-diagnostic.cjs');
const {scoreSandboxFiles}=require('./billing-sandbox-receipt.cjs');
const {DELETION_FILES,deletionFacts}=require('./j1f-j7d-sandbox-receipt.cjs');
const {readRetentionStack}=require('./retention-stack-receipt.cjs');
const {ORDINARY_ROW_ALLOWLIST,ROW_ALLOWLIST,readDiagnostics}=require('./coaching-row-allowlist.cjs');
const {ORDINARY_LEGS,ROW_VERDICT_LEGS,creditedRows,factChecks,humanOpen,ordinaryChecks,ownStackRows,plannedCheckReport,plannedRowsOf,readChecks}=require('./planned-checks.cjs');
const {isCoachingPair}=require('./hosted-coaching-entry.cjs');
const {FAILED_LEGS}=require('./test-selection.cjs');
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;

/** J5.c: every fact of a passing receipt (rwtAbandonTakeover.ts lateRetrySaveVerdict, neverReturnVerdict). */
const RETENTION_FACTS=Object.freeze({
    late_retry_save:{enforcement:'ON',checkpointKeptBeforeKeep:true,checkpointGoneAfterKeep:true,rowOtherwiseUnchanged:true,
        completedRows:1,transcriptKept:true,recovered:false,historyInterruptedItems:0,closedTabNoticeShown:false,
        chargeUnchanged:true,rowsAfterReplay:1},
    never_return:{enforcement:'ON',checkpointKeptBeforeKeep:true,checkpointGoneAfterKeep:true,onlyCheckpointChanged:true,
        recovered:false,transcript:false,completedRows:0,chargeUnchanged:true,laterNoticeShown:false,
        laterHistoryInterruptedItems:0,savingOffCheckpoints:0},
});
/**
 * J3.a and J3.b are different speeches with different open points, so the identical pair for both is generic coaching: named for the
 * quality review, never a result (PO 2026-12-27: a leg passes on the response it received). Similar advice alone is not named, since two
 * speeches may need the same thing. Null when either side published nothing, or when the coach was not demonstrably asked two different things.
 */
function repeatedCoaching(a,b){
    return isCoachingPair(a)&&isCoachingPair(b)&&a.promptSha256!==b.promptSha256?a.pairDigest===b.pairDigest:null;
}
async function exactFile(root,artifact,file,max=8192){
    const target=path.join(root,artifact);
    try{
        if(!(await fs.lstat(target)).isDirectory())return null;
        const f=await fs.open(path.join(target,file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>max)return null;
            const bytes=await f.readFile();
            return bytes.length===st.size?bytes:null;
        }finally{await f.close();}
    }catch{return null;}
}

/** The issuer's plan artifact, read like every other same-run file (no link, one name), up to 128 KiB, and pinned to the
 * issuer's plan digest output. Anything else is null, which the report judges NOT_SET. */
async function readPlan(root,runId,digest){
    if(!DIGEST.test(digest??''))return null;
    try{
        const dir=path.join(root,'nightly-plan-'+runId+'-1');
        if(!(await fs.lstat(dir)).isDirectory())return null;
        const f=await fs.open(path.join(dir,'nightly-plan.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>128*1024)return null;
            const bytes=await f.readFile();
            if(bytes.length!==st.size)return null;
            const plan=JSON.parse(bytes.toString('utf8'));
            return plan?.digest===digest?plan:null;
        }finally{await f.close();}
    }catch{return null;}
}

async function reportFromHostedArtifacts({root,binding,planDigest,jobResults,jobNextSafe,jobOutputs}={}){
    if(!path.isAbsolute(root??'')||typeof binding?.runId!=='string'||!/^[1-9]\d{0,15}$/.test(binding.runId)||
        binding.attempt!==1||!SHA.test(binding.servedSha??'')||!SHA.test(binding.orchestrationSha??''))return null;
    const suffix=binding.runId+'-1';
    // PO 12-25 (no quiet NOT RUN): why a leg with no executed receipt did not execute, from a closed set only
    // (hosted-nightly-report.cjs NOT_EXECUTED_REASONS), and the checks a leg carries that did not run.
    const neverEntered=[];
    const notExecuted={};
    const checksNotRun=[];
    const artifacts=new Map();
    for(const {id} of DISPATCHES.filter(d=>ordinaryBrowserCommand(d.id))){
        const name='nightly-disposition-'+id+'-'+suffix;
        const bytes=await exactFile(root,name,'nightly-disposition.json');
        if(bytes)artifacts.set(name,bytes);
    }
    const ordinary=collectHostedBrowserDispositions({...binding,artifacts});
    // Each executed ordinary leg's other published row results, re-checked (null: refused): an evaluated PASS they contradict earns nothing.
    const ordinaryDiagnostics=new Map((ordinary?.rows??[]).filter(x=>x.executed).map(x=>{
        const {diagnostics}=JSON.parse(artifacts.get('nightly-disposition-'+x.id+'-'+suffix).toString('utf8'));
        return [x.id,diagnostics===undefined?undefined:readDiagnostics(diagnostics,{allowlist:ORDINARY_ROW_ALLOWLIST,dispatchSuites:DISPATCHES.find(d=>d.id===x.id).suites})];
    }));
    const rows=(ordinary?.rows??[]).filter(x=>x.executed).map(x=>({binding,id:x.id,scope:'deployed-product',
        executed:true,outcome:x.outcome,cleanupVerified:x.cleanup==='verified',reason:x.reason,
        ...(x.product!==undefined?{product:x.product}:{}),...(x.telemetry!==undefined?{telemetry:x.telemetry}:{}),
        ...(x.reopen!==undefined?{reopen:x.reopen}:{}),...(x.rows!==undefined?{rows:creditedRows(x.id,x.rows,ordinaryDiagnostics.get(x.id))}:{}),
        setup:Object.fromEntries(Object.entries(creditedRows(x.id,x.setup,ordinaryDiagnostics.get(x.id))).filter(([,v])=>v==='PASS')),
        ...(x.witnesses!==undefined?{witnesses:x.witnesses}:{}),
        // Evidence only (PO 2026-12-22): the readback's closed refusal labels, re-checked by the report.
        ...(x.telemetryRefusal!==undefined?{telemetryRefusal:x.telemetryRefusal}:{}),
        ...(x.telemetryReadbackCause!==undefined?{telemetryReadbackCause:x.telemetryReadbackCause}:{}),
        ...(x.telemetryReadbackCodes!==undefined?{telemetryReadbackCodes:x.telemetryReadbackCodes}:{})}));
    // Evidence only (planned-checks.cjs): one result per planned row of its legs, from each leg's own bound files.
    const checks={},human={};
    let j8Telemetry=null;
    const pairs={};
    for(const dispatch of ['J1','J3.a','J3.b','J8']){
        const bytes=await exactFile(root,'nightly-coaching-'+dispatch+'-'+suffix,dispatch==='J8'?
            'nightly-j8-disposition.json':'nightly-coaching-disposition.json');
        if(!bytes)continue;
        let report;
        try{report=JSON.parse(bytes.toString('utf8'));}catch{continue;}
        const owned=Object.values(DISPATCHES.find(d=>d.id===dispatch).suites).flat();
        // G8: a bound refusal before any launch. Every leg of the dispatch did not execute, for that named reason.
        if(isDeepStrictEqual(report?.binding,binding)&&report.refusedBeforeLaunch===true&&report.admitted===false&&report.executed===false){
            for(const id of owned)notExecuted[id]='coaching-refused-before-launch';
            continue;
        }
        if(!isDeepStrictEqual(report?.binding,binding)||report?.executed!==true||report.admitted!==true||
            report.qualification!=='nightly-only'||!Array.isArray(report.executedLegs)||
            new Set(report.executedLegs).size!==report.executedLegs.length||
            report.executedLegs.some(id=>!owned.includes(id)))continue;
        if(dispatch==='J8'&&report.executedLegs.length===owned.length){
            j8Telemetry=projectTelemetryEnvelope(report.j8Diagnostic,{runId:binding.runId,attempt:binding.attempt,release:binding.servedSha})?.diagnostic??null;
        }
        Object.assign(checks,readChecks(dispatch,report.plannedChecks));
        pairs[dispatch]=report.coachingPair;
        // The questions a person still has to answer, beside the automated rows (planned-checks.cjs humanOpen).
        const coachingDiagnostics=readDiagnostics(report.diagnostics,{allowlist:ROW_ALLOWLIST,dispatchSuites:DISPATCHES.find(d=>d.id===dispatch).suites});
        for(const id of owned)human[id]=humanOpen(id,coachingDiagnostics);
        // G9/G17: a leg of an executed dispatch with no PASS/FAIL row of its own did not execute. Not reached because the leg
        // that owns its account stopped first (J1.d on J1.a) is named so; any other is a leg with no evaluated row of its own.
        // A leg its job's own receipt shows was never entered (checkpoint-steps.cjs). Its account is the one this job created and deleted, so it
        // counts only with that job's cleanup proven, and only for a leg nobody asked for (hosted-nightly-report.cjs).
        const untouched=Array.isArray(report.neverEntered)&&report.stop===false&&cleanupProven.coaching(report)&&new Set(report.neverEntered).size===report.neverEntered.length&&
            report.neverEntered.every(id=>owned.includes(id)&&!report.executedLegs.includes(id))?report.neverEntered:[];
        neverEntered.push(...untouched);
        for(const id of owned.filter(x=>!report.executedLegs.includes(x)))
            notExecuted[id]=Array.isArray(report.notReached)&&report.notReached.includes(id)?'not-reached-setup-dependency':'no-own-evaluated-row';
        for(const id of report.executedLegs){
            const outcome=report.legs?.[id];
            if(!['PASS','FAIL','HOLD'].includes(outcome))continue;
            // #10: a non-PASS J8 leg names its first fixed reason label (closed set) instead of the generic observation.
            const j8Reasons=dispatch==='J8'&&outcome!=='PASS'&&Array.isArray(report.legReasons?.[id])?
                J8_REASON_CODES.filter(c=>report.legReasons[id].includes(c)):[];
            const label=j8Reasons[0];
            rows.push({binding,id,scope:'deployed-product',executed:true,outcome,
                cleanupVerified:cleanupProven.coaching(report),reason:cleanupProven.coaching(report)?label??'named-browser-check-observed':'cleanup-unproven',
                ...(j8Reasons.length?{j8Reasons}:{}),
                // These legs' verdicts in the report also need every planned row (hosted-nightly-report.cjs).
                ...(ROW_VERDICT_LEGS.includes(id)?{plannedRows:plannedRowsOf(id,checks[id])}:{})});
        }
    }
    // J3.b names a pair that repeats J3.a's word for word, and a pair that could not be compared, which is not the same as no repeat.
    // Only a PASS row's reason changes; no outcome does.
    const partial=rows.find(r=>r.id==='J3.b');
    if(partial?.outcome==='PASS'){
        const repeated=repeatedCoaching(pairs['J3.a'],pairs['J3.b']);
        if(repeated===true)partial.reason='coaching-repeats-other-speech';
        else if(repeated===null&&partial.reason==='named-browser-check-observed')partial.reason='coaching-not-compared-with-other-speech';
    }
    let trialBrowser=null;
    // The trial and local-stack legs' own facts, for the per-check report only: no leg verdict reads them.
    const facts={};
    const trial=await exactFile(root,'nightly-trial-J1e-'+suffix,'nightly-trial-browser-disposition.json');
    if(trial){
        try{
            const report=JSON.parse(trial.toString('utf8'));
            if(isDeepStrictEqual(report?.binding,binding)&&report.admitted===true&&report.rows&&
                [report.rows.crossing,report.rows.openSession,report.rows.freshSignIn]
                    .every(v=>['PASS','FAIL','HOLD','NOT RUN'].includes(v))){
                const keys=['crossing','savedTranscriptMetrics','coachingRefusal','subscribeBeforeWall','openSession',
                    'startRefusal','saveRefusal','freshSignIn','accountActions','cleanup'];
                const assertions=Object.fromEntries(keys.map(key=>[key,
                    ['PASS','FAIL'].includes(report.rows[key])?report.rows[key]:'NOT RUN']));
                const copy=[
                    'Your account cannot request a new review right now. Your saved session is unchanged.',
                    "The review didn't load. Your session is saved.",
                    'Your free trial has ended',
                    'We could not confirm your access',
                ].includes(report.observedCopy)?report.observedCopy:null;
                trialBrowser={...assertions,cleanupVerified:cleanupProven.trial(report),observedCopy:copy,
                    attempted:report.executed===true,
                    observedProduct:{crossing:trialObservedStatus(report.observedProduct?.crossing),
                        freshSignIn:trialObservedStatus(report.observedProduct?.freshSignIn)},
                    cleanupFailurePhase:assertions.cleanup==='FAIL'?cleanupPhase(report.cleanupFailurePhase):null};
                facts['J1.e']=report.facts;
                const product=keys.filter(k=>k!=='cleanup').map(k=>assertions[k]);
                if(report.executed===true&&assertions.crossing!=='NOT RUN'){
                    // G18: the crossing ran, so J1.e executed. A product row that is not PASS or FAIL holds it (HOLD); it is never
                    // labelled NOT RUN after it ran.
                    rows.push({binding,id:'J1.e',scope:'deployed-product',executed:true,
                        outcome:product.includes('FAIL')?'FAIL':product.every(o=>o==='PASS')?'PASS':'HOLD',
                        cleanupVerified:trialBrowser.cleanupVerified,reason:'trial-option-a-checks'});
                } else {
                    trialBrowser.notCounted='trial-execution-unwitnessed';
                    notExecuted['J1.e']='trial-crossing-not-reached';
                }
            }
        }catch{/* Invalid or absent trial evidence stays not run. */}
    }
    const sandboxRows=[];
    const readSandbox=async (artifact,file,schema)=>{
        const bytes=await exactFile(root,artifact,file);
        if(!bytes)return null;
        try{
            const r=JSON.parse(bytes.toString('utf8'));
            return r?.schema===schema&&r.release===binding.orchestrationSha&&
                r.stackRun==='billing-local-stack-'+suffix&&
                ['PASSED','NOT_PROVEN'].includes(r.result)?r:null;
        }catch{return null;}
    };
    const addSandbox=(id,r,verdict,failed=false)=>{
        const cleanupVerified=cleanupProven.sandbox(r);
        const outcome=cleanupVerified&&verdict==='PASSED'?'PASS':cleanupVerified&&failed?'FAIL':'HOLD';
        sandboxRows.push({id,outcome,cleanupVerified});
        rows.push({binding,id,scope:'stripe-test-mode-sandbox',executed:true,outcome,cleanupVerified,
            reason:outcome==='FAIL'?'sandbox-product-step-failed':cleanupVerified?'isolated-test-mode-receipt':'isolated-test-mode-cleanup-unproven'});
    };
    // Nightly audit Dec 23: a receipt that recorded a product failure (`failure_recorded`), finalised with verified teardown, is the
    // product failing, not missing evidence. It is FAIL only when billing-sandbox-receipt.cjs's own scorer, re-run here on the same
    // artifact's exact files (checksums, the finaliser's rescore, the test-mode binding, the failed step NOT_PROVEN), says FAIL.
    // The report has no GitHub step outcome, so the spec's recorded failure stands for the journey step's `failure`. Anything the
    // scorer cannot read or bind stays HOLD.
    const rescored=async (artifact,journey,id,steps)=>{
        const files=new Map();
        for(const file of ['receipt.json','receipt.sha256','combined.json','combined.sha256','destroyed.json','identity.json']){
            const bytes=await exactFile(root,artifact,'billing-local-stack-'+file,65536);
            if(!bytes)return null;
            files.set('billing-local-stack-'+file,bytes);
        }
        return scoreSandboxFiles({leg:id,journey,sha:binding.orchestrationSha,stackRun:'billing-local-stack-'+suffix,files,
            steps:{journeys:steps,stackStopped:'success',stackDestroyed:'success',stripeClean:'success'}});
    };
    const recordedFailure=(r,scored)=>r.result==='NOT_PROVEN'&&Array.isArray(r.defects)&&r.defects.includes('failure_recorded')&&cleanupProven.sandbox(r)
        &&scored?.outcome==='FAIL'&&scored.cleanupVerified===true;
    for(const [journey,id] of [['conversion','J2'],['paid_account_kept','J9.a']]){
        const artifact='billing-local-stack-'+journey+'-'+binding.runId;
        const r=await readSandbox(artifact,'billing-local-stack-combined.json','billing-local-stack-combined/v4');
        if(r?.journey===journey&&DIGEST.test(r.rawReceiptSha256??'')){
            const scored=await rescored(artifact,journey,id,r.result==='PASSED'?'success':'failure');
            addSandbox(id,r,r.result,recordedFailure(r,scored));
            facts[id]=Object.fromEntries((scored?.assertions??[]).map(a=>[a.step,a.outcome]));
        }
    }
    // G12 (Dec 25): J5.c's two isolated checks run on their OWN disposable local stack, in their own job beside J1 (never on J2's
    // stack after J2). Each counts only when its receipt is this run's on that stack and its exact bytes are the ones that stack's own
    // combined receipt names; it is judged here from the facts, never from the receipt's own word, and credited only on that
    // stack's own proven teardown (retention-stack-receipt.cjs). J2 not running, or its Stripe pre-check refusing, changes nothing.
    const closedTabRetention=[];
    const ownStack=await readRetentionStack(root,binding);
    for(const [kase,expected] of Object.entries(RETENTION_FACTS)){
        const {bound,receipt:r,cleanupVerified}=ownStack.cases[kase]??{bound:false,receipt:null,cleanupVerified:false};
        if(!bound||!r){closedTabRetention.push({check:kase,outcome:'NOT RUN',scope:'disposable-stack'});continue;}
        const complete=r.stage==='finished'&&r.facts&&isDeepStrictEqual(Object.keys(r.facts).sort(),Object.keys(expected).sort());
        const outcome=!complete||!cleanupVerified?'HOLD':isDeepStrictEqual(r.facts,expected)?'PASS':'FAIL';
        closedTabRetention.push({check:kase,outcome,scope:'disposable-stack',enforcement:r.facts?.enforcement==='ON'?'ON':null,
            enforcementOff:'NOT_EXERCISED',schedule:'NOT_EXERCISED',cleanupVerified});
    }
    // A check that did not run, or ran without its own stack's teardown proven, is named, and the report reads the run INVALID for
    // J5.c; it is never a quiet NOT RUN or HOLD.
    if(closedTabRetention.some(c=>c.outcome==='NOT RUN'))checksNotRun.push({leg:'J5.c',reason:'isolated-checks-not-run'});
    else if(closedTabRetention.some(c=>c.cleanupVerified!==true))checksNotRun.push({leg:'J5.c',reason:'isolated-checks-cleanup-unproven'});
    // PO 12-20: they complete J5.c only when both PASS and they are the only two rows its live run held. Every live row, the
    // cleanup and the rest of its contract are still judged by the report itself; anything else leaves J5.c as it was.
    const j5c=rows.filter(r=>r.id==='J5.c');
    const j5cLive=(ordinary?.rows??[]).filter(r=>r.id==='J5.c');
    if(j5c.length===1&&j5cLive.length===1&&j5cLive[0].isolatedOnly===true&&closedTabRetention.length===J5C_ISOLATED_ROWS.length
        &&closedTabRetention.every(c=>c.outcome==='PASS')){
        j5c[0].product='PASS';
        j5c[0].rows={...j5c[0].rows,...Object.fromEntries(J5C_ISOLATED_ROWS.map(id=>[id,'PASS']))};
    }
    const plan=await readPlan(root,binding.runId,planDigest);
    const deleted=await readSandbox('account-deletion-local-stack-'+binding.runId,'account-deletion-combined.json',
        'account-deletion-combined/v1');
    const unboundDeletionRun=new Set(['receipt_shape','receipt_schema','stripe_mode','release_mismatch',
        'stack_run_mismatch','accounts_not_distinct']);
    const unwitnessedDeletionLeg=new Set(['leg_account_count','account_shape','route_mismatch','account_ref','entry_not_reached']);
    // The app got the deletion wrong: read, and wrong, after the person opened the deletion link. Before that link the account
    // is still there by design, and a check that was never read has its own code, so neither is ever a FAIL.
    const failedDeletion=new Set(['auth_user_present','residue_not_zero','sign_in_not_refused','terminal_ui_not_deleted',
        'retained_data_violation','resignup_failed']);
    // A selected nightly may launch one of the two alone. Its receipt must then name exactly that leg, and no other receipt may.
    const deletionLegs=plan?.scope==='subset'?['J1.f','J7.d'].filter(id=>plan.legs.includes(id)):['J1.f','J7.d'];
    const onlyLeg=deletionLegs.length===1?deletionLegs[0]:undefined;
    if(deletionLegs.length>0&&deleted?.onlyLeg===onlyLeg&&deleted?.accountRemoval==='SCORED_FROM_PRE_TEARDOWN_DELETION_ONLY'&&Array.isArray(deleted.defects?.run)&&
        !deleted.defects.run.some(defect=>unboundDeletionRun.has(defect))){
        for(const id of deletionLegs){
            const defects=deleted.defects[id];
            // Teardown and a combined diagnostic can exist without a browser
            // receipt. Credit only a leg with its own observed pre-teardown entry.
            if(['PASSED','NOT_PROVEN'].includes(deleted.legs?.[id])&&Array.isArray(defects)&&
                !defects.some(defect=>unwitnessedDeletionLeg.has(defect)))addSandbox(id,deleted,deleted.legs[id],
                !defects.includes('verification_not_observed')&&defects.some(defect=>failedDeletion.has(defect)));
            else notExecuted[id]='sandbox-leg-entry-not-reached';
        }
        const files=new Map();
        for(const file of Object.values(DELETION_FILES)){
            const bytes=await exactFile(root,'account-deletion-local-stack-'+binding.runId,file,65536);
            if(bytes)files.set(file,bytes);
        }
        Object.assign(facts,Object.fromEntries(deletionLegs.map(id=>[id,{}])),await deletionFacts({files,sha:binding.orchestrationSha,stackRun:'billing-local-stack-'+suffix,
            ...(deletionLegs.length===1?{legs:deletionLegs[0]}:{})}));
    }
    for(const x of (ordinary?.rows??[]).filter(x=>x.executed&&ORDINARY_LEGS.includes(x.id)))
        checks[x.id]=ordinaryChecks(x.id,{rows:x.rows,isolated:closedTabRetention,diagnostics:ordinaryDiagnostics.get(x.id)});
    for(const [id,own] of Object.entries(facts))checks[id]=factChecks(id,own);
    // No row credit for a leg with no executed receipt of its own, even for a check it shares with a leg that ran (J1.b on J1.a's receipt).
    const executedLegs=new Set(rows.filter(r=>r.executed).map(r=>r.id));
    for(const id of new Set([...Object.keys(checks),...Object.keys(human)]))if(!executedLegs.has(id)){delete checks[id];delete human[id];}
    // J5.c's two own-stack rows, each by its own validated receipt, apart from whether J5.c itself can pass (above).
    const isolatedRows=ownStackRows(closedTabRetention);
    // A picked check of a leg that has no ordinary rows is judged on its own planned-row result (hosted-nightly-report.cjs). A full
    // nightly and the failed-legs diagnostic keep their strict leg verdicts, so nothing is added there.
    if(plan?.scope==='subset'&&plan.mode!==FAILED_LEGS)for(const r of rows)
        if(r.plannedRows===undefined&&!ORDINARY_LEGS.includes(r.id)&&checks[r.id])r.plannedRows=plannedRowsOf(r.id,checks[r.id]);
    const execution={notExecuted,checksNotRun,neverEntered,...(jobNextSafe&&typeof jobNextSafe==='object'?{nextSafe:jobNextSafe}:{}),
        ...(jobOutputs&&typeof jobOutputs==='object'?{outputs:jobOutputs}:{})};
    const report=buildHostedNightlyReport({binding,receipts:rows,plan,jobResults,execution,ownStack:isolatedRows});
    // Only the legs this run planned; with no verified plan, every leg.
    const skipped=Object.fromEntries(Object.entries(report?.selection?.parents??{}).filter(([,p])=>p.reason==='job-skipped').map(([id,p])=>[id,p.reason]));
    const plannedChecks=plannedCheckReport(checks,{legs:report?.selection?.legs,notExecuted:{...skipped,...notExecuted},ownStack:isolatedRows,human});
    return {...report,supplemental:{trialBrowser,sandboxRows,closedTabRetention,...(j8Telemetry?{j8Telemetry}:{}),plannedChecks}};
}
// The proof outputs a leg job's gate reads (nightly-job-gates.cjs CONTAINMENT), and next_safe.
const PROOF_OUTPUTS=require('./nightly-job-gates.cjs').PROOF_OUTPUTS;
if(require.main===module){
    const root=process.env.NIGHTLY_DISPOSITIONS_DIRECTORY;
    const binding={runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT==='1'?1:null,
        orchestrationSha:process.env.GITHUB_SHA,servedSha:process.env.NIGHTLY_SERVED_SHA};
    // GitHub's own result per job (toJSON(needs)): only a 'skipped' job is never-launched. Unreadable means none known.
    let jobResults,jobNextSafe,jobOutputs;
    try{
        const needs=JSON.parse(process.env.NIGHTLY_NEEDS??'');
        if(needs&&typeof needs==='object'&&!Array.isArray(needs)){
            jobResults=Object.fromEntries(Object.entries(needs).filter(([,v])=>typeof v?.result==='string').map(([k,v])=>[k,v.result]));
            // Each leg job's proof outputs, read only to name the job whose proof refused a skipped job (never a verdict input).
            jobNextSafe=Object.fromEntries(Object.entries(needs).filter(([,v])=>typeof v?.outputs?.next_safe==='string')
                .map(([k,v])=>[k,v.outputs.next_safe]));
            jobOutputs=Object.fromEntries(Object.entries(needs).filter(([,v])=>v?.outputs&&typeof v.outputs==='object')
                .map(([k,v])=>[k,Object.fromEntries(PROOF_OUTPUTS.filter(o=>typeof v.outputs[o]==='string').map(o=>[o,v.outputs[o]]))]));
        }
    }catch{jobResults=undefined;jobNextSafe=undefined;jobOutputs=undefined;}
    reportFromHostedArtifacts({root,binding,planDigest:process.env.NIGHTLY_PLAN_DIGEST,jobResults,jobNextSafe,jobOutputs}).then(r=>{
        process.stdout.write(JSON.stringify(r??{reason:'nightly-report-binding-unavailable'})+'\n');
        process.exitCode=r?0:78;
    });
}
module.exports={exactFile,repeatedCoaching,reportFromHostedArtifacts,readPlan};
