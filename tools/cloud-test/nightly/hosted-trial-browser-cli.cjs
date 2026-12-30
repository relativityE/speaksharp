"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {constants}=require('node:fs');
const {isDeepStrictEqual}=require('node:util');
const {BASE_URL,CANARY_ACK,WRITES_ACK}=require('./regression-sequence.cjs');
const {hostedJ8Cli,readManifest}=require('./hosted-j8-cli.cjs');
const {spawnRunner}=require('./j8-live-adapters.cjs');
const {approvedAdminOrigin}=require('./approved-admin-origin.cjs');
const out=reason=>({admitted:false,executed:false,stop:true,reason});
const SUITE='nightly-trial-expiry-crossing';
const SPEC='tests/live/rwt-trial-expiry-crossing.live.spec.ts';
const SELECTOR='J1[.]e: an owned take spans expiry and a fresh login sees the wall$';
const {cleanupReceiptPhase,trialObservedStatus}=require('./leg-proof.cjs');
const {REFUSAL_HOLD_CODES}=require('./hold-codes.cjs');
/** The receipt step behind each fact this leg's planned checks rest on. */
const FACT_STEPS=Object.freeze({
    ownerBound:'owner bound',pagesClosed:'owned pages closed',noCloudSpeech:'no Cloud speech-to-text request',startPresses:'Start presses within budget',
    openSession:'J1.e: payment wall in the open session',freshSignIn:'J1.e: payment wall after fresh sign-in',
    subscribeBeforeWall:'J1.e: subscribe message before wall',accountActions:'J1.e: billing deletion and sign-out available',
    startRefusal:'J1.e: server refuses new start',saveRefusal:'J1.e: server refuses new save',coachingRefusal:'J1.e: server refuses coaching',
    cleanup:'run-owned cleanup',
});
const runQuiet=spawnRunner({stderr:'ignore'});

/** Starts the reviewed UI, expiry and new-start/new-save checks. No provider calls. */
async function trialBrowserCli({env=process.env,cwd=process.cwd(),preflight=false,inject={}}={}){
    try{
        const verify=inject.preflight??hostedJ8Cli;
        const auth=await verify({env:{...env,NIGHTLY_COACHING_DISPATCH:'J8'},cwd,preflight:true});
        const manifest=await (inject.readManifest??readManifest)(env);
        if(!auth.admitted||!manifest)return out('trial-browser-exact-authority-missing');
        const expiry=JSON.parse(manifest).trialExpiry;
        const legacy={maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1};
        const approvedSave=isDeepStrictEqual(expiry,{...legacy,maxSaveRefusalProbes:1});
        if(!approvedSave&&!isDeepStrictEqual(expiry,legacy))return out('trial-browser-exact-authority-missing');
        if(preflight)return {admitted:true,executed:false,binding:auth.binding,stop:false,reason:'trial-read-only-preflight'};
        if(!env.SUPABASE_SERVICE_ROLE_KEY||!env.LIVE_TEST_EMAIL_DOMAIN||!path.isAbsolute(env.RUNNER_TEMP??'')||!env.PATH)
            return out('trial-browser-owned-account-capability-missing');
        const origin=approvedAdminOrigin(env.SUPABASE_URL);
        const results=path.join(cwd,'test-results');
        try{await fs.lstat(results);return out('trial-browser-checkout-not-fresh');}
        catch(e){if(e?.code!=='ENOENT')return out('trial-browser-checkout-unreadable');}
        const privateRoot=path.join(env.RUNNER_TEMP,'nightly-additional-admission');
        const file=path.join(privateRoot,'trial-browser-scope.once.json');
        await fs.writeFile(file,JSON.stringify({schema:'nightly-trial-browser/v1',...auth.binding,
            maxOwnedAccounts:1,maxExpiryWrites:1,maxSaveRefusalProbes:approvedSave?1:0,maxCoachingProbes:expiry.maxCoachingProbes,occurrence:env.GITHUB_EVENT_NAME}),{flag:'wx',mode:0o600});
        // Omit the GitHub token, provider grants, telemetry keys, and unrelated environment values.
        const allow=['PATH','HOME','COREPACK_HOME','PLAYWRIGHT_BROWSERS_PATH','CI','GITHUB_ACTIONS','GITHUB_REPOSITORY',
            'GITHUB_WORKFLOW_REF','GITHUB_EVENT_NAME','GITHUB_REF','GITHUB_SHA','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT',
            'LIVE_TEST_EMAIL_DOMAIN','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_ANON_KEY'];
        const scoped={...Object.fromEntries(allow.filter(k=>typeof env[k]==='string').map(k=>[k,env[k]])),
            BASE_URL,EXPECTED_RELEASE_SHA:auth.binding.servedSha,SUPABASE_URL:origin,VITE_SUPABASE_URL:origin,
            NIGHTLY_TRIAL_BROWSER_SCOPE:file,RWT_WRITES_ACK:WRITES_ACK,RWT_CANARY_CLAIM_ACK:CANARY_ACK,
            RWT_RUN_SCOPE:'diagnostic',RWT_PRACTICE_CONSENT:'save_on_coaching_on',VITE_USE_LIVE_DB:'true',VITE_SKIP_MSW:'true'};
        const ran=await (inject.run??runQuiet)('pnpm',['exec','playwright','test',SPEC,'--grep',SELECTOR,
            '--config=playwright.nightly-deployed.config.ts','--project=deployed-live-chromium','--retries=0','--forbid-only'],
            {cwd,env:scoped,timeout:13*60_000});
        if(ran?.drained!==true||![0,1].includes(ran.status))return out('trial-browser-process-not-proven-drained');
        const folder=path.join(results,'rwt');
        if(!(await fs.lstat(results)).isDirectory()||!(await fs.lstat(folder)).isDirectory())return out('trial-receipt-directory-missing');
        const f=await fs.open(path.join(folder,SUITE+'.receipt.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        let raw;
        try{
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>256*1024)return out('trial-receipt-file-unverified');
            raw=JSON.parse(await f.readFile('utf8'));
        }finally{await f.close();}
        if(raw.suite!==SUITE||raw.release!==auth.binding.servedSha||!Array.isArray(raw.rows)||
            !raw.rows.some(row=>row.step==='receipt content-free'&&row.verdict==='PASS'))return out('trial-receipt-binding-unverified');
        const get=label=>raw.rows.find(row=>row.step===label)?.verdict;
        const observe=label=>{
            const matches=raw.rows.filter(row=>row.step===label);
            return matches.length===1?trialObservedStatus(matches[0].evidence?.observedStatus):null;
        };
        const observedProduct={
            crossing:observe('J1.e: same take saved after expiry'),
            freshSignIn:observe('J1.e: payment wall after fresh sign-in'),
        };
        const cleanupRows=raw.rows.filter(row=>row.step==='run-owned cleanup');
        const cleanupRow=cleanupRows.length===1?cleanupRows[0]:null;
        const cleanupVerified=cleanupRow?.verdict==='PASS';
        const failurePhase=cleanupReceiptPhase(cleanupRow);
        const browser={
            crossing:get('J1.e: same take saved after expiry'),
            openSession:get('J1.e: payment wall in the open session'),
            freshSignIn:get('J1.e: payment wall after fresh sign-in'),
            startRefusal:get('J1.e: server refuses new start'),
            saveRefusal:get('J1.e: server refuses new save'),
            savedTranscriptMetrics:get('J1.e: saved transcript and metrics'),
            coachingRefusal:get('J1.e: server refuses coaching'),
            subscribeBeforeWall:get('J1.e: subscribe message before wall'),
            accountActions:get('J1.e: billing deletion and sign-out available'),
            cleanup:cleanupRow?.verdict,
        };
        // One fact per check for the per-check report (planned-checks.cjs FACT_ROWS). It proves something only when recorded exactly once.
        const once=label=>{
            const verdicts=raw.rows.filter(row=>row.step===label).map(row=>row.verdict);
            return verdicts.includes('FAIL')?'FAIL':verdicts.length===1&&verdicts[0]==='PASS'?'PASS':'NOT RUN';
        };
        const facts=Object.fromEntries(Object.entries(FACT_STEPS).map(([fact,label])=>[fact,once(label)]));
        const knownCopy=[
            'Your account cannot request a new review right now. Your saved session is unchanged.',
            "The review didn't load. Your session is saved.",
            'Your free trial has ended',
            'We could not confirm your access',
        ];
        const copy=raw.rows.find(row=>row.step==='J1.e: subscribe message before wall')?.detail;
        const observedCopy=knownCopy.find(text=>copy===`Observed: ${text}`)??null;
        const rows=Object.fromEntries(Object.entries(browser).map(([k,v])=>[k,['PASS','FAIL'].includes(v)?v:'NOT RUN']));
        // PO 12-20: why the coaching refusal is on hold, as one fixed code; `rows` keeps its closed PASS/FAIL/NOT RUN words.
        const held=raw.rows.filter(row=>row.step==='J1.e: server refuses coaching');
        const coachingHold=held.length===1&&held[0].verdict==='HOLD'&&REFUSAL_HOLD_CODES.includes(held[0].detail)?held[0].detail:null;
        const executed=Object.values(rows).some(v=>v!=='NOT RUN');
        return {admitted:true,executed,browserObserved:executed,binding:auth.binding,
            stop:!cleanupVerified,cleanupVerified,rows,facts,observedCopy,observedProduct,cleanupFailurePhase:failurePhase,...(coachingHold?{coachingHold}:{}),
            reason:cleanupVerified?'trial-browser-and-new-work-checks':'trial-run-owned-cleanup-unproven'};
    }catch{return out('trial-browser-runtime-unreadable');}
}
function trialExitCode(result,preflight=false) {
    return result?.admitted===true&&result.stop===false&&(preflight||result.cleanupVerified===true)?0:78;
}
if(require.main===module){
    const preflight=process.argv[2]==='--preflight';
    trialBrowserCli({preflight}).then(r=>{
        process.stdout.write(JSON.stringify(r)+'\n');
        process.exitCode=trialExitCode(r,preflight);
    });
}
module.exports={FACT_STEPS,trialBrowserCli,trialExitCode};
