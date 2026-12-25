"use strict";
// Final always() step of every nightly child job:
//   node tools/cloud-test/nightly/next-safe-cli.cjs <kind> <disposition-file> <credentialed-step-outcome>
// Writes next_safe=true|false and a content-free next_safe_reason to $GITHUB_OUTPUT. It never fails the job:
// the leg's own result stays whatever its test produced. If this step cannot write, the output is absent: a job whose
// gate reads it (only the Stripe lane's shared-account terms, nightly-job-gates.cjs CONTAINMENT) refuses, and the
// cleanup writer re-reads the same proof and records the leg unproven, which refuses the next night (G19).
const fs=require('node:fs');
const path=require('node:path');
const {constants}=require('node:fs');
const {legProof}=require('./leg-proof.cjs');

function readBounded(file){
    if(!path.isAbsolute(file??''))return null;
    let fd;
    try{
        fd=fs.openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        const st=fs.fstatSync(fd);
        if(!st.isFile()||st.nlink!==1||st.size<1||st.size>8192)return null;
        const bytes=fs.readFileSync(fd);
        return bytes.length===st.size?bytes:null;
    }catch{return null;}
    finally{if(fd!==undefined)fs.closeSync(fd);}
}

function nextSafeFromEnv({argv,env}){
    const [kind,file,testStep]=argv;
    const binding={runId:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT==='1'?1:null,
        orchestrationSha:env.NIGHTLY_ORCHESTRATION_SHA};
    if(env.NIGHTLY_SERVED_SHA)binding.servedSha=env.NIGHTLY_SERVED_SHA;
    const dispatchId=env.NIGHTLY_JOURNEY_DISPATCH||env.NIGHTLY_COACHING_DISPATCH;
    if(dispatchId)binding.dispatchId=dispatchId;
    if(env.NIGHTLY_SANDBOX_JOURNEY)binding.journey=env.NIGHTLY_SANDBOX_JOURNEY;
    return legProof({kind,binding,testStep,bytes:testStep==='skipped'?null:readBounded(file)});
}

if(require.main===module){
    let result={nextSafe:false,reason:'next-safe-evaluation-error'};
    try{result=nextSafeFromEnv({argv:process.argv.slice(2),env:process.env});}catch{/* stays false */}
    const out=process.env.GITHUB_OUTPUT;
    const line=`next_safe=${result.nextSafe?'true':'false'}\nnext_safe_reason=${result.reason}\n`;
    if(out&&path.isAbsolute(out))fs.appendFileSync(out,line);
    process.stdout.write(line);
}
module.exports={nextSafeFromEnv,readBounded};
