"use strict";
const {isDeepStrictEqual}=require('node:util');
const {bindCoachingAdmission}=require('./hosted-coaching-plan.cjs');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {scoreDispatch}=require('./regression-run.cjs');
const {J8_REASON_CODES}=require('./j8-receipt-mapping.cjs');
const {launchDiagnosis}=require('./launch-diagnosis.cjs');
const {rowDiagnostics,bareDiagnostics,hasDiagnostics}=require('./coaching-row-allowlist.cjs');
const {bareChecks,dispatchChecks,publishedChecks}=require('./planned-checks.cjs');
const {neverEntered}=require('./checkpoint-steps.cjs');
const {withEvidence}=require('./disposition-room.cjs');
const {projectTelemetryEnvelope}=require('./j8-telemetry-diagnostic.cjs');
const deny=reason=>({admitted:false,executed:false,reason,qualification:'nightly-only'});
// G8 (NOT-RUN-GATES.md): a refusal strictly before reserve() launched nothing and took no account, so next_safe may score it as
// no-effects (leg-proof.cjs). Only these returns carry the marker; the reservation itself and everything after it never do.
const early=reason=>({...deny(reason),refusedBeforeLaunch:true});
/** Binds a protected launch and scores settled receipts; there is intentionally no credential or provider default. */
const MAX_SENT=32;
/**
 * Whole epoch minutes of every SENT coaching request, sorted: the settled exchanges and the requests still in flight when the row
 * was written (Codex on 02f23b4c: in-flight sends count too). Null (unavailable, never an undercount) unless every suite has
 * exactly one readable budget row whose two timelines together account for exactly its `browserRequests`.
 */
/**
 * Codex on c289412f: the receipts that own a scenario's `coaching request budget` row. A dispatch can bind a receipt that writes no
 * budget row (J1's `returning-signout-j1d` shares J1's scenario budget, which its Open Mic receipt records once), so the send
 * minutes are read only from these. A dispatch that binds none of them has no readable send minutes (null, never zero).
 */
const BUDGET_SUITES=Object.freeze(['open-mic-first-session','focus-points-session','focus-points-partial','feedback-association-boundaries-j8']);
const budgetSuites=suites=>suites.filter(s=>BUDGET_SUITES.includes(s));
function sentMinutes(files,suites){
    if(suites.length===0)return null;
    const out=[];
    for(const suite of suites){
        let receipt;
        try{receipt=JSON.parse(files.get(suite+'.receipt.json'));}catch{return null;}
        const rows=(Array.isArray(receipt?.rows)?receipt.rows:[]).filter(r=>r?.step==='coaching request budget');
        const ev=rows.length===1?rows[0].evidence:null;
        if(!ev||typeof ev.exchangeTimeline!=='string'||typeof ev.inFlightTimeline!=='string'||!Number.isSafeInteger(ev.browserRequests)||ev.browserRequests<0)return null;
        const records=[ev.exchangeTimeline,ev.inFlightTimeline].flatMap(t=>t===''?[]:t.split(';'));
        if(records.length!==ev.browserRequests)return null;
        for(const record of records){
            const sentAt=Number(record.split('|')[2]);
            if(!Number.isSafeInteger(sentAt)||sentAt<1e12||sentAt>1e14)return null;
            out.push(Math.floor(sentAt/60000));
        }
    }
    return out.length<=MAX_SENT?out.sort((a,b)=>a-b):null;
}

/** Digests, never text, of J3.a's or J3.b's fresh saved pair and of the prompt it answered (rwtJourney.ts); null unless both were recorded once. */
const COACHING_DIGEST=/^[a-f0-9]{64}$/;
const isCoachingPair=x=>[x?.pairDigest,x?.promptSha256].every(d=>typeof d==='string'&&COACHING_DIGEST.test(d));
function coachingPair(files,suites){
    const suite=suites.find(s=>s==='focus-points-session'||s==='focus-points-partial');
    if(!suite)return null;
    try{
        const rows=JSON.parse(files.get(suite+'.receipt.json')).rows.filter(r=>r?.step==='Focus coaching invents no name or number');
        const {pairDigest,promptSha256}=rows.length===1?rows[0].evidence??{}:{};
        return isCoachingPair({pairDigest,promptSha256})?{pairDigest,promptSha256}:null;
    }catch{return null;}
}

async function runHostedCoaching({env,checkoutSha,servedSha,dispatch,ports,checkpointSteps=null}={}) {
    const required=['readGithub','discoverServed','isAncestor','readAuthorization','reserve','launchBrowser','launchJ8','readServedSha','settle'];
    if(!required.every(name=>typeof ports?.[name]==='function'))return early('coaching-hosted-ports-not-installed');
    const attempt=await readHostedOccurrence({env,checkoutSha,readGithub:ports.readGithub});
    if(!attempt.admitted)return early(attempt.reason);
    let reserved=false;
    try {
        const release=await ports.discoverServed();
        if(release?.allowed!==true||release.state!=='SERVED'||release.releaseSha!==servedSha||
            await ports.isAncestor(servedSha,checkoutSha)!==true)return early('coaching-served-build-unverified');
        const approval=await ports.readAuthorization(attempt.occurrence,dispatch);
        const grant=bindCoachingAdmission({occurrence:attempt.occurrence,servedSha,dispatch,bytes:approval?.bytes,pinnedDigest:approval?.pinnedDigest});
        if(!grant)return early('coaching-run-grant-unverified');
        const {plan,reservation}=grant;
        if(await ports.readServedSha()!==servedSha)return early('coaching-release-drift-before-reservation');
        reserved=true; // An ambiguous reservation failure is not safe to ignore.
        if(await ports.reserve(reservation)!==true)return deny('coaching-reservation-refused');
        const action=plan.launcher==='j8-protected-parent'?ports.launchJ8:ports.launchBrowser;
        const launched=await action({plan,reservation});
        const bound=launched?.drained===true && launched.executed===true &&
            isDeepStrictEqual(launched.reservation,reservation) && launched.files instanceof Map;
        if(!bound)return {...deny('coaching-launched-without-exact-proof'),admitted:true,stop:true,...launchDiagnosis(launched)};
        if(await ports.readServedSha()!==servedSha)
            return {...deny('coaching-release-drift'),admitted:true,executed:true,stop:true};
        const expected=DISPATCHES.find(d=>d.id===dispatch);
        for(const suite of Object.keys(expected.suites)){
            const raw=launched.files.get(suite+'.receipt.json');
            // G9: a suite whose account another receipt owns (J1.d) and that was never reached writes no receipt. That is
            // scored below as not reached (regression-run.cjs scoreSuite), with the owner's cleanup row deciding the stop.
            // Every receipt that IS present must still prove itself content-free.
            if(raw===undefined&&expected.cleanupBy[suite]&&typeof launched.files.get(expected.cleanupBy[suite]+'.receipt.json')==='string')continue;
            if(typeof raw!=='string'||Buffer.byteLength(raw)>1024*1024)
                return {...deny('coaching-content-free-receipt-unproven'),admitted:true,executed:true,stop:true};
            const receipt=JSON.parse(raw);
            if(!Array.isArray(receipt?.rows)||!receipt.rows.some(r=>r.step==='receipt content-free'&&r.verdict==='PASS'))
                return {...deny('coaching-content-free-receipt-unproven'),admitted:true,executed:true,stop:true};
        }
        const settling=await ports.settle({plan,reservation,files:new Map(launched.files)});
        const settled=settling?.files;
        if(!isDeepStrictEqual(settling?.reservation,reservation)||!(settled instanceof Map)||
            [...launched.files].some(([name,bytes])=>settled.get(name)!==bytes))
            return {...deny('coaching-settlement-identity-unverified'),admitted:true,executed:true,stop:true};
        if(await ports.readServedSha()!==servedSha)
            return {...deny('coaching-release-drift'),admitted:true,executed:true,stop:true};
        const score=scoreDispatch(expected,settled,servedSha);
        const telemetryVerified=settling.telemetryVerified===true;
        const executedLegs=plan.legs.filter(id=>score.suites.some(suite=>{
            const covered=expected.suites[suite.suite]??[];
            return covered.includes(id)&&(suite.assertions??[]).some(row=>
                (row.leg===id||(covered.length===1&&row.assertion!=='receipt content-free'))&&
                ['PASS','FAIL'].includes(row.verdict));
        }));
        // Nightly 52052101790: J1.b recorded its repeat, but no second answer came, so its only bound row was held and the report said it
        // never ran. It ran, and is held, when its repeat was recorded and stopped exactly once and that bound row is there, held.
        // Only a held leg: this never turns a missing answer into a PASS, or another leg's FAIL into its own.
        const suiteRows=score.suites.flatMap(s=>(expected.suites[s.suite]??[]).includes('J1.b')?s.assertions??[]:[]);
        const repeatStopped=suiteRows.filter(r=>r.assertion==='repeated take stopped, microphone off');
        if(plan.legs.includes('J1.b')&&!executedLegs.includes('J1.b')&&score.legs.get('J1.b')?.outcome==='HOLD'&&
            repeatStopped.length===1&&repeatStopped[0].verdict==='PASS'&&suiteRows.some(r=>r.leg==='J1.b'&&r.verdict==='HOLD'))
            executedLegs.push('J1.b');
        // A selected nightly that stopped at its checkpoint. A leg none of whose own steps was recorded was never entered, and is named so;
        // any other leg of the journey was entered, so it ran and is held. Read only when this job asked for the stop.
        const stopReceipt=checkpointSteps!==null&&Object.keys(expected.suites).length===1?JSON.parse(settled.get(Object.keys(expected.suites)[0]+'.receipt.json')):null;
        const untouched=stopReceipt?neverEntered(dispatch,stopReceipt).filter(id=>!executedLegs.includes(id)):[];
        if(typeof stopReceipt?.meta?.checkpointStoppedBefore==='string')
            for(const id of plan.legs)if(!executedLegs.includes(id)&&!untouched.includes(id)&&score.legs.get(id)?.outcome==='HOLD')executedLegs.push(id);
        // Diagnostics only: fixed reviewed ids for non-passing rows of this dispatch's own mapped suites
        // (coaching-row-allowlist.cjs). They never change executedLegs, legs, stop or reason; one mapped row is not evidence
        // that a whole leg ran.
        const diagnostics=rowDiagnostics(score.suites,{dispatchSuites:expected.suites});
        // #10: the J8 parent runner's fixed reason labels for each non-PASS leg (closed set only; never verdict-changing).
        const legReasons=Object.fromEntries([...score.legs].map(([id,row])=>[id,J8_REASON_CODES.filter(c=>
            Array.isArray(row.labels)&&row.labels.includes(c))]).filter(([,labels])=>labels.length>0));
        // Layout A (PO 12-22): when each coaching request was sent, as whole UTC epoch minutes only, read from each budget-owning suite's one
        // `coaching request budget` row (exchangeTimeline field 3, sentAt epoch ms). Report-only: the nightly report's lane
        // timing step computes the run's coaching peak per minute from it. Never verdict-changing.
        const coachingSentMinutes=sentMinutes(settled,budgetSuites(Object.keys(expected.suites)));
        const pair=coachingPair(settled,Object.keys(expected.suites));
        const j8Diagnostic=dispatch==='J8'?projectTelemetryEnvelope(launched.j8Diagnostic,{runId:reservation.runId,attempt:1,release:servedSha}):null;
        // G9: the legs that were not reached because the leg that owns their account stopped first (a true setup dependency).
        // Named so the report reads the run INVALID for them with that reason; they never count as executed.
        const notReached=plan.legs.filter(id=>score.legs.get(id)?.notReached===true&&!executedLegs.includes(id));
        // Evidence only: one result per planned row of this dispatch's legs, from the same scored checks (planned-checks.cjs).
        const plannedChecks=publishedChecks(dispatchChecks({dispatchId:dispatch,suites:score.suites}));
        return withEvidence({admitted:true,executed:true,...(j8Diagnostic?{j8Diagnostic}:{}),...(coachingSentMinutes?{coachingSentMinutes}:{}),...(pair?{coachingPair:pair}:{}),
            qualification:'nightly-only',stop:score.stop!==null,executedLegs,...(notReached.length?{notReached}:{}),...(untouched.length?{neverEntered:untouched}:{}),
            ...(Object.keys(legReasons).length?{legReasons}:{}),
            legs:Object.fromEntries([...score.legs].map(([id,row])=>[id,row.outcome==='PASS'&&!telemetryVerified?'HOLD':row.outcome])),
            reason:score.stop!==null?'cleanup-or-settled-receipts-unverified':
                telemetryVerified?'scored-settled-receipts':'independent-telemetry-readback-not-proven'},
        {diagnostics:hasDiagnostics(diagnostics)?[diagnostics,bareDiagnostics(diagnostics,true),bareDiagnostics(diagnostics)]:[null],
            plannedChecks:plannedChecks?[plannedChecks,bareChecks(plannedChecks)]:[null]});
    } catch {return reserved?{...deny('coaching-hosted-runtime-unreadable'),admitted:true,stop:true}:early('coaching-hosted-runtime-unreadable');}
}
module.exports={coachingPair,isCoachingPair,runHostedCoaching,sentMinutes,budgetSuites,BUDGET_SUITES};
