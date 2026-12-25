"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {inspectTestSource}=require('./same-run-ordinary-child.cjs');
const {ordinaryBrowserCommand}=require('./ordinary-browser-command.cjs');
const {readIssuerOccurrence}=require('./issuer-occurrence.cjs');
const {claimHostedNight}=require('./nightly-state-claim.cjs');
const {prepareBrowserAuthority}=require('./make-browser-authority.cjs');
const {additionalNightlyAdmission,reviewedAdditionalScope}=require('./additional-nightly-admission.cjs');
const {readReviewedSourcePair}=require('./reviewed-source-compatibility.cjs');
const {admitAfterPriorCleanup,pinStateHead}=require('./prior-cleanup-read.cjs');
const {manualSelection}=require('./manual-occurrence.cjs');
const {selectionRecord}=require('./nightly-plan.cjs');
const {readRerunIdentityProblem}=require('./failed-legs-reference.cjs');
const HASH=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const REPO='relativityE/speaksharp';
const out=(reason)=>({admitted:false,reason});
const LIMIT=4*1024*1024;
const FILE_IDS=['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c'];

async function readPinnedAuthority(api,ref,file,max) {
    // Authority bytes cannot live inside the source SHA they name. The reviewed
    // approval commit is a separate immutable input, additionally pinned by digest.
    const p=await api('GET',`/repos/${REPO}/contents/tools/cloud-test/config/nightly/${file}?ref=${ref}`);
    if (p?.type!=='file'||p.encoding!=='base64'||!Number.isSafeInteger(p.size)||p.size<1||p.size>max||
        typeof p.content!=='string'||p.content.length>2*max) throw Error('nightly-authority-input-shape');
    const bytes=Buffer.from(p.content,'base64');
    if(bytes.length!==p.size)throw Error('nightly-authority-input-size');
    return bytes;
}
function makeGh(apiToken) {
    const prefix=`/repos/${REPO}/`;
    return async(method,endpoint,body)=>{
        if(!endpoint?.startsWith(prefix)||!/^[a-zA-Z0-9._/=?-]+$/.test(endpoint))
            throw Error('nightly-authority-endpoint');
        // Release admission compares a SHA to main; state reservation compares two
        // pinned SHAs. Leave all other double-dot paths and writes through these routes forbidden.
        const exactReadOnlyComparison=method==='GET'&&body===undefined&&
            /^compare\/[a-f0-9]{40}\.\.\.(?:main|[a-f0-9]{40})$/.test(endpoint.slice(prefix.length));
        if(endpoint.includes('..')&&!exactReadOnlyComparison)
            throw Error('nightly-authority-endpoint');
        const r=await fetch('https://api.github.com'+endpoint,{method,redirect:'error',signal:AbortSignal.timeout(15_000),
            headers:{accept:'application/vnd.github+json',authorization:`Bearer ${apiToken}`,'content-type':'application/json'},
            ...(body?{body:JSON.stringify(body)}:{})});
        if(!r.ok)throw Error('nightly-authority-github-refused');
        const reader=r.body.getReader();
        const chunks=[];
        let size=0;
        try {
            while(true) {
                const x=await reader.read();
                if(x.done)break;
                size+=x.value.length;
                if(size>LIMIT)throw Error('nightly-authority-github-response-size');
                chunks.push(Buffer.from(x.value));
            }
            return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } finally {await reader.cancel().catch(()=>{});}
    };
}

/**
 * The workflow requires a reviewed additional-scope digest after admission for every run (manual single slot or the
 * scheduled standing window). Require it here, before any claim, so a scheduled run can never claim a slot and then
 * fail that check with a claim and no cleanup record.
 */
function additionalScopeRefusal(eventName,reviewDigest){
    if(HASH.test(reviewDigest??''))return null;
    return eventName==='workflow_dispatch'?'nightly-parent-manual-additional-scope-required':'nightly-parent-additional-scope-required';
}

/**
 * GitHub expression equality ignores case, so the workflow's `vars.NIGHTLY_SCHEDULE_RUN == 'enabled'` also admits
 * 'ENABLED'. A scheduled run proceeds only on the exact value; this runs before any read or claim.
 */
function scheduleRefusal(env){
    return env.GITHUB_EVENT_NAME==='schedule'&&env.NIGHTLY_SCHEDULE_RUN!=='enabled'?'nightly-schedule-disabled':null;
}

/**
 * The plan for a verified occurrence. A schedule run and a v1 manual approval select the full nightly; a v2 approval's
 * pinned selection and authority are used exactly. Anything but a PLANNED record refuses before any reservation.
 */
function nightlyPlan(occurrence,servedSha){
    let input={runId:occurrence?.runId,attempt:occurrence?.attempt};
    if(occurrence?.name==='workflow_dispatch'){
        const pinned=manualSelection(occurrence);
        if(pinned===undefined)return out('nightly-plan-selection-unverified');
        if(pinned)input={...input,request:pinned.request,authorized:pinned.authorized};
    }else if(occurrence?.name!=='schedule')return out('nightly-plan-occurrence-unknown');
    const record=selectionRecord({binding:{state:'MATCH',reason:null,servedSha},checkoutSha:occurrence.sha,input});
    if(record.state!=='PLANNED')return out(`nightly-plan-${record.reason}`);
    return {admitted:true,plan:record.plan};
}

/**
 * A failed-legs plan is bound to its prior run's immutable report (failed-legs-reference.cjs): before any read of reviewed
 * pairs or any reservation, the prior run, its report artifact's id, size and digest, and its state claim are read again
 * with the read-only token and must equal the plan's reviewed identity. Every other plan passes through unchanged.
 */
async function rerunBindingRefusal(plan,readGithub){
    if(plan?.mode!=='failed-legs')return null;
    const why=await readRerunIdentityProblem({readGithub,plan});
    return why?out(`nightly-plan-${why}`):null;
}

/** Protected parent entry point. Do not activate before all required adapters have a reviewed hosted binding. */
async function run(env=process.env,cwd=process.cwd()) {
    if(!env.GH_TOKEN||!HASH.test(env.NIGHTLY_REVIEWED_POLICY_SHA256??'')||
        !HASH.test(env.NIGHTLY_REVIEWED_TEST_PAIRS_SHA256??'')||!SHA.test(env.NIGHTLY_AUTHORITY_COMMIT??'')||
        !path.isAbsolute(env.RUNNER_TEMP??'')||env.NIGHTLY_PARENT_ADMISSION!=='reviewed')
        return out('nightly-parent-protected-scope-not-installed');
    // Every browser child skips itself unless this is enabled, and a skipped inner job leaves a blank, unproven leg that
    // blocks the next night. Refuse here, before any read or claim, instead of starting a run that cannot prove cleanup.
    if(env.NIGHTLY_RUN_OWNED_BROWSER!=='enabled')return out('nightly-run-owned-browser-disabled');
    const disabled=scheduleRefusal(env);
    if(disabled)return out(disabled);
    try {
        const api=makeGh(env.GH_TOKEN);
        const readGithub=p=>api('GET',p);
        const seen=await readIssuerOccurrence({env,readGithub,now:Date.now(),
            readPinned:(pin,file,max)=>readPinnedAuthority(api,pin,file,max),
            async discover(){
                const release=await import('../../../scripts/production-release-policy.mjs');
                return release.discoverServedRelease(fetch,readGithub);
            }});
        if(!seen.admitted)return out(seen.reason);
        const {deployed}=seen;
        // Sam 12-17, option B: the run's plan, before any read of reviewed pairs or any reservation. A scheduled night and a
        // v1 approval are the full nightly; a v2 approval carries its pinned selection and explicit leg authority.
        const plan=nightlyPlan(seen.occurrence,deployed.releaseSha);
        if(!plan.admitted)return out(plan.reason);
        const unbound=await rerunBindingRefusal(plan.plan,readGithub);
        if(unbound)return unbound;
        const source=inspectTestSource({cwd,servedSha:deployed.releaseSha,sourceSha:seen.occurrence.sha});
        const policy=await readPinnedAuthority(api,env.NIGHTLY_AUTHORITY_COMMIT,'reviewed-browser-standing.json',8192);
        const pairBytes=await readPinnedAuthority(api,env.NIGHTLY_AUTHORITY_COMMIT,'reviewed-browser-test-pairs.json',128*1024);
        if(createHash('sha256').update(pairBytes).digest('hex')!==env.NIGHTLY_REVIEWED_TEST_PAIRS_SHA256)
            return out('nightly-parent-review-pairs-digest-mismatch');
        const pairs=JSON.parse(pairBytes.toString('utf8'));
        if(!pairs||Array.isArray(pairs)||Object.keys(pairs).sort().join(',')!==[...FILE_IDS].sort().join(','))
            return out('nightly-parent-review-pairs-shape');
        const approvedSha=pairs[FILE_IDS[0]]?.sourceSha;
        if(!FILE_IDS.every(id=>pairs[id]?.sourceSha===approvedSha))return out('nightly-parent-review-pairs-mixed');
        const reviewedSource=readReviewedSourcePair({cwd,servedSha:deployed.releaseSha,currentSha:seen.occurrence.sha,approvedSha});
        const reviewDigest=env.NIGHTLY_ADDITIONAL_SCOPE_SHA256;
        const scopeRefusal=additionalScopeRefusal(seen.occurrence.name,reviewDigest);
        if(scopeRefusal)return out(scopeRefusal);
        let additional=null;
        if(reviewDigest){
            const reviewBytes=await readPinnedAuthority(api,env.NIGHTLY_AUTHORITY_COMMIT,'reviewed-nightly-additional-scope.json',8192);
            additional={occurrence:seen.occurrence,servedSha:deployed.releaseSha,reviewBytes,reviewDigest};
            const verified=reviewedAdditionalScope(additional);
            if(!verified.admitted)return out(verified.reason);
        }
        // Before any reservation: every claim since the verified baseline must show proven cleanup for each leg that may
        // have launched, or a bound recovery. The claim then builds only on the exact state head this decision read.
        const prior=await admitAfterPriorCleanup({api,env});
        if(!prior.admitted)return out(prior.reason);
        const directory=path.join(env.RUNNER_TEMP,'nightly-authorized-browser-legs');
        // Create and verify the directory before any reservation, never reuse a prior output.
        await fs.mkdir(directory,{mode:0o700});
        let confirmedState;
        const prepared=await prepareBrowserAuthority({occurrence:seen.occurrence,servedSha:deployed.releaseSha,
            approvedPolicy:policy,approvedDigest:env.NIGHTLY_REVIEWED_POLICY_SHA256,source,reviewedSource,commandFor:ordinaryBrowserCommand,
            reviewedPairs:Object.fromEntries(Object.entries(pairs).map(([id,v])=>[id,Buffer.from(JSON.stringify(v))])),
            async claim(x){confirmedState=await claimHostedNight({...x,plan:plan.plan,api:pinStateHead(api,prior.stateHead)});return confirmedState;}});
        if(!prepared.admitted)return out(prepared.reason);
        let additionalDigest=null;
        if(additional){
            const manifest=additionalNightlyAdmission({...additional,state:confirmedState});
            if(!manifest.admitted)return out(manifest.reason);
            additionalDigest=createHash('sha256').update(manifest.bytes).digest('hex');
            await fs.writeFile(path.join(directory,'additional-scope.json'),manifest.bytes,{flag:'wx',mode:0o600});
        }
        const dispositions=[];
        for(const [id,value] of prepared.files){
            const legDir=path.join(directory,id);
            await fs.mkdir(legDir,{mode:0o700});
            await fs.writeFile(path.join(legDir,'reservation.json'),value.reservation,{flag:'wx',mode:0o600});
            await fs.writeFile(path.join(legDir,'test-compatibility.json'),value.testCompatibility,{flag:'wx',mode:0o600});
            dispositions.push({id,occurrenceDigest:value.occurrenceDigest,pairDigest:value.pairDigest});
        }
        const planDir=path.join(env.RUNNER_TEMP,'nightly-plan');
        await fs.mkdir(planDir,{mode:0o700});
        await fs.writeFile(path.join(planDir,'nightly-plan.json'),`${JSON.stringify(plan.plan)}\n`,{flag:'wx',mode:0o600});
        return {admitted:true,scope:prepared.scope,servedSha:deployed.releaseSha,sourceSha:seen.occurrence.sha,
            stateCommit:prepared.stateCommit,dispositions,additionalDigest,
            planLegs:[...plan.plan.legs],planDigest:plan.plan.digest,planScope:plan.plan.scope,
            planDiagnostic:plan.plan.diagnostic??null,planRerunOf:plan.plan.rerunOf??null};
    } catch {return out('nightly-parent-authority-or-state-unavailable');}
}
if(require.main===module)run().then(r=>{process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=r.admitted?0:78;});
module.exports={run,makeGh,additionalScopeRefusal,scheduleRefusal,nightlyPlan,rerunBindingRefusal};
