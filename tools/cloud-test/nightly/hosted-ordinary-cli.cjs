"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {ordinaryBrowserCommand}=require('./ordinary-browser-command.cjs');
const {inspectTestSource}=require('./same-run-ordinary-child.cjs');
const {runHostedOrdinary}=require('./hosted-ordinary-entry.cjs');
const {launchDiagnosis}=require('./launch-diagnosis.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {ORDINARY_ROW_ALLOWLIST,REQUIRED_PRODUCT_STEPS,REQUIRED_PRODUCT_IDS,SETUP_STEPS,rowDiagnostics,hasDiagnostics}=require('./coaching-row-allowlist.cjs');
const {boundedAdminTransport}=require('./admin-transport.cjs');
const {approvedAdminOrigin}=require('./approved-admin-origin.cjs');
const {BLOCKED_CLAIMS,BLOCKED_PHASE_LEGS,RECONNECT_LEGS,WITNESS_LABELS,WITNESS_REASONS,REQUEST_DEADLINE_MS}=require('./ordinary-take-witness.cjs');
/** The reasons only a verified witness carries (ordinary-take-witness.cjs VERIFIED_REASONS); a refusal naming one is malformed. */
const VERIFIED_CLAIMS=Object.freeze(['one_saved_take','no_take_while_blocked','held_lease_while_offline','lease_cleared_online']);
const {ordinaryReadback}=require('./ordinary-readback.cjs');
const {ORDINARY_STOP_ROWS,checkpointSteps}=require('./checkpoint-steps.cjs');
const {verifyPlan}=require('./test-selection.cjs');
const {readPlan}=require('./hosted-nightly-report-cli.cjs');
const {TELEMETRY_REFUSALS,READBACK_CAUSES,readbackCodes}=require('./telemetry-refusals.cjs');

const HEX=/^[a-f0-9]{64}$/;
const digest=raw=>createHash('sha256').update(raw).digest('hex');
const refused=reason=>({admitted:false,executed:false,reason,qualification:'nightly-only'});

/** The only accepted authority is the protected parent's exact attempt-and-leg reservation artifact. */
async function readAuthority(env) {
    if (!path.isAbsolute(env.RUNNER_TEMP ?? '') || !HEX.test(env.NIGHTLY_OCCURRENCE_SHA256 ?? '') ||
        !HEX.test(env.NIGHTLY_TEST_COMPATIBILITY_SHA256 ?? '')) return null;
    const home=path.join(env.RUNNER_TEMP,'nightly-admission',env.NIGHTLY_JOURNEY_DISPATCH);
    const read=async (name,expected)=>{
        const file=path.join(home,name);
        const st=await fs.lstat(file);
        if (!st.isFile()||st.nlink!==1||st.size<1||st.size>8192) return null;
        const bytes=await fs.readFile(file);
        return digest(bytes)===expected?JSON.parse(bytes.toString('utf8')):null;
    };
    try {
        const [claim,pair]=await Promise.all([
            read('reservation.json',env.NIGHTLY_OCCURRENCE_SHA256),
            read('test-compatibility.json',env.NIGHTLY_TEST_COMPATIBILITY_SHA256),
        ]);
        if (!claim||!pair) return null;
        return {home,claim,pair};
    } catch { return null; }
}

// One witness reads at most a 50-page listing, one re-read by id and two looks of two reads each (55); nothing past this is sent.
const WITNESS_SENDS=60;
// J7.b has blocked and final witnesses; J7.c also proves lease clearance after reconnect before Retry.
const witnessSends=id=>WITNESS_SENDS*(1+Number(BLOCKED_PHASE_LEGS.includes(id))+Number(RECONNECT_LEGS.includes(id)));

/**
 * The parent's read-only port for a leg with a reviewed take witness (ordinary-take-witness.cjs), or undefined for any other
 * leg. It uses the service-role key this step already holds, through the bounded admin transport: a per-request deadline and a
 * fixed number of sends. The handoff directory is new, private to this job and empty. Building it never throws: a parent that
 * cannot build it runs the leg exactly as before, with no witness.
 */
async function takeWitnessPort(id,env,{createClient,now=Date.now,fetchImpl=globalThis.fetch}={}) {
    if (!Object.hasOwn(WITNESS_LABELS,id)) return undefined;
    try {
        const create=createClient??require('@supabase/supabase-js').createClient;
        const transport=boundedAdminTransport({fetchImpl,deadlineMs:REQUEST_DEADLINE_MS,allowances:{bind:witnessSends(id),teardown:0}});
        transport.setPhase('bind');
        const admin=create(approvedAdminOrigin(env.SUPABASE_URL),env.SUPABASE_SERVICE_ROLE_KEY,
            {auth:{persistSession:false,autoRefreshToken:false},global:{fetch:transport.fetch}});
        const dir=await fs.mkdtemp(path.join(env.RUNNER_TEMP,'nightly-take-witness-'));
        await fs.chmod(dir,0o700);
        return {stamp:String(now()),dir,admin,pause:ms=>new Promise(resolve=>setTimeout(resolve,ms))};
    } catch { return undefined; }
}

/**
 * `{steps}` for a leg whose journey can stop early, from the issuer's own plan, pinned to its digest output and launching exactly this leg; null
 * steps run the whole journey. No plan, or one that is not this run's, is null: the leg is then refused before anything is reserved, so an
 * unreadable selection is never quietly widened. Every other leg reads no plan.
 */
async function selectedSteps({env,id,checkoutSha,servedSha},read=readPlan) {
    if (!Object.hasOwn(ORDINARY_STOP_ROWS,id)) return {steps:null};
    const plan=await read(path.join(env.RUNNER_TEMP??'','nightly-plan-input'),env.GITHUB_RUN_ID,env.NIGHTLY_PLAN_DIGEST);
    const run=plan?.run;
    if (!verifyPlan(plan)||run.runId!==env.GITHUB_RUN_ID||run.attempt!==1||run.sourceSha!==checkoutSha||run.servedSha!==servedSha||
        plan.runs.filter(r=>r.dispatch===id).length!==1) return null;
    return {steps:checkpointSteps(plan,id)};
}

async function runCli(env=process.env,cwd=process.cwd()) {
    const id=env.NIGHTLY_JOURNEY_DISPATCH;
    const checkoutSha=env.NIGHTLY_ORCHESTRATION_SHA;
    const servedSha=env.NIGHTLY_SERVED_SHA;
    const command=ordinaryBrowserCommand(id);
    if (!command||!env.GH_TOKEN) return refused('unsupported-hosted-dispatch-or-no-github-reader');
    const artifact=await readAuthority(env);
    if (!artifact) return refused('protected-nightly-reservation-artifact-unavailable');
    let pair;
    try { pair=inspectTestSource({cwd,servedSha,sourceSha:checkoutSha}); }
    catch { return refused('nightly-checkout-or-source-pair-unverified'); }
    if (!isDeepStrictEqual(artifact.pair,{schema:'nightly-browser-spec-pair/v1', ...pair, dispatchId:id, command})) {
        return refused('nightly-reviewed-browser-command-mismatch');
    }
    const selected=await selectedSteps({env,id,checkoutSha,servedSha});
    if (!selected) return refused('ordinary-nightly-plan-unverified');
    const release=await import('../../../scripts/production-release-policy.mjs');
    const ports={
        readGithub:release.readGithub,
        discoverServed:()=>release.discoverServedRelease(),
        isAncestor:(served,source)=>{
            if (served!==servedSha||source!==checkoutSha) return false;
            try { execFileSync('git',['merge-base','--is-ancestor',served,source],{cwd,timeout:10_000,stdio:'ignore'}); return true; }
            catch { return false; }
        },
        readServedSha:async()=>{const r=await release.verifyServedRelease(servedSha);return r.allowed?r.releaseSha:r.observedSha;},
        async readAdmission(identity) {
            const exact={schema:'nightly-run-owned-browser-reservation/v1',...identity,domain:env.LIVE_TEST_EMAIL_DOMAIN,
                allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1,testPairSha256:env.NIGHTLY_TEST_COMPATIBILITY_SHA256};
            if (!isDeepStrictEqual(exact,artifact.claim)) return null;
            const {schema,testPairSha256,...admission}=exact;
            void schema; void testPairSha256;
            return admission;
        },
        async reserve(identity) {
            // The parent granted this single use. Reruns fail the server attempt check; repeated calls
            // in the same job fail this exclusive marker before any product operation.
            try {
                await fs.writeFile(path.join(artifact.home,'used-'+identity.dispatchId),'used\n',{flag:'wx',mode:0o600});
                return true;
            } catch { return false; }
        },
        // Owned setup/cleanup and in-browser assertions are in the raw receipt. The independent PostHog readback runs here, in
        // the protected parent, bound to this dispatch's own suite receipts and the served release (ordinary-readback.cjs). The
        // browser child never receives the PostHog read credentials (run-owned-browser.cjs builds its environment by name).
        settle:ordinaryReadback({cwd,env,suites:Object.keys(DISPATCHES.find(d=>d.id===id)?.suites??{})}),
    };
    const takeWitness=await takeWitnessPort(id,env);
    if (takeWitness) ports.takeWitness=takeWitness;
    return publishOrdinary(await runHostedOrdinary({env,cwd,checkoutSha,servedSha,dispatchId:id,ports,...(selected.steps?{checkpointSteps:selected.steps}:{})}),id);
}

/**
 * The take witness as uploaded: the fixed scope, one of three states and one reason from the closed list, rebuilt here so
 * nothing else an upstream result carries can reach the upload. It is necessary, never sufficient: a witnessed leg PASSES only
 * when it is `verified` AND the scored, cleanup and readback conditions hold; `verified` alone leaves the leg at HOLD.
 */
/** One sealed witness reduced to its fixed, content-free published shape; `claim` is the reason only a verified one carries. */
function publishedWitness(w,claim) {
    const state=w?.witness==='verified'&&w.reason===claim&&w.scope==='evidence-only'?'verified'
        :w?.witness==='absent'&&w.reason==='no_handoff'?'absent':'refused';
    const reason=state==='absent'?'no_handoff':state==='verified'?claim
        :WITNESS_REASONS.includes(w?.reason)&&!VERIFIED_CLAIMS.includes(w.reason)?w.reason:'reservation_invalid';
    return {scope:'evidence-only',witness:state,reason};
}
function publishedTakeWitness(result) {
    if (result?.executed!==true) return {};
    // A phase claim is the sealed witness's own leg's (Sam, 12-18: J7.c's blocked claim is the held lease); no leg, no claim.
    const leg=w=>typeof w?.dispatchId==='string'?w.dispatchId:null;
    return {...(result.takeWitness!==undefined?{takeWitness:publishedWitness(result.takeWitness,'one_saved_take')}:{}),
        ...(result.blockedWitness!==undefined?{blockedWitness:publishedWitness(result.blockedWitness,
            Object.hasOwn(BLOCKED_CLAIMS,leg(result.blockedWitness)??'')?BLOCKED_CLAIMS[leg(result.blockedWitness)]:'no_take_while_blocked')}:{}),
        ...(result.reconnectWitness!==undefined?{reconnectWitness:publishedWitness(result.reconnectWitness,
            RECONNECT_LEGS.includes(leg(result.reconnectWitness))?'lease_cleared_online':null)}:{})};
}

const REOPEN_FIELDS=Object.freeze(['listed','detailShown','reloadShown','reopenedMatchesSaved','reloadedMatchesSaved']);
function publishedReopen(result,dispatchId){
    const e=result?.executed===true&&dispatchId==='J7.b'?result.reopen:null;
    if(e===null||typeof e!=='object'||!REOPEN_FIELDS.every(k=>typeof e[k]==='boolean'))return {};
    return {reopen:Object.fromEntries(REOPEN_FIELDS.map(k=>[k,e[k]]))};
}

/**
 * Sam 12-17 20:02: the exact EVALUATED product rows of each leg, by reviewed id (coaching-row-allowlist.cjs
 * REQUIRED_PRODUCT_IDS): `{[leg]: {[rowId]: 'PASS'|'FAIL'}}`. A row is evaluated only when every occurrence in the leg's
 * own scored suite agrees: any FAIL is FAIL, all PASS is PASS; a missing, HOLD or mixed row is simply absent (NOT_SET
 * downstream). Only the dispatch's own suites bound to the leg, each with a reviewed list; nothing else is published.
 */
function evaluatedRows(suites, dispatchId) {
    const dispatch = typeof dispatchId === 'string' ? DISPATCHES.find(d => d.id === dispatchId) : undefined;
    if (!Array.isArray(suites)) return {};
    // Per leg and row id, every suite bound to that leg that requires the row contributes: FAIL from any of them is FAIL,
    // PASS only when each of them evaluated it PASS; otherwise the row is absent.
    const seen = {};
    for (const [name, legs] of Object.entries(dispatch?.suites ?? {})) {
        const steps = REQUIRED_PRODUCT_STEPS.get(name);
        const ids = REQUIRED_PRODUCT_IDS.get(name);
        if (!steps || !ids) continue;
        const scored = suites.filter(x => x?.suite === name);
        const usable = scored.length === 1 && Array.isArray(scored[0].assertions);
        steps.forEach((step, i) => {
            const verdicts = usable ? scored[0].assertions.filter(a => a?.assertion === step).map(a => a.verdict) : [];
            const v = verdicts.includes('FAIL') ? 'FAIL' : verdicts.length > 0 && verdicts.every(x => x === 'PASS') ? 'PASS' : null;
            for (const leg of legs) ((seen[leg] ??= {})[ids[i]] ??= []).push(v);
        });
    }
    return Object.fromEntries(Object.entries(seen).map(([leg, rows]) => [leg, Object.fromEntries(Object.entries(rows)
        .map(([id, vs]) => [id, vs.includes('FAIL') ? 'FAIL' : vs.every(v => v === 'PASS') ? 'PASS' : null])
        .filter(([, v]) => v !== null))]).filter(([, rows]) => Object.keys(rows).length > 0));
}
/**
 * The setup rows (SETUP_STEPS) the leg's one scored suite recorded exactly once, as PASS: `{[id]: 'PASS'}`. A missing, repeated, held or failed one
 * is simply absent, so a reader that needs all of them never takes silence for proof.
 */
function setupRows(suites, dispatchId) {
    const names = Object.keys((typeof dispatchId === 'string' ? DISPATCHES.find(d => d.id === dispatchId) : undefined)?.suites ?? {});
    const scored = Array.isArray(suites) ? suites.filter(x => names.includes(x?.suite)) : [];
    if (names.length !== 1 || scored.length !== 1 || !Array.isArray(scored[0].assertions)) return {};
    return Object.fromEntries(Object.entries(SETUP_STEPS).filter(([, step]) => {
        const verdicts = scored[0].assertions.filter(a => a?.assertion === step).map(a => a.verdict);
        return verdicts.length === 1 && verdicts[0] === 'PASS';
    }).map(([id]) => [id, 'PASS']));
}
/** Whether every reviewed product row of `leg` was evaluated PASS (a leg with no reviewed list never is). */
function productRowsProven(rows, dispatchId) {
    const dispatch = typeof dispatchId === 'string' ? DISPATCHES.find(d => d.id === dispatchId) : undefined;
    return leg => {
        const owned = Object.entries(dispatch?.suites ?? {}).filter(([, legs]) => legs.includes(leg)).map(([suite]) => suite);
        return owned.length > 0 && owned.every(name => REQUIRED_PRODUCT_IDS.has(name) &&
            REQUIRED_PRODUCT_IDS.get(name).every(id => rows[leg]?.[id] === 'PASS'));
    };
}

/**
 * The uploaded disposition. Never publish raw rows (including arbitrary text) from this executable.
 *
 * `dispatchId` is the leg this job was admitted for. With it, non-passing rows of that dispatch's own suites are named by
 * their fixed reviewed ids (coaching-row-allowlist.cjs ORDINARY_ROW_ALLOWLIST). The diagnosis is rebuilt here from
 * `assertion` and `verdict` alone, so nothing a receipt or an upstream result carries can reach the upload. It is
 * diagnostics only: `legs`, `cleanup`, `reason`, the exit code and the next-leg decision never read it.
 */
/**
 * Run 51690450753 (review, 25 Dec; evidence only): why the readback did not verify, as the entry's closed labels, re-reduced at
 * the upload boundary. Only beside an executed, unverified readback that declared one; never beside `verified` or `not-declared`,
 * and never read by any verdict here. The cause (and its stage and family codes) only beside `readback-not-qualified`.
 */
function publishedRefusal(result,telemetry) {
    if (result?.executed!==true||telemetry!=='unverified'||result.telemetryVerified===true||!TELEMETRY_REFUSALS.includes(result.telemetryRefusal)) return {};
    const cause=result.telemetryRefusal==='readback-not-qualified'&&READBACK_CAUSES.includes(result.telemetryReadbackCause)?result.telemetryReadbackCause:null;
    const codes=cause?readbackCodes(result.telemetryReadbackCodes):null;
    return {telemetryRefusal:result.telemetryRefusal,...(cause?{telemetryReadbackCause:cause}:{}),...(codes?{telemetryReadbackCodes:codes}:{})};
}
function publishOrdinary(result,dispatchId) {
    const cleanup = !result.executed ? 'not-run'
        : result.stop === null && Object.keys(result.legs??{}).length > 0 ? 'verified' : 'unverified';
    // A leg PASSES only on a scored PASS with verified cleanup AND a verified independent readback of its own bound journeys.
    // An observed FAIL stays FAIL; everything else is HOLD.
    const readbackVerified = cleanup === 'verified' && result.telemetryVerified === true;
    // A leg with a reviewed saved-take witness (WITNESS_LABELS) also needs that witness verified. A missing, refused or
    // mismatched witness keeps it at HOLD; the witness alone never makes a PASS.
    // J7.b/c also need the blocked-phase zero verified: no take and no lease before recovery started.
    const published = publishedTakeWitness(result);
    const witnessHolds = leg => (Object.hasOwn(WITNESS_LABELS,leg) && published.takeWitness?.witness !== 'verified')
        || (BLOCKED_PHASE_LEGS.includes(leg) && published.blockedWitness?.witness !== 'verified')
        || (RECONNECT_LEGS.includes(leg) && published.reconnectWitness?.witness !== 'verified');
    const legs=Object.fromEntries(Object.entries(result.legs??{}).map(([leg,value])=>[
        leg, value.outcome==='FAIL'?'FAIL':value.outcome==='PASS'&&readbackVerified&&!witnessHolds(leg)?'PASS':'HOLD',
    ]));
    const witnessBlocked = readbackVerified && Object.keys(legs).some(witnessHolds);
    // Sam 12-17 (two verdicts, not a waiver): the PRODUCT verdict needs the scored assertions, verified cleanup and the
    // required witnesses, but not telemetry; TELEMETRY is reported beside it. `legs` above stays the strict verdict every
    // full-nightly and release consumer reads.
    // Sam 12-17 (subtest-first): a product PASS also needs every reviewed product row of the leg's own suite, observed PASS
    // (coaching-row-allowlist.cjs REQUIRED_PRODUCT_STEPS); a missing or non-passing required row keeps it HOLD.
    const rows = evaluatedRows(result.executed === true ? result.suites : null, dispatchId);
    const productRows = productRowsProven(rows, dispatchId);
    const product=Object.fromEntries(Object.entries(result.legs??{}).map(([leg,value])=>[
        leg, value.outcome==='FAIL'?'FAIL'
            :value.outcome==='PASS'&&cleanup==='verified'&&!witnessHolds(leg)&&productRows(leg)?'PASS':'HOLD',
    ]));
    const telemetry = readbackVerified ? 'verified'
        : result.telemetryVerified !== true && result.telemetry === 'not-declared' ? 'not-declared' : 'unverified';
    const dispatch = typeof dispatchId === 'string' ? DISPATCHES.find(d => d.id === dispatchId) : undefined;
    const diagnostics = rowDiagnostics(result.executed === true ? result.suites : null,
        {allowlist:ORDINARY_ROW_ALLOWLIST, dispatchSuites:dispatch?.suites});
    return {admitted:result.admitted,executed:result.executed,identity:result.identity??null,
        qualification:'nightly-only',cleanup,
        reason:result.reason??(cleanup !== 'verified'?'cleanup-or-receipt-unverified'
            :witnessBlocked?'saved-take-witness-not-verified'
            :readbackVerified?'scored-settled-receipts':'independent-telemetry-readback-not-proven'),legs,
        ...(result.executed === true ? {product,telemetry,rows,setup:setupRows(result.suites,dispatchId)} : {}),
        ...publishedRefusal(result,telemetry),
        // Sam 12-17 19:52: J7.b's five review-reopen booleans, re-reduced here to exactly those booleans. Evidence only.
        ...(publishedReopen(result,dispatchId)),
        ...(hasDiagnostics(diagnostics) ? {diagnostics} : {}),
        ...publishedTakeWitness(result),
        // Re-reduced at the upload boundary to the fixed content-free shape.
        ...('launchReason' in result ? launchDiagnosis({reason:result.launchReason,launch:result.launch}) : {})};
}

if (require.main===module) runCli().then(r=>{
    process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exitCode=r.executed&&r.cleanup==='verified'?0:78;
}).catch(()=>{
    process.stdout.write(`${JSON.stringify(refused('hosted-nightly-entry-error'))}\n`);
    process.exitCode=78;
});

module.exports={runCli,publishOrdinary,selectedSteps,takeWitnessPort,evaluatedRows};
