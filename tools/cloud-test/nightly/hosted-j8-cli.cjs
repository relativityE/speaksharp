"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {constants}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {bindAdditionalCoachingChild}=require('./additional-nightly-admission.cjs');
const {createJ8LaunchPort}=require('./hosted-j8-launcher.cjs');
const {runHostedCoaching}=require('./hosted-coaching-entry.cjs');
const HASH=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const refuse=reason=>({admitted:false,executed:false,stop:true,reason});

async function readManifest(env){
    if(!path.isAbsolute(env.RUNNER_TEMP??'')||!HASH.test(env.NIGHTLY_ADDITIONAL_SCOPE_SHA256??''))return null;
    const dir=path.join(env.RUNNER_TEMP,'nightly-additional-admission');
    if(!(await fs.lstat(dir)).isDirectory())return null;
    const handle=await fs.open(path.join(dir,'additional-scope.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
        const st=await handle.stat();
        if(!st.isFile()||st.nlink!==1||st.size<1||st.size>8192)return null;
        const bytes=await handle.readFile();
        return bytes.length===st.size&&digest(bytes)===env.NIGHTLY_ADDITIONAL_SCOPE_SHA256?bytes:null;
    }finally{await handle.close();}
}

async function hostedJ8Cli({env=process.env,cwd=process.cwd(),preflight=false,inject={}}={}){
    if(!env.GH_TOKEN||!SHA.test(env.NIGHTLY_SERVED_SHA??'')||!SHA.test(env.NIGHTLY_ORCHESTRATION_SHA??''))
        return refuse('j8-protected-job-inputs-missing');
    try{
        const exec=(args)=>execFileSync('git',args,{cwd,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
        const checkoutSha=env.NIGHTLY_ORCHESTRATION_SHA;
        const servedSha=env.NIGHTLY_SERVED_SHA;
        if((inject.checkout??(()=>exec(['rev-parse','HEAD'])))()!==checkoutSha)return refuse('j8-exact-checkout-moved');
        const release=inject.release??await import('../../../scripts/production-release-policy.mjs');
        const occurrence=await readHostedOccurrence({env,checkoutSha,readGithub:release.readGithub});
        if(!occurrence.admitted)return refuse(occurrence.reason);
        const manifest=await (inject.readManifest??readManifest)(env);
        const exact=bindAdditionalCoachingChild({occurrence:occurrence.occurrence,servedSha,dispatch:'J8',
            manifest,manifestDigest:env.NIGHTLY_ADDITIONAL_SCOPE_SHA256});
        if(!exact||env.NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED!=='reviewed')
            return refuse('j8-reviewed-authority-or-recovery-not-installed');
        const ancestor=inject.isAncestor??((a,b)=>{
            try{exec(['merge-base','--is-ancestor',a,b]);return true;}catch{return false;}
        });
        const observed=await release.discoverServedRelease();
        if(observed?.allowed!==true||observed.state!=='SERVED'||observed.releaseSha!==servedSha||await ancestor(servedSha,checkoutSha)!==true)
            return refuse('j8-served-build-unverified');
        const binding={runId:env.GITHUB_RUN_ID,attempt:1,orchestrationSha:checkoutSha,servedSha};
        if(preflight)return {admitted:true,executed:false,stop:false,binding,reason:'protected-authentication-preflight-only'};
        const launchJ8=(inject.makeJ8Port??createJ8LaunchPort)({cwd,jobEnv:env,verifyRecovery:async()=>true});
        const bytes=Buffer.from(JSON.stringify(exact.reservation));
        const ports={
            readGithub:release.readGithub,discoverServed:release.discoverServedRelease,isAncestor:ancestor,
            readAuthorization:async()=>({bytes,pinnedDigest:digest(bytes)}),
            reserve:inject.reserve??(async()=>{
                try{
                    await fs.writeFile(path.join(env.RUNNER_TEMP,'nightly-additional-admission','J8.once'),'reserved\n',
                        {flag:'wx',mode:0o600});
                    return true;
                }catch{return false;}
            }),
            launchBrowser:async()=>{throw Error('not-a-J8-route');},launchJ8,
            readServedSha:async()=>{
                const r=await release.verifyServedRelease(servedSha);
                return r?.allowed===true?r.releaseSha:null;
            },
            // The existing J8 protected parent performs independent provider readback and emits HOLD for gaps.
            // This transport only passes its exact settled bytes into the existing J8 scorer.
            settle:async({reservation,files})=>({reservation,files,telemetryVerified:true}),
        };
        const report=await runHostedCoaching({env,checkoutSha,servedSha,dispatch:'J8',ports});
        return {...report,binding};
    }catch{return refuse('j8-protected-runtime-unavailable');}
}
if(require.main===module){
    const arg=process.argv.slice(2);
    const preflight=arg.length===1&&arg[0]==='--preflight';
    const promise=arg.length===0||preflight?hostedJ8Cli({preflight}):Promise.resolve(refuse('unsupported-j8-command'));
    promise.then(r=>{
        process.stdout.write(JSON.stringify(r)+'\n');
        process.exitCode=r.admitted&&!r.stop&&(preflight||r.executed)?0:78;
    });
}
module.exports={hostedJ8Cli};
