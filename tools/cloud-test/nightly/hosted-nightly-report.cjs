"use strict";
const {isDeepStrictEqual}=require('node:util');
const {ALL_LEGS,JOURNEY_IDS}=require('./journey-plan.cjs');
const {REQUIRED}=require('./schedule-node-contract.cjs');
const {verifyPlan,reconcile,FAILED_LEGS}=require('./test-selection.cjs');
const {failedLegsPlanProblem,failedLegsQuota}=require('./failed-legs-diagnostic.cjs');
const {cleanupPhase,trialObservedStatus}=require('./leg-proof.cjs');
const SHA=/^[a-f0-9]{40}$/;
const VERDICTS=new Set(['PASS','FAIL','HOLD']);
const SCOPES=new Set(['deployed-product','stripe-test-mode-sandbox']);
const TEST_MODE_IDS=new Set(['J1.f','J2','J7.d','J9.a']);
const expectedScope=id=>TEST_MODE_IDS.has(id)?'stripe-test-mode-sandbox':'deployed-product';
const SAFE_REASON=/^[a-z][a-z0-9-]{0,79}$/;
const TELEMETRY=new Set(['verified','not-declared','unverified']);
// Only legs of the reviewed no-readback-stage specs may be credited on the product verdict with telemetry `not-declared`:
// in a SUBSET plan (Sam 12-17), and in a FULL plan through the stricter per-leg contract (PO 12-19). J4.a and every other leg
// still need verified readback.
const {NO_READBACK_STAGE_LEGS,CONTRACT_REASON,meetsNoReadbackContract,noReadbackContractGap}=require('./no-readback-stage.cjs');
const {TELEMETRY_REFUSALS,READBACK_CAUSES,readbackCodes}=require('./telemetry-refusals.cjs');
const {ISOLATED_ROWS,ROW_VERDICT_LEGS,plannedCheckLines,validOwnStackRows,validPlannedRows}=require('./planned-checks.cjs');
const {selectionCatalog,uncoveredDesignRows,hasEvaluatedRowAdapter}=require('./receipt-subtests.cjs');
const {ORDINARY_ROW_ALLOWLIST,SETUP_IDS,SETUP_STEPS}=require('./coaching-row-allowlist.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {witnessesOf,witnessesProven}=require('./ordinary-take-witness.cjs');
const {refusedBy,refusalReason,REFUSAL_REASONS}=require('./nightly-job-gates.cjs');
/**
 * PO 12-25 09:29Z ("ALL NIGHTLY TESTS MUST RUN"; NOT RUN is banned) and review (fail closed, never PASS): every leg the plan
 * launches must execute with verified cleanup, and every check it carries must run, or the run is INVALID with the leg and a
 * closed reason. These are the only reasons a report may carry; a producer-supplied reason outside them is replaced by the
 * generic one, so no free text reaches the report.
 */
const NOT_EXECUTED_REASONS=new Set(['refused-predecessor-not-proven-safe',...Object.values(REFUSAL_REASONS),'job-skipped','launched-no-execution-receipt',
    'no-execution-receipt','coaching-refused-before-launch','not-reached-setup-dependency','no-own-evaluated-row',
    'trial-crossing-not-reached','sandbox-leg-entry-not-reached','duplicate-same-attempt-receipts']);
const CHECK_NOT_RUN_REASONS=new Set(['isolated-checks-not-run','isolated-checks-cleanup-unproven']);
const INVALID='INVALID';

/** Project rows from the trusted same-attempt receipt reader. A fixture/sandbox verdict never proves a deployed run. */
/**
 * PO 12-17 report status contract (via Sam 19:48/19:49), for exactly the run's reviewed plan:
 * - every selected subtest starts NOT_SET; only an evaluated assertion sets PASS or FAIL. Skipped, missing or unevaluable
 *   stays NOT_SET with a closed `reason` and whether it `launched` (true, false, or null when GitHub's job result is unknown);
 * - parent (each requested leg): any required FAIL (or its own observed FAIL) → FAIL; every required subtest PASS → PASS;
 *   otherwise NOT_SET;
 * - run: any parent FAIL → FAIL; every parent PASS with nothing anomalous and every launched leg's cleanup cleared → PASS;
 *   otherwise NOT_SET. Unselected tests are out of scope (a receipt from a job the plan never launched is an anomaly).
 * Execution, telemetry and cleanup stay separate states; admission/cleanup safety and release gating are unchanged.
 * A leg's evaluated PASS needs its scored assertions with verified cleanup (the strict verdict), or, only for a reviewed
 * no-readback-stage leg, its product PASS with telemetry `not-declared`: in a SUBSET (Sam 12-17: two verdicts), or in a FULL
 * plan when its receipt meets the leg's whole evidence contract (PO 12-19, no-readback-stage.cjs).
 * A whole requested leg's rows take its PASS (one test asserts every row); an individually requested subtest needs its
 * own receipt. `jobResults`: GitHub's result per job (toJSON(needs)).
 */
const {J8_REASON_CODES}=require('./j8-receipt-mapping.cjs');
const NOT_SET='NOT_SET';
const ROW_ID=/^[a-z0-9][a-z0-9-]{0,79}$/;
const rowsValid=rows=>rows!==null&&typeof rows==='object'&&!Array.isArray(rows)&&Object.keys(rows).length<=64&&
    Object.entries(rows).every(([k,v])=>ROW_ID.test(k)&&(v==='PASS'||v==='FAIL'));
const closed=(v,keys,values)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.entries(v).every(([k,x])=>keys.includes(k)&&values.includes(x));
const REOPEN_FIELDS=Object.freeze(['listed','detailShown','reloadShown','reopenedMatchesSaved','reloadedMatchesSaved']);
const reopenValid=row=>row.id==='J7.b'&&row.reopen!==null&&typeof row.reopen==='object'&&
    Object.keys(row.reopen).length===REOPEN_FIELDS.length&&REOPEN_FIELDS.every(k=>typeof row.reopen[k]==='boolean');
/** Why `plan` is not this exact run's reviewed plan, or null when it is. The one check behind the verdict and the contract. */
function planProblem(plan,pins){
    if(plan===null||plan===undefined)return 'nightly-plan-missing';
    if(!verifyPlan(plan)||plan.run?.runId!==pins.runId||plan.run.attempt!==1||plan.run.sourceSha!==pins.orchestrationSha||
        plan.run.servedSha!==pins.servedSha)return 'nightly-plan-unverified';
    // Sam 12-17 20:03: the expected subtests are the reviewed, versioned ids the plan bound (its catalog digest), never ids
    // discovered from a run; a plan built from any other catalog is not judged.
    const cat=selectionCatalog();
    if(!cat.ok||plan.catalogDigest!==cat.catalog.digest)return 'nightly-plan-catalog-unverified';
    // A failed-legs plan is judged only on its reviewed terms: every leg allowed, each with its full subtests, reviewed quota.
    return plan.mode===FAILED_LEGS&&failedLegsPlanProblem(plan,cat.catalog)!==null?'nightly-plan-diagnostic-unverified':null;
}
/**
 * The legs of `plan` that make the run INVALID, in plan order, each once: a leg with no executed receipt (why: the gate that
 * refused its job, a named closed reason, or no receipt), a leg that executed without proven cleanup, and a leg whose own
 * checks did not run (J5.c's isolated checks). `execution.outputs` (job → its proof outputs) or `execution.nextSafe` (job →
 * next_safe), from toJSON(needs), are read only to name the job whose shared-resource proof refused a skipped job, with the
 * generator's own gate terms (nightly-job-gates.cjs refusedBy).
 */
/**
 * A companion leg that its own job recorded as never entered: the journey stopped at its checkpoint before any of that leg's steps, and the
 * job proved its cleanup (hosted-nightly-report-cli.cjs). An explicit record only; a leg with no receipt and no such record is INVALID.
 */
const untouched=(plan,execution,leg)=>plan.companions?.includes(leg)===true&&Array.isArray(execution?.neverEntered)&&
    execution.neverEntered.filter(id=>id===leg).length===1;
function invalidLegs({plan,plannedFor,received,jobResults,execution,jobOf}){
    const out=[];
    const given=execution?.notExecuted&&typeof execution.notExecuted==='object'?execution.notExecuted:{};
    for(const leg of plan.legs){
        const p=plannedFor(leg);
        if(!p&&!received(leg)&&untouched(plan,execution,leg))continue;
        if(p){if(!p.cleanupVerified)out.push({leg,reason:'cleanup-unproven'});continue;}
        const job=jobOf(leg);
        const result=jobResults?.[job];
        if(result==='skipped'){
            // Named only from GitHub's own outputs: with none known, the job is just skipped (never a guessed predecessor).
            const known=(execution?.nextSafe&&typeof execution.nextSafe==='object')||(execution?.outputs&&typeof execution.outputs==='object');
            const by=known?refusedBy(job,{planLegs:plan.legs,nextSafe:execution.nextSafe,outputs:execution.outputs})??[]:[];
            out.push(by.length?{leg,reason:refusalReason(job),blockedBy:by}:{leg,reason:'job-skipped'});
            continue;
        }
        // A refusal is named only from GitHub's own outputs (above), never from a producer.
        const refusal=new Set(['refused-predecessor-not-proven-safe',...Object.values(REFUSAL_REASONS)]);
        const named=NOT_EXECUTED_REASONS.has(given[leg])&&!refusal.has(given[leg])?given[leg]:null;
        out.push({leg,reason:named??(typeof result==='string'?'launched-no-execution-receipt':'no-execution-receipt')});
    }
    for(const c of Array.isArray(execution?.checksNotRun)?execution.checksNotRun:[])
        if(plan.legs.includes(c?.leg)&&CHECK_NOT_RUN_REASONS.has(c.reason)&&!out.some(x=>x.leg===c.leg))out.push({leg:c.leg,reason:c.reason});
    const order=leg=>plan.legs.indexOf(leg);
    return out.sort((a,b)=>order(a.leg)-order(b.leg));
}
/** Whether the leg's own suite records the three setup rows, so that its job can publish them. */
function publishesSetup(id){
    const suite=DISPATCHES.flatMap(d=>Object.entries(d.suites)).find(([,legs])=>legs.length===1&&legs[0]===id)?.[0];
    return Object.values(SETUP_STEPS).every(step=>ORDINARY_ROW_ALLOWLIST.get(suite)?.has(step)===true);
}
/**
 * The setup a picked check rests on: its leg's own `owner-bound` checks (the account signed up, signed in and owned the take), each a PASS, and,
 * where the leg's job publishes its three setup rows (SETUP_IDS: signup, fresh sign-in, privacy choice), each of those a PASS too: a leg's own PASS
 * does not always need them (J6's rows do not). With neither, the leg must have passed as a whole. J5.c's checks on their own disposable stack prove their own.
 */
function setupProven(id,picked,evaluated,leg,published){
    if(id==='J5.c'&&picked.every(row=>Object.hasOwn(ISOLATED_ROWS,row)))return true;
    const setup=selectionCatalog().catalog.legs[id].tests.map(t=>t.split('::')[1]).filter(row=>/(^|:)owner-bound$/.test(row));
    if(!setup.every(row=>evaluated?.[row]==='PASS'))return false;
    if(published===undefined||!publishesSetup(id))return setup.length>0||leg.status==='PASS';
    return SETUP_IDS.every(row=>published[row]==='PASS');
}
function selectionVerdict({plan,pins,plannedFor,received,jobResults,execution,ownStack}){
    const problem=planProblem(plan,pins);
    if(problem)return {verdict:NOT_SET,reason:problem};
    const jobOf=leg=>plan.runs.find(r=>r.legs.includes(leg))?.job;
    const subset=plan.scope==='subset';
    // The reviewed failed-legs diagnostic: a subset whose legs with no row adapter (its coaching legs) keep the full
    // nightly's strict leg verdict. It qualifies for nothing: never 23/23, never full-nightly or release evidence.
    const diagnostic=subset&&plan.mode===FAILED_LEGS;
    const results=[];
    const legState={};
    const telemetry={};
    const product={};
    const evidence={};
    const evaluated={};
    const missing={}; // For a leg that needs each planned row: the named reason a row has no PASS or FAIL.
    for(const leg of REQUIRED){
        const p=plannedFor(leg);
        if(p){
            const productPass=p.product==='PASS'&&p.cleanupVerified;
            const outcome=p.outcome==='FAIL'||p.product==='FAIL'?'FAIL'
                :p.outcome==='PASS'?'PASS'
                :subset&&productPass&&p.telemetry==='not-declared'&&NO_READBACK_STAGE_LEGS.includes(leg)?'PASS':p.outcome;
            results.push({runId:pins.runId,attempt:1,leg,outcome,cleanup:p.cleanupVerified?'complete':'unproven'});
            // Sam 12-17 20:02: each exact evaluated row of this leg that the plan names is its own test result.
            // Outside J1.a and J1.b, a planned row is a result of its own only in a subset (a full nightly keeps strict leg verdicts).
            const planned=ROW_VERDICT_LEGS.includes(leg)||(subset&&!diagnostic)?p.plannedRows:undefined;
            evaluated[leg]=planned?Object.fromEntries(Object.entries(planned).map(([id,r])=>[id,r.result])):p.rows??{};
            if(ROW_VERDICT_LEGS.includes(leg)||planned)missing[leg]=id=>planned?.[id]?.reason??'results-not-published';
            // J5.c's two own-stack rows are their own checks' results, whatever else holds the leg. They set no leg verdict to PASS: the leg's
            // own outcome above does not read them.
            if(leg==='J5.c'&&ownStack){
                evaluated[leg]={...evaluated[leg],...Object.fromEntries(Object.entries(ownStack).map(([id,r])=>[id,r.result]))};
                missing[leg]=id=>ownStack[id]?.reason;
            }
            // A leg held by its parent's own witness is not freed by its setup: a passing row that rests on a witness that is not verified has no
            // result here. A strict PASS already has every witness, a leg asked for whole needs that PASS anyway, and an observed FAIL is kept.
            if(subset&&!diagnostic&&plan.reportFilters.includes(leg)&&outcome!=='PASS'&&witnessesOf(leg).length){
                const unwitnessed=Object.keys(evaluated[leg]).filter(row=>evaluated[leg][row]==='PASS'&&!witnessesProven(leg,row,p.witnesses));
                evaluated[leg]=Object.fromEntries(Object.entries(evaluated[leg]).filter(([row])=>!unwitnessed.includes(row)));
                const otherwise=missing[leg];
                missing[leg]=row=>unwitnessed.includes(row)?'witness-not-verified':otherwise?.(row);
            }
            for(const t of [...plan.tests,...plan.incidental].filter(t=>t.split('::')[0]===leg)){
                const v=evaluated[leg][t.slice(leg.length+2)];
                if(v==='PASS'||v==='FAIL')results.push({runId:pins.runId,attempt:1,leg,test:t,outcome:v});
            }
            if(plan.legs.includes(leg)){
                legState[leg]=outcome==='FAIL'?{status:'FAIL',reason:'observed-fail',launched:true}
                    :outcome==='PASS'&&p.cleanupVerified?{status:'PASS',reason:'evaluated-pass',launched:true}
                    :{status:NOT_SET,launched:true,reason:!p.cleanupVerified?'cleanup-unproven'
                        :p.product!=='PASS'?'product-not-proven':'telemetry-unverified'};
                telemetry[leg]=p.telemetry??'unverified';
                if(p.reopen)evidence[leg]={reopen:{...p.reopen}};
                // The product verdict in the selected output uses the same contract: PASS / FAIL, otherwise NOT_SET.
                product[leg]=p.product==='PASS'||p.product==='FAIL'?p.product:NOT_SET;
            }
        }else if(!received(leg)&&untouched(plan,execution,leg)){
            results.push({runId:pins.runId,attempt:1,leg,outcome:'HOLD',cleanup:'complete'});
            legState[leg]={status:NOT_SET,reason:'never-entered',launched:true};
        }else if(plan.legs.includes(leg)){
            const result=jobResults?.[jobOf(leg)];
            const skipped=result==='skipped';
            results.push(skipped?{runId:pins.runId,attempt:1,leg,outcome:'NOT RUN',neverLaunched:true}
                :{runId:pins.runId,attempt:1,leg,outcome:'HOLD',cleanup:'unknown'});
            // With no live receipt, only what the own stack observed: a PASS or FAIL. Anything else keeps the leg's own reason.
            if(leg==='J5.c'&&ownStack)evaluated[leg]=Object.fromEntries(Object.entries(ownStack).map(([id,r])=>[id,r.result]));
            legState[leg]={status:NOT_SET,reason:skipped?'job-skipped':'no-receipt',
                launched:skipped?false:typeof result==='string'?true:null};
        }
    }
    const r=reconcile(plan,results);
    if(!r.ok)return {verdict:NOT_SET,reason:r.reason};
    // Only an exact evaluated row sets a subtest (no leg-to-row fallback): its own PASS/FAIL, else NOT_SET with the leg's
    // reason when the leg never produced a usable result, or `row-not-evaluated`.
    const subtests=Object.fromEntries(plan.tests.map(t=>{
        const legId=t.split('::')[0];
        const leg=legState[legId];
        const v=evaluated[legId]?.[t.slice(legId.length+2)];
        if(v==='PASS'||v==='FAIL')return [t,{status:v,reason:'evaluated-'+v.toLowerCase(),launched:true}];
        if(leg.launched!==true||leg.reason==='no-receipt')return [t,{status:NOT_SET,reason:leg.reason,launched:leg.launched}];
        return [t,{status:NOT_SET,reason:missing[legId]?.(t.slice(legId.length+2))??'row-not-evaluated',launched:true}];
    }));
    // Parent: any required FAIL, or the leg's own observed FAIL, is FAIL; PASS only when every required subtest PASSED and the
    // leg itself is an evaluated PASS (cleanup, product and telemetry as above); otherwise NOT_SET.
    // A full nightly keeps its strict qualification (reviewed 12-17): each parent is its leg's strict verdict, and a leg
    // whose reviewed receipt rows the report can carry (an ordinary browser leg) also needs each of its required rows as an
    // evaluated PASS: a strict PASS with a required row missing or not passing is NOT_SET, never PASS. A leg with no row
    // adapter is judged on its strict verdict alone; its catalog rows are checked inside that verdict, not row by row.
    // J1.a and J1.b publish a result for every planned row (planned-checks.cjs), so they need each one too: a leg verdict alone is not enough.
    const needsRows=id=>hasEvaluatedRowAdapter(id)||ROW_VERDICT_LEGS.includes(id);
    const parents=Object.fromEntries(plan.requestedLegs.map(id=>{
        const required=plan.tests.filter(t=>t.split('::')[0]===id).map(t=>subtests[t]);
        const leg=legState[id];
        if(!subset){
            // A required row's observed FAIL is the leg's FAIL whatever its strict verdict was (PASS, or held for another reason).
            if(needsRows(id)&&leg.status!=='FAIL'&&required.some(x=>x.status==='FAIL'))
                return [id,{status:'FAIL',reason:'observed-fail',launched:true}];
            if(leg.status==='PASS'&&needsRows(id)&&required.some(x=>x.status!=='PASS'))
                return [id,{status:NOT_SET,reason:'required-row-not-proven',launched:true}];
            return [id,{status:leg.status,reason:leg.reason,launched:leg.launched}];
        }
        if(leg.status==='FAIL'||required.some(x=>x.status==='FAIL'))return [id,{status:'FAIL',reason:'observed-fail',launched:true}];
        // Picked rows are judged on their own results. The rest of the leg was not asked for, so its being held does not hold them; an
        // observed FAIL (above) or unproven cleanup does.
        if(plan.reportFilters.includes(id)&&leg.launched===true&&leg.reason!=='cleanup-unproven'&&required.every(x=>x.status==='PASS')){
            // Each picked check keeps its own result, but the leg passes only if the setup it rests on was proven too.
            const setup=setupProven(id,plan.tests.filter(t=>t.split('::')[0]===id).map(t=>t.split('::')[1]),evaluated[id],leg,plannedFor(id)?.setup);
            return [id,setup?{status:'PASS',reason:'every-selected-check-passed',launched:true}:{status:NOT_SET,reason:'shared-setup-not-proven',launched:true}];
        }
        // A whole leg with no row adapter keeps the full nightly's strict verdict: some of its rows can never be proven by its journey.
        if(!plan.reportFilters.includes(id)&&!needsRows(id))return [id,{status:leg.status,reason:leg.reason,launched:leg.launched}];
        if(required.length>0&&required.every(x=>x.status==='PASS')&&leg.status==='PASS')
            return [id,{status:'PASS',reason:'every-required-subtest-passed',launched:true}];
        return [id,{status:NOT_SET,reason:required.find(x=>x.status===NOT_SET)?.reason??leg.reason,launched:leg.launched}];
    }));
    const failed=plan.requestedLegs.filter(id=>parents[id].status==='FAIL');
    const allPass=plan.requestedLegs.every(id=>parents[id].status==='PASS');
    // Every launched leg that did not execute, or executed without proven cleanup, and every check that did not run, by name.
    // Any one makes the run INVALID: never PASS, never a quiet NOT RUN. An observed FAIL stays listed in `failed` beside it.
    const invalid=invalidLegs({plan,plannedFor,received,jobResults,execution,jobOf});
    const verdict=invalid.length?INVALID:failed.length?'FAIL':allPass&&r.outcome==='PASS'?'PASS':NOT_SET;
    const uncovered=Object.fromEntries(plan.requestedLegs.map(id=>[id,uncoveredDesignRows(id)]).filter(([,rows])=>rows.length));
    // Reported beside the verdict, never read by it: the legs planned on the served app and in the Stripe test-mode sandbox,
    // each side's actual PASS, FAIL, NOT_SET after launch (held) and never launched (a job GitHub skipped); and the planned
    // rows in three kinds that never mix: the required rows of the ordinary browser legs (each needs its own PASS), the rows
    // of legs with no row adapter (checked inside their leg's verdict, so they never have a result of their own), and the
    // journey-plan design rows of the ordinary legs that no reviewed receipt row carries.
    const legStatus=x=>x.status==='PASS'||x.status==='FAIL'?x.status:x.launched===false?'neverLaunched':NOT_SET;
    const count=ids=>{
        const c={planned:ids.length,PASS:0,FAIL:0,[NOT_SET]:0,neverLaunched:0};
        for(const id of ids)c[legStatus(parents[id])]+=1;
        return c;
    };
    const sandboxLegs=plan.requestedLegs.filter(id=>TEST_MODE_IDS.has(id));
    const rowsOf=f=>plan.tests.filter(t=>plan.requestedLegs.includes(t.split('::')[0])&&f(t.split('::')[0]));
    const requiredRows=rowsOf(hasEvaluatedRowAdapter);
    const requiredProven=requiredRows.filter(t=>subtests[t].status==='PASS').length;
    const tally={served:count(plan.requestedLegs.filter(id=>!TEST_MODE_IDS.has(id))),sandbox:{...count(sandboxLegs),ids:sandboxLegs},
        requiredRows:{planned:requiredRows.length,PASS:requiredProven,
            FAIL:requiredRows.filter(t=>subtests[t].status==='FAIL').length,missing:requiredRows.length-requiredProven-
                requiredRows.filter(t=>subtests[t].status==='FAIL').length},
        checkedInsideLegVerdict:rowsOf(id=>!hasEvaluatedRowAdapter(id)).length,
        designRowsWithoutReceiptRow:Object.values(uncovered).reduce((n,rows)=>n+rows.length,0)};
    const proof=requiredProven===requiredRows.length?'required-rows-proven':'required-rows-not-proven';
    return {planDigest:plan.digest,scope:plan.scope,legs:[...plan.legs],requestedLegs:[...plan.requestedLegs],
        // A subset never counts as full-nightly or release evidence.
        qualification:diagnostic?'diagnostic-failed-legs':subset?'subset-only':'nightly-full',verdict,invalid,
        ...(diagnostic?{diagnostic:{mode:FAILED_LEGS,rerunOf:plan.rerunOf,selection:plan.reviewedSelection.id,
            report:{artifactDigest:plan.rerunReport.artifactDigest,headSha:plan.rerunReport.headSha,attempt:plan.rerunReport.attempt},
            quota:failedLegsQuota(plan.runs)}}:{}),
        ...(verdict===INVALID?{reason:'leg-not-executed-or-cleanup-unproven'}:{}),
        ...(verdict===NOT_SET?{reason:allPass?'incidental-leg-or-cleanup-not-cleared':'required-subtest-not-set'}:{}),
        // The reconciliation still inherits each leg's whole-leg PASS, so a full pass also needs every required row proven.
        // Review, #2312: and the run's own verdict PASS with no invalid leg or check, so fullPass can never read true beside
        // INVALID (a check that did not run), FAIL or NOT_SET.
        fullPass:!subset&&plan.scope==='full'&&verdict==='PASS'&&invalid.length===0&&r.fullPass===true&&proof==='required-rows-proven',failed,parents,subtests,product,telemetry,tally,proof,
        // Uncovered design requirements (journey-plan rows with no reviewed receipt mapping): visible, never a pass.
        uncovered,
        // A row filter is not standalone execution: these legs launched whole; only the named rows are judged.
        rowFilters:[...plan.reportFilters],
        // Evidence only (never read by a status): J7.b's review-reopen booleans when published.
        ...(Object.keys(evidence).length?{evidence}:{}),
        anomalies:r.anomalies.map(({kind,leg})=>({kind,leg}))};
}

function buildHostedNightlyReport({binding,receipts,plan,jobResults,execution,ownStack}={}){
    if(typeof binding?.runId!=='string'||!/^[1-9]\d{0,15}$/.test(binding.runId)||binding.attempt!==1||
        !SHA.test(binding.orchestrationSha??'')||!SHA.test(binding.servedSha??'')||
        !Array.isArray(receipts)||receipts.length>2*REQUIRED.length)return null;
    const pins={runId:binding.runId,attempt:1,orchestrationSha:binding.orchestrationSha,servedSha:binding.servedSha};
    const rowsById=new Map();
    for(const row of receipts){
        if(!REQUIRED.includes(row?.id)||!isDeepStrictEqual(row.binding,pins)||!SCOPES.has(row.scope)||row.scope!==expectedScope(row.id)||
            !VERDICTS.has(row.outcome)||!SAFE_REASON.test(row.reason??'')||
            typeof row.executed!=='boolean'||typeof row.cleanupVerified!=='boolean'||
            (row.product!==undefined&&!VERDICTS.has(row.product))||(row.telemetry!==undefined&&!TELEMETRY.has(row.telemetry))||
            (row.reopen!==undefined&&!reopenValid(row))||(row.rows!==undefined&&!rowsValid(row.rows))||(row.setup!==undefined&&!closed(row.setup,SETUP_IDS,['PASS']))||
            (row.witnesses!==undefined&&!closed(row.witnesses,witnessesOf(row.id),['verified','held']))||
            // A leg's own PASS needs every one of its witnesses, so a PASS beside a held one contradicts itself. Statuses not given say nothing.
            (row.outcome==='PASS'&&Object.values(row.witnesses??{}).includes('held'))||
            (row.plannedRows!==undefined&&!validPlannedRows(row.id,row.plannedRows))) continue;
        if(rowsById.has(row.id))rowsById.set(row.id,null); // Duplicate claims never add credit.
        else rowsById.set(row.id,row);
    }
    // Only this exact run's reviewed full plan applies the contract; otherwise the strict verdict stands. A duplicate claim is
    // already null.
    // PO 2026-12-22 (evidence only): a contract leg that misses its contract names its gap. Computed before the contract is
    // applied and never read by any outcome.
    const fullPlan=planProblem(plan,pins)===null&&plan.scope==='full';
    const gaps=new Map();
    // The gap names what missed, so an own-stack row that has a result is not listed as absent. Only the gap reads this copy.
    const own=validOwnStackRows(ownStack)?ownStack:undefined;
    const withOwnStack=row=>row.id==='J5.c'&&own&&row.rows?{...row,rows:{...row.rows,...Object.fromEntries(Object.entries(own).filter(([,r])=>r.result!=='NOT_PROVEN').map(([id,r])=>[id,r.result]))}}:row;
    if(fullPlan)for(const [id,row] of rowsById){const gap=row?noReadbackContractGap(withOwnStack(row)):null;if(gap)gaps.set(id,gap);}
    if(fullPlan)for(const [id,row] of rowsById)
        if(meetsNoReadbackContract(row))rowsById.set(id,{...row,outcome:'PASS',reason:CONTRACT_REASON});
    const legs=ALL_LEGS.map(({id,journey})=>{
        if(!REQUIRED.includes(id))return {id,journey,required:false,executed:false,outcome:'NOT RUN',reason:'post-mvp-live-paid-excluded'};
        const proof=rowsById.get(id);
        if(!proof?.executed)return {id,journey,required:true,executed:false,outcome:'NOT RUN',
            reason:proof===null?'duplicate-same-attempt-receipts':'no-exact-hosted-execution-receipt'};
        const deployed=proof.scope==='deployed-product';
        const j8Reasons=journey==='J8'&&proof.outcome!=='PASS'&&Array.isArray(proof.j8Reasons)?
            J8_REASON_CODES.filter(c=>proof.j8Reasons.includes(c)):[];
        return {id,journey,required:true,scope:proof.scope,executed:deployed,
            // G18: an executed leg whose cleanup is unproven is HOLD (FAIL kept), J1.e included: never NOT RUN after it ran.
            outcome:deployed?(proof.cleanupVerified?proof.outcome:proof.outcome==='FAIL'?'FAIL':'HOLD'):'NOT RUN',
            reason:deployed?(proof.cleanupVerified?proof.reason:'run-owned-cleanup-not-proven'):'sandbox-only-no-deployed-credit',
            ...(!deployed?{sandboxOutcome:proof.outcome}:{}),cleanupVerified:deployed&&proof.cleanupVerified,
            ...(j8Reasons.length?{j8Reasons}:{}),
            // Evidence only (PO 2026-12-22): why the readback did not verify, and which part of a contract missed.
            ...(proof.outcome!=='PASS'&&TELEMETRY_REFUSALS.includes(proof.telemetryRefusal)?{telemetryRefusal:proof.telemetryRefusal,
                ...(proof.telemetryRefusal==='readback-not-qualified'&&READBACK_CAUSES.includes(proof.telemetryReadbackCause)
                    ?{telemetryReadbackCause:proof.telemetryReadbackCause,
                        ...(readbackCodes(proof.telemetryReadbackCodes)?{telemetryReadbackCodes:readbackCodes(proof.telemetryReadbackCodes)}:{})}:{})}:{}),
            ...(gaps.has(id)&&proof.outcome!=='PASS'?{contractGap:gaps.get(id)}:{})};
    });
    // Track execution in the prescribed lane without granting deployed-product
    // credit to sandbox runs or converting partial observations into execution.
    const plannedFor=id=>{
        const proof=rowsById.get(id);
        if(!proof?.executed)return null;
        return {outcome:proof.cleanupVerified||proof.outcome==='FAIL'?proof.outcome:'HOLD',
            cleanupVerified:proof.cleanupVerified,
            ...(proof.product!==undefined?{product:proof.product}:{}),...(proof.telemetry!==undefined?{telemetry:proof.telemetry}:{}),
            ...(proof.reopen!==undefined?{reopen:proof.reopen}:{}),...(proof.rows!==undefined?{rows:proof.rows}:{}),...(proof.setup!==undefined?{setup:proof.setup}:{}),
            ...(proof.witnesses!==undefined?{witnesses:proof.witnesses}:{}),
            ...(proof.plannedRows!==undefined?{plannedRows:proof.plannedRows}:{})};
    };
    const journeys=JOURNEY_IDS.map(journey=>{
        const subtests=legs.filter(l=>l.journey===journey);
        const required=subtests.filter(l=>l.required);
        const executed=required.filter(l=>l.executed).length;
        const outcome=required.some(l=>l.outcome==='FAIL')?'FAIL':!executed?'NOT RUN':
            executed<required.length?'PARTIAL':required.every(l=>l.outcome==='PASS')?'PASS':'HOLD';
        const planned=required.map(l=>plannedFor(l.id)).filter(Boolean);
        const plannedOutcome=planned.some(p=>p.outcome==='FAIL')?'FAIL':!planned.length?'NOT RUN':
            planned.length<required.length?'PARTIAL':planned.every(p=>p.outcome==='PASS')?'PASS':'HOLD';
        return {journey,outcome,required:required.length,executed,subtests,plannedOutcome,plannedExecuted:planned.length};
    });
    const executed=legs.filter(l=>l.executed).length;
    const deployedIds=REQUIRED.filter(id=>!TEST_MODE_IDS.has(id));
    const testIds=REQUIRED.filter(id=>TEST_MODE_IDS.has(id));
    const lane=ids=>({required:ids.length,executed:ids.filter(id=>plannedFor(id)).length});
    const deployed=lane(deployedIds),testMode=lane(testIds);
    const plannedCount=deployed.executed+testMode.executed;
    const plannedExecution={required:REQUIRED.length,executed:plannedCount,
        executionComplete:plannedCount===REQUIRED.length,
        cleanupComplete:REQUIRED.every(id=>plannedFor(id)?.cleanupVerified===true),deployed,testMode};
    return {binding:pins,required:REQUIRED.length,executed,executionComplete:executed===REQUIRED.length,
        cleanupComplete:legs.filter(l=>l.required).every(l=>l.cleanupVerified===true),journeys,plannedExecution,
        selection:selectionVerdict({plan,pins,plannedFor,received:id=>rowsById.has(id),jobResults,execution,ownStack:own})};
}
const RETENTION_LABEL={late_retry_save:'Retry Save after the one-hour keep saves the take once',
    never_return:'A take nobody comes back to keeps nothing past its keep'};
function renderHostedNightlySummary(report){
    const {plannedExecution:p,journeys}=report;
    const header=`**${p.executed}/${p.required} checks executed** (${p.deployed.executed}/${p.deployed.required} deployed, ${p.testMode.executed}/${p.testMode.required} Stripe TEST). Cleanup: ${p.cleanupComplete?'verified':'not fully verified'}.`;
    const trial=report.supplemental?.trialBrowser;
    const details=[
        ['crossing','Crossing take saved once'],['savedTranscriptMetrics','Transcript and metrics saved'],
        ['coachingRefusal','Coaching refused before provider work or saving'],['subscribeBeforeWall','Subscribe message before payment wall'],
        ['openSession','Payment wall after finishing'],['startRefusal','New take start refused'],['saveRefusal','New save refused'],
        ['freshSignIn','Payment wall after sign-in'],['accountActions','Billing, deletion and sign-out available'],
        ['cleanup','Run-owned cleanup verified'],
    ];
    const sel=report.selection;
    const t=sel?.tally;
    // Planned counts only on the verdict line; what actually happened is on its own lines, so an unlaunched leg never reads as run.
    const split=t?` — planned: ${t.served.planned} on the served app, ${t.sandbox.planned} in the Stripe test-mode sandbox${
        t.sandbox.ids.length?` (${t.sandbox.ids.join(', ')})`:''}`:'';
    const verdictLine=sel?`**${sel.qualification==='diagnostic-failed-legs'?'Diagnostic failed-legs verdict (never 23/23)':'Nightly verdict'}: ${sel.verdict}**${sel.scope?` (${sel.scope} plan: ${sel.legs.join(', ')})`:''}`+
        `${sel.failed?.length?` — FAIL: ${sel.failed.join(', ')}`:''}${sel.reason?` — ${sel.reason}`:''}${split}`:'**Nightly verdict: NOT_SET**';
    // PO 12-25: a leg that did not execute is never a quiet NOT RUN. Each one is named, with why, right under the verdict.
    const invalidLines=sel?.invalid?.length?['',`### Run INVALID: ${sel.invalid.length} leg(s) did not execute with proven cleanup, or a check did not run`,
        ...sel.invalid.map(x=>`- ${x.leg}: ${x.reason==='cleanup-unproven'||CHECK_NOT_RUN_REASONS.has(x.reason)?'':'not executed — '}${x.reason}${
            x.blockedBy?.length?` (${x.blockedBy.join(', ')})`:''}`)]:[];
    const counted=c=>`PASS ${c.PASS}, FAIL ${c.FAIL}, HOLD ${c[NOT_SET]}, NOT EXECUTED ${c.neverLaunched}`;
    const r=t?.requiredRows;
    const tallyLines=t?['',`Served app, actual: ${counted(t.served)} (of ${t.served.planned} planned legs).`,
        `Stripe test-mode sandbox (not the served app), actual: ${counted(t.sandbox)} (of ${t.sandbox.planned} planned legs).`,
        `Required rows of the ordinary browser legs: ${r.PASS} of ${r.planned} PASS${r.FAIL?`, ${r.FAIL} FAIL`:''}${r.missing?`, ${r.missing} missing (their legs are not passes)`:''}.`,
        `Not judged row by row in this run: ${t.checkedInsideLegVerdict} rows of legs that report only a whole-leg verdict, and ${t.designRowsWithoutReceiptRow} design rows with no receipt row. None of them is a pass, and some have no check at all.`]:[];
    // J1.a plays a synthetic recording, so no leg hears a person's own fillers (#3, open as #1818).
    const notCovered=['','Not covered by this nightly: real-voice fillers (#3 / #1818 open). J1.a plays synthetic speech, so a green run does not show that a person\'s "um" and "uh" are caught.'];
    const j5c=sel?.parents?.['J5.c'];
    // Display only: on a full plan a journey's row reads FAIL when one of its selected legs is FAIL in the selection, whatever the
    // legs' strict verdicts were (a required row's FAIL is the leg's FAIL even under a strict HOLD), and never reads PASS while one
    // of them is not PASS there (a strict PASS can be held, for example for a missing required row). Otherwise, including NOT RUN
    // and partial execution, the row reads as before. The report's own fields are unchanged.
    const journeyShown=j=>{
        if(sel?.invalid?.some(x=>j.subtests.some(l=>l.id===x.leg)))return INVALID;
        if(sel?.scope!=='full'||!sel.parents)return j.plannedOutcome;
        const own=j.subtests.filter(l=>l.required&&sel.parents[l.id]).map(l=>sel.parents[l.id].status);
        if(own.includes('FAIL'))return 'FAIL';
        if(j.plannedOutcome!=='PASS')return j.plannedOutcome;
        return own.every(x=>x==='PASS')?'PASS':'HOLD';
    };
    // `not applicable` is only for the reviewed no-readback legs; anywhere else a readback was required and is not proven.
    const telemetryLabel=(id,v)=>v==='verified'?'verified':v==='not-declared'&&NO_READBACK_STAGE_LEGS.includes(id)?'not applicable':'not proven';
    const launchedLabel=v=>v===true?'yes':v===false?'no':'unknown';
    const legLines=sel?.parents?['','| Selected test | Status | Reason | Launched | Product | Telemetry |','| --- | --- | --- | --- | --- | --- |',
        ...Object.entries(sel.parents).map(([id,x])=>`| ${id} | ${x.status} | ${x.reason} | ${launchedLabel(x.launched)} | ${
            sel.product?.[id]??'—'} | ${sel.telemetry?.[id]?telemetryLabel(id,sel.telemetry[id]):'—'} |`),
        ...Object.entries(sel.uncovered??{}).map(([id,rows])=>`\n${id}: ${rows.length} design rows have no reviewed receipt row (uncovered, not passes).`),
        ...(sel.rowFilters?.length?[`\nRow filter: ${sel.rowFilters.join(', ')} launched as whole legs; only the named rows are judged.`]:[]),
        ...Object.entries(sel.evidence??{}).filter(([,e])=>e.reopen).map(([id,e])=>`\n${id} review reopen: ${
            REOPEN_FIELDS.map(k=>`${k} ${e.reopen[k]?'yes':'no'}`).join(', ')}`),
        ...(sel.qualification==='subset-only'?['','Subset run: not full-nightly or release evidence.']:[]),
        ...(sel.qualification==='diagnostic-failed-legs'?['',`Diagnostic rerun of the failed legs of run ${/^[1-9]\d{0,15}$/.test(sel.diagnostic?.rerunOf??'')?sel.diagnostic.rerunOf:'unknown'}: `+
            'a diagnostic result only. It is never 23/23 and never full-nightly or release evidence.']:[])]:[];
    return [header,'',verdictLine,...invalidLines,...tallyLines,...notCovered,...legLines,'','| Journey | Verdict | Executed in planned scope |','| --- | --- | --- |',
        ...journeys.map(j=>`| ${j.journey} | ${journeyShown(j)} | ${j.plannedExecuted}/${j.required} |`),
        '', '### J1.e — trial expires during a take',
        ...details.map(([key,label])=>`- ${label}: ${['PASS','FAIL'].includes(trial?.[key])?trial[key]:'NOT RUN'}`),
        ...[['crossing','Expiry crossing'],['freshSignIn','Fresh sign-in']].flatMap(([key,label])=>{
            const status=trialObservedStatus(trial?.observedProduct?.[key]);
            return status?['- '+label+' observation (diagnostic only): '+status]:[];
        }),
        ...(trial?.attempted&&trial.crossing==='NOT RUN'?['- Browser run attempted; expiry crossing did not qualify.']:[]),
        ...(trial?.cleanup==='FAIL'?[`- Cleanup failure phase: ${cleanupPhase(trial.cleanupFailurePhase)}`]:[]),
        ...(trial?.observedCopy&&trial.subscribeBeforeWall==='FAIL'?[`- Observed copy: “${trial.observedCopy}”`]:[]),
        ...(report.supplemental?.closedTabRetention?['','### J5.c — isolated checks on the disposable stack (they complete J5.c only when its live checks and cleanup all pass)',
            ...report.supplemental.closedTabRetention.map(c=>`- ${RETENTION_LABEL[c.check]??'Unknown check'}: ${c.outcome}`),
            ...(j5c?[`- J5.c: ${j5c.status}${j5c.status==='PASS'?'':` (${j5c.reason})`}. A missing or non-PASS check above leaves J5.c not proven.`]:[]),
            '- Not exercised: one-instance enforcement off, and the expiry schedule itself (the job was run directly).']:[]),
        ...plannedCheckLines(report.supplemental?.plannedChecks)].join('\n');
}
module.exports={NO_READBACK_STAGE_LEGS,buildHostedNightlyReport,renderHostedNightlySummary,selectionVerdict};
